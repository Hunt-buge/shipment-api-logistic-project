const OperatorSettingsModel = require('./operator_settings.model');

async function findActiveByOperatorAccountId(operatorAccountId) {
    return OperatorSettingsModel.findOne({
        operator_account_id: operatorAccountId,
        is_active: true,
    }).sort({ updated_at: -1 });
}

async function findLatestByOperatorAccountId(operatorAccountId) {
    return OperatorSettingsModel.findOne({
        operator_account_id: operatorAccountId,
    }).sort({ updated_at: -1 });
}

async function upsertActiveByOperatorAccountId({
    operator_account_id,
    preferred_logistics_partner_account_id,
}) {
    return OperatorSettingsModel.findOneAndUpdate(
        {
            operator_account_id,
            is_active: true,
        },
        {
            $set: {
                operator_account_id,
                preferred_logistics_partner_account_id,
                is_active: true,
            },
        },
        {
            upsert: true,
            new: true,
            runValidators: true,
            setDefaultsOnInsert: true,
        }
    );
}

module.exports = {
    findActiveByOperatorAccountId,
    findLatestByOperatorAccountId,
    upsertActiveByOperatorAccountId,
};
