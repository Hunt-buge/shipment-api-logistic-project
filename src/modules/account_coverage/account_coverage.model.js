const mongoose = require('mongoose');

const accountCoverageSchema = new mongoose.Schema(
    {
        account_id: {
            type: mongoose.Schema.Types.ObjectId,
            ref: 'accounts',
            required: true,
        },
        destination_id: {
            type: mongoose.Schema.Types.ObjectId,
            ref: 'destinations',
            required: true,
        },
        can_ship_from: {
            type: Boolean,
            default: false,
        },
        can_deliver_to: {
            type: Boolean,
            default: false,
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

// unique per account + city
accountCoverageSchema.index(
    { account_id: 1, destination_id: 1 },
    { unique: true }
);

// efficient list by account + active state
accountCoverageSchema.index({ account_id: 1, is_active: 1 });

// optional: supports city-based lookups
accountCoverageSchema.index({ destination_id: 1, is_active: 1 });

const AccountCoverageModel = mongoose.model('account_coverage', accountCoverageSchema);

module.exports = AccountCoverageModel;
