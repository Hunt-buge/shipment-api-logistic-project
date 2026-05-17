// Pure predicates for shipment standing and current-control derivation
// over the ACCOUNT-typed route-chain hop family.
//
// These helpers are the single source of truth for "does this account have
// standing on this shipment?" and "does this account have current-control
// over the next operational action?". They MUST stay pure: no DB access, no
// async, no side effects.
//
// Typed-hop contract:
//   Every shipment hop carries a `type` discriminator. Account-route
//   helpers process only account hops; location and partner hops are
//   not account-route candidates. The helpers in this file gate every
//   hop scan on `hop.type === 'account'` so that:
//     - `location` hops cannot grant account standing or current-control
//       merely through their `account_id` field (location hops carry
//       `account_id` as ownership metadata, not custody authority);
//     - `partner` hops cannot grant any account standing at all.
//   No compatibility branch exists for untyped hops — persistence and
//   compile both write `type` explicitly.
//
// Standing
//   - origin_account_id always grants standing.
//   - current_account_id grants standing.
//   - Non-cancelled ACCOUNT hops (pending/active/completed) grant route
//     standing to their `account_id`.
//   - cancelled hops never grant standing.
//   - location hops do not grant account standing.
//   - partner hops do not grant account standing.
//   - partner_id never grants standing (local/off-platform partners).
//   - A missing/unresolvable accountId never has standing.
//
// Current-control
//   - Current-control is a separate concept from standing. Standing alone is
//     not enough to perform every next action.
//   - The canonical current-control account is current_account_id.
//   - A hop with status `active` carries current-control only when its
//     account matches current_account_id (the documented alignment rule).
//   - Completed hops keep route standing but never keep current-control.
//   - Cancelled hops keep neither.
//   - partner_id never carries current-control.
//
// Expected route receiver
//   - The first pending non-cancelled ACCOUNT hop (lowest stable index)
//     is the expected receiver of account-targeted handoffs. When the
//     next-by-index pending hop is a non-account type, this helper
//     returns null — `transfer_to_account` does not skip past location
//     or partner hops.

const { SHIPMENT_ROUTE_CHAIN_HOP_STATUSES } = require('../lifecycle/shipments.lifecycle.constants');
const { ROUTE_HOP_TYPE_ACCOUNT } = require('../../service_routes/service_routes.constants');

const HOP_STATUSES = Object.freeze({
    PENDING: 'pending',
    ACTIVE: 'active',
    COMPLETED: 'completed',
    CANCELLED: 'cancelled',
});

// Hop statuses that grant route standing. Cancelled hops are explicitly
// excluded — a hop cancelled before participation never had route standing.
const STANDING_HOP_STATUSES = Object.freeze(new Set([
    HOP_STATUSES.PENDING,
    HOP_STATUSES.ACTIVE,
    HOP_STATUSES.COMPLETED,
]));

// Defensive: defend against drift if the canonical hop-status list ever
// disagrees with this module's local copy.
for (const status of Object.values(HOP_STATUSES)) {
    if (!SHIPMENT_ROUTE_CHAIN_HOP_STATUSES.includes(status)) {
        throw new Error(
            `shipments.route_chain.custody: HOP_STATUSES.${status} is not in canonical SHIPMENT_ROUTE_CHAIN_HOP_STATUSES`
        );
    }
}

function toIdString(value) {
    if (value == null) return null;
    if (typeof value === 'string') return value || null;
    if (typeof value.toHexString === 'function') {
        try {
            return value.toHexString();
        } catch (_err) {
            return null;
        }
    }
    if (typeof value.toString === 'function') {
        const stringified = value.toString();
        if (!stringified || stringified === '[object Object]') return null;
        return stringified;
    }
    return null;
}

function getRouteChainHops(shipment) {
    const hops = shipment && shipment.route_chain && shipment.route_chain.hops;
    return Array.isArray(hops) ? hops : [];
}

// True when the hop is the typed `account` family. All account-route
// readers in this module gate on this so location/partner hops cannot
// accidentally grant account standing/control through their
// `account_id` field. There is no fallback for missing `type`:
// persistence and compile both write `type` explicitly.
function isAccountHop(hop) {
    return Boolean(hop) && hop.type === ROUTE_HOP_TYPE_ACCOUNT;
}

function findHopForAccount(shipment, accountIdString) {
    const hops = getRouteChainHops(shipment);
    for (const hop of hops) {
        if (!isAccountHop(hop)) continue;
        if (toIdString(hop.account_id) === accountIdString) {
            return hop;
        }
    }
    return null;
}

// First-match active hop for the given account. Skips completed/pending/
// cancelled hops so a duplicate-account chain (e.g., earlier completed A,
// later active A) cannot misclassify "this account has no active hop"
// based on first-anywhere `findHopForAccount`. Used by the receive_from_
// account ineligible-branch error classification so the duplicate-A
// regression maps to `not_eligible`, not `not_expected_receiver`.
function findActiveHopForAccount(shipment, accountIdString) {
    const hops = getRouteChainHops(shipment);
    for (const hop of hops) {
        if (!isAccountHop(hop)) continue;
        if (hop.status !== HOP_STATUSES.ACTIVE) continue;
        if (toIdString(hop.account_id) === accountIdString) {
            return hop;
        }
    }
    return null;
}

function hasRouteChainStanding(shipment, accountId) {
    const target = toIdString(accountId);
    if (!target) return false;
    const hops = getRouteChainHops(shipment);
    for (const hop of hops) {
        if (!isAccountHop(hop)) continue;
        if (!STANDING_HOP_STATUSES.has(hop.status)) continue;
        if (toIdString(hop.account_id) === target) return true;
    }
    return false;
}

function hasShipmentStanding(shipment, accountId) {
    const target = toIdString(accountId);
    if (!target) return false;
    if (toIdString(shipment && shipment.origin_account_id) === target) return true;
    if (toIdString(shipment && shipment.current_account_id) === target) return true;
    return hasRouteChainStanding(shipment, target);
}

// Current-control predicate. Standing is required but not sufficient; this
// answers "is this account the one whose turn it is to operate the shipment
// right now?".
//
// Rule:
//   - current_account_id has current-control.
//   - A hop with status `active` carries current-control only when its
//     account matches current_account_id (the documented alignment rule).
//   - completed hops never have current-control even if they hold standing.
//   - cancelled hops never have current-control.
//   - partner_id never has current-control.
//
// In practice the predicate reduces to "accountId === current_account_id"
// because the active-hop alignment is checked through current_account_id.
// Misaligned route_chain (active hop !== current_account_id) is treated as
// data drift; current-control still tracks current_account_id.
function hasShipmentCurrentControl(shipment, accountId) {
    const target = toIdString(accountId);
    if (!target) return false;
    return toIdString(shipment && shipment.current_account_id) === target;
}

// Returns the account_id of the next account-typed receiver on the
// route chain, or null. "Next" is defined by stable hop.index over ALL
// hop types: if the lowest-index pending non-cancelled hop is NOT an
// account hop, this returns null even when a later pending account hop
// exists. Account handoffs must not skip past an earlier pending
// location or partner hop.
function getExpectedRouteReceiverAccountId(shipment) {
    const hops = getRouteChainHops(shipment);
    let nextHop = null;
    let nextIndex = Infinity;
    for (const hop of hops) {
        if (!hop || hop.status !== HOP_STATUSES.PENDING) continue;
        const idx = Number(hop.index);
        const safeIdx = Number.isFinite(idx) ? idx : Infinity;
        if (safeIdx < nextIndex) {
            nextHop = hop;
            nextIndex = safeIdx;
        }
    }
    if (!nextHop || !isAccountHop(nextHop)) return null;
    return toIdString(nextHop.account_id);
}

function isExpectedRouteReceiver(shipment, accountId) {
    const target = toIdString(accountId);
    if (!target) return false;
    const expected = getExpectedRouteReceiverAccountId(shipment);
    return expected !== null && expected === target;
}

// V1 account-custody actions (transfer_to_account / receive_from_account)
// helpers. These are pure: no I/O, no async, no shipment mutation. They
// build new route_chain shapes the action service can persist via the
// shipments repository.

// Clone an account-typed hop into a fresh plain object. The advancement
// helpers operate on cloned arrays so callers never mutate the source
// shipment. `type` is preserved so the advancement gates can re-check
// `isAccountHop` after cloning. Non-account hops are passed through as
// clones with their type intact so the caller can pin behavior without
// silent-dropping fields.
function cloneHop(hop) {
    if (!hop) return hop;
    const source = typeof hop.toObject === 'function' ? hop.toObject() : hop;
    if (source.type === ROUTE_HOP_TYPE_ACCOUNT) {
        return {
            index: source.index,
            type: source.type,
            account_id: source.account_id,
            status: source.status,
            received_at: source.received_at ?? null,
        };
    }
    // Non-account hop: clone shape unchanged so advancement helpers can
    // see and skip them via `isAccountHop` without surprise field drops.
    return {
        index: source.index,
        type: source.type,
        account_id: source.account_id ?? null,
        location_id: source.location_id ?? null,
        partner_id: source.partner_id ?? null,
        status: source.status,
        received_at: source.received_at ?? null,
    };
}

// Returns the account-typed `active` hop (at most one across the chain),
// or null. Non-account hops are not considered "active hops" for this
// account-route family.
function getActiveHop(shipment) {
    const hops = getRouteChainHops(shipment);
    for (const hop of hops) {
        if (!isAccountHop(hop)) continue;
        if (hop.status === HOP_STATUSES.ACTIVE) return hop;
    }
    return null;
}

// Apply the route_chain advancement that pairs with a transfer_to_account
// event:
//   - exactly ONE receiver hop (the first non-cancelled pending hop
//     matching toAccountId, by stable hop.index) transitions
//     pending → active. Later duplicate-account_id pending hops stay
//     pending — they belong to a future transfer step, not this one.
//   - if a from hop exists (matching fromAccountId, status active), it
//     transitions active → completed.
//
// Cancelled hops are never reactivated. Already-completed hops stay
// completed. Idempotent: when called twice with the same args, no further
// status changes occur (the first matching hop is already active by then,
// so the "first PENDING match" check no longer fires). Returns a NEW
// { hops: [...] } object so the caller can persist it without mutating
// the source shipment.
function applyTransferToAccountAdvance(routeChain, { fromAccountId, toAccountId }) {
    const targetReceiverId = toIdString(toAccountId);
    const targetSenderId = toIdString(fromAccountId);
    const hops = (routeChain && Array.isArray(routeChain.hops) ? routeChain.hops : []).map(cloneHop);

    if (!targetReceiverId) {
        return { hops };
    }

    // Resolve the active sender hop (if any). In a same-account-revisit
    // route (fromAccountId === toAccountId), this hop is the SENDER being
    // completed by the current step, not an already-advanced receiver —
    // so the receiver candidate must come AFTER its index. Non-account
    // hops are skipped: `transfer_to_account` only moves account hops.
    let senderPosition = -1;
    let activeSenderIndex = -1;
    if (targetSenderId) {
        for (let i = 0; i < hops.length; i += 1) {
            const hop = hops[i];
            if (!isAccountHop(hop)) continue;
            if (
                hop.status === HOP_STATUSES.ACTIVE
                && toIdString(hop.account_id) === targetSenderId
            ) {
                senderPosition = i;
                activeSenderIndex = Number.isFinite(Number(hop.index)) ? Number(hop.index) : i;
                break;
            }
        }
    }

    const sameAccountRevisit = targetSenderId !== null && targetSenderId === targetReceiverId;

    // Pick the receiver hop in stable index order. In a same-account-revisit
    // step the candidate must lie after the active sender's index — that
    // guarantees we activate the NEXT pending occurrence of the same
    // account, not the active sender hop itself. Non-account hops are
    // skipped here too.
    let receiverPosition = -1;
    let bestReceiverIndex = Infinity;
    for (let i = 0; i < hops.length; i += 1) {
        const hop = hops[i];
        if (!isAccountHop(hop)) continue;
        if (hop.status !== HOP_STATUSES.PENDING) continue;
        if (toIdString(hop.account_id) !== targetReceiverId) continue;
        const hopIndex = Number.isFinite(Number(hop.index)) ? Number(hop.index) : i;
        if (sameAccountRevisit && hopIndex <= activeSenderIndex) continue;
        if (hopIndex < bestReceiverIndex) {
            bestReceiverIndex = hopIndex;
            receiverPosition = i;
        }
    }

    // Route-order invariant: the chosen account receiver hop must be
    // the first pending non-cancelled hop overall by stable index.
    // A pending location or partner hop sitting between the active
    // sender and the receiver is the route's next step; the
    // account-route helper must NOT skip past it. Same-account
    // revisits stay valid because the relevant "first pending" lookup
    // also obeys the sender-revisit advancement rule (sender hop is
    // active, not pending, so it cannot be the first-pending-overall).
    if (receiverPosition !== -1) {
        const receiverIndex = bestReceiverIndex;
        let firstPendingOverallIndex = Infinity;
        for (let i = 0; i < hops.length; i += 1) {
            const hop = hops[i];
            if (!hop || hop.status !== HOP_STATUSES.PENDING) continue;
            const idx = Number.isFinite(Number(hop.index)) ? Number(hop.index) : i;
            if (idx < firstPendingOverallIndex) {
                firstPendingOverallIndex = idx;
            }
        }
        if (firstPendingOverallIndex < receiverIndex) {
            // A non-account pending hop (or a different-account hop)
            // sits ahead — refuse to advance.
            return { hops };
        }
    }

    if (receiverPosition === -1) {
        // No pending receiver to activate. Idempotency: don't complete the
        // sender either — this is either an already-advanced state (re-apply)
        // or there is genuinely nothing left to advance. Completing the
        // sender alone would strand the chain without an active hop.
        return { hops };
    }

    if (!sameAccountRevisit) {
        // Normal-case idempotency: when we're not in a same-account-revisit
        // step, an account hop already active matching the receiver_id is
        // the post-state of an earlier transfer step — re-applying the
        // same args is a no-op. This guard is intentionally narrower than
        // before: it does NOT fire when fromAccountId === toAccountId,
        // so a same-account revisit is never blocked.
        const receiverAlreadyActive = hops.some((hop) =>
            isAccountHop(hop)
            && hop.status === HOP_STATUSES.ACTIVE
            && toIdString(hop.account_id) === targetReceiverId
        );
        if (receiverAlreadyActive) {
            return { hops };
        }
    }

    // Paired transition: complete the active sender (if it exists) and
    // activate the chosen pending receiver. The two writes happen together
    // or not at all — preserves the schema's "at most one active hop"
    // invariant under all retry / revisit shapes.
    if (senderPosition !== -1) {
        hops[senderPosition].status = HOP_STATUSES.COMPLETED;
    }
    hops[receiverPosition].status = HOP_STATUSES.ACTIVE;

    return { hops };
}

// Apply the route_chain advancement that pairs with a receive_from_account
// event. Two paths:
//
//   Path A — accepted-custody confirmation. The receiving account already
//   has an `active` hop (the post-state of a transfer_to_account step):
//   stamp received_at if not already set. Idempotent.
//
//   Path B — pending receiver acceptance. The receiving account has NO
//   active hop on the chain, but matches the first non-cancelled pending
//   hop (the expected route receiver) AND there is no other active hop
//   anywhere. Activate that pending hop AND stamp its received_at in a
//   single step. This is the no-reliance escape hatch for shipments that
//   were created with downstream hops the origin never reported a transfer
//   for.
//
// Idempotent: re-applying with the same args after Path A is a no-op (hop
// already received_at-stamped); re-applying after Path B is treated as a
// Path A confirmation (the hop is now active with received_at set).
function applyReceiveFromAccountAdvance(routeChain, { accountId, receivedAt }) {
    const targetAccountId = toIdString(accountId);
    const stamp = receivedAt instanceof Date ? receivedAt : new Date(receivedAt || Date.now());
    const hops = (routeChain && Array.isArray(routeChain.hops) ? routeChain.hops : []).map(cloneHop);

    if (!targetAccountId) {
        return { hops };
    }

    // Path A: stamp received_at on existing active ACCOUNT hop matching
    // the receiving account. If we hit one, we're done.
    let activeMatched = false;
    for (const hop of hops) {
        if (!isAccountHop(hop)) continue;
        if (hop.status !== HOP_STATUSES.ACTIVE) continue;
        if (toIdString(hop.account_id) !== targetAccountId) continue;
        if (!hop.received_at) hop.received_at = stamp;
        activeMatched = true;
    }
    if (activeMatched) return { hops };

    // Path B: no active account hop matched. Allow pending → active
    // acceptance ONLY when there is no other active hop in the chain
    // (the single-active invariant spans all hop types: an active
    // location or partner hop also blocks Path B) AND the first
    // pending hop OVERALL is the matching account hop. We must not
    // skip past an earlier pending location/partner hop.
    const anyActive = hops.some((h) => h && h.status === HOP_STATUSES.ACTIVE);
    if (anyActive) return { hops };

    let firstPendingPosition = -1;
    let firstPendingIndex = Infinity;
    for (let i = 0; i < hops.length; i += 1) {
        const hop = hops[i];
        if (!hop || hop.status !== HOP_STATUSES.PENDING) continue;
        const idx = Number.isFinite(Number(hop.index)) ? Number(hop.index) : i;
        if (idx < firstPendingIndex) {
            firstPendingIndex = idx;
            firstPendingPosition = i;
        }
    }
    if (firstPendingPosition === -1) return { hops };
    const candidate = hops[firstPendingPosition];
    if (!isAccountHop(candidate)) return { hops };
    if (toIdString(candidate.account_id) !== targetAccountId) return { hops };

    candidate.status = HOP_STATUSES.ACTIVE;
    candidate.received_at = stamp;

    return { hops };
}

// Single source of truth for the report_handover downstream target.
//
// Locates BOTH the active-unresolved hop (status === 'active' AND
// received_at == null) and the next pending hop strictly AFTER it by
// stable hop.index. Cancelled hops are skipped. Pending hops at indexes
// at or before the active-unresolved hop are NOT candidates — they are
// stale data the cascade must not advance to.
//
// Both eligibility (`isReportHandoverEligible`) and advancement
// (`applyReportHandoverAdvance`) MUST call this so the event's
// `to_holder.account_id` is the same hop the route_chain will activate.
// A divergence here would let a recorded `transferred` event point at
// one account while route_chain activates another — the bug this helper
// prevents.
//
// Accepts either a shipment-shaped object (with `route_chain.hops`) or
// a route_chain-shaped object (with `hops`). Returns null when no
// active-unresolved hop exists or no downstream pending hop exists.
//
// Shape on success:
//   {
//     hops,                    // resolved hop array (NOT cloned)
//     activePosition,          // index in `hops`
//     activeHop,               // hop reference at activePosition
//     activeIndex,             // stable hop.index value
//     nextPendingPosition,     // index in `hops`
//     nextPendingHop,          // hop reference at nextPendingPosition
//     nextPendingIndex,        // stable hop.index value
//   }
function findReportHandoverDownstreamTarget(routeChainOrShipment) {
    if (!routeChainOrShipment) return null;
    const hops = Array.isArray(routeChainOrShipment.hops)
        ? routeChainOrShipment.hops
        : getRouteChainHops(routeChainOrShipment);
    if (!hops.length) return null;

    // Find the active-unresolved account hop. Non-account hops are not
    // candidates: report_handover in this helper surface is account-route
    // only. Non-account hops are preserved by cloning, but account-route
    // advancement does not act on them.
    let activePosition = -1;
    let activeIndex = -1;
    for (let i = 0; i < hops.length; i += 1) {
        const hop = hops[i];
        if (!isAccountHop(hop)) continue;
        if (hop.status !== HOP_STATUSES.ACTIVE) continue;
        if (hop.received_at) continue;
        activePosition = i;
        activeIndex = Number.isFinite(Number(hop.index)) ? Number(hop.index) : i;
        break;
    }
    if (activePosition === -1) return null;

    // The next-pending downstream hop must also be account-typed for
    // the account-route handover to activate it. A pending location or
    // partner hop in between is the correct next route step; this
    // handover MUST NOT skip past it.
    let nextPendingPosition = -1;
    let nextPendingIndex = Infinity;
    for (let i = 0; i < hops.length; i += 1) {
        const hop = hops[i];
        if (!hop || hop.status !== HOP_STATUSES.PENDING) continue;
        const idx = Number.isFinite(Number(hop.index)) ? Number(hop.index) : i;
        if (idx > activeIndex && idx < nextPendingIndex) {
            nextPendingIndex = idx;
            nextPendingPosition = i;
        }
    }
    if (nextPendingPosition === -1) return null;
    if (!isAccountHop(hops[nextPendingPosition])) return null;

    return {
        hops,
        activePosition,
        activeHop: hops[activePosition],
        activeIndex,
        nextPendingPosition,
        nextPendingHop: hops[nextPendingPosition],
        nextPendingIndex,
    };
}

// Apply the route_chain advancement that pairs with a report_handover
// event. Mark the current active-unresolved hop COMPLETED (with
// received_at intentionally left null — preserves the audit trail that
// the account never accepted custody) and activate the next pending hop
// strictly AFTER it by stable hop.index.
//
// Returns `{ hops, advanced }` where `advanced === false` means there
// was nothing to advance (no active-unresolved hop, or no downstream
// pending hop). Callers can use `advanced` to short-circuit projection
// updates.
//
// Idempotency: re-applying on the post-state is a no-op. After the
// first apply, the previously active-unresolved hop is `completed`, so
// the active-unresolved lookup returns null on the second call —
// `advanced` is false and hops are unchanged.
function applyReportHandoverAdvance(routeChain) {
    const hops = (routeChain && Array.isArray(routeChain.hops) ? routeChain.hops : []).map(cloneHop);
    const target = findReportHandoverDownstreamTarget({ hops });
    if (!target) {
        return { hops, advanced: false };
    }
    hops[target.activePosition].status = HOP_STATUSES.COMPLETED;
    // received_at intentionally remains null — audit trail of "never
    // accepted custody" must survive past the handover.
    hops[target.nextPendingPosition].status = HOP_STATUSES.ACTIVE;
    return { hops, advanced: true };
}

// Slice 5 of the Delivery Run lifecycle correction —
// `origin_last_mile_handoff`. Pure helper for the safe v1 reclaim
// shape: when the previous current controller has an `active` hop
// with `received_at` set (the receiving account confirmed receipt at
// some point during the route), origin reclaim completes that hop
// while preserving `received_at` for audit. No pending/active-
// unresolved hops are touched — those shapes are rejected upstream by
// the eligibility predicate (Slice 5 v1 explicitly defers the
// cancel-with-reason / supersede / revoke-standing design).
//
// `previousControllerAccountId` is the shipment's `current_account_id`
// before the action (pre-reclaim), passed in by the orchestrator. The
// helper finds the matching `active+received_at` hop for that account
// and marks it `completed`. If no such hop exists (empty route_chain,
// already completed/cancelled hops, or a different shape), the helper
// is a no-op pass-through and returns `mutated: false` so the
// orchestrator can skip the route_chain write.
//
// Idempotent: re-applying with the same arguments after a successful
// completion is a no-op (the matched hop is no longer `active`).
function applyOriginReclaimRouteChain(routeChain, { previousControllerAccountId } = {}) {
    const target = toIdString(previousControllerAccountId);
    const hops = (routeChain && Array.isArray(routeChain.hops) ? routeChain.hops : []).map(cloneHop);
    if (!target) {
        return { hops, mutated: false };
    }
    let mutated = false;
    for (const hop of hops) {
        if (!isAccountHop(hop)) continue;
        if (hop.status !== HOP_STATUSES.ACTIVE) continue;
        if (toIdString(hop.account_id) !== target) continue;
        if (!hop.received_at) continue;
        hop.status = HOP_STATUSES.COMPLETED;
        mutated = true;
    }
    return { hops, mutated };
}

// True when the route_chain has at least one hop currently `active`.
// Used by receive_from_account Path B to enforce the
// at-most-one-active-hop invariant before activating a pending hop.
function hasAnyActiveHop(shipment) {
    const hops = getRouteChainHops(shipment);
    for (const hop of hops) {
        if (hop && hop.status === HOP_STATUSES.ACTIVE) return true;
    }
    return false;
}

// True when the route_chain has at least one hop currently `active` AND
// without received_at — the audit shape that says "an account holds the
// active leg but never confirmed custody". Used by report_handover
// eligibility.
function hasActiveUnresolvedHop(shipment) {
    const hops = getRouteChainHops(shipment);
    for (const hop of hops) {
        if (!hop) continue;
        if (hop.status !== HOP_STATUSES.ACTIVE) continue;
        if (!hop.received_at) return true;
    }
    return false;
}

// True when the active account is the current operational responsibility
// holder. Mirrors `hasShipmentCurrentControl` semantics; named for
// readability at the action layer.
function isCurrentControllingAccount(shipment, accountId) {
    return hasShipmentCurrentControl(shipment, accountId);
}

// True when the active account's hop is `active` AND its receipt has not
// yet been confirmed (received_at is null). Used by the receive-from-
// account eligibility predicate to detect "outstanding inbound transfer
// awaiting receipt confirmation."
function hasUnconfirmedInboundReceipt(shipment, accountId) {
    const target = toIdString(accountId);
    if (!target) return false;
    const hops = getRouteChainHops(shipment);
    for (const hop of hops) {
        if (!isAccountHop(hop)) continue;
        if (hop.status !== HOP_STATUSES.ACTIVE) continue;
        if (toIdString(hop.account_id) !== target) continue;
        return !hop.received_at;
    }
    return false;
}

// True when the active account has accepted custody of this shipment at
// some point — i.e., it has reporting authority for final-outcome events
// after handoff. Distinct from `hasShipmentStanding` (visibility) and
// `hasShipmentCurrentControl` (next-step authority).
//
// Granted by:
//   - origin_account_id always qualifies (origin's accepted custody is
//     established at creation time).
//   - any non-cancelled route_chain hop matching accountId whose
//     received_at is set (proof the account confirmed receipt at some
//     point during the route).
//
// NOT granted by:
//   - active hop with received_at == null (post-reported-transfer
//     receiver who never confirmed).
//   - pending hop (receiver hasn't taken custody yet).
//   - cancelled hop (cancelled before participation).
//   - partner_id (local/off-platform partners never grant standing).
//
// Used by the report_delivered eligibility predicate so a prior accepted
// custodian retains an escape-hatch action when a downstream receiver
// never confirms a reported transfer.
function hasAcceptedCustodyHistory(shipment, accountId) {
    const target = toIdString(accountId);
    if (!target) return false;
    if (toIdString(shipment && shipment.origin_account_id) === target) {
        return true;
    }
    const hops = getRouteChainHops(shipment);
    for (const hop of hops) {
        if (!isAccountHop(hop)) continue;
        if (hop.status === HOP_STATUSES.CANCELLED) continue;
        if (toIdString(hop.account_id) !== target) continue;
        if (hop.received_at) return true;
    }
    return false;
}

// True when the given account's route_chain hop is the LAST non-cancelled
// hop on the chain by stable hop.index — i.e., no non-cancelled `pending`
// or `active` hop exists strictly AFTER it. Both Path A (active+null
// pre-receive, or active+received_at post-receive) and Path B (first
// pending pre-receive, or active+received_at post-Path-B-receive) match
// the same account-final-position predicate.
//
// "Final" is keyed on stable hop.index, NOT array position, so a malformed
// or stale chain (e.g. pending hops at lower indexes than the receiving
// active hop) does not falsely classify the receiving account as
// non-final. Cancelled hops are skipped; completed hops are not
// candidates for "after-it" because they represent past route segments,
// not pending downstream work.
//
// Used by:
//   - projection's collection_location auto-transition to ready_for_collection
//   - dispatch_to_driver defensive guard for collection shipments
function isFinalAccountReceiverByRouteChain(shipment, accountId) {
    const target = toIdString(accountId);
    if (!target) return false;
    const hops = getRouteChainHops(shipment);
    if (!hops.length) return false;

    // Find the matched ACCOUNT receiving hop. Active wins (Path A
    // pre/post or Path B post-receive); otherwise the first pending
    // non-cancelled hop (Path B pre-receive). Non-account hops are
    // never candidates here.
    let matched = null;
    let matchedIndex = Infinity;
    for (const hop of hops) {
        if (!isAccountHop(hop)) continue;
        if (toIdString(hop.account_id) !== target) continue;
        if (hop.status !== HOP_STATUSES.ACTIVE && hop.status !== HOP_STATUSES.PENDING) continue;
        const idx = Number.isFinite(Number(hop.index)) ? Number(hop.index) : -1;
        if (hop.status === HOP_STATUSES.ACTIVE) {
            // Active is the strongest match — break immediately.
            matched = hop;
            matchedIndex = idx;
            break;
        }
        if (idx < matchedIndex) {
            matched = hop;
            matchedIndex = idx;
        }
    }
    if (!matched) return false;

    // Final means: no non-cancelled `pending` or `active` hop strictly
    // AFTER matchedIndex by stable index — across any hop type. A
    // pending or active downstream location/partner hop still
    // disqualifies the match as the route's final receiver.
    for (const hop of hops) {
        if (!hop) continue;
        if (hop === matched) continue;
        if (hop.status === HOP_STATUSES.CANCELLED) continue;
        if (hop.status === HOP_STATUSES.COMPLETED) continue;
        const idx = Number.isFinite(Number(hop.index)) ? Number(hop.index) : -1;
        if (idx > matchedIndex) return false;
    }
    return true;
}

// True when the shipment is in the "ready for collection" data shape
// for a collection_location delivery: delivery_type is collection_location AND
// the active account is the final route_chain receiver (matched as an
// active hop, which covers BOTH the post-A-reported-handover state
// — active + received_at: null — AND the post-B-confirmed-receipt state
// — active + received_at: set). Used by dispatch_to_driver's defensive
// guard so the dispatch action does not surface for collection
// shipments even if the status projection has not yet been refreshed
// (test fixtures or transient pre-projection states).
//
// Pre-handover Path B shapes (final hop still pending) are NOT covered
// by this guard — those rely on the status check (`current_status ===
// 'in_transit'`) and the `getExpectedRouteReceiverAccountId !== null`
// clause in the dispatch eligibility predicate.
function isCollectionLocationState(shipment, accountId) {
    if (!shipment) return false;
    if (shipment.delivery_type !== 'collection_location') return false;
    if (!isFinalAccountReceiverByRouteChain(shipment, accountId)) return false;
    const target = toIdString(accountId);
    if (!target) return false;
    const hops = getRouteChainHops(shipment);
    for (const hop of hops) {
        if (!isAccountHop(hop)) continue;
        if (hop.status !== HOP_STATUSES.ACTIVE) continue;
        if (toIdString(hop.account_id) !== target) continue;
        // received_at may be null (post-A-reported-handover, B not yet
        // confirmed) or set (post-B-confirmed-receipt). Both shapes are
        // collection states for dispatch-blocking purposes.
        return true;
    }
    return false;
}

module.exports = {
    HOP_STATUSES,
    STANDING_HOP_STATUSES,
    hasRouteChainStanding,
    hasShipmentStanding,
    hasShipmentCurrentControl,
    getExpectedRouteReceiverAccountId,
    isExpectedRouteReceiver,
    // V1 account-custody helpers.
    getActiveHop,
    applyTransferToAccountAdvance,
    applyReceiveFromAccountAdvance,
    applyReportHandoverAdvance,
    applyOriginReclaimRouteChain,
    findReportHandoverDownstreamTarget,
    findActiveHopForAccount,
    isCurrentControllingAccount,
    hasUnconfirmedInboundReceipt,
    hasAcceptedCustodyHistory,
    hasAnyActiveHop,
    hasActiveUnresolvedHop,
    isFinalAccountReceiverByRouteChain,
    isCollectionLocationState,
    // exported for tests / service-side defensive use
    findHopForAccount,
    getRouteChainHops,
};
