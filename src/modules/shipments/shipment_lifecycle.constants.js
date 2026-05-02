// Canonical shipment lifecycle vocabulary for v3 Phase 1.
//
// This module is the single source of truth for shipment status, holder type,
// shipment-event type, and confirmation-state values. Touch this file when the
// canonical vocabulary changes, not the per-module duplicates that previously
// existed in model/validation/controller code.
//
// Phase 1 rules baked into these constants:
// - `awaiting_pickup` is a physical custody status (not request_pickup-bound).
// - The event-type list is generic and intentionally excludes endpoint-specific
//   names like `receive_at_location` or `dispatch_to_driver`; `transferred` is
//   the only generic custody-movement event.
// - `confirmation_state` (not `confirmation_method`) is the canonical event
//   confirmation vocabulary.
// - Holder types include explicit `sender` and `recipient` lifecycle roles;
//   generic `contact` is intentionally NOT a v3 holder type. Sender/recipient
//   holders reference a contact through `contact_id` on the holder snapshot.

const SHIPMENT_STATUSES = Object.freeze([
    'created',
    'awaiting_pickup',
    'in_transit',
    'ready_for_pickup',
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

module.exports = {
    SHIPMENT_STATUSES,
    SHIPMENT_EVENT_TYPES,
    CONFIRMATION_STATES,
    HOLDER_TYPES,
};
