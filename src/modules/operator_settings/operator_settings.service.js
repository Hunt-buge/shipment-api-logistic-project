const accountsRepository = require('../accounts/accounts.repository');
const operatorSettingsRepository = require('./operator_settings.repository');

async function validateOperatorAccount(accountId) {
    const account = await accountsRepository.findById(accountId);

    if (!account || !account.is_active || account.account_type !== 'operator') {
        throw new Error('operator_settings_operator_account_invalid');
    }

    return account;
}

async function validatePreferredLogisticsPartner(accountId) {
    const account = await accountsRepository.findById(accountId);

    if (!account) {
        throw new Error('operator_settings_preferred_logistics_partner_invalid');
    }

    if (!account.is_active) {
        throw new Error('operator_settings_preferred_logistics_partner_inactive');
    }

    if (account.account_type !== 'logistics' || account.account_profile !== 'business') {
        throw new Error('operator_settings_preferred_logistics_partner_invalid');
    }

    return account;
}

async function getActiveSettingsForOperator(operatorAccountId) {
    await validateOperatorAccount(operatorAccountId);

    const activeSettings = await operatorSettingsRepository.findActiveByOperatorAccountId(operatorAccountId);
    if (activeSettings) {
        return activeSettings;
    }

    const latestSettings = await operatorSettingsRepository.findLatestByOperatorAccountId(operatorAccountId);
    if (latestSettings && latestSettings.is_active === false) {
        throw new Error('operator_settings_inactive');
    }

    throw new Error('operator_settings_not_configured');
}

async function getPreferredLogisticsPartnerForOperator(operatorAccountId) {
    const settings = await getActiveSettingsForOperator(operatorAccountId);
    return validatePreferredLogisticsPartner(settings.preferred_logistics_partner_account_id);
}

async function upsertOperatorSettings({
    operator_account_id,
    preferred_logistics_partner_account_id,
}) {
    await validateOperatorAccount(operator_account_id);
    await validatePreferredLogisticsPartner(preferred_logistics_partner_account_id);

    return operatorSettingsRepository.upsertActiveByOperatorAccountId({
        operator_account_id,
        preferred_logistics_partner_account_id,
    });
}

module.exports = {
    getActiveSettingsForOperator,
    getPreferredLogisticsPartnerForOperator,
    upsertOperatorSettings,
    validatePreferredLogisticsPartner,
};
