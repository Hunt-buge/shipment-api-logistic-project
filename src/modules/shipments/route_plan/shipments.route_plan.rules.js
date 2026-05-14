// Pure typed route-plan rules.
//
// This module is the single authority for typed shipment route hops:
// shape validation, normalization, compile-from-service-route-template,
// route-state queries, and typed advancement. It mirrors the semantics
// today's `shipments.route_chain.custody.js` enforces for account-only
// hops, extended to the typed `account | location | partner` contract.
//
// Hard rules for this module:
//   - Pure. No DB, no async, no side effects.
//   - No repository imports. No service imports. No HTTP/Express.
//   - Authority/eligibility decisions stay in the action services
//     that consume these rules. This module only operates on data
//     that has already been validated upstream.
//   - The runtime hop-type vocabulary is the same one used by
//     service-route templates. There is exactly one route-hop type
//     enum across the codebase; both kinds of hop (template and
//     persisted) share the type strings, and differ only by which
//     other fields are valid on each.

const {
    SHIPMENT_ROUTE_CHAIN_HOP_STATUSES,
    SHIPMENT_ROUTE_CHAIN_MAX_HOPS,
} = require('../lifecycle/shipments.lifecycle.constants');
const {
    ROUTE_HOP_TYPE_ACCOUNT,
    ROUTE_HOP_TYPE_LOCATION,
    ROUTE_HOP_TYPE_PARTNER,
    ROUTE_HOP_TYPES,
} = require('../../service_routes/service_routes.constants');

const HOP_STATUS = Object.freeze({
    PENDING: 'pending',
    ACTIVE: 'active',
    COMPLETED: 'completed',
    CANCELLED: 'cancelled',
});

const HOP_STATUS_SET = Object.freeze(new Set(SHIPMENT_ROUTE_CHAIN_HOP_STATUSES));

// Hop statuses that grant route standing (mirrors today's account-only
// behavior: pending/active/completed grant standing; cancelled does not).
const STANDING_HOP_STATUSES = Object.freeze(new Set([
    HOP_STATUS.PENDING,
    HOP_STATUS.ACTIVE,
    HOP_STATUS.COMPLETED,
]));

// Defensive: defend against drift if the canonical hop-status list ever
// disagrees with this module's local enum.
for (const status of Object.values(HOP_STATUS)) {
    if (!HOP_STATUS_SET.has(status)) {
        throw new Error(
            `shipments.route_plan.rules: HOP_STATUS.${status} is not in canonical SHIPMENT_ROUTE_CHAIN_HOP_STATUSES`
        );
    }
}

// Allowed field keys per persisted-hop type. Unknown keys reject in
// validation; they do not silently disappear during normalization.
const PERSISTED_HOP_KEYS = Object.freeze({
    [ROUTE_HOP_TYPE_ACCOUNT]: Object.freeze(new Set([
        'index', 'type', 'account_id', 'status', 'received_at',
    ])),
    [ROUTE_HOP_TYPE_LOCATION]: Object.freeze(new Set([
        'index', 'type', 'account_id', 'location_id', 'status', 'received_at',
    ])),
    [ROUTE_HOP_TYPE_PARTNER]: Object.freeze(new Set([
        'index', 'type', 'partner_id', 'status', 'received_at',
    ])),
});

// ---------------------------------------------------------------------
// Internal helpers
// ---------------------------------------------------------------------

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

function isPlainObject(value) {
    return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function isFiniteIndex(value) {
    return typeof value === 'number' && Number.isInteger(value) && value >= 0;
}

function toMongoSource(hop) {
    return typeof hop.toObject === 'function' ? hop.toObject() : hop;
}

function getHops(shipmentOrRouteChain) {
    if (!shipmentOrRouteChain) return [];
    if (Array.isArray(shipmentOrRouteChain.hops)) {
        return shipmentOrRouteChain.hops;
    }
    const chain = shipmentOrRouteChain.route_chain;
    if (chain && Array.isArray(chain.hops)) return chain.hops;
    return [];
}

function isNonCancelled(hop) {
    return Boolean(hop) && hop.status !== HOP_STATUS.CANCELLED;
}

function isPendingNonCancelled(hop) {
    return Boolean(hop) && hop.status === HOP_STATUS.PENDING;
}

function isActiveHopStrict(hop) {
    return Boolean(hop) && hop.status === HOP_STATUS.ACTIVE;
}

function isAccountHop(hop) { return Boolean(hop) && hop.type === ROUTE_HOP_TYPE_ACCOUNT; }
function isLocationHop(hop) { return Boolean(hop) && hop.type === ROUTE_HOP_TYPE_LOCATION; }
function isPartnerHop(hop) { return Boolean(hop) && hop.type === ROUTE_HOP_TYPE_PARTNER; }

function stableIndex(hop, fallback) {
    const idx = Number(hop && hop.index);
    return Number.isFinite(idx) ? idx : fallback;
}

// Clone a persisted hop into a plain object containing only the fields
// valid for its type. Validation must run first if the caller wants to
// reject unknown fields; this helper is intentionally permissive about
// extras so callers that have already validated can still get a clean
// copy without surfacing schema-internal metadata.
function cloneHop(hop) {
    if (!hop) return hop;
    const source = toMongoSource(hop);
    const type = source.type;
    if (type === ROUTE_HOP_TYPE_ACCOUNT) {
        return {
            index: source.index,
            type: ROUTE_HOP_TYPE_ACCOUNT,
            account_id: source.account_id,
            status: source.status,
            received_at: source.received_at ?? null,
        };
    }
    if (type === ROUTE_HOP_TYPE_LOCATION) {
        return {
            index: source.index,
            type: ROUTE_HOP_TYPE_LOCATION,
            account_id: source.account_id,
            location_id: source.location_id,
            status: source.status,
            received_at: source.received_at ?? null,
        };
    }
    if (type === ROUTE_HOP_TYPE_PARTNER) {
        return {
            index: source.index,
            type: ROUTE_HOP_TYPE_PARTNER,
            partner_id: source.partner_id,
            status: source.status,
            received_at: source.received_at ?? null,
        };
    }
    // Unknown type: validation must have rejected this upstream. Return
    // a shallow copy of the recognised position fields so callers see a
    // recognisable shape, never a half-typed object.
    return {
        index: source.index,
        type: source.type,
        status: source.status,
        received_at: source.received_at ?? null,
    };
}

function cloneHopList(hops) {
    return (Array.isArray(hops) ? hops : []).map(cloneHop);
}

// ---------------------------------------------------------------------
// Normalization
// ---------------------------------------------------------------------

// Returns a fresh array of plain-object hops with only the fields valid
// for each hop's type. Order is preserved. Callers MUST run
// `validatePersistedRoutePlanHops` first if they need the unknown-field
// reject behavior — normalization on its own does not assert shape.
function normalizeRoutePlanHops(hops) {
    if (!Array.isArray(hops)) return [];
    return hops.map(cloneHop);
}

// ---------------------------------------------------------------------
// Validation
// ---------------------------------------------------------------------

// Validates a persisted shipment route-plan hop array. Throws a typed
// Error on the first failure. Callers are services / write paths that
// must surface the typed error to the controller for message-key
// mapping.
//
// Rules:
//   - hops must be an array;
//   - length must be ≤ SHIPMENT_ROUTE_CHAIN_MAX_HOPS;
//   - each hop must be a plain object;
//   - index must be an integer 0..N-1 and equal to its array position
//     (stable, unique, contiguous);
//   - type must be one of `account | location | partner`;
//   - status is required and must be one of
//     `pending | active | completed | cancelled`;
//   - exactly one of (account_id) / (account_id+location_id) /
//     (partner_id) is set per type — no extra references;
//   - keys outside the per-type allow list in `PERSISTED_HOP_KEYS` are
//     rejected: `holder`, `current_holder`, arbitrary runtime keys, or
//     a reference field on the wrong type. `status` IS allowed (and
//     required) because persisted hops carry runtime state — it lives
//     in every per-type allow list;
//   - received_at, when present, is a Date or null;
//   - at most one hop with status === 'active'.
function validatePersistedRoutePlanHops(hops) {
    if (!Array.isArray(hops)) {
        throw new Error('shipment_route_plan_hops_invalid');
    }
    if (hops.length > SHIPMENT_ROUTE_CHAIN_MAX_HOPS) {
        throw new Error('shipment_route_plan_hops_too_many');
    }

    let activeCount = 0;
    for (let position = 0; position < hops.length; position += 1) {
        const hop = hops[position];
        if (!isPlainObject(hop)) {
            throw new Error('shipment_route_plan_hop_invalid');
        }

        if (!isFiniteIndex(hop.index)) {
            throw new Error('shipment_route_plan_hop_index_invalid');
        }
        if (hop.index !== position) {
            throw new Error('shipment_route_plan_hop_index_invalid');
        }

        if (!ROUTE_HOP_TYPES.includes(hop.type)) {
            throw new Error('shipment_route_plan_hop_type_invalid');
        }

        if (!hop.status || !HOP_STATUS_SET.has(hop.status)) {
            throw new Error('shipment_route_plan_hop_status_invalid');
        }

        const allowed = PERSISTED_HOP_KEYS[hop.type];
        for (const key of Object.keys(hop)) {
            if (!allowed.has(key)) {
                throw new Error('shipment_route_plan_hop_unknown_field');
            }
        }

        if (hop.type === ROUTE_HOP_TYPE_ACCOUNT) {
            if (!hop.account_id) {
                throw new Error('shipment_route_plan_hop_account_id_required');
            }
        } else if (hop.type === ROUTE_HOP_TYPE_LOCATION) {
            if (!hop.account_id) {
                throw new Error('shipment_route_plan_hop_account_id_required');
            }
            if (!hop.location_id) {
                throw new Error('shipment_route_plan_hop_location_id_required');
            }
        } else if (hop.type === ROUTE_HOP_TYPE_PARTNER) {
            if (!hop.partner_id) {
                throw new Error('shipment_route_plan_hop_partner_id_required');
            }
        }

        if (
            hop.received_at !== undefined
            && hop.received_at !== null
            && !(hop.received_at instanceof Date)
        ) {
            throw new Error('shipment_route_plan_hop_received_at_invalid');
        }

        if (hop.status === HOP_STATUS.ACTIVE) {
            activeCount += 1;
            if (activeCount > 1) {
                throw new Error('shipment_route_plan_active_singleton_violation');
            }
        }
    }

    return true;
}

// ---------------------------------------------------------------------
// Compile (service-route template → persisted route-plan hops)
// ---------------------------------------------------------------------

// Compiles a service-route template into persisted shipment hops with
// status: 'pending'. Customer-origin creates prepend the route-owner
// account as the first hop so the route owner receives custody first;
// logistics-origin creates compile only the downstream template hops
// because the route owner already IS the origin and current controller.
//
// Inputs:
//   templateHops          — array of service-route template hops (no
//                           `status` / `received_at`).
//   routeOwnerAccountId   — origin_location.account_id of the service
//                           route being consumed.
//   originAccountId       — the shipment's origin_account_id (the
//                           creator account).
//   isCustomerOrigin      — whether the create flow is a customer
//                           network create (true) vs a logistics
//                           network create (false).
//
// Throws:
//   shipment_route_plan_compile_owner_required
//     when routeOwnerAccountId / originAccountId are missing for a
//     mode that requires them.
//   shipment_route_plan_hop_type_invalid
//     when a template hop has an unsupported type.
//   shipment_route_plan_hops_too_many
//     when the compiled hop count exceeds SHIPMENT_ROUTE_CHAIN_MAX_HOPS.
//
// Returns `{ hops }` where `hops` is a freshly-allocated array of typed
// persisted hops with contiguous indexes `0..N-1` and all `status:
// 'pending'`. Cross-account guards (logistics-origin must own the
// route) belong in the create service, not here.
function compileServiceRouteTemplateHops({
    templateHops,
    routeOwnerAccountId,
    originAccountId,
    isCustomerOrigin,
} = {}) {
    if (!Array.isArray(templateHops)) {
        throw new Error('shipment_route_plan_compile_template_invalid');
    }
    if (typeof isCustomerOrigin !== 'boolean') {
        throw new Error('shipment_route_plan_compile_origin_mode_required');
    }

    const ownerId = toIdString(routeOwnerAccountId);
    const originId = toIdString(originAccountId);

    if (isCustomerOrigin) {
        if (!ownerId) {
            throw new Error('shipment_route_plan_compile_owner_required');
        }
        if (!originId) {
            throw new Error('shipment_route_plan_compile_origin_account_required');
        }
    }

    const compiled = [];

    if (isCustomerOrigin) {
        compiled.push({
            index: 0,
            type: ROUTE_HOP_TYPE_ACCOUNT,
            account_id: routeOwnerAccountId,
            status: HOP_STATUS.PENDING,
        });
    }

    for (const template of templateHops) {
        if (!isPlainObject(template)) {
            throw new Error('shipment_route_plan_compile_template_hop_invalid');
        }
        const type = template.type;
        const index = compiled.length;
        if (type === ROUTE_HOP_TYPE_ACCOUNT) {
            if (!template.account_id) {
                throw new Error('shipment_route_plan_hop_account_id_required');
            }
            compiled.push({
                index,
                type,
                account_id: template.account_id,
                status: HOP_STATUS.PENDING,
            });
        } else if (type === ROUTE_HOP_TYPE_LOCATION) {
            if (!template.account_id) {
                throw new Error('shipment_route_plan_hop_account_id_required');
            }
            if (!template.location_id) {
                throw new Error('shipment_route_plan_hop_location_id_required');
            }
            compiled.push({
                index,
                type,
                account_id: template.account_id,
                location_id: template.location_id,
                status: HOP_STATUS.PENDING,
            });
        } else if (type === ROUTE_HOP_TYPE_PARTNER) {
            if (!template.partner_id) {
                throw new Error('shipment_route_plan_hop_partner_id_required');
            }
            compiled.push({
                index,
                type,
                partner_id: template.partner_id,
                status: HOP_STATUS.PENDING,
            });
        } else {
            throw new Error('shipment_route_plan_hop_type_invalid');
        }
    }

    if (compiled.length > SHIPMENT_ROUTE_CHAIN_MAX_HOPS) {
        throw new Error('shipment_route_plan_hops_too_many');
    }

    // Defense-in-depth: persisted-hop validation must pass for the
    // freshly-compiled output. Any malformed shape that slipped past
    // the per-type checks above would otherwise be returned as a
    // syntactically-typed hop with semantically-invalid fields.
    validatePersistedRoutePlanHops(compiled);

    return { hops: compiled };
}

// ---------------------------------------------------------------------
// Route state queries (read-only)
// ---------------------------------------------------------------------

// First pending non-cancelled hop by stable index, or null. Cancelled
// hops never count.
function getFirstPendingHop(shipmentOrRouteChain) {
    const hops = getHops(shipmentOrRouteChain);
    let chosen = null;
    let chosenIndex = Infinity;
    for (let i = 0; i < hops.length; i += 1) {
        const hop = hops[i];
        if (!isPendingNonCancelled(hop)) continue;
        const idx = stableIndex(hop, i);
        if (idx < chosenIndex) {
            chosenIndex = idx;
            chosen = hop;
        }
    }
    return chosen;
}

// Currently `active` hop (at most one), or null. Cancelled hops are
// not active by definition; pending and completed hops never match.
function getActiveHop(shipmentOrRouteChain) {
    const hops = getHops(shipmentOrRouteChain);
    for (const hop of hops) {
        if (isActiveHopStrict(hop)) return hop;
    }
    return null;
}

// True when the chain has at least one hop with status === 'active'
// AND received_at is unset — the "an account/location/partner holds the
// active leg but never confirmed custody" audit shape.
function hasActiveUnresolvedHop(shipmentOrRouteChain) {
    const hops = getHops(shipmentOrRouteChain);
    for (const hop of hops) {
        if (!isActiveHopStrict(hop)) continue;
        if (!hop.received_at) return true;
    }
    return false;
}

// Route is exhausted when no non-cancelled pending hop remains AND no
// active-unresolved hop remains. A resolved active hop (active AND
// received_at set) does NOT block exhaustion — the route's final
// custody step has confirmed receipt and no further route hops are
// pending.
function isRouteExhausted(shipmentOrRouteChain) {
    if (getFirstPendingHop(shipmentOrRouteChain)) return false;
    if (hasActiveUnresolvedHop(shipmentOrRouteChain)) return false;
    return true;
}

// True when at least one pending non-cancelled hop sits strictly AFTER
// the current route position. The "current route position" is the
// active hop's stable index when one exists; with no active hop, every
// pending non-cancelled hop is considered downstream.
//
// Distinct from `isRouteExhausted`:
//   - `isRouteExhausted` also blocks on an active-unresolved hop (the
//     audit shape where a custodian holds the leg but `received_at` is
//     null). That gate exists so account/location/partner receipt
//     confirmation is required before declaring the route done.
//   - `hasDownstreamPendingHop` answers a different question: does the
//     parcel still need to PHYSICALLY visit another route step? An
//     account hop active at the current position with `received_at`
//     null is an admin-side receipt audit pending, not a physical step
//     the parcel still has to reach. Same for an active location hop
//     after `transfer_to_location` — the parcel is already at the
//     location; the audit-receipt slot for that location does not
//     re-introduce a physical downstream step.
//
// Callers use `hasDownstreamPendingHop` when they need physical-route
// position truth (driver pickup-for-delivery vs dropoff, active-run
// fanout to `out_for_delivery`) and `isRouteExhausted` when they need
// the audit-complete state (terminal close-out).
function hasDownstreamPendingHop(shipmentOrRouteChain) {
    const hops = getHops(shipmentOrRouteChain);
    const active = getActiveHop(shipmentOrRouteChain);
    const cursor = active ? stableIndex(active, hops.indexOf(active)) : -Infinity;
    for (let i = 0; i < hops.length; i += 1) {
        const hop = hops[i];
        if (!isPendingNonCancelled(hop)) continue;
        const idx = stableIndex(hop, i);
        if (idx > cursor) return true;
    }
    return false;
}

// Three disjoint typed-receiver getters. Each returns non-null only
// when the FIRST pending non-cancelled hop (by stable index) is of the
// matching type. The next route step is determined by whichever hop is
// next in line; the caller picks the receiver getter for the action it
// is considering and either gets a target or null.
function getExpectedAccountReceiverId(shipmentOrRouteChain) {
    const next = getFirstPendingHop(shipmentOrRouteChain);
    if (!isAccountHop(next)) return null;
    return toIdString(next.account_id);
}

function getExpectedLocationReceiver(shipmentOrRouteChain) {
    const next = getFirstPendingHop(shipmentOrRouteChain);
    if (!isLocationHop(next)) return null;
    return {
        account_id: next.account_id,
        location_id: next.location_id,
    };
}

function getExpectedPartnerReceiverId(shipmentOrRouteChain) {
    const next = getFirstPendingHop(shipmentOrRouteChain);
    if (!isPartnerHop(next)) return null;
    return toIdString(next.partner_id);
}

// Account-route standing. Granted only by non-cancelled `account` hops
// whose account_id matches. Location hops do NOT grant account standing
// merely because they contain an `account_id` (that field is target
// ownership metadata for the location, not custody authority). Partner
// hops never grant account standing.
//
// This intentionally does NOT inspect shipment-level origin_account_id
// / current_account_id. It is the route-plan portion of standing only;
// full shipment standing is the action-service's concern.
function hasAccountRouteStanding(shipmentOrRouteChain, accountId) {
    const target = toIdString(accountId);
    if (!target) return false;
    const hops = getHops(shipmentOrRouteChain);
    for (const hop of hops) {
        if (!isAccountHop(hop)) continue;
        if (!STANDING_HOP_STATUSES.has(hop.status)) continue;
        if (toIdString(hop.account_id) === target) return true;
    }
    return false;
}

// ---------------------------------------------------------------------
// Advancement (pure transitions; returns a fresh { hops } object)
// ---------------------------------------------------------------------

function findActiveHopPosition(hops) {
    for (let i = 0; i < hops.length; i += 1) {
        if (isActiveHopStrict(hops[i])) return i;
    }
    return -1;
}

function findFirstPendingPosition(hops, predicate) {
    let pos = -1;
    let chosenIndex = Infinity;
    for (let i = 0; i < hops.length; i += 1) {
        const hop = hops[i];
        if (!isPendingNonCancelled(hop)) continue;
        if (predicate && !predicate(hop)) continue;
        const idx = stableIndex(hop, i);
        if (idx < chosenIndex) {
            chosenIndex = idx;
            pos = i;
        }
    }
    return pos;
}

// Transfer-to-account advancement. The next route step is whatever
// hop is first-pending overall (by stable index). This action fires
// only when that hop is an `account` hop matching `toAccountId`; an
// earlier pending hop of any type (location, partner, or a different
// account) blocks the action — the caller must process those earlier
// hops first. Account hops cannot leapfrog upstream location/partner
// stops in the plan.
//
// Idempotency: if an account hop matching `toAccountId` is already
// active, no-op (post-state of an earlier transfer).
//
// Same-account revisit: a same-account next-pending hop after the
// active sender works because it IS the first-pending-overall hop in
// that case; if any unrelated pending hop sits between, the action
// no-ops.
function advanceTransferToAccount(routeChain, { fromAccountId, toAccountId } = {}) {
    const targetReceiverId = toIdString(toAccountId);
    const targetSenderId = toIdString(fromAccountId);
    const hops = cloneHopList(routeChain && routeChain.hops);

    if (!targetReceiverId) return { hops };

    // Idempotency: matching account hop already active is a no-op.
    const matchingActive = hops.some((hop) =>
        isAccountHop(hop)
        && isActiveHopStrict(hop)
        && toIdString(hop.account_id) === targetReceiverId
    );
    if (matchingActive) return { hops };

    // Gate on the first-pending-overall hop. No skipping past earlier
    // pending hops of any type.
    const receiverPosition = findFirstPendingPosition(hops);
    if (receiverPosition === -1) return { hops };
    const receiver = hops[receiverPosition];
    if (!isAccountHop(receiver)) return { hops };
    if (toIdString(receiver.account_id) !== targetReceiverId) return { hops };

    // Complete the active sender hop only when it is an account hop
    // matching `fromAccountId`. The single-active invariant means there
    // is at most one active hop in the chain; if the sender doesn't
    // match the supplied `fromAccountId`, the active hop stays as-is
    // and the orchestrator's projection picks up the mismatch.
    let senderPosition = -1;
    if (targetSenderId) {
        for (let i = 0; i < hops.length; i += 1) {
            const hop = hops[i];
            if (
                isAccountHop(hop)
                && isActiveHopStrict(hop)
                && toIdString(hop.account_id) === targetSenderId
            ) {
                senderPosition = i;
                break;
            }
        }
    }
    if (senderPosition !== -1) {
        hops[senderPosition].status = HOP_STATUS.COMPLETED;
    }
    hops[receiverPosition].status = HOP_STATUS.ACTIVE;
    return { hops };
}

// Receive-from-account advancement. Account hops only.
//   Path A: stamp received_at on existing active account hop matching
//   accountId. Idempotent.
//   Path B: no other active hop anywhere; first pending account hop
//   matches accountId → activate AND stamp received_at.
function advanceReceiveFromAccount(routeChain, { accountId, receivedAt } = {}) {
    const targetAccountId = toIdString(accountId);
    const stamp = receivedAt instanceof Date
        ? receivedAt
        : new Date(receivedAt || Date.now());
    const hops = cloneHopList(routeChain && routeChain.hops);

    if (!targetAccountId) return { hops };

    // Path A.
    let activeMatched = false;
    for (const hop of hops) {
        if (!isAccountHop(hop)) continue;
        if (!isActiveHopStrict(hop)) continue;
        if (toIdString(hop.account_id) !== targetAccountId) continue;
        if (!hop.received_at) hop.received_at = stamp;
        activeMatched = true;
    }
    if (activeMatched) return { hops };

    // Path B: no active hop ANYWHERE may exist (single-active invariant).
    const anyActive = hops.some(isActiveHopStrict);
    if (anyActive) return { hops };

    const pos = findFirstPendingPosition(
        hops,
        (hop) => isAccountHop(hop) && toIdString(hop.account_id) === targetAccountId
    );
    if (pos === -1) return { hops };

    // Path B activates only when the matching account hop is also the
    // first pending hop in the entire chain (stable-index lowest). If a
    // non-account hop has a lower index, that hop is the route's next
    // step; account receive must not skip past it.
    const firstPendingOverall = getFirstPendingHop({ hops });
    if (!firstPendingOverall) return { hops };
    if (stableIndex(firstPendingOverall, -1) !== stableIndex(hops[pos], -1)) return { hops };

    hops[pos].status = HOP_STATUS.ACTIVE;
    hops[pos].received_at = stamp;
    return { hops };
}

// Report-handover advancement. Completes the active-unresolved hop
// (any type — account, location, or partner — that is active AND has
// received_at == null) and activates the next pending non-cancelled hop
// strictly after it by stable index (any type). received_at on the
// completed hop intentionally stays null so the "never accepted
// custody" audit trail survives.
//
// Returns `{ hops, advanced }`. `advanced === false` means there was
// no active-unresolved hop, or no downstream pending hop to activate.
function advanceReportHandover(routeChain) {
    const hops = cloneHopList(routeChain && routeChain.hops);

    let activePosition = -1;
    let activeIndex = -1;
    for (let i = 0; i < hops.length; i += 1) {
        const hop = hops[i];
        if (!isActiveHopStrict(hop)) continue;
        if (hop.received_at) continue;
        activePosition = i;
        activeIndex = stableIndex(hop, i);
        break;
    }
    if (activePosition === -1) {
        return { hops, advanced: false };
    }

    let nextPendingPosition = -1;
    let nextPendingIndex = Infinity;
    for (let i = 0; i < hops.length; i += 1) {
        const hop = hops[i];
        if (!isPendingNonCancelled(hop)) continue;
        const idx = stableIndex(hop, i);
        if (idx > activeIndex && idx < nextPendingIndex) {
            nextPendingIndex = idx;
            nextPendingPosition = i;
        }
    }
    if (nextPendingPosition === -1) {
        return { hops, advanced: false };
    }

    hops[activePosition].status = HOP_STATUS.COMPLETED;
    // received_at intentionally remains null — audit trail of
    // "never accepted custody" must survive past the handover.
    hops[nextPendingPosition].status = HOP_STATUS.ACTIVE;
    return { hops, advanced: true };
}

// Transfer-to-location advancement. The action fires only when the
// first-pending-overall hop is a `location` hop matching `locationId`.
// Any earlier pending hop of any type (account, partner, or a
// different location) blocks the action — location stops cannot
// leapfrog earlier route steps.
//
// Idempotent: if a location hop matching `locationId` is already
// active, no-op.
//
// Top-level `collection_location_id` is intentionally NOT consulted — the
// route's next location target lives in the typed location hop.
function advanceTransferToLocation(routeChain, { locationId } = {}) {
    const target = toIdString(locationId);
    const hops = cloneHopList(routeChain && routeChain.hops);
    if (!target) return { hops };

    // Idempotency: already-active location hop matching target is a no-op.
    const alreadyActive = hops.some((hop) =>
        isLocationHop(hop)
        && isActiveHopStrict(hop)
        && toIdString(hop.location_id) === target
    );
    if (alreadyActive) return { hops };

    const receiverPos = findFirstPendingPosition(hops);
    if (receiverPos === -1) return { hops };
    const receiver = hops[receiverPos];
    if (!isLocationHop(receiver)) return { hops };
    if (toIdString(receiver.location_id) !== target) return { hops };

    const senderPos = findActiveHopPosition(hops);
    if (senderPos !== -1) {
        hops[senderPos].status = HOP_STATUS.COMPLETED;
    }
    hops[receiverPos].status = HOP_STATUS.ACTIVE;
    return { hops };
}

// Transfer-to-partner advancement. The action fires only when the
// first-pending-overall hop is a `partner` hop matching `partnerId`.
// Any earlier pending hop of any type blocks the action — partner
// stops cannot leapfrog earlier route steps.
//
// Idempotent: if a partner hop matching `partnerId` is already active,
// no-op.
//
// Top-level shipment `partner_id` is intentionally NOT consulted —
// the route's next partner target lives in the typed partner hop.
function advanceTransferToPartner(routeChain, { partnerId } = {}) {
    const target = toIdString(partnerId);
    const hops = cloneHopList(routeChain && routeChain.hops);
    if (!target) return { hops };

    const alreadyActive = hops.some((hop) =>
        isPartnerHop(hop)
        && isActiveHopStrict(hop)
        && toIdString(hop.partner_id) === target
    );
    if (alreadyActive) return { hops };

    const receiverPos = findFirstPendingPosition(hops);
    if (receiverPos === -1) return { hops };
    const receiver = hops[receiverPos];
    if (!isPartnerHop(receiver)) return { hops };
    if (toIdString(receiver.partner_id) !== target) return { hops };

    const senderPos = findActiveHopPosition(hops);
    if (senderPos !== -1) {
        hops[senderPos].status = HOP_STATUS.COMPLETED;
    }
    hops[receiverPos].status = HOP_STATUS.ACTIVE;
    return { hops };
}

// Origin-reclaim advancement. Mirrors the existing account-only
// `applyOriginReclaimRouteChain` for typed hops: completes any
// `active + received_at` ACCOUNT hop whose account_id matches the
// supplied `previousControllerAccountId`. Location and partner hops are
// ignored — account responsibility movement is exclusively an
// account-hop concept.
function advanceOriginReclaim(routeChain, { previousControllerAccountId } = {}) {
    const target = toIdString(previousControllerAccountId);
    const hops = cloneHopList(routeChain && routeChain.hops);
    if (!target) return { hops, mutated: false };

    let mutated = false;
    for (const hop of hops) {
        if (!isAccountHop(hop)) continue;
        if (!isActiveHopStrict(hop)) continue;
        if (toIdString(hop.account_id) !== target) continue;
        if (!hop.received_at) continue;
        hop.status = HOP_STATUS.COMPLETED;
        mutated = true;
    }
    return { hops, mutated };
}

module.exports = {
    // Constants
    ROUTE_HOP_TYPES,
    HOP_STATUS,
    STANDING_HOP_STATUSES,
    // Normalization / validation
    normalizeRoutePlanHops,
    validatePersistedRoutePlanHops,
    // Compile
    compileServiceRouteTemplateHops,
    // Route state queries
    getFirstPendingHop,
    getActiveHop,
    hasActiveUnresolvedHop,
    isRouteExhausted,
    hasDownstreamPendingHop,
    getExpectedAccountReceiverId,
    getExpectedLocationReceiver,
    getExpectedPartnerReceiverId,
    hasAccountRouteStanding,
    // Advancement
    advanceTransferToAccount,
    advanceReceiveFromAccount,
    advanceReportHandover,
    advanceTransferToLocation,
    advanceTransferToPartner,
    advanceOriginReclaim,
};
