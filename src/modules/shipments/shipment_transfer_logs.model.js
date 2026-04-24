const mongoose = require('mongoose');

const CURRENT_STATUSES = ['created', 'in_transit', 'ready_for_pickup', 'out_for_delivery', 'delivery_failed', 'delivered', 'returning', 'returned', 'cancelled'];
const HOLDER_TYPES = ['account', 'location', 'driver', 'recipient'];
const CONFIRMATION_METHODS = ['scan', 'otp', 'signature', 'manual_override'];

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

const shipmentTransferLogsSchema = new mongoose.Schema(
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
        action: {
            type: String,
            required: true,
            trim: true,
        },
        from_holder: {
            type: holderSnapshotSchema,
            default: null,
        },
        to_holder: {
            type: holderSnapshotSchema,
            default: null,
        },
        status_before: {
            type: String,
            enum: CURRENT_STATUSES,
            default: null,
        },
        status_after: {
            type: String,
            enum: CURRENT_STATUSES,
            required: true,
        },
        initiated_by_user_id: {
            type: mongoose.Schema.Types.ObjectId,
            ref: 'users',
            required: true,
        },
        confirmed_by_user_id: {
            type: mongoose.Schema.Types.ObjectId,
            ref: 'users',
            default: null,
        },
        confirmation_method: {
            type: String,
            enum: CONFIRMATION_METHODS,
            default: null,
        },
        reason_code: {
            type: String,
            trim: true,
            default: null,
        },
        proof_ref: {
            type: String,
            trim: true,
            default: null,
        },
        override_reason: {
            type: String,
            trim: true,
            default: null,
        },
        occurred_at: {
            type: Date,
            required: true,
        },
        confirmed_at: {
            type: Date,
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

shipmentTransferLogsSchema.index({ shipment_id: 1, sequence_no: 1 }, { unique: true });
shipmentTransferLogsSchema.index({ shipment_id: 1, occurred_at: 1 });

const ShipmentTransferLogsModel = mongoose.model('shipment_transfer_logs', shipmentTransferLogsSchema);

module.exports = ShipmentTransferLogsModel;