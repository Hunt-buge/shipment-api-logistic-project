const mongoose = require('mongoose');
const {
    SHIPMENT_EVENT_TYPES,
    CONFIRMATION_STATES,
    HOLDER_TYPES,
} = require('../lifecycle/shipments.lifecycle.constants');

// Holder snapshot used inside an event row's from_holder/to_holder.
//
// `holder_type` MUST come from the v3 holder vocabulary
// (`account`, `driver`, `location`, `partner`, `sender`, `recipient`).
// Generic `contact` is intentionally NOT a v3 holder type — sender/recipient
// holders reference a contact record through `contact_id` instead.
//
// Sender/recipient are PERSON-backed physical custody holders. They must
// not carry account_id, location_id, or partner_id (operational/logistics
// references). Lifecycle authority belongs to account responsibility fields
// on the shipment, never to sender/recipient custody.
const holderSnapshotSchema = new mongoose.Schema(
    {
        holder_type: {
            type: String,
            enum: HOLDER_TYPES,
            required: true,
        },
        account_id: {
            type: mongoose.Schema.Types.ObjectId,
            ref: 'accounts',
            default: null,
        },
        location_id: {
            type: mongoose.Schema.Types.ObjectId,
            ref: 'locations',
            default: null,
        },
        partner_id: {
            type: mongoose.Schema.Types.ObjectId,
            ref: 'partners',
            default: null,
        },
        contact_id: {
            type: mongoose.Schema.Types.ObjectId,
            ref: 'contacts',
            default: null,
        },
        user_id: {
            type: mongoose.Schema.Types.ObjectId,
            ref: 'users',
            default: null,
        },
    },
    {
        _id: false,
    }
);

holderSnapshotSchema.path('holder_type').validate(function () {
    if (this.holder_type !== 'sender' && this.holder_type !== 'recipient') {
        return true;
    }

    return this.account_id == null
        && this.location_id == null
        && this.partner_id == null;
}, 'Sender/recipient event holders must not carry account_id, location_id, or partner_id');

// V3 shipment-event contract. Status is a projection over ordered events; it
// is intentionally NOT stored on individual rows. Pre-v3 fields `action`,
// `status_before`, `status_after`, `occurred_at`, `confirmation_method`,
// `proof_ref`, `reason_code`, `override_reason`, `confirmed_by_user_id`, and
// `confirmed_at` are removed. Ordering authority is `sequence_no`; document
// timestamps are mongoose `created_at` / `updated_at`.
const shipmentEventsSchema = new mongoose.Schema(
    {
        shipment_id: {
            type: mongoose.Schema.Types.ObjectId,
            ref: 'shipments',
            required: true,
        },
        sequence_no: {
            type: Number,
            required: true,
            min: 1,
        },
        event_type: {
            type: String,
            enum: SHIPMENT_EVENT_TYPES,
            required: true,
        },
        from_holder: {
            type: holderSnapshotSchema,
            default: null,
        },
        to_holder: {
            type: holderSnapshotSchema,
            default: null,
        },
        confirmation_state: {
            type: String,
            enum: CONFIRMATION_STATES,
            required: true,
        },
        // Set only on `event_type = corrected` rows; references the prior event
        // being superseded. Projection skips the corrected event in favor of
        // the corrector.
        corrects_event_id: {
            type: mongoose.Schema.Types.ObjectId,
            ref: 'shipment_events',
            default: null,
        },
        initiated_by_user_id: {
            type: mongoose.Schema.Types.ObjectId,
            ref: 'users',
            required: true,
        },
        // Account on whose behalf the event was reported. Optional in Phase 1
        // (resolution semantics are settled in later phases).
        reported_by_account_id: {
            type: mongoose.Schema.Types.ObjectId,
            ref: 'accounts',
            default: null,
        },
    },
    {
        timestamps: {
            createdAt: 'created_at',
            updatedAt: 'updated_at',
        },
    }
);

shipmentEventsSchema.index({ shipment_id: 1, sequence_no: 1 }, { unique: true });
shipmentEventsSchema.index({ shipment_id: 1, created_at: 1 });

const ShipmentEventsModel = mongoose.model('shipment_events', shipmentEventsSchema);

module.exports = ShipmentEventsModel;
