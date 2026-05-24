const operatorSettingsService = require('./operator_settings.service');
const { messageKeys } = require('../../config/messageKeys');
const { mapReadableMessage } = require('../../utils/responseMessages');

function formatSettings(settings) {
    return {
        id: settings._id,
        operator_account_id: settings.operator_account_id,
        preferred_logistics_partner_account_id: settings.preferred_logistics_partner_account_id,
        is_active: settings.is_active,
        created_at: settings.created_at,
        updated_at: settings.updated_at,
    };
}

function mapOperatorSettingsError(error) {
    const mapping = {
        operator_settings_not_configured: messageKeys.validation.operatorSettingsNotConfigured,
        operator_settings_inactive: messageKeys.validation.operatorSettingsInactive,
        operator_settings_operator_account_invalid: messageKeys.validation.operatorSettingsOperatorAccountInvalid,
        operator_settings_preferred_logistics_partner_invalid: messageKeys.validation.operatorSettingsPreferredLogisticsPartnerInvalid,
        operator_settings_preferred_logistics_partner_inactive: messageKeys.validation.operatorSettingsPreferredLogisticsPartnerInactive,
        operator_settings_concurrent_upsert: messageKeys.validation.operatorSettingsConcurrentUpsert,
    };

    return mapping[error.message] || messageKeys.validation.operatorSettingsOperatorAccountInvalid;
}

function handleOperatorSettingsError(res, error, status = 400) {
    const messageKey = mapOperatorSettingsError(error);

    return res.status(status).json({
        message_key: messageKey,
        message: mapReadableMessage(messageKey),
    });
}

async function getCurrentOperatorSettings(req, res) {
    try {
        const settings = await operatorSettingsService.getActiveSettingsForOperator(req.account._id);

        return res.status(200).json({
            message_key: messageKeys.success.operatorSettingsFetched,
            message: mapReadableMessage(messageKeys.success.operatorSettingsFetched),
            data: formatSettings(settings),
        });
    } catch (error) {
        return handleOperatorSettingsError(res, error, 400);
    }
}

async function updateCurrentOperatorSettings(req, res) {
    try {
        const settings = await operatorSettingsService.upsertOperatorSettings({
            operator_account_id: req.account._id,
            preferred_logistics_partner_account_id: req.body.preferred_logistics_partner_account_id,
        });

        return res.status(200).json({
            message_key: messageKeys.success.operatorSettingsUpdated,
            message: mapReadableMessage(messageKeys.success.operatorSettingsUpdated),
            data: formatSettings(settings),
        });
    } catch (error) {
        return handleOperatorSettingsError(res, error, 400);
    }
}

module.exports = {
    getCurrentOperatorSettings,
    updateCurrentOperatorSettings,
};
