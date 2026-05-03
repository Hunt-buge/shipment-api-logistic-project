const mongoose = require('mongoose');
const {
    SHIPMENT_STATUSES,
    HOLDER_TYPES,
} = require('./shipment_lifecycle.constants');

const DELIVERY_TYPES = ['pickup_location', 'to_address'];
const HANDOVER_METHODS = ['request_pickup', 'drop_off'];
const FULFILLMENT_TYPES = ['network', 'private'];
const ASSIGNMENT_TYPES = ['pickup', 'linehaul', 'delivery', 'return'];

// Sender / recipient person snapshot.
//
// V3 Phase 1 rule: sender and recipient are ALWAYS people. They are human
// identity snapshots tied to a phone number, even for business deliveries.
// Company information is metadata only — it does NOT create account
// authority, location custody, partner participation, or lifecycle
// permission. Lifecycle permissions come from account responsibility fields
// (origin_account_id, current_account_id, planned_account_id) and event /
// reporting rules. See `docs/architecture/shipment-lifecycle-v3.md` §3
// "Sender And Recipient".
//
// Allowed fields: name, phone, optional contact_id, optional company_name,
// optional external_id. Forbidden: account_id, location_id, partner_id, or
// any branch / location / account role fields.
const personSnapshotSchema = new mongoose.Schema(
    {
        name: {
            type: String,
            required: true,
            trim: true,
        },
        phone: {
            type: String,
            required: true,
            trim: true,
        },
        contact_id: {
            type: mongoose.Schema.Types.ObjectId,
            ref: 'contacts',
            default: null,
        },
        company_name: {
            type: String,
            trim: true,
            default: null,
        },
        external_id: {
            type: String,
            trim: true,
            default: null,
        },
    },
    {
        _id: false,
    }
);

// Shipment projection holder snapshot. Holder vocabulary is the v3 set
// (account/driver/location/partner/sender/recipient).
//
// Operational/logistics holders (account/driver/location/partner) carry
// their respective ids. Person-backed custody holders (sender/recipient)
// reference the shipment's person snapshot via `contact_id` when a contact
// record exists; they MUST NOT carry account_id, location_id, or partner_id.
// Sender/recipient custody never grants account authority.
const currentHolderSchema = new mongoose.Schema(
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
        acquired_at: {
            type: Date,
            required: true,
        },
    },
    {
        _id: false,
    }
);

// Reject sender/recipient holders that carry operational-layer references.
// Lifecycle permissions come from account responsibility fields, never from
// sender/recipient custody. (validateSync() picks this up; mongoose runs
// schema.validate before persisting.)
function rejectAuthorityFieldsOnPersonHolder(value) {
    if (!value || (value.holder_type !== 'sender' && value.holder_type !== 'recipient')) {
        return true;
    }

    return value.account_id == null
        && value.location_id == null
        && value.partner_id == null;
}

currentHolderSchema.path('holder_type').validate(function () {
    return rejectAuthorityFieldsOnPersonHolder(this);
}, 'Sender/recipient holders must not carry account_id, location_id, or partner_id');

const activeAssignmentSchema = new mongoose.Schema(
    {
        driver_user_id: {
            type: mongoose.Schema.Types.ObjectId,
            ref: 'users',
            required: true,
        },
        account_id: {
            type: mongoose.Schema.Types.ObjectId,
            ref: 'accounts',
            required: true,
        },
        assignment_type: {
            type: String,
            enum: ASSIGNMENT_TYPES,
            required: true,
        },
        assigned_by: {
            type: mongoose.Schema.Types.ObjectId,
            ref: 'users',
            required: true,
        },
        assigned_at: {
            type: Date,
            required: true,
        },
    },
    {
        _id: false,
    }
);

const shipmentsSchema = new mongoose.Schema(
    {
        tracking_id: {
            type: String,
            required: true,
            trim: true,
            immutable: true,
        },
        sender: {
            type: personSnapshotSchema,
            required: true,
        },
        recipient: {
            type: personSnapshotSchema,
            required: true,
        },
        from_city_id: {
            type: mongoose.Schema.Types.ObjectId,
            ref: 'destinations',
            required: true,
            immutable: true,
        },
        to_city_id: {
            type: mongoose.Schema.Types.ObjectId,
            ref: 'destinations',
            required: true,
            immutable: true,
        },
        delivery_type: {
            type: String,
            enum: DELIVERY_TYPES,
            required: true,
        },
        // Customer-facing intake behavior. Required at the validation
        // layer for customer-created shipments only. Logistics-created
        // shipments persist null because the logistics account is
        // already creating/owning/operating the shipment and does not
        // hand it into the network. Allow null at the schema level.
        handover_method: {
            type: String,
            enum: [...HANDOVER_METHODS, null],
            default: null,
        },
        pickup_location_id: {
            type: mongoose.Schema.Types.ObjectId,
            ref: 'locations',
            default: null,
        },
        area: {
            type: String,
            trim: true,
        },
        address: {
            type: String,
            trim: true,
        },
        package_type_id: {
            type: mongoose.Schema.Types.ObjectId,
            ref: 'package_types',
            required: true,
        },
        package_count: {
            type: Number,
            required: true,
            min: 1,
            immutable: true,
        },
        is_cod: {
            type: Boolean,
            required: true,
        },
        cod_amount: {
            type: Number,
            default: null,
        },
        unit_price: {
            type: Number,
        },
        total_amount: {
            type: Number,
        },
        fulfillment_type: {
            type: String,
            enum: FULFILLMENT_TYPES,
            required: true,
        },
        // V3 Phase 1 account responsibility fields. Locked names from the
        // builder prompt:
        //   origin_account_id  — account that created the shipment and
        //                        retains authority
        //   current_account_id — account currently responsible for operating
        //                        the shipment
        //   planned_account_id — account expected/planned to fulfill the
        //                        shipment
        // No old account fields (owner_account_id, operator_account_id,
        // fulfillment_account_id) are allowed in v3.
        origin_account_id: {
            type: mongoose.Schema.Types.ObjectId,
            ref: 'accounts',
            required: true,
            immutable: true,
        },
        current_account_id: {
            type: mongoose.Schema.Types.ObjectId,
            ref: 'accounts',
            default: null,
        },
        planned_account_id: {
            type: mongoose.Schema.Types.ObjectId,
            ref: 'accounts',
            default: null,
        },
        reference_number: {
            type: String,
            trim: true,
        },
        current_status: {
            type: String,
            enum: SHIPMENT_STATUSES,
            default: 'created',
            required: true,
        },
        current_holder: {
            type: currentHolderSchema,
            default: null,
        },
        active_assignment: {
            type: activeAssignmentSchema,
            default: null,
        },
        status_reason_code: {
            type: String,
            trim: true,
            default: null,
        },
        // Renamed from last_transfer_at as part of the v3 schema surface.
        // Set by the service when a new shipment_event is appended; not a
        // projection engine output.
        last_event_at: {
            type: Date,
            default: null,
        },
        created_by: {
            type: mongoose.Schema.Types.ObjectId,
            ref: 'users',
            required: true,
            immutable: true,
        },
    },
    {
        timestamps: {
            createdAt: 'created_at',
            updatedAt: 'updated_at',
        },
    }
);

shipmentsSchema.index({ tracking_id: 1 }, { unique: true });
shipmentsSchema.index({ origin_account_id: 1, created_at: -1 });
shipmentsSchema.index({ current_account_id: 1, created_at: -1 });
shipmentsSchema.index({ planned_account_id: 1, created_at: -1 });
shipmentsSchema.index({ current_status: 1, created_at: -1 });
shipmentsSchema.index({ from_city_id: 1, to_city_id: 1 });
shipmentsSchema.index({ 'current_holder.account_id': 1 });
shipmentsSchema.index({ 'current_holder.location_id': 1 });
shipmentsSchema.index({ 'current_holder.partner_id': 1 });
shipmentsSchema.index({ 'current_holder.contact_id': 1 });
shipmentsSchema.index({ 'sender.contact_id': 1 });
shipmentsSchema.index({ 'recipient.contact_id': 1 });

const ShipmentsModel = mongoose.model('shipments', shipmentsSchema);

module.exports = ShipmentsModel;
