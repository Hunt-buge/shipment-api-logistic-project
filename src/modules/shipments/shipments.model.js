const mongoose = require('mongoose');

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
            enum: ['branch_pickup', 'to_address'],
            required: true,
        },
        handover_method: {
            type: String,
            enum: ['dropoff', 'collection'],
            required: true,
        },
        branch_location_id: {
            type: mongoose.Schema.Types.ObjectId,
            ref: 'locations',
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
        logistics_account_id: {
            type: mongoose.Schema.Types.ObjectId,
            ref: 'accounts',
            required: true,
            immutable: true,
        },
        reference_number: {
            type: String,
            trim: true,
        },
        status: {
            type: String,
            enum: ['created', 'picked_up', 'in_transit', 'delivered', 'failed'],
            default: 'created',
            required: true,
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
shipmentsSchema.index({ logistics_account_id: 1, created_at: -1 });
shipmentsSchema.index({ status: 1, created_at: -1 });
shipmentsSchema.index({ from_city_id: 1, to_city_id: 1 });

const ShipmentsModel = mongoose.model('shipments', shipmentsSchema);

module.exports = ShipmentsModel;
