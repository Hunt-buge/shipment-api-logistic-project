// Shipment lifecycle eligibility rules.
//
// Every predicate here is pure: shipment + actor identity in, boolean
// (or typed skip reason) out, no I/O. The next-action, scanner, and
// submit surfaces compose these rules; they do not re-derive them.
// Route-position truth lives in `route_plan/shipments.route_plan.rules`;
// custody and standing helpers live in `shipments.route_chain.custody`.
// This module owns the actor/role gates and the action eligibility
// predicates that compose them.

const messageKeys = require('../../../config/messageKeys.shared.json');
const {
    isExpectedRouteReceiver,
    getExpectedRouteReceiverAccountId,
    isCurrentControllingAccount,
    hasUnconfirmedInboundReceipt,
    hasAcceptedCustodyHistory,
    findHopForAccount,
    findActiveHopForAccount,
    findReportHandoverDownstreamTarget,
    hasAnyActiveHop,
    hasActiveUnresolvedHop,
    isCollectionLocationState,
    getRouteChainHops,
} = require('../route_chain/shipments.route_chain.custody');
const {
    ROUTE_HOP_TYPE_PARTNER,
} = require('../../service_routes/service_routes.constants');
const {
    getExpectedLocationReceiver,
    getExpectedPartnerReceiverId,
    hasDownstreamPendingHop,
} = require('../route_plan/shipments.route_plan.rules');

// =====================================================================
// Role / holder gates
// =====================================================================

// True iff `userId` carries an active, non-deleted `driver` role on
// `accountId`. Used by every driver-branch resolver as the single
// driver-membership gate.
function hasActiveDriverRoleInAccount(userRoles, userId, accountId) {
    if (!Array.isArray(userRoles) || !userId || !accountId) {
        return false;
    }

    const userIdStr = String(userId);
    const accountIdStr = String(accountId);

    return userRoles.some((ur) => {
        if (!ur || ur.role !== 'driver') {
            return false;
        }
        if (ur.is_active !== true) {
            return false;
        }
        if (ur.is_deleted === true) {
            return false;
        }
        const ownerId = ur.user_id?._id ? String(ur.user_id._id) : (ur.user_id ? String(ur.user_id) : null);
        if (ownerId && ownerId !== userIdStr) {
            return false;
        }
        const originAccountId = ur.account_id?._id
            ? String(ur.account_id._id)
            : (ur.account_id ? String(ur.account_id) : null);
        return originAccountId === accountIdStr;
    });
}

// True iff the authenticated user is the current driver-holder of the
// shipment AND has an active driver role on the given account.
//
// Read-side gate for actions whose `current_holder` must already be
// the actor (driver-facing transfer_to_account, transfer_to_partner,
// transfer_to_location, scanner mirrors of the same). Does NOT apply
// to `dispatch_to_driver` self-pickup: that action fires from an
// account- or location-held shipment where the driver is not yet the
// holder — its eligibility lives in `isDispatchToDriverEligibleDriver`.
function isDriverSelfHolder(shipment, user, userRoles, accountId) {
    if (!user || !user.user_id) return false;
    if (!hasActiveDriverRoleInAccount(userRoles, user.user_id, String(accountId))) {
        return false;
    }
    const holderUserId = shipment?.current_holder?.user_id
        ? String(shipment.current_holder.user_id)
        : null;
    if (!holderUserId) return false;
    return holderUserId === String(user.user_id);
}

// =====================================================================
// Pickup / intake
// =====================================================================

// First-mile operational status. A shipment enters the pickup queue as
// `awaiting_pickup`; `created` is the shipment birth / timeline event,
// never an operational pickup status. This predicate is the single
// owner of that status policy — pickup eligibility, the detail
// next-action resolver, the scanner, and the direct pickup submit path
// all derive from it so those surfaces cannot diverge.
function isAwaitingPickupStatus(shipment) {
    return Boolean(shipment) && shipment.current_status === 'awaiting_pickup';
}

// Resolves which account is authorized to pick up an `awaiting_pickup`
// shipment. Throws `shipment_holder_account_mismatch` when neither
// shape below applies.
//
// Default rule: active account == current_holder account.
//
// `request_pickup` exception: a `network` shipment in `awaiting_pickup`
// whose current holder is the origin account may be picked up by the
// expected route receiver — the receiving account collecting from the
// origin's premises. Standing alone never grants pickup; only the
// expected receiver hop participates in this exception.
function resolvePickupFromSenderControllingAccount(shipment, account) {
    const activeAccountId = account?._id ? String(account._id) : null;
    const holderAccountId = shipment.current_holder?.account_id
        ? String(shipment.current_holder.account_id)
        : null;

    if (activeAccountId && holderAccountId && holderAccountId === activeAccountId) {
        return holderAccountId;
    }

    const isRequestPickupException =
        shipment.fulfillment_type === 'network'
        && shipment.handover_method === 'request_pickup'
        && isAwaitingPickupStatus(shipment)
        && shipment.current_holder?.holder_type === 'account'
        && holderAccountId
        && shipment.origin_account_id
        && holderAccountId === String(shipment.origin_account_id)
        && activeAccountId
        && isExpectedRouteReceiver(shipment, activeAccountId);

    if (isRequestPickupException) {
        return activeAccountId;
    }

    throw new Error('shipment_holder_account_mismatch');
}

function resolvePickupFromSenderActionEligibility(shipment, context) {
    if (!shipment) {
        return false;
    }

    const account = context?.account;
    const user = context?.user;
    const userRoles = context?.userRoles;

    if (!account || !account._id) {
        return false;
    }

    if (!user || !user.user_id) {
        return false;
    }

    if (!isAwaitingPickupStatus(shipment)) {
        return false;
    }

    let controllingAccountId;
    try {
        controllingAccountId = resolvePickupFromSenderControllingAccount(shipment, account);
    } catch (error) {
        return false;
    }

    return hasActiveDriverRoleInAccount(userRoles, user.user_id, controllingAccountId);
}

// Receive-from-account allow-sets.
//
// Path A — accepted-custody confirmation: the active account is the
// current controller and an active hop carries `received_at: null`
// (post-reported-handover state). Allowed statuses: `in_transit`,
// `delivered`, `ready_for_collection` (the last two cover prior-custodian
// closure shapes that still need the receiver's audit stamp).
//
// Path B — pending-receiver no-reliance: the active account is the
// first non-cancelled pending hop AND no other hop is active. Allowed
// status: `in_transit` only. A downstream account cannot receive a
// shipment that has not been picked up yet, so `created` is excluded;
// `delivered` and `ready_for_collection` imply a prior reported handover
// already landed, so only Path A can fire for those.
const RECEIVE_PATH_A_STATUSES = new Set(['in_transit', 'delivered', 'ready_for_collection']);
const RECEIVE_PATH_B_STATUSES = new Set(['in_transit']);

function isReceiveFromAccountEligible(shipment, accountId) {
    if (!shipment || !accountId) return false;
    const status = String(shipment.current_status);

    // Path A
    if (
        RECEIVE_PATH_A_STATUSES.has(status)
        && isCurrentControllingAccount(shipment, accountId)
        && hasUnconfirmedInboundReceipt(shipment, accountId)
    ) {
        return true;
    }

    // Path B
    if (
        RECEIVE_PATH_B_STATUSES.has(status)
        && isFirstPendingRouteHop(shipment, accountId)
        && !hasAnyActiveHop(shipment)
    ) {
        return true;
    }

    return false;
}

// True iff the active account is the first non-cancelled pending hop
// — the only pending hop allowed to accept directly under receive
// Path B.
function isFirstPendingRouteHop(shipment, accountId) {
    const expected = getExpectedRouteReceiverAccountId(shipment);
    if (expected === null) return false;
    return expected === String(accountId);
}

// =====================================================================
// Outcome reporting (admin/operations only)
// =====================================================================

// Status allow-set for report_delivered. `ready_for_collection` is
// included so that the prior accepted custodian on a collection_location
// route can still close after the final-hop auto-transition advances
// status.
const REPORT_DELIVERED_ELIGIBLE_STATUSES = new Set(['in_transit', 'ready_for_collection']);

// Path A — prior accepted custodian closes after a stuck receiver.
// Final-only: a pending downstream hop forces `report_handover`
// instead. Status must already be `in_transit` or `ready_for_collection`;
// after a successful submit, status flips to `delivered` and a second
// call is naturally ineligible.
function isReportDeliveredEligible(shipment, accountId) {
    if (!shipment || !accountId) return false;
    if (!REPORT_DELIVERED_ELIGIBLE_STATUSES.has(String(shipment.current_status))) return false;
    if (isCurrentControllingAccount(shipment, accountId)) return false;
    if (!hasAcceptedCustodyHistory(shipment, accountId)) return false;
    if (getExpectedRouteReceiverAccountId(shipment) !== null) return false;
    return true;
}

// True when the partner hop matching `partnerId` is the route's
// terminal target: the highest stable hop.index among non-cancelled
// hops is a `partner` hop for this partner. Behaviorally identical to
// `isFinalPartnerReceiverByRouteChain` in
// `events/shipments.events.projection.js`; both layers apply the SAME
// terminal rule. The owning home for route-chain terminal helpers is
// route-chain custody; this local predicate stays in lifecycle policy
// to avoid importing projection into eligibility, and is kept in step
// with the projection copy by tests in both layers. Account-only
// helpers (`getExpectedRouteReceiverAccountId`) must NOT be used here:
// they return null when a later pending hop is location/partner, which
// would let a non-terminal partner close out.
function isFinalPartnerReceiverByRouteChain(shipment, partnerId) {
    const target = partnerId ? String(partnerId) : null;
    if (!target) return false;
    const hops = getRouteChainHops(shipment);
    let terminal = null;
    let terminalIndex = -Infinity;
    for (const hop of hops) {
        if (!hop || hop.status === 'cancelled') continue;
        const idx = Number.isFinite(Number(hop.index)) ? Number(hop.index) : -Infinity;
        if (idx > terminalIndex) {
            terminal = hop;
            terminalIndex = idx;
        }
    }
    return Boolean(
        terminal
        && terminal.type === ROUTE_HOP_TYPE_PARTNER
        && terminal.partner_id
        && String(terminal.partner_id) === target,
    );
}

// Path B — regular/off-platform partner outcome. Current controller
// reports the partner's terminal outcome AFTER `transfer_to_partner`
// has handed physical custody. Disjoint from Path A on
// `isCurrentControllingAccount` and from Path C on the partner-holder
// clause; the typed-partner-hop check keeps this disjoint from the
// account-route flow.
function isRegularPartnerOutcomeReportEligible(shipment, accountId) {
    if (!shipment || !accountId) return false;
    if (!isCurrentControllingAccount(shipment, accountId)) return false;
    const holder = shipment.current_holder;
    if (!holder || holder.holder_type !== 'partner') return false;
    if (!holder.partner_id) return false;
    if (!isPartnerHolderBackedByActiveRouteHop(shipment, holder.partner_id)) return false;

    if (shipment.delivery_type === 'collection_location') {
        // Off-platform partner collection MUST flow through
        // transfer_to_partner -> ready_for_collection -> Report
        // Collection. There is no direct `in_transit` close-out and no
        // targetless-collection path: the shipment must have
        // auto-transitioned, the held partner must be exactly the
        // recipient `collection_partner_id`, AND that partner must be
        // the route's terminal target. Eligibility enforces terminality
        // again so malformed ready_for_collection states cannot bypass
        // the route-chain invariant — never via an account-only route
        // helper, which a later pending location/partner hop defeats.
        if (shipment.current_status !== 'ready_for_collection') return false;
        if (!shipment.collection_partner_id) return false;
        if (String(holder.partner_id) !== String(shipment.collection_partner_id)) return false;
        return isFinalPartnerReceiverByRouteChain(shipment, shipment.collection_partner_id);
    }

    // to_address (and any non-collection delivery_type): the regular /
    // off-platform partner outcome remains a direct `in_transit`
    // close-out under the existing standing / controlling / role gates.
    return shipment.current_status === 'in_transit';
}

// Path C — current-controller close-out for to-address shipments in
// `in_transit` or `out_for_delivery`. Lets admin/ops record delivery
// truth without faking a driver `out_for_delivery` step.
//
// Disjoint from Path A on `isCurrentControllingAccount` (Path A:
// false; this path: true) and from Path B on
// `current_holder.holder_type` (Path B: partner; this path: NOT
// partner). The cascade ranks `receive_from_account` (rank 2) and
// `transfer_to_partner` ahead of this path; the explicit clauses
// below repeat those guards so direct endpoint hits still emit a
// stable failure mode.
//
// `holder_type === 'location'` is excluded: a location holder is
// mid-transit waiting for a driver to pick the parcel back up, not a
// delivered recipient state.
function isCurrentControllerReportDeliveredEligible(shipment, accountId) {
    if (!shipment || !accountId) return false;
    if (shipment.delivery_type !== 'to_address') return false;
    const status = String(shipment.current_status);
    if (status !== 'in_transit' && status !== 'out_for_delivery') return false;
    if (!isCurrentControllingAccount(shipment, accountId)) return false;
    const holderType = shipment.current_holder && shipment.current_holder.holder_type;
    if (holderType === 'partner') return false;
    if (holderType === 'recipient') return false;
    if (holderType === 'location') return false;
    if (getExpectedRouteReceiverAccountId(shipment) !== null) return false;
    if (isTransferToPartnerEligible(shipment, accountId)) return false;
    // Defensive accepted-custody guard, symmetric with
    // `isDispatchToDriverEligibleAdmin`: when the active account is
    // represented by an active route_chain hop that has not yet
    // recorded `received_at`, the correct preceding step is
    // `receive_from_account`. The cascade ranks `receive_from_account`
    // above `report_delivered`; this orchestrator-level clause keeps
    // the failure mode explicit for direct endpoint hits.
    const ownActiveHop = findActiveHopForAccount(shipment, String(accountId));
    if (ownActiveHop && !ownActiveHop.received_at) return false;
    return true;
}

// `report_handover` — prior accepted custodian advances the route
// past a stuck receiver to the next pending hop. The pending hop is
// the one strictly AFTER the active-unresolved hop, NOT the first
// pending hop overall, so eligibility and orchestration agree on the
// same target via the shared `findReportHandoverDownstreamTarget`
// helper. The underlying `transferred` event records `to_holder =
// { holder_type: 'account', account_id: <next pending after active>
// }` and status stays `in_transit`.
function isReportHandoverEligible(shipment, accountId) {
    if (!shipment || !accountId) return false;
    if (shipment.current_status !== 'in_transit') return false;
    if (isCurrentControllingAccount(shipment, accountId)) return false;
    if (!hasAcceptedCustodyHistory(shipment, accountId)) return false;
    if (findReportHandoverDownstreamTarget(shipment) === null) return false;
    return true;
}

// =====================================================================
// Route handoff (current controller → next route hop)
// =====================================================================

// Account-to-account handoff. The active account is the current
// controller in `in_transit`, the route has a pending account hop
// downstream to receive the handoff, AND the parcel is in actual
// outbound physical custody — `current_holder.holder_type === 'driver'`.
//
// The driver-held requirement is the invariant that keeps an
// account/location-held parcel from teleporting straight to the next
// account hop. An account- or location-held shipment (the pickup-origin
// state, including the post-receipt-before-dispatch shape) is not in a
// handoff state: the next operational step there is
// `dispatch_to_driver` to put the parcel in a driver's hands. Only once
// a driver of the controlling account physically holds it can it be
// handed onward to the next account. This mirrors
// `isTransferToPartnerEligible`, which already requires a driver
// holder for the partner handoff.
//
// Accounts that are themselves a route_chain hop must be mid-transit
// on the CURRENT matching hop (duplicate-account revisits may carry
// earlier completed hops for the same account, so first-match lookup
// is not enough here).
//
// The active own-hop's `received_at` rule is actor-aware:
//   - admin / operations: must be set before the route handoff is
//     reported (the admin-side `receive_from_account` audit stamp must
//     land first); when missing, the cascade surfaces
//     `receive_from_account` ahead of this action.
//   - driver: not required. A driver who has already taken physical
//     custody via `dispatch_to_driver`'s no-reliance path can hand
//     onward without waiting for an admin receipt stamp. Each caller
//     (next-action resolver, scanner resolver, submit handler) still
//     enforces driver-self holder identity and active driver role
//     after this predicate, so a non-holder or no-role driver cannot
//     transfer here.
//
// Origin accounts that are not themselves a route_chain hop bypass the
// receipt check entirely.
function isTransferToAccountEligible(shipment, accountId, { role } = {}) {
    if (!shipment || !accountId) return false;
    if (shipment.current_status !== 'in_transit') return false;
    if (!isCurrentControllingAccount(shipment, accountId)) return false;
    if (!shipment.current_holder || shipment.current_holder.holder_type !== 'driver') {
        return false;
    }

    const expectedReceiver = getExpectedRouteReceiverAccountId(shipment);
    if (!expectedReceiver) return false;

    const actorAccountId = String(accountId);
    const hasAnyActorHop = Boolean(findHopForAccount(shipment, actorAccountId));
    if (hasAnyActorHop) {
        const activeOwnHop = findActiveHopForAccount(shipment, actorAccountId);
        if (!activeOwnHop) return false;
        if (role !== 'driver' && !activeOwnHop.received_at) return false;
    }

    return true;
}

// Off-platform partner handoff. The route's next pending hop is a
// typed `partner` hop, the active account is the current controller,
// status is `in_transit`, and `current_holder` is a driver (the post-
// pickup state). Partner hops grant no Shanoo standing; authority
// flows from `current_account_id`. `getExpectedPartnerReceiverId`
// returns non-null only when the FIRST pending non-cancelled hop is
// `partner`, which prevents leapfrogging an earlier account/location
// hop.
function isTransferToPartnerEligible(shipment, accountId) {
    if (!shipment || !accountId) return false;
    if (shipment.current_status !== 'in_transit') return false;
    if (!getExpectedPartnerReceiverId(shipment)) return false;
    if (!isCurrentControllingAccount(shipment, accountId)) return false;
    if (!shipment.current_holder || shipment.current_holder.holder_type !== 'driver') {
        return false;
    }
    return true;
}

// `transfer_to_location` — records custody moving into a typed
// `location` hop on the route plan. This is an in-network warehouse
// stop, not a delivery terminal: projection keeps
// `current_status='in_transit'` and only moves `current_holder` to
// the location.
//
// Eligibility:
//   - `current_status === 'in_transit'`, active account is current
//     controller;
//   - the first pending non-cancelled hop overall is a typed
//     `location` hop (`getExpectedLocationReceiver` is non-null);
//   - `current_holder` is NOT `partner` (out-of-network) and NOT
//     already `location` (loop guard after a successful transfer);
//   - `transfer_to_partner` is not eligible (partner handoff wins);
//   - not in the collection_location collection state.
//
// Clients do not select a location at action time; the orchestrator
// derives `to_holder.location_id` from the route_chain's next
// location hop and validates ownership server-side at submit.
function isTransferToLocationEligible(shipment, accountId) {
    if (!shipment || !accountId) return false;
    if (shipment.current_status !== 'in_transit') return false;
    if (!isCurrentControllingAccount(shipment, accountId)) return false;
    if (shipment.current_holder && shipment.current_holder.holder_type === 'partner') {
        return false;
    }
    if (shipment.current_holder && shipment.current_holder.holder_type === 'location') {
        return false;
    }
    if (!getExpectedLocationReceiver(shipment)) return false;
    if (isTransferToPartnerEligible(shipment, accountId)) return false;
    if (isCollectionLocationState(shipment, accountId)) return false;
    return true;
}

// =====================================================================
// Dispatch to driver
// =====================================================================

// Service-level fact: does the current physical holder allow a driver
// to pick the parcel up via `dispatch_to_driver`?
//
//   - account, location → pickup origin (returns true)
//   - driver            → already with a driver; redispatch is
//                         `take_custody`, outbound handoff is
//                         `transfer_to_account` / `_to_partner` /
//                         `_to_location`
//   - partner           → post-`transfer_to_partner`; outcome
//                         reporting owns this state
//   - recipient         → terminal delivered state
//   - sender            → pre-pickup; sender-side `pickup` owns this
//   - missing           → no pickup origin
//
// Route position is intentionally NOT consulted here. A downstream
// pending hop changes the driver's pickup label and the post-dispatch
// fanout, not whether dispatch can fire.
function isDispatchPickupHolderState(shipment) {
    const holder = shipment && shipment.current_holder;
    if (!holder) return false;
    const holderType = holder.holder_type;
    if (holderType === 'account') return true;
    if (holderType === 'location') return true;
    return false;
}

// Common dispatch_to_driver preconditions: `in_transit`, current
// controller, pickup-origin holder shape, and not in the
// collection_location final-hop received shape (where
// `confirm_collection` is the next step, not dispatch). Admin/driver
// branches layer their own role gates on top of this.
function isDispatchToDriverEligibleCommon(shipment, accountId) {
    if (!shipment || !accountId) return false;
    if (shipment.current_status !== 'in_transit') return false;
    if (!isCurrentControllingAccount(shipment, accountId)) return false;
    if (!isDispatchPickupHolderState(shipment)) return false;
    if (isCollectionLocationState(shipment, accountId)) return false;
    return true;
}

// Admin/operations dispatch additionally requires that, if the active
// account is represented by an active route_chain hop, that hop's
// `received_at` is set. Without it, the cascade surfaces
// `receive_from_account` ahead of dispatch.
function isDispatchToDriverEligibleAdmin(shipment, accountId) {
    if (!isDispatchToDriverEligibleCommon(shipment, accountId)) return false;
    const ownActiveHop = findActiveHopForAccount(shipment, String(accountId));
    if (ownActiveHop && !ownActiveHop.received_at) return false;
    return true;
}

// Driver self-pickup is the no-reliance path. The driver's authority
// is their active driver role on the current controlling account; the
// active hop's `received_at` is intentionally NOT a precondition. The
// admin audit can be stamped asynchronously via `receive_from_account`.
function isDispatchToDriverEligibleDriver(shipment, accountId, userRoles, userId) {
    if (!isDispatchToDriverEligibleCommon(shipment, accountId)) return false;
    if (!hasActiveDriverRoleInAccount(userRoles, userId, String(accountId))) return false;
    return true;
}

// Canonical "this driver pickup is the final-mile delivery step"
// predicate, composed from durable shipment plan fields plus
// `hasDownstreamPendingHop` from the route-plan rule layer:
//
//   - `delivery_type === 'to_address'`
//   - no `collection_location_id`
//   - no non-cancelled `partner` hop (partner handoff is its own step)
//   - no pending non-cancelled hop strictly downstream of the current
//     route position.
//
// Single source of truth for the three surfaces that need to agree —
// `resolveDriverPickupLabelKey`, `isStartDeliveryRunShipmentEligible`,
// and `classifyDriverWorkspaceTask`. Admin receipt on the current
// active hop is NOT part of this predicate (driver no-reliance).
function isDriverPickupForDeliveryShape(shipment) {
    if (!shipment) return false;
    if (shipment.delivery_type !== 'to_address') return false;
    if (shipment.collection_location_id) return false;
    if (hasNonCancelledPartnerHop(shipment)) return false;
    return !hasDownstreamPendingHop(shipment);
}

// Driver-facing pickup label key. Final-mile shapes get
// `driverPickupForDelivery`; every other shape (downstream pending
// hop, partner hop, collection_location_id, collection delivery type)
// gets `driverPickupForDropoff`. Returns the message key; the caller
// resolves it through `mapReadableMessage(key, locale)`.
function resolveDriverPickupLabelKey(shipment) {
    if (isDriverPickupForDeliveryShape(shipment)) {
        return messageKeys.shipmentAction.driverPickupForDelivery;
    }
    return messageKeys.shipmentAction.driverPickupForDropoff;
}

// =====================================================================
// Terminal close-out actions
// =====================================================================

// `confirm_delivery` — own-network to-address terminal step. Status-
// disjoint with `confirm_collection` (OFD vs ready_for_collection) and
// delivery_type-disjoint, so the cascade never has to choose between
// them. Pending downstream account hops are explicitly excluded so a
// misaligned route_chain never surfaces the terminal action
// prematurely.
function isConfirmDeliveryEligible(shipment, accountId) {
    if (!shipment || !accountId) return false;
    if (shipment.current_status !== 'out_for_delivery') return false;
    if (shipment.delivery_type !== 'to_address') return false;
    if (!isCurrentControllingAccount(shipment, accountId)) return false;
    if (getExpectedRouteReceiverAccountId(shipment) !== null) return false;
    return true;
}

// `confirm_collection` — collection_location terminal step. Symmetric
// with `confirm_delivery` but covers the recipient-collection branch.
// Location ownership (`collection_location_id` + `current_holder`) is
// enforced at the orchestrator, not here, because it needs a
// server-side lookup against the locations repository.
function isConfirmCollectionEligible(shipment, accountId) {
    if (!shipment || !accountId) return false;
    if (shipment.current_status !== 'ready_for_collection') return false;
    if (shipment.delivery_type !== 'collection_location') return false;
    // confirm_collection is the close-out for real location/account
    // collection only. An off-platform partner collection target
    // (`collection_partner_id`) is closed by the controlling account's
    // Report Collection flow (report_delivered Path B), never by
    // confirm_collection — the off-platform partner is a custody point,
    // not an authenticated actor.
    if (shipment.collection_partner_id) return false;
    if (!isCurrentControllingAccount(shipment, accountId)) return false;
    if (getExpectedRouteReceiverAccountId(shipment) !== null) return false;
    return true;
}

// =====================================================================
// Scanner-only driver actions
// =====================================================================

// `take_custody` — scanner-only, same-account, driver-to-driver custody
// substitution. Driver B in the current controlling account scans a
// shipment held by driver A and takes physical custody. `current_status`
// is preserved by `applyTransferred` (`in_transit` stays `in_transit`;
// `out_for_delivery` stays `out_for_delivery` via
// `PRESERVE_ON_TRANSFERRED`); only `current_holder` changes.
//
// This predicate is intentionally minimal: it admits the shapes where
// driver-to-driver substitution is structurally meaningful and rejects
// everything else. It does NOT check whether custody substitution would
// unlock a real follow-up action; that check lives in the scanner via
// the post-custody eligibility check (the direct resolver re-runs
// against an in-memory post-custody shipment copy), and only the four
// approved post-custody direct scanner actions surface `take_custody`.
//
// `take_custody` does NOT require an active delivery run. The
// confirm-delivery run gate lives on `performConfirmDeliveryAction`'s
// driver branch; the new holder still needs an active, non-expired run
// to confirm delivery once they take custody.
function isTakeCustodyEligible(shipment, accountId, userId, userRoles) {
    if (!shipment || !accountId || !userId) return false;
    if (
        shipment.current_status !== 'in_transit'
        && shipment.current_status !== 'out_for_delivery'
    ) {
        return false;
    }
    if (!isCurrentControllingAccount(shipment, accountId)) return false;

    const holder = shipment.current_holder;
    if (!holder || holder.holder_type !== 'driver') return false;
    if (!holder.user_id) return false;
    if (String(holder.user_id) === String(userId)) return false;

    if (!hasActiveDriverRoleInAccount(userRoles, userId, String(accountId))) {
        return false;
    }

    return true;
}

// `origin_last_mile_handoff` — origin-account driver reclaims custody
// of a to-address shipment whose current controller is a DIFFERENT
// account. Same-account reclaim is owned by `take_custody`.
//
// Authority: `accountId` MUST equal `shipment.origin_account_id` AND
// must equal the active membership account.
//
// Route-chain safety:
//   - no pending downstream hop;
//   - no `active+received_at=null` hop anywhere in the chain (the
//     stuck-receipt-cleanup design is intentionally out of scope —
//     malformed chains fail closed);
//   - empty, completed/cancelled-only, or prior-controller
//     `active+received_at`+no-downstream are admitted.
//
// The orchestrator runs the route-chain snap via
// `afterProjectionWrite` → `updateShipmentCurrentAccountId` inside
// the same Mongo session as the event append.
function isOriginLastMileHandoffEligible(shipment, accountId, userId) {
    if (!shipment || !accountId || !userId) return false;
    if (shipment.delivery_type !== 'to_address') return false;
    const status = String(shipment.current_status);
    if (status !== 'in_transit' && status !== 'out_for_delivery') return false;

    const originAccountId = shipment.origin_account_id ? String(shipment.origin_account_id) : null;
    if (!originAccountId) return false;
    if (String(accountId) !== originAccountId) return false;

    // Cross-account reclaim only. When origin IS the current controller,
    // the right surface is `take_custody` (or the existing
    // confirm/dispatch/transfer cascade).
    const currentControllerId = shipment.current_account_id ? String(shipment.current_account_id) : null;
    if (currentControllerId && currentControllerId === originAccountId) return false;

    // No-op guard: the authenticated origin driver is already holding
    // the parcel.
    const holder = shipment.current_holder;
    if (holder && holder.holder_type === 'driver' && holder.user_id) {
        if (String(holder.user_id) === String(userId)) return false;
    }
    // Defensive: terminal `recipient` holder is impossible at the
    // allowed statuses (recipient appears with `delivered`), but the
    // explicit clause survives fixture drift.
    if (holder && holder.holder_type === 'recipient') return false;

    if (getExpectedRouteReceiverAccountId(shipment) !== null) return false;
    if (hasActiveUnresolvedHop(shipment)) return false;
    return true;
}

// =====================================================================
// Delivery-run / workspace support predicates
// =====================================================================

const START_DELIVERY_RUN_SKIP_REASONS = Object.freeze({
    NOT_HELD_BY_ACTOR: 'not_held_by_actor',
    NOT_TO_ADDRESS: 'not_to_address',
    PENDING_ACCOUNT_HANDOFF: 'pending_account_handoff',
    PENDING_PARTNER_HANDOFF: 'pending_partner_handoff',
    PENDING_LOCATION_DROPOFF: 'pending_location_dropoff',
    COLLECTION_LOCATION_STATE: 'collection_location_state',
});

// True iff the route_chain carries a non-cancelled `partner` hop
// (pending or active). Single source for "this shipment is partner-
// routed" decisions in `isStartDeliveryRunShipmentEligible`,
// `classifyDriverWorkspaceTask`, and `buildDropOffTargetDisplay`.
function hasNonCancelledPartnerHop(shipment) {
    const hops = (shipment && shipment.route_chain && Array.isArray(shipment.route_chain.hops))
        ? shipment.route_chain.hops
        : [];
    for (const hop of hops) {
        if (!hop || hop.type !== ROUTE_HOP_TYPE_PARTNER) continue;
        if (hop.status === 'cancelled') continue;
        return true;
    }
    return false;
}

// True iff the supplied `partner_id` matches an `active` (post-handoff)
// `partner` hop. Used by the partner-outcome report path to confirm
// `current_holder.partner_id` is backed by the route plan rather than
// an orphaned custody snapshot.
function isPartnerHolderBackedByActiveRouteHop(shipment, partnerId) {
    if (!shipment || !partnerId) return false;
    const hops = (shipment.route_chain && Array.isArray(shipment.route_chain.hops))
        ? shipment.route_chain.hops
        : [];
    for (const hop of hops) {
        if (!hop || hop.type !== ROUTE_HOP_TYPE_PARTNER) continue;
        if (hop.status !== 'active') continue;
        if (String(hop.partner_id) !== String(partnerId)) continue;
        return true;
    }
    return false;
}

// Returns `null` when the shipment is eligible to advance to
// `out_for_delivery`, otherwise a typed skip reason from
// `START_DELIVERY_RUN_SKIP_REASONS`. The Start Delivery Run fanout
// uses the skip reason to surface a per-shipment explanation when the
// run cannot advance the shape.
function isStartDeliveryRunShipmentEligible(shipment, accountId, driverUserId) {
    if (!shipment) {
        return START_DELIVERY_RUN_SKIP_REASONS.NOT_HELD_BY_ACTOR;
    }
    const accountIdStr = String(accountId);
    const driverIdStr = String(driverUserId);

    const holderType = shipment.current_holder?.holder_type;
    const holderUserId = shipment.current_holder?.user_id
        ? String(shipment.current_holder.user_id)
        : null;
    if (
        shipment.current_status !== 'in_transit'
        || holderType !== 'driver'
        || holderUserId !== driverIdStr
        || String(shipment.current_account_id || '') !== accountIdStr
    ) {
        return START_DELIVERY_RUN_SKIP_REASONS.NOT_HELD_BY_ACTOR;
    }

    if (shipment.delivery_type !== 'to_address') {
        return START_DELIVERY_RUN_SKIP_REASONS.NOT_TO_ADDRESS;
    }

    // Collection-location collection state shadows any in_transit
    // dispatch surface even when delivery_type !== 'collection_location'
    // would normally rule it out.
    if (isCollectionLocationState(shipment, accountId)) {
        return START_DELIVERY_RUN_SKIP_REASONS.COLLECTION_LOCATION_STATE;
    }

    // Pending downstream account hop belongs to `transfer_to_account` /
    // `report_handover` / `receive_from_account`; the run must not
    // override that with a fake out_for_delivery.
    if (getExpectedRouteReceiverAccountId(shipment) !== null) {
        return START_DELIVERY_RUN_SKIP_REASONS.PENDING_ACCOUNT_HANDOFF;
    }

    // Off-platform partner handoff is owned by `transfer_to_partner`.
    if (hasNonCancelledPartnerHop(shipment)) {
        return START_DELIVERY_RUN_SKIP_REASONS.PENDING_PARTNER_HANDOFF;
    }

    // Planned dropoff/handoff is owned by `transfer_to_location`:
    //   - first pending non-cancelled hop is a typed `location` hop, or
    //   - `collection_location_id` is set (planned own-location
    //     collection point).
    if (
        getExpectedLocationReceiver(shipment) !== null
        || shipment.collection_location_id
    ) {
        return START_DELIVERY_RUN_SKIP_REASONS.PENDING_LOCATION_DROPOFF;
    }

    // Defense-in-depth: any pending non-cancelled hop strictly
    // downstream of the current route position must skip rather than
    // fan out. Admin receipt pending on the current active hop
    // (received_at: null) is NOT a downstream physical step — driver
    // no-reliance lets the driver carry the parcel forward.
    if (hasDownstreamPendingHop(shipment) === true) {
        return START_DELIVERY_RUN_SKIP_REASONS.PENDING_LOCATION_DROPOFF;
    }

    return null;
}

// Driver-held pre-run confirm_delivery visibility shape — one Start
// Delivery Run away from emitting an enabled confirm-delivery
// descriptor. The predicate is `isStartDeliveryRunShipmentEligible`
// verbatim so the disabled-descriptor shapes are exactly the shapes
// Start Run could actually advance. Submit authority is unchanged:
// `performConfirmDeliveryAction` still rejects non-OFD submits with
// `shipment_confirm_delivery_not_eligible`.
function isDriverHeldPreRunConfirmDeliveryShape(shipment, accountId, userId) {
    if (!shipment || !accountId || !userId) return false;
    return isStartDeliveryRunShipmentEligible(shipment, accountId, userId) === null;
}

module.exports = {
    // Role / holder gates
    hasActiveDriverRoleInAccount,
    isDriverSelfHolder,

    // Pickup / intake
    isAwaitingPickupStatus,
    resolvePickupFromSenderControllingAccount,
    resolvePickupFromSenderActionEligibility,
    isReceiveFromAccountEligible,

    // Outcome reporting
    isReportDeliveredEligible,
    isRegularPartnerOutcomeReportEligible,
    isCurrentControllerReportDeliveredEligible,
    isReportHandoverEligible,

    // Route handoff
    isTransferToAccountEligible,
    isTransferToPartnerEligible,
    isTransferToLocationEligible,

    // Dispatch to driver
    isDispatchPickupHolderState,
    isDispatchToDriverEligibleCommon,
    isDispatchToDriverEligibleAdmin,
    isDispatchToDriverEligibleDriver,
    isDriverPickupForDeliveryShape,
    resolveDriverPickupLabelKey,

    // Terminal close-out
    isConfirmDeliveryEligible,
    isConfirmCollectionEligible,

    // Scanner-only driver actions
    isTakeCustodyEligible,
    isOriginLastMileHandoffEligible,

    // Delivery-run / workspace support
    START_DELIVERY_RUN_SKIP_REASONS,
    hasNonCancelledPartnerHop,
    isPartnerHolderBackedByActiveRouteHop,
    isStartDeliveryRunShipmentEligible,
    isDriverHeldPreRunConfirmDeliveryShape,
};
