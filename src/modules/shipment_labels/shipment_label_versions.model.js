const mongoose = require('mongoose');

const shipmentLabelVersionsSchema = new mongoose.Schema(
    {
        shipment_id: {
            type: mongoose.Schema.Types.ObjectId,
            ref: 'shipments',
            required: true,
            unique: true,
        },
        next_version: {
            type: Number,
            required: true,
            default: 0,
            min: 0,
        },
    },
    {
        timestamps: {
            createdAt: 'created_at',
            updatedAt: 'updated_at',
        },
    }
);

const ShipmentLabelVersionsModel = mongoose.model('shipment_label_versions', shipmentLabelVersionsSchema);

module.exports = ShipmentLabelVersionsModel;
