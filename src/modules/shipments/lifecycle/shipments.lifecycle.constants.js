// Canonical shipment lifecycle vocabulary for v3.
//
// This module is the single source of truth for shipment status, holder type,
// shipment-event type, confirmation-state values, and route-chain hop
// vocabulary. Touch this file when the canonical vocabulary changes, not the
// per-module duplicates that previously existed in model/validation/controller
// code.
//
// Rules baked into these constants:
// - `awaiting_pickup` is a physical custody status (not request_pickup-bound).
// - The event-type list is generic and intentionally excludes endpoint-specific
//   names like `receive_at_location` or `dispatch_to_driver`; `transferred` is
//   the only generic custody-movement event.
// - `confirmation_state` (not `confirmation_method`) is the canonical event
//   confirmation vocabulary.
// - Holder types include explicit `sender` and `recipient` lifecycle roles;
//   generic `contact` is intentionally NOT a v3 holder type. Sender/recipient
//   holders reference a contact through `contact_id` on the holder snapshot.
// - `route_chain` carries the bounded ordered chain of real Shanoo logistics
//   accounts participating in account-backed routing. The hop count is bounded
//   by `SHIPMENT_ROUTE_CHAIN_MAX_HOPS`, which is backend product policy: it is
//   not stored on the shipment and never appears in shipment responses.

const SHIPMENT_STATUSES = Object.freeze([
    'created',
    'awaiting_pickup',
    'in_transit',
    'ready_for_collection',
    'out_for_delivery',
    'delivery_failed',
    'delivered',
    'returning',
    'returned',
    'cancelled',
]);

const SHIPMENT_EVENT_TYPES = Object.freeze([
    'created',
    'picked_up',
    'transferred',
    'out_for_delivery',
    'delivery_attempted',
    'delivered',
    'delivery_failed',
    'return_started',
    'returned',
    'corrected',
    'disputed',
]);

const CONFIRMATION_STATES = Object.freeze([
    'reported',
    'confirmed',
    'rejected',
    'disputed',
    'corrected',
]);

const HOLDER_TYPES = Object.freeze([
    'account',
    'driver',
    'location',
    'partner',
    'sender',
    'recipient',
]);

// Route-chain hop status vocabulary. Hops carry route standing for real
// Shanoo logistics accounts:
//   - pending:   next expected Shanoo logistics account
//   - active:    logistics account currently active in the route, normally
//                aligned with current_account_id
//   - completed: prior logistics account that handed off onward but keeps
//                route standing (no current-control actions)
//   - cancelled: route hop cancelled before participation (no standing)
const SHIPMENT_ROUTE_CHAIN_HOP_STATUSES = Object.freeze([
    'pending',
    'active',
    'completed',
    'cancelled',
]);

// Backend product policy: maximum number of account-backed hops in a single
// route_chain. NOT stored on the shipment, NOT returned as `route_chain.max_hops`
// in any response. Enforced at validation/service layer.
const SHIPMENT_ROUTE_CHAIN_MAX_HOPS = 4;

module.exports = {
    SHIPMENT_STATUSES,
    SHIPMENT_EVENT_TYPES,
    CONFIRMATION_STATES,
    HOLDER_TYPES,
    SHIPMENT_ROUTE_CHAIN_HOP_STATUSES,
    SHIPMENT_ROUTE_CHAIN_MAX_HOPS,
};
