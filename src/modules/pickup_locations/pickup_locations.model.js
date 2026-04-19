const mongoose = require('mongoose');

const pickupLocationsSchema = new mongoose.Schema(
    {
        account_id: {
            type: mongoose.Schema.Types.ObjectId,
            ref: 'accounts',
            required: true,
        },
        name: {
            type: String,
            required: true,
            trim: true,
        },
        name_ar: {
            type: String,
            trim: true,
        },
        destination_id: {
            type: mongoose.Schema.Types.ObjectId,
            ref: 'destinations',
            required: true,
        },
        latitude: {
            type: Number,
        },
        longitude: {
            type: Number,
        },
        address_line: {
            type: String,
            trim: true,
        },
        contact_name: {
            type: String,
            trim: true,
        },
        phone_number: {
            type: String,
            trim: true,
        },
        is_active: {
            type: Boolean,
            default: true,
        },
    },
    {
        timestamps: {
            createdAt: 'created_at',
            updatedAt: 'updated_at',
        },
    }
);

pickupLocationsSchema.index(
    { account_id: 1, name: 1 },
    { unique: true }
);

const PickupLocationsModel = mongoose.model('pickup_locations', pickupLocationsSchema);

module.exports = PickupLocationsModel;