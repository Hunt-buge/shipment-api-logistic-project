const mongoose = require('mongoose');

const routesSchema = new mongoose.Schema(
    {
        destination_a_id: {
            type: mongoose.Schema.Types.ObjectId,
            ref: 'destinations',
            required: true,
        },
        destination_b_id: {
            type: mongoose.Schema.Types.ObjectId,
            ref: 'destinations',
            required: true,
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

routesSchema.index(
    { destination_a_id: 1, destination_b_id: 1 },
    { unique: true }
);

const RoutesModel = mongoose.model('routes', routesSchema);

module.exports = RoutesModel;