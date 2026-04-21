const mongoose = require('mongoose');

const shipmentLabelLocksSchema = new mongoose.Schema(
    {
        shipment_id: {
            type: mongoose.Schema.Types.ObjectId,
            ref: 'shipments',
            required: true,
            unique: true,
        },
        lock_owner: {
            type: String,
            required: true,
            trim: true,
        },
        expires_at: {
            type: Date,
            required: true,
        },
    },
    {
        timestamps: {
            createdAt: 'created_at',
            updatedAt: 'updated_at',
        },
    }
);

shipmentLabelLocksSchema.index({ expires_at: 1 }, { expireAfterSeconds: 0 });

const ShipmentLabelLocksModel = mongoose.model('shipment_label_locks', shipmentLabelLocksSchema);

module.exports = ShipmentLabelLocksModel;
