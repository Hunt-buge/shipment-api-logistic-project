const shipmentsService = require('../src/modules/shipments/shipments.service');

describe('shipments.service resolveScannerAction', () => {
    const shipmentId = '507f1f77bcf86cd799439030';
    const accountId = '507f1f77bcf86cd799439099';
    const otherAccountId = '507f1f77bcf86cd799439aaa';

    function buildResult(overrides = {}) {
        return {
            shipment: {
                _id: shipmentId,
                tracking_id: '111111111111',
                current_status: 'created',
                fulfillment_type: 'partner',
                handover_method: 'drop_off',
                owner_account_id: accountId,
                fulfillment_account_id: accountId,
                operator_account_id: '507f1f77bcf86cd799439bbb',
                current_holder: {
                    holder_type: 'account',
                    account_id: accountId,
                    location_id: null,
                    user_id: null,
                },
                ...overrides,
            },
            packages: [],
        };
    }

    it('returns the pickup action when active account holds a created shipment', () => {
        const action = shipmentsService.resolveScannerAction(
            buildResult(),
            { _id: accountId }
        );

        expect(action).toEqual({
            key: 'shipment.pickup_from_sender',
            screen: 'confirm',
            method: 'POST',
            endpoint: `/shipments/${shipmentId}/pickup-from-sender`,
            confirmation_type: 'hold',
        });
    });

    it('returns null when the shipment is not in created status', () => {
        const action = shipmentsService.resolveScannerAction(
            buildResult({ current_status: 'in_transit' }),
            { _id: accountId }
        );

        expect(action).toBeNull();
    });

    it('returns null when the active account is not the holder', () => {
        const action = shipmentsService.resolveScannerAction(
            buildResult({
                current_holder: {
                    holder_type: 'account',
                    account_id: otherAccountId,
                    location_id: null,
                    user_id: null,
                },
            }),
            { _id: accountId }
        );

        expect(action).toBeNull();
    });

    it('allows the configured fulfillment account on a network request_pickup created shipment', () => {
        const fulfillmentAccountId = '507f1f77bcf86cd799439ccc';
        const action = shipmentsService.resolveScannerAction(
            buildResult({
                fulfillment_type: 'network',
                handover_method: 'request_pickup',
                owner_account_id: accountId,
                fulfillment_account_id: fulfillmentAccountId,
                current_holder: {
                    holder_type: 'account',
                    account_id: accountId, // customer is holder
                    location_id: null,
                    user_id: null,
                },
            }),
            { _id: fulfillmentAccountId }
        );

        expect(action).not.toBeNull();
        expect(action.key).toBe('shipment.pickup_from_sender');
        expect(action.endpoint.endsWith('/pickup-from-sender')).toBe(true);
    });

    it('returns null when account is missing', () => {
        expect(shipmentsService.resolveScannerAction(buildResult(), null)).toBeNull();
        expect(shipmentsService.resolveScannerAction(buildResult(), {})).toBeNull();
    });

    it('returns null when result is missing', () => {
        expect(shipmentsService.resolveScannerAction(null, { _id: accountId })).toBeNull();
        expect(shipmentsService.resolveScannerAction({}, { _id: accountId })).toBeNull();
    });
});
