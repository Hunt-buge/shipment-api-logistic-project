const mongoose = require('mongoose');

const operatorSettingsSchema = new mongoose.Schema(
    {
        operator_account_id: {
            type: mongoose.Schema.Types.ObjectId,
            ref: 'accounts',
            required: true,
        },
        preferred_logistics_partner_account_id: {
            type: mongoose.Schema.Types.ObjectId,
            ref: 'accounts',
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

operatorSettingsSchema.index(
    { operator_account_id: 1, is_active: 1 },
    {
        unique: true,
        partialFilterExpression: { is_active: true },
    }
);
operatorSettingsSchema.index({ operator_account_id: 1 });
operatorSettingsSchema.index({ is_active: 1 });

const OperatorSettingsModel = mongoose.model('operator_settings', operatorSettingsSchema);

module.exports = OperatorSettingsModel;
