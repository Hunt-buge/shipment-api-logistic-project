const shipmentsService = require('../src/modules/shipments/shipments.service');

describe('shipments.service resolveScannerAction', () => {
    const shipmentId = '507f1f77bcf86cd799439030';
    const accountId = '507f1f77bcf86cd799439099';
    const otherAccountId = '507f1f77bcf86cd799439aaa';
    const driverUserId = '507f1f77bcf86cd799439111';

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

    function buildDriverContext(controllingAccountId = accountId) {
        return {
            account: { _id: controllingAccountId },
            user: { user_id: driverUserId },
            userRoles: [
                {
                    user_id: driverUserId,
                    account_id: controllingAccountId,
                    role: 'driver',
                    is_active: true,
                    is_deleted: false,
                },
            ],
        };
    }

    function buildAdminContext(activeAccountId = accountId) {
        return {
            account: { _id: activeAccountId },
            user: { user_id: '507f1f77bcf86cd799439222' },
            userRoles: [
                {
                    user_id: '507f1f77bcf86cd799439222',
                    account_id: activeAccountId,
                    role: 'admin',
                    is_active: true,
                    is_deleted: false,
                },
            ],
        };
    }

    it('returns the pickup action when active driver scans a held created shipment', () => {
        const action = shipmentsService.resolveScannerAction(
            buildResult(),
            buildDriverContext()
        );

        expect(action).toEqual({
            key: 'shipment.pickup_from_sender',
            screen: 'confirm',
            method: 'POST',
            endpoint: `/shipments/${shipmentId}/pickup-from-sender`,
            confirmation_type: 'hold',
        });
    });

    it('returns null when the scanner actor has admin/operations role only (no driver role)', () => {
        const action = shipmentsService.resolveScannerAction(
            buildResult(),
            buildAdminContext()
        );

        expect(action).toBeNull();
    });

    it('returns null when the shipment is not in created status', () => {
        const action = shipmentsService.resolveScannerAction(
            buildResult({ current_status: 'in_transit' }),
            buildDriverContext()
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
            buildDriverContext()
        );

        expect(action).toBeNull();
    });

    it('returns the action for a driver in the configured fulfillment account on a network request_pickup created shipment', () => {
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
            buildDriverContext(fulfillmentAccountId)
        );

        expect(action).not.toBeNull();
        expect(action.key).toBe('shipment.pickup_from_sender');
        expect(action.endpoint.endsWith('/pickup-from-sender')).toBe(true);
    });

    it('returns null when an admin in the fulfillment account scans a network request_pickup shipment', () => {
        const fulfillmentAccountId = '507f1f77bcf86cd799439ccc';
        const action = shipmentsService.resolveScannerAction(
            buildResult({
                fulfillment_type: 'network',
                handover_method: 'request_pickup',
                owner_account_id: accountId,
                fulfillment_account_id: fulfillmentAccountId,
                current_holder: {
                    holder_type: 'account',
                    account_id: accountId,
                    location_id: null,
                    user_id: null,
                },
            }),
            buildAdminContext(fulfillmentAccountId)
        );

        expect(action).toBeNull();
    });

    it('returns null when the driver role belongs to a different account than the controlling account', () => {
        const fulfillmentAccountId = '507f1f77bcf86cd799439ccc';
        const action = shipmentsService.resolveScannerAction(
            buildResult({
                fulfillment_type: 'network',
                handover_method: 'request_pickup',
                owner_account_id: accountId,
                fulfillment_account_id: fulfillmentAccountId,
                current_holder: {
                    holder_type: 'account',
                    account_id: accountId,
                    location_id: null,
                    user_id: null,
                },
            }),
            // active account is the fulfillment account, but driver role is for a different account
            {
                account: { _id: fulfillmentAccountId },
                user: { user_id: driverUserId },
                userRoles: [
                    {
                        user_id: driverUserId,
                        account_id: otherAccountId,
                        role: 'driver',
                        is_active: true,
                        is_deleted: false,
                    },
                ],
            }
        );

        expect(action).toBeNull();
    });

    it('returns null when the driver role is inactive', () => {
        const action = shipmentsService.resolveScannerAction(
            buildResult(),
            {
                account: { _id: accountId },
                user: { user_id: driverUserId },
                userRoles: [
                    {
                        user_id: driverUserId,
                        account_id: accountId,
                        role: 'driver',
                        is_active: false,
                        is_deleted: false,
                    },
                ],
            }
        );

        expect(action).toBeNull();
    });

    it('returns null when the driver role is soft-deleted (is_deleted=true)', () => {
        // Soft-deleted driver memberships must NEVER yield a scanner action,
        // even when is_active is still true on the row. This guards against
        // resurrected access for a user whose driver role was removed.
        const action = shipmentsService.resolveScannerAction(
            buildResult(),
            {
                account: { _id: accountId },
                user: { user_id: driverUserId },
                userRoles: [
                    {
                        user_id: driverUserId,
                        account_id: accountId,
                        role: 'driver',
                        is_active: true,
                        is_deleted: true,
                    },
                ],
            }
        );

        expect(action).toBeNull();
    });

    it('returns null when the scanner actor only has an operations role (no driver role)', () => {
        // Operations is an account-side role; it must not unlock the
        // driver-only pickup_from_sender scanner action. The confirm endpoint
        // is still the ultimate authority, but preflight must already refuse
        // here so the operations user does not see a driver action in the UI.
        const action = shipmentsService.resolveScannerAction(
            buildResult(),
            {
                account: { _id: accountId },
                user: { user_id: '507f1f77bcf86cd799439333' },
                userRoles: [
                    {
                        user_id: '507f1f77bcf86cd799439333',
                        account_id: accountId,
                        role: 'operations',
                        is_active: true,
                        is_deleted: false,
                    },
                ],
            }
        );

        expect(action).toBeNull();
    });

    it('returns null when the context is missing pieces', () => {
        // null context
        expect(shipmentsService.resolveScannerAction(buildResult(), null)).toBeNull();
        // empty context
        expect(shipmentsService.resolveScannerAction(buildResult(), {})).toBeNull();
        // missing account
        expect(
            shipmentsService.resolveScannerAction(buildResult(), {
                user: { user_id: driverUserId },
                userRoles: [
                    { user_id: driverUserId, account_id: accountId, role: 'driver', is_active: true },
                ],
            })
        ).toBeNull();
        // missing user
        expect(
            shipmentsService.resolveScannerAction(buildResult(), {
                account: { _id: accountId },
                userRoles: [
                    { user_id: driverUserId, account_id: accountId, role: 'driver', is_active: true },
                ],
            })
        ).toBeNull();
        // missing userRoles
        expect(
            shipmentsService.resolveScannerAction(buildResult(), {
                account: { _id: accountId },
                user: { user_id: driverUserId },
            })
        ).toBeNull();
    });

    it('returns null when result is missing', () => {
        expect(shipmentsService.resolveScannerAction(null, buildDriverContext())).toBeNull();
        expect(shipmentsService.resolveScannerAction({}, buildDriverContext())).toBeNull();
    });
});

