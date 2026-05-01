const mongoose = require('mongoose');

const DELIVERY_TYPES = ['pickup_location', 'to_address'];
const HANDOVER_METHODS = ['request_pickup', 'drop_off'];
const CURRENT_STATUSES = ['created', 'in_transit', 'ready_for_pickup', 'out_for_delivery', 'delivery_failed', 'delivered', 'returning', 'returned', 'cancelled'];
const FULFILLMENT_TYPES = ['network', 'private'];
const HOLDER_TYPES = ['account', 'location', 'driver', 'recipient'];
const ASSIGNMENT_TYPES = ['pickup', 'linehaul', 'delivery', 'return'];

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
            account_id: {
                type: mongoose.Schema.Types.ObjectId,
                ref: 'accounts',
            },
            location_id: {
                type: mongoose.Schema.Types.ObjectId,
                ref: 'locations',
            },
        },
        recipient: {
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
        },
        sender_contact_id: {
            type: mongoose.Schema.Types.ObjectId,
            ref: 'contacts',
            default: null,
        },
        recipient_contact_id: {
            type: mongoose.Schema.Types.ObjectId,
            ref: 'contacts',
            default: null,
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
        handover_method: {
            type: String,
            enum: HANDOVER_METHODS,
            required: true,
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
        owner_account_id: {
            type: mongoose.Schema.Types.ObjectId,
            ref: 'accounts',
            default: null,
        },
        operator_account_id: {
            type: mongoose.Schema.Types.ObjectId,
            ref: 'accounts',
            default: null,
        },
        fulfillment_account_id: {
            type: mongoose.Schema.Types.ObjectId,
            ref: 'accounts',
            required: true,
            immutable: true,
        },
        reference_number: {
            type: String,
            trim: true,
        },
        current_status: {
            type: String,
            enum: CURRENT_STATUSES,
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
        last_transfer_at: {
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
shipmentsSchema.index({ fulfillment_account_id: 1, created_at: -1 });
shipmentsSchema.index({ current_status: 1, created_at: -1 });
shipmentsSchema.index({ owner_account_id: 1, created_at: -1 });
shipmentsSchema.index({ from_city_id: 1, to_city_id: 1 });
shipmentsSchema.index({ 'current_holder.account_id': 1 });
shipmentsSchema.index({ 'current_holder.location_id': 1 });
shipmentsSchema.index({ sender_contact_id: 1 });
shipmentsSchema.index({ recipient_contact_id: 1 });

const ShipmentsModel = mongoose.model('shipments', shipmentsSchema);

module.exports = ShipmentsModel;
