const mongoose = require('mongoose');

const accountRoutesSchema = new mongoose.Schema(
    {
        account_id: {
            type: mongoose.Schema.Types.ObjectId,
            ref: 'accounts',
            required: true,
        },
        route_id: {
            type: mongoose.Schema.Types.ObjectId,
            ref: 'routes',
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

accountRoutesSchema.index(
    { account_id: 1, route_id: 1 },
    { unique: true }
);

const AccountRoutesModel = mongoose.model('account_routes', accountRoutesSchema);

module.exports = AccountRoutesModel;