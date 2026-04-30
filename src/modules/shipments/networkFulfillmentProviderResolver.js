const operatorSettingsService = require('../operator_settings/operator_settings.service');

async function resolveNetworkFulfillmentProvider({
    operatorAccount,
    ownerAccount,
    from_city_id,
    to_city_id,
    delivery_type,
    handover_method,
    fulfillment_type,
}) {
    void ownerAccount;
    void from_city_id;
    void to_city_id;
    void delivery_type;
    void handover_method;
    void fulfillment_type;

    const preferredLogisticsPartner = await operatorSettingsService.getPreferredLogisticsPartnerForOperator(
        operatorAccount._id
    );

    return {
        operator_account_id: String(operatorAccount._id),
        fulfillment_account_id: String(preferredLogisticsPartner._id),
        resolution_reason: 'operator_preferred_logistics_partner',
    };
}

module.exports = {
    resolveNetworkFulfillmentProvider,
};
