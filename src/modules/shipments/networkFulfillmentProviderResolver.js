const operatorSettingsService = require('../operator_settings/operator_settings.service');

// Resolve the operator's preferred logistics partner and return it as v3
// shipment account responsibility fields. The operator account becomes the
// shipment's `current_account_id` (currently responsible for operating it),
// and the operator's preferred logistics partner becomes the shipment's
// `planned_account_id` (expected to fulfill it). The operator_settings
// module's own internal `operator_account_id` field is unaffected — that
// is operator_settings' own foreign key to its owning operator account, not
// a shipment-surface field.
async function resolveNetworkFulfillmentProvider({
    operatorAccount,
    originAccount,
    from_city_id,
    to_city_id,
    delivery_type,
    handover_method,
    fulfillment_type,
}) {
    void originAccount;
    void from_city_id;
    void to_city_id;
    void delivery_type;
    void handover_method;
    void fulfillment_type;

    const preferredLogisticsPartner = await operatorSettingsService.getPreferredLogisticsPartnerForOperator(
        operatorAccount._id
    );

    return {
        current_account_id: String(operatorAccount._id),
        planned_account_id: String(preferredLogisticsPartner._id),
        resolution_reason: 'operator_preferred_logistics_partner',
    };
}

module.exports = {
    resolveNetworkFulfillmentProvider,
};
