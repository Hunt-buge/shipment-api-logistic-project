const mongoose = require('mongoose');

const shipmentPackagesSchema = new mongoose.Schema(
    {
        shipment_id: {
            type: mongoose.Schema.Types.ObjectId,
            ref: 'shipments',
            required: true,
        },
        package_tracking_id: {
            type: String,
            required: true,
            trim: true,
        },
        package_index: {
            type: Number,
            required: true,
            min: 1,
        },
    },
    {
        timestamps: {
            createdAt: 'created_at',
            updatedAt: false,
        },
    }
);

shipmentPackagesSchema.index({ package_tracking_id: 1 }, { unique: true });
shipmentPackagesSchema.index({ shipment_id: 1, package_index: 1 }, { unique: true });

const ShipmentPackagesModel = mongoose.model('shipment_packages', shipmentPackagesSchema);

module.exports = ShipmentPackagesModel;
