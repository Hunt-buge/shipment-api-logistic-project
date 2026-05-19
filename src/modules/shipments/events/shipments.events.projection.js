'use strict';

// V3 Phase 2B — happy-path shipment projection.
//
// Pure, deterministic function from (shipment baseline + ordered
// events) → projection delta:
//
//   { current_status, current_holder, current_account_id, last_event_at }
//
// No I/O. No Express. No database writes. The caller is responsible
// for fetching the events (ordered by sequence_no) and for persisting
// the returned projection inside the same transaction as the event
// append.
//
// Scope (Phase 2B happy path):
//   created, picked_up, transferred, out_for_delivery, delivered.
// Out of scope (Phase 2B intentionally does not project these):
//   delivery_attempted, delivery_failed, return_started, returned,
//   corrected, disputed. They are skipped — projection stays where
//   the last supported event left it.
//
// Account responsibility:
//   current_account_id changes ONLY when an event's `to_holder` is an
//   `account` holder. partner / location / driver / sender / recipient
//   holders move physical custody only — they never carry account
//   authority. This mirrors the docs/architecture
//   shipment-lifecycle-v3-projection-matrix.md rule
//   "Holder movement to driver, location, partner, sender, or
//   recipient does not by itself change account responsibility."
//
// route_chain is intentionally NOT in the projection — typed route hops
// are explicit routing decisions, not derived from custody movement.
// Generic event projection must not infer or rewrite route planning. Same
// for origin_account_id, sender/recipient snapshots, pricing, fulfillment,
// and package fields. The repository persistence layer enforces that
// allowlist.

const {
    isFinalAccountReceiverByRouteChain,
    getRouteChainHops,
} = require('../route_chain/shipments.route_chain.custody');
const { ROUTE_HOP_TYPE_PARTNER } = require('../../service_routes/service_routes.constants');

const PHASE_2B_PROJECTION_FIELDS = Object.freeze([
    'current_status',
    'current_holder',
    'current_account_id',
    'last_event_at',
]);

const PRESERVE_ON_TRANSFERRED = new Set([
    // transferred is the generic custody-movement event. When it lands
    // inside the last-mile or terminal phase we don't downgrade the
    // status. Outside those phases it advances/keeps `in_transit`.
    'out_for_delivery',
    'delivered',
]);

// Phase 2B projection contract: only `reported` and `confirmed` events
// advance operational projection. `rejected`, `corrected`, `disputed`
// are recorded in the event log but must NOT move status/holder/last-
// event-at. The command path already rejects deferred values when
// recording, but the projection engine defends the event-log contract
// independently — a stored event with a deferred state (e.g. from a
// future correction/dispute layer or a direct DB write) is silently
// skipped here.
const ADVANCING_CONFIRMATION_STATES = new Set(['reported', 'confirmed']);

function projectShipment({ shipment, events }) {
    if (!shipment) {
        throw new Error('projection_shipment_required');
    }
    if (!Array.isArray(events)) {
        throw new Error('projection_events_must_be_array');
    }

    // Defensive: re-sort by sequence_no rather than trust insertion
    // order. The matrix doc is explicit that sequence_no — not array
    // position — is the authoritative per-shipment order.
    const ordered = [...events].sort(compareBySequenceNo);

    let projection = {
        current_status: shipment.current_status ?? 'created',
        current_holder: shipment.current_holder ?? null,
        current_account_id: shipment.current_account_id ?? null,
        last_event_at: shipment.last_event_at ?? null,
    };

    for (const event of ordered) {
        const handler = HANDLERS[event?.event_type];
        if (!handler) {
            // Unsupported event type for Phase 2B (e.g. correction,
            // dispute, return). Skip silently — projection is unchanged.
            continue;
        }
        if (!ADVANCING_CONFIRMATION_STATES.has(event?.confirmation_state)) {
            // A happy-path event with a deferred / non-accepted
            // confirmation state (rejected / corrected / disputed) does
            // NOT advance projection in Phase 2B. The event row is
            // still part of the event log; it just doesn't move the
            // operational read model. Skip silently — deterministic
            // recompute over the full history must produce the same
            // result whether the deferred event is present or not.
            continue;
        }
        projection = handler(projection, event, shipment);
    }

    return projection;
}

function compareBySequenceNo(a, b) {
    const aSeq = Number(a?.sequence_no || 0);
    const bSeq = Number(b?.sequence_no || 0);
    return aSeq - bSeq;
}

function isAccountHolder(holder) {
    return Boolean(holder && holder.holder_type === 'account');
}

function isLocationHolder(holder) {
    return Boolean(holder && holder.holder_type === 'location');
}

function isPartnerHolder(holder) {
    return Boolean(holder && holder.holder_type === 'partner');
}

// True when the partner hop matching `partnerId` is the route's
// terminal target: the highest stable hop.index among non-cancelled
// hops is a `partner` hop for this partner. Mirrors the canonical
// route-chain finality convention (route_chain custody
// `isFinalAccountReceiverByRouteChain`): "final" is keyed on stable
// hop.index across ALL hop types, cancelled hops skipped, so an
// intermediate/non-final partner hop does not qualify. This is the
// same terminal-target rule the create contract validates, so a
// shipment accepted with `collection_partner_id` is recognized here.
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

function nextLastEventAt(event, prev) {
    return event?.created_at ?? prev;
}

function applyAccountResponsibility(next, prev, event) {
    if (isAccountHolder(event?.to_holder)) {
        next.current_account_id = event.to_holder.account_id ?? prev.current_account_id;
    }
    return next;
}

// The shipment-events `to_holder` schema does NOT carry `acquired_at` —
// holder rows on event records track who, not when (the event has its
// own `created_at`). The projection's `current_holder` on the shipment,
// however, REQUIRES `acquired_at` (currentHolderSchema in
// shipments.model.js). Bridge the two by stamping the event's
// `created_at` onto the projected holder so Mongoose's runValidators
// pass on `updateShipmentProjection`.
//
// The projection is a deterministic rebuild from shipment + ordered
// events. The acquired_at fallback chain reflects that:
//
//   1. Holder already carries acquired_at  → preserve it (idempotent).
//   2. Event has created_at                → use event.created_at.
//   3. Fallback holder carries acquired_at → preserve it across the
//                                            transition (rare; only
//                                            relevant when malformed
//                                            stored events lack
//                                            created_at).
//   4. None of the above                   → leave acquired_at unset
//                                            and let the caller fail
//                                            explicitly on its required
//                                            schema field. NEVER call
//                                            new Date(): a wall-clock
//                                            fallback would make
//                                            repeated rebuilds over the
//                                            same input non-deterministic.
function projectedHolderFromEvent(event, fallbackHolder) {
    if (!event || !event.to_holder) {
        return fallbackHolder;
    }
    const holder = event.to_holder.toObject
        ? event.to_holder.toObject()
        : { ...event.to_holder };
    if (holder.acquired_at) {
        return holder;
    }
    if (event.created_at) {
        holder.acquired_at = event.created_at;
        return holder;
    }
    if (fallbackHolder && fallbackHolder.acquired_at) {
        holder.acquired_at = fallbackHolder.acquired_at;
        return holder;
    }
    return holder;
}

function applyCreated(prev, event) {
    // The shipment-create flow already initializes the projection
    // (current_status, current_holder, current_account_id, AND
    // last_event_at) at write time and Phase 2B does NOT re-wire
    // create. When projection is recomputed over the full event
    // history (e.g. by the debug endpoint or post-event recompute),
    // re-derive holder from the created event but do NOT invent a
    // status — the create flow's chosen status (typically 'created'
    // or 'awaiting_pickup') wins.
    //
    // last_event_at is intentionally PRESERVED from the baseline
    // (rather than taken from event.created_at) so a deterministic
    // rebuild over a created-only event history matches the
    // create-time stored projection — which today persists
    // last_event_at = null. Post-create lifecycle events
    // (picked_up / transferred / out_for_delivery / delivered) still
    // set last_event_at from their own created_at.
    //
    // current_account_id is intentionally NOT taken from the created
    // event; the shipment baseline carries the operator-routing-aware
    // value (e.g. customer network request_pickup may have set
    // current_account_id to the operator account id, which is not the
    // to_holder.account_id of the created event).
    return {
        ...prev,
        current_holder: projectedHolderFromEvent(event, prev.current_holder),
    };
}

function applyPickedUp(prev, event) {
    const next = {
        ...prev,
        current_status: 'in_transit',
        current_holder: projectedHolderFromEvent(event, prev.current_holder),
        last_event_at: nextLastEventAt(event, prev.last_event_at),
    };
    return applyAccountResponsibility(next, prev, event);
}

function applyTransferred(prev, event, shipment) {
    let nextStatus = PRESERVE_ON_TRANSFERRED.has(prev.current_status)
        ? prev.current_status
        : 'in_transit';

    // V1 collection_location auto-transition. ANY transferred event whose
    // `to_holder` is the final non-cancelled account hop of a
    // collection_location shipment moves status from `in_transit` to
    // `ready_for_collection`. Both reported (transfer_to_account /
    // report_handover) and confirmed (receive_from_account) shapes fire
    // the rule:
    //
    //   - A reports a transfer toward the final collection-location account
    //     → status becomes `ready_for_collection` immediately. Recipient
    //     collection is the user-facing completion path; the system
    //     must not show `in_transit` while the parcel is at (or being
    //     handed over to) the final collection location.
    //   - B then confirms receipt via `receive_from_account` →
    //     status remains `ready_for_collection` (the rule fires again with
    //     the same final-hop predicate, so there's no downgrade).
    //
    // The transition is gated on PRESERVE_ON_TRANSFERRED so it does
    // NOT downgrade out_for_delivery / delivered states (those preserve
    // through transferred events by the existing rule).
    if (
        !PRESERVE_ON_TRANSFERRED.has(prev.current_status)
        && shipment
        && shipment.delivery_type === 'collection_location'
        && event
        && isAccountHolder(event.to_holder)
        && event.to_holder.account_id
        && isFinalAccountReceiverByRouteChain(shipment, event.to_holder.account_id)
    ) {
        nextStatus = 'ready_for_collection';
    }

    // Recipient-collection close-out for the location-holder shape.
    // When a `transferred` event lands custody at the location-holder
    // whose id matches the shipment's recipient `collection_location_id`,
    // the parcel is physically at the recipient's collection point and
    // the next step is `confirm_collection`. This branch is bound to
    // the recipient-collection field `collection_location_id`, NOT to the
    // route-plan's internal location hops — an internal warehouse
    // hop on the route is just another in-transit stop and does not
    // trigger ready_for_collection.
    //
    // Gated on PRESERVE_ON_TRANSFERRED for the same reason as the
    // account-holder branch above: do not downgrade out_for_delivery /
    // delivered. We compare ids by string and never feed a location id
    // into `isFinalAccountReceiverByRouteChain` (that helper expects an
    // account id).
    if (
        !PRESERVE_ON_TRANSFERRED.has(prev.current_status)
        && shipment
        && shipment.delivery_type === 'collection_location'
        && event
        && isLocationHolder(event.to_holder)
        && event.to_holder.location_id
        && shipment.collection_location_id
        && String(event.to_holder.location_id) === String(shipment.collection_location_id)
    ) {
        nextStatus = 'ready_for_collection';
    }

    // Recipient-collection close-out for the off-platform partner
    // collection target. When a `transferred` event lands custody at
    // the partner that is the shipment's recipient `collection_partner_id`
    // AND that partner is the route's terminal target, the parcel is at
    // the off-platform collection point and the next step is the
    // controlling account's Report Collection close-out. The
    // off-platform partner is a custody point, not an account: account
    // responsibility stays with the controlling account
    // (`applyAccountResponsibility` is a no-op for a partner to_holder).
    // Bound to the recipient field `collection_partner_id`, not to any
    // matching partner hop, and gated on the terminal-target predicate
    // so an intermediate partner hop stays in-transit. Gated on
    // PRESERVE_ON_TRANSFERRED for the same no-downgrade reason as the
    // account-holder and location-holder branches above.
    if (
        !PRESERVE_ON_TRANSFERRED.has(prev.current_status)
        && shipment
        && shipment.delivery_type === 'collection_location'
        && shipment.collection_partner_id
        && event
        && isPartnerHolder(event.to_holder)
        && event.to_holder.partner_id
        && String(event.to_holder.partner_id) === String(shipment.collection_partner_id)
        && isFinalPartnerReceiverByRouteChain(shipment, shipment.collection_partner_id)
    ) {
        nextStatus = 'ready_for_collection';
    }

    const next = {
        ...prev,
        current_status: nextStatus,
        current_holder: projectedHolderFromEvent(event, prev.current_holder),
        last_event_at: nextLastEventAt(event, prev.last_event_at),
    };
    return applyAccountResponsibility(next, prev, event);
}

function applyOutForDelivery(prev, event) {
    const next = {
        ...prev,
        current_status: 'out_for_delivery',
        current_holder: projectedHolderFromEvent(event, prev.current_holder),
        last_event_at: nextLastEventAt(event, prev.last_event_at),
    };
    return applyAccountResponsibility(next, prev, event);
}

function applyDelivered(prev, event) {
    // current_account_id intentionally does NOT change on delivered.
    // Recipient holders never carry account authority; matrix is
    // explicit: "No automatic change."
    return {
        ...prev,
        current_status: 'delivered',
        current_holder: projectedHolderFromEvent(event, prev.current_holder),
        last_event_at: nextLastEventAt(event, prev.last_event_at),
    };
}

const HANDLERS = Object.freeze({
    created: applyCreated,
    picked_up: applyPickedUp,
    transferred: applyTransferred,
    out_for_delivery: applyOutForDelivery,
    delivered: applyDelivered,
});

module.exports = {
    projectShipment,
    PHASE_2B_PROJECTION_FIELDS,
};
