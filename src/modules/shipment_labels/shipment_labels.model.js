const mongoose = require('mongoose');

const shipmentLabelsSchema = new mongoose.Schema(
    {
        shipment_id: {
            type: mongoose.Schema.Types.ObjectId,
            ref: 'shipments',
            required: true,
        },
        shipment_package_id: {
            type: mongoose.Schema.Types.ObjectId,
            ref: 'shipment_packages',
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
        label_type: {
            type: String,
            default: 'shipment_package_label',
            required: true,
        },
        format: {
            type: String,
            default: 'pdf',
            required: true,
        },
        version: {
            type: Number,
            required: true,
            min: 1,
        },
        is_active: {
            type: Boolean,
            default: true,
            required: true,
        },
        storage_key: {
            type: String,
            required: true,
            trim: true,
        },
        label_url: {
            type: String,
            trim: true,
        },
        generated_by: {
            type: mongoose.Schema.Types.ObjectId,
            ref: 'users',
            required: true,
        },
        generated_at: {
            type: Date,
            default: Date.now,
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

shipmentLabelsSchema.index({ shipment_id: 1, is_active: 1 });
shipmentLabelsSchema.index({ shipment_id: 1, version: 1 });
shipmentLabelsSchema.index({ shipment_id: 1, version: 1, shipment_package_id: 1 }, { unique: true });

const ShipmentLabelsModel = mongoose.model('shipment_labels', shipmentLabelsSchema);

module.exports = ShipmentLabelsModel;
