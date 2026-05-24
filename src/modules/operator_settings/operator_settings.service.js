const accountsRepository = require('../accounts/accounts.repository');
const operatorSettingsRepository = require('./operator_settings.repository');
const { isDuplicateKeyError } = require('../../utils/mongoErrors');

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

    if (account.account_type !== 'logistics') {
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

    // The partial unique index `{operator_account_id, is_active:true}`
    // enforces a single active settings row per operator. Two
    // concurrent upserts that both miss the row on the initial
    // `findOneAndUpdate` lookup can race to insert; the loser surfaces
    // as a Mongo duplicate-key error. A duplicate active-singleton
    // write means another request created the row first; re-read and
    // return the active row when it exists. If no active row exists
    // after the duplicate-key error, fail closed with
    // `operator_settings_concurrent_upsert`.
    try {
        return await operatorSettingsRepository.upsertActiveByOperatorAccountId({
            operator_account_id,
            preferred_logistics_partner_account_id,
        });
    } catch (error) {
        if (!isDuplicateKeyError(error)) {
            throw error;
        }
        const converged = await operatorSettingsRepository.findActiveByOperatorAccountId(
            operator_account_id
        );
        if (converged) {
            return converged;
        }
        throw new Error('operator_settings_concurrent_upsert');
    }
}

module.exports = {
    getActiveSettingsForOperator,
    getPreferredLogisticsPartnerForOperator,
    upsertOperatorSettings,
    validatePreferredLogisticsPartner,
};
