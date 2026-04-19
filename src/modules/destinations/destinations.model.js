const mongoose = require('mongoose');

const destinationsSchema = new mongoose.Schema(
    {
        name: {
            type: String,
            required: true,
            trim: true,
        },
        name_ar: {
            type: String,
            trim: true,
        },
        parent_id: {
            type: mongoose.Schema.Types.ObjectId,
            ref: 'destinations',
            default: null,
        },
        type: {
            type: String,
            required: true,
            enum: ['country', 'governorate', 'city', 'district', 'neighborhood'],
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

destinationsSchema.index(
    { name: 1, parent_id: 1, type: 1 },
    { unique: true }
);

const DestinationsModel = mongoose.model('destinations', destinationsSchema);

module.exports = DestinationsModel;