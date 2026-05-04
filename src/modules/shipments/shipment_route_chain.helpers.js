// Pure predicates for shipment standing and current-control derivation.
//
// These helpers are the single source of truth for "does this account have
// standing on this shipment?" and "does this account have current-control
// over the next operational action?". They MUST stay pure: no DB access, no
// async, no side effects.
//
// Architecture rules (see docs/architecture/shipment-routing-plan.md):
//
// Standing
//   - origin_account_id always grants standing.
//   - current_account_id grants standing.
//   - Non-cancelled account-backed route_chain hops (pending/active/completed)
//     grant route standing.
//   - cancelled hops never grant standing.
//   - partner_id never grants standing (local/off-platform partners).
//   - A missing/unresolvable accountId never has standing.
//
// Current-control
//   - Current-control is a separate concept from standing. Standing alone is
//     not enough to perform every next action.
//   - The canonical current-control account is current_account_id.
//   - An active hop carries current-control only when aligned with
//     current_account_id (the documented invariant).
//   - Completed hops keep route standing but never keep current-control.
//   - Cancelled hops keep neither.
//   - partner_id never carries current-control.
//
// Expected route receiver
//   - The first pending hop (lowest stable index) is the expected receiver of
//     route-targeted handoffs (e.g., transferred-to-account events).
//   - Pending hops other than the expected receiver do not carry receive
//     authority.

const { SHIPMENT_ROUTE_CHAIN_HOP_STATUSES } = require('./shipment_lifecycle.constants');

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
            `shipment_route_chain.helpers: HOP_STATUSES.${status} is not in canonical SHIPMENT_ROUTE_CHAIN_HOP_STATUSES`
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

function findHopForAccount(shipment, accountIdString) {
    const hops = getRouteChainHops(shipment);
    for (const hop of hops) {
        if (!hop) continue;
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
        if (!hop) continue;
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

// First pending hop (by stable index order) is the expected receiver of
// route-targeted handoffs. Returns null when no pending hop exists.
function getExpectedRouteReceiverAccountId(shipment) {
    const hops = getRouteChainHops(shipment);
    let expected = null;
    let expectedIndex = Infinity;
    for (const hop of hops) {
        if (!hop || hop.status !== HOP_STATUSES.PENDING) continue;
        const idx = Number(hop.index);
        const safeIdx = Number.isFinite(idx) ? idx : Infinity;
        if (safeIdx < expectedIndex) {
            expected = toIdString(hop.account_id);
            expectedIndex = safeIdx;
        }
    }
    return expected;
}

function isExpectedRouteReceiver(shipment, accountId) {
    const target = toIdString(accountId);
    if (!target) return false;
    const expected = getExpectedRouteReceiverAccountId(shipment);
    return expected !== null && expected === target;
}

module.exports = {
    HOP_STATUSES,
    STANDING_HOP_STATUSES,
    hasRouteChainStanding,
    hasShipmentStanding,
    hasShipmentCurrentControl,
    getExpectedRouteReceiverAccountId,
    isExpectedRouteReceiver,
    // exported for tests / service-side defensive use
    findHopForAccount,
    getRouteChainHops,
};
