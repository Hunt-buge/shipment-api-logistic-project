// V1 regular/off-platform partner handoff — service-level eligibility,
// resolver labels, and orchestrator tests.
//
// This file covers ONLY the transfer_to_partner surface. Account
// custody actions (transfer_to_account / receive_from_account /
// report_delivered / report_handover) live in their own files; this
// suite explicitly pins that account-route shipments still surface
// transfer_to_account when route_chain hops are present.

jest.mock('../src/modules/shipments/shipments.repository', () => ({
    findById: jest.fn(),
    updateShipmentRouteChain: jest.fn(),
}));
jest.mock('../src/modules/shipment_packages/shipment_packages.repository', () => ({
    findByShipmentId: jest.fn(),
}));
jest.mock('../src/modules/shipments/shipment_events.repository', () => ({
    getNextSequenceNo: jest.fn(),
    createShipmentEvent: jest.fn(),
    findByShipmentId: jest.fn(),
}));
jest.mock('../src/modules/user_roles/user_roles.repository', () => ({
    findUserRole: jest.fn(),
    findUserRolesByUserId: jest.fn(),
}));

const shipmentsService = require('../src/modules/shipments/shipments.service');
const shipmentsRepository = require('../src/modules/shipments/shipments.repository');

const SHIPMENT_ID = '507f1f77bcf86cd799439030';
const ACCOUNT_A = '507f1f77bcf86cd799439500';
const ACCOUNT_HOP_B = '507f1f77bcf86cd799439801';
const PARTNER_ID = '507f1f77bcf86cd799439701';
const DRIVER_USER_ID = '507f1f77bcf86cd799439055';
const ADMIN_USER_ID = '507f1f77bcf86cd799439011';
const OTHER_DRIVER_USER_ID = '507f1f77bcf86cd799439056';

function buildPartnerShipment(overrides = {}) {
    // Manual smoke shape: regular/off-platform partner shipment after
    // pickup. partner_id present, route_chain.hops empty, status
    // in_transit, current_holder = driver who picked up.
    return {
        _id: SHIPMENT_ID,
        tracking_id: '123456789012',
        current_status: 'in_transit',
        origin_account_id: ACCOUNT_A,
        current_account_id: ACCOUNT_A,
        current_holder: { holder_type: 'driver', user_id: DRIVER_USER_ID },
        route_chain: { hops: [] },
        partner_id: PARTNER_ID,
        ...overrides,
    };
}

function adminContext(accountId) {
    return {
        account: { _id: accountId, account_type: 'logistics' },
        user: { user_id: ADMIN_USER_ID },
        userRoles: [],
        activeMembership: { role: 'admin' },
    };
}

function operationsContext(accountId) {
    return {
        account: { _id: accountId, account_type: 'logistics' },
        user: { user_id: ADMIN_USER_ID },
        userRoles: [],
        activeMembership: { role: 'operations' },
    };
}

function driverContext(accountId, userId = DRIVER_USER_ID, { withActiveRole = true } = {}) {
    // Slice 6B review fix: detail resolver and POST orchestrator now
    // require an active driver role in the active account for the
    // driver branch, matching the scanner resolver. Default to
    // `withActiveRole: true` so the existing positive-path tests
    // continue to assert the visible/successful case; tests that
    // exercise the no-role branch opt in with `withActiveRole: false`.
    const userRoles = withActiveRole
        ? [{
            user_id: userId,
            account_id: String(accountId),
            role: 'driver',
            is_active: true,
            is_deleted: false,
        }]
        : [];
    return {
        account: { _id: accountId, account_type: 'logistics' },
        user: { user_id: userId },
        userRoles,
        activeMembership: { role: 'driver' },
    };
}

beforeEach(() => {
    jest.clearAllMocks();
});

describe('resolveShipmentNextAction — transfer_to_partner cascade', () => {
    it('admin sees transfer_to_partner with label "Report Handover" for the manual smoke shape', () => {
        const action = shipmentsService.resolveShipmentNextAction({
            shipment: buildPartnerShipment(),
            ...adminContext(ACCOUNT_A),
        });
        expect(action).toEqual({
            key: 'transfer_to_partner',
            label: 'Report Handover',
            endpoint: `/shipments/${SHIPMENT_ID}/actions/transfer-to-partner`,
            method: 'POST',
            requires: [],
            enabled: true,
            disabled_reason: null,
        });
    });

    it('customer origin admin sees transfer_to_partner with label "Report Handover" for a local/off-platform partner customer network shipment after pickup', () => {
        // Slice 6: customer create derives current_account_id to the
        // customer origin so post-pickup admin/ops actions surface.
        // This pins the customer-origin shape for the local-partner
        // path: active actor is admin on the customer origin, partner_id
        // present, route_chain hops empty, current_holder is the
        // picked-up driver. The resolver must surface `transfer_to_partner`
        // with the unified "Report Handover" admin label.
        const action = shipmentsService.resolveShipmentNextAction({
            shipment: buildPartnerShipment(),
            account: { _id: ACCOUNT_A, account_type: 'customer' },
            user: { user_id: ADMIN_USER_ID },
            userRoles: [],
            activeMembership: { role: 'admin' },
        });
        expect(action).toEqual({
            key: 'transfer_to_partner',
            label: 'Report Handover',
            endpoint: `/shipments/${SHIPMENT_ID}/actions/transfer-to-partner`,
            method: 'POST',
            requires: [],
            enabled: true,
            disabled_reason: null,
        });
    });

    it('operations sees transfer_to_partner with label "Report Handover"', () => {
        const action = shipmentsService.resolveShipmentNextAction({
            shipment: buildPartnerShipment(),
            ...operationsContext(ACCOUNT_A),
        });
        expect(action?.key).toBe('transfer_to_partner');
        expect(action?.label).toBe('Report Handover');
    });

    it('current driver sees transfer_to_partner with label "Confirm Handover"', () => {
        const action = shipmentsService.resolveShipmentNextAction({
            shipment: buildPartnerShipment(),
            ...driverContext(ACCOUNT_A, DRIVER_USER_ID),
        });
        expect(action).toEqual({
            key: 'transfer_to_partner',
            label: 'Confirm Handover',
            endpoint: `/shipments/${SHIPMENT_ID}/actions/transfer-to-partner`,
            method: 'POST',
            requires: [],
            enabled: true,
            disabled_reason: null,
        });
    });

    it('non-current driver does NOT see transfer_to_partner', () => {
        const action = shipmentsService.resolveShipmentNextAction({
            shipment: buildPartnerShipment(),
            ...driverContext(ACCOUNT_A, OTHER_DRIVER_USER_ID),
        });
        expect(action).toBeNull();
    });

    // Slice 6B review fix — current-holder driver WITHOUT an active
    // driver role in the active account must not see the descriptor.
    // Closes the Parity Law 1 gap between the detail resolver and the
    // scanner resolver (`resolveScannerTransferToPartnerAction`),
    // which already required the active role.
    it('Slice 6B review fix: current-holder driver WITHOUT an active role does NOT see transfer_to_partner', () => {
        const action = shipmentsService.resolveShipmentNextAction({
            shipment: buildPartnerShipment(),
            ...driverContext(ACCOUNT_A, DRIVER_USER_ID, { withActiveRole: false }),
        });
        expect(action).toBeNull();
    });

    it('does NOT surface transfer_to_partner when partner_id is missing', () => {
        const action = shipmentsService.resolveShipmentNextAction({
            shipment: buildPartnerShipment({ partner_id: null }),
            ...adminContext(ACCOUNT_A),
        });
        expect(action?.key).not.toBe('transfer_to_partner');
    });

    it('does NOT surface transfer_to_partner when current_status is not in_transit', () => {
        const action = shipmentsService.resolveShipmentNextAction({
            shipment: buildPartnerShipment({ current_status: 'created' }),
            ...adminContext(ACCOUNT_A),
        });
        expect(action?.key).not.toBe('transfer_to_partner');
    });

    it('does NOT surface transfer_to_partner when current_holder is not a driver (no pickup yet)', () => {
        const action = shipmentsService.resolveShipmentNextAction({
            shipment: buildPartnerShipment({
                current_holder: { holder_type: 'account', account_id: ACCOUNT_A },
            }),
            ...adminContext(ACCOUNT_A),
        });
        expect(action?.key).not.toBe('transfer_to_partner');
    });

    it('does NOT surface transfer_to_partner when active account is not the current controller', () => {
        const action = shipmentsService.resolveShipmentNextAction({
            shipment: buildPartnerShipment(),
            ...adminContext('507f1f77bcf86cd799439999'),
        });
        // No standing → returns null entirely.
        expect(action).toBeNull();
    });

    // Account-backed routing (any non-cancelled route_chain hop)
    // suppresses transfer_to_partner: account-route cascade owns the
    // next step. `partner_id` co-occurring on the record does not
    // change that — `isOffPlatformPartnerShape` returns false whenever
    // a non-cancelled hop exists.
    it('account route_chain shipment with partner_id still surfaces transfer_to_account', () => {
        const action = shipmentsService.resolveShipmentNextAction({
            shipment: buildPartnerShipment({
                current_holder: { holder_type: 'account', account_id: ACCOUNT_A },
                route_chain: {
                    hops: [{ index: 0, type: 'account', account_id: ACCOUNT_HOP_B, status: 'pending', received_at: null }],
                },
            }),
            ...adminContext(ACCOUNT_A),
        });
        expect(action?.key).toBe('transfer_to_account');
    });

    // Cancelled hops grant no active route-chain standing. A
    // partner-handoff shape that also carries an all-cancelled hop is
    // still the off-platform partner shape, so `transfer_to_partner`
    // remains eligible for the post-pickup driver.
    it('partner-handoff shape with all-cancelled route_chain.hops still surfaces transfer_to_partner', () => {
        const action = shipmentsService.resolveShipmentNextAction({
            shipment: buildPartnerShipment({
                route_chain: {
                    hops: [
                        { index: 0, type: 'account', account_id: ACCOUNT_HOP_B, status: 'cancelled', received_at: null },
                    ],
                },
            }),
            ...adminContext(ACCOUNT_A),
        });
        expect(action?.key).toBe('transfer_to_partner');
    });

    // Negative complement: a non-cancelled hop suppresses
    // transfer_to_partner even when `partner_id` is present, because
    // the route-chain step is the active routing step.
    it('partner-handoff shape with a non-cancelled route_chain hop suppresses transfer_to_partner', () => {
        const action = shipmentsService.resolveShipmentNextAction({
            shipment: buildPartnerShipment({
                route_chain: {
                    hops: [
                        { index: 0, type: 'account', account_id: ACCOUNT_HOP_B, status: 'pending', received_at: null },
                    ],
                },
            }),
            ...adminContext(ACCOUNT_A),
        });
        expect(action?.key).not.toBe('transfer_to_partner');
    });

    // Clean linked / on-platform shape: route-chain hop on the
    // controlling account, no `partner_id`. The off-platform helper
    // returns false, so neither `transfer_to_partner` nor the partner
    // outcome report can surface — the account-route cascade owns the
    // shipment.
    it('clean linked/on-platform shape (route_chain hop, no partner_id) does not surface transfer_to_partner', () => {
        const action = shipmentsService.resolveShipmentNextAction({
            shipment: buildPartnerShipment({
                partner_id: null,
                route_chain: {
                    hops: [
                        {
                            index: 0,
                            type: 'account', account_id: ACCOUNT_A,
                            status: 'active',
                            received_at: new Date('2026-05-09T00:00:00Z'),
                        },
                    ],
                },
            }),
            ...adminContext(ACCOUNT_A),
        });
        expect(action?.key).not.toBe('transfer_to_partner');
    });
});

describe('performTransferToPartnerAction', () => {
    function setup(shipmentOverrides = {}) {
        const shipment = buildPartnerShipment(shipmentOverrides);
        shipmentsRepository.findById.mockResolvedValue(shipment);
        const recordSpy = jest
            .spyOn(shipmentsService, 'recordShipmentEvent')
            .mockImplementation(async (_id, payload, opts = {}) => {
                // partner handoff intentionally does NOT pass an
                // afterProjectionWrite hook (no route_chain mutation).
                expect(opts.afterProjectionWrite).toBeUndefined();
                return {
                    event: { _id: 'evt_p', event_type: 'transferred', confirmation_state: 'reported' },
                    projection: {
                        // Projection mirrors recordShipmentEvent's expected
                        // shape: partner to_holder leaves current_account_id
                        // untouched (applyAccountResponsibility is a no-op
                        // for non-account holders).
                        current_status: 'in_transit',
                        current_holder: { holder_type: 'partner', partner_id: PARTNER_ID },
                        current_account_id: shipment.current_account_id,
                        last_event_at: new Date(),
                    },
                };
            });
        return { shipment, recordSpy };
    }

    afterEach(() => {
        jest.restoreAllMocks();
    });

    it('records a transferred event with to_holder = { holder_type: partner, partner_id }', async () => {
        const { recordSpy } = setup();
        await shipmentsService.performTransferToPartnerAction(
            SHIPMENT_ID,
            {},
            adminContext(ACCOUNT_A)
        );
        expect(recordSpy).toHaveBeenCalledTimes(1);
        const [, payload] = recordSpy.mock.calls[0];
        expect(payload.event_type).toBe('transferred');
        expect(payload.to_holder).toEqual({
            holder_type: 'partner',
            partner_id: PARTNER_ID,
        });
        // from_holder snapshot is the current_holder (the driver who
        // carried the parcel).
        expect(payload.from_holder).toEqual(expect.objectContaining({
            holder_type: 'driver',
            user_id: DRIVER_USER_ID,
        }));
    });

    it('does NOT mutate route_chain (no updateShipmentRouteChain call)', async () => {
        setup();
        await shipmentsService.performTransferToPartnerAction(
            SHIPMENT_ID,
            {},
            adminContext(ACCOUNT_A)
        );
        expect(shipmentsRepository.updateShipmentRouteChain).not.toHaveBeenCalled();
    });

    it('preserves current_account_id (partner to_holder is non-account, so applyAccountResponsibility is a no-op)', async () => {
        const { shipment } = setup();
        const result = await shipmentsService.performTransferToPartnerAction(
            SHIPMENT_ID,
            {},
            adminContext(ACCOUNT_A)
        );
        expect(result.projection.current_account_id).toBe(shipment.current_account_id);
        expect(result.projection.current_status).toBe('in_transit');
    });

    it('current driver may submit and records the event', async () => {
        const { recordSpy } = setup();
        await shipmentsService.performTransferToPartnerAction(
            SHIPMENT_ID,
            {},
            driverContext(ACCOUNT_A, DRIVER_USER_ID)
        );
        expect(recordSpy).toHaveBeenCalledTimes(1);
    });

    // Slice 6B review fix — current-holder driver WITHOUT an active
    // driver role in the active account must be rejected at the
    // orchestrator. Defense in depth: even if a route-gate change
    // ever widened access, the service still requires the active
    // role to record the partner handoff.
    it('Slice 6B review fix: rejects a current-holder driver WITHOUT an active driver role', async () => {
        setup();
        await expect(
            shipmentsService.performTransferToPartnerAction(
                SHIPMENT_ID,
                {},
                driverContext(ACCOUNT_A, DRIVER_USER_ID, { withActiveRole: false })
            )
        ).rejects.toThrow('shipment_transfer_to_partner_not_eligible');
    });

    it('rejects a driver who is not the current holder with not_eligible', async () => {
        setup();
        await expect(
            shipmentsService.performTransferToPartnerAction(
                SHIPMENT_ID,
                {},
                driverContext(ACCOUNT_A, OTHER_DRIVER_USER_ID)
            )
        ).rejects.toThrow('shipment_transfer_to_partner_not_eligible');
    });

    it('rejects when partner_id is missing', async () => {
        setup({ partner_id: null });
        await expect(
            shipmentsService.performTransferToPartnerAction(
                SHIPMENT_ID,
                {},
                adminContext(ACCOUNT_A)
            )
        ).rejects.toThrow('shipment_transfer_to_partner_not_eligible');
    });

    it('rejects when current_status is not in_transit', async () => {
        setup({ current_status: 'created' });
        await expect(
            shipmentsService.performTransferToPartnerAction(
                SHIPMENT_ID,
                {},
                adminContext(ACCOUNT_A)
            )
        ).rejects.toThrow('shipment_transfer_to_partner_not_eligible');
    });

    it('rejects when current_holder is not a driver (no pickup yet)', async () => {
        setup({ current_holder: { holder_type: 'account', account_id: ACCOUNT_A } });
        await expect(
            shipmentsService.performTransferToPartnerAction(
                SHIPMENT_ID,
                {},
                adminContext(ACCOUNT_A)
            )
        ).rejects.toThrow('shipment_transfer_to_partner_not_eligible');
    });

    it('rejects when active account is not the current controller', async () => {
        setup();
        await expect(
            shipmentsService.performTransferToPartnerAction(
                SHIPMENT_ID,
                {},
                adminContext('507f1f77bcf86cd799439999')
            )
        ).rejects.toThrow('shipment_event_no_standing');
    });

    it('rejects an unsupported role', async () => {
        setup();
        await expect(
            shipmentsService.performTransferToPartnerAction(
                SHIPMENT_ID,
                {},
                {
                    account: { _id: ACCOUNT_A, account_type: 'logistics' },
                    user: { user_id: ADMIN_USER_ID },
                    userRoles: [],
                    activeMembership: { role: 'sender' },
                }
            )
        ).rejects.toThrow('shipment_transfer_to_partner_role_invalid');
    });

    it('rejects a hostile body field', async () => {
        setup();
        await expect(
            shipmentsService.performTransferToPartnerAction(
                SHIPMENT_ID,
                { partner_id: 'hostile' },
                adminContext(ACCOUNT_A)
            )
        ).rejects.toThrow('shipment_action_field_not_allowed');
    });

    it('rejects when shipment is not found', async () => {
        shipmentsRepository.findById.mockResolvedValue(null);
        await expect(
            shipmentsService.performTransferToPartnerAction(
                SHIPMENT_ID,
                {},
                adminContext(ACCOUNT_A)
            )
        ).rejects.toThrow('shipment_not_found');
    });

    it('does not leak shipment_transfer_to_account_not_eligible when current_holder is missing', async () => {
        // Eligibility passes when current_holder is a driver. If the
        // driver disappears mid-flight (current_holder becomes null),
        // the shared buildHolderSnapshotOrThrow must surface this
        // action's own error key, not the transfer-to-account one.
        // We make eligibility pass through the setup branch by setting
        // current_holder to a driver, then null it out via override.
        setup({ current_holder: null });
        await expect(
            shipmentsService.performTransferToPartnerAction(
                SHIPMENT_ID,
                {},
                adminContext(ACCOUNT_A)
            )
        ).rejects.toThrow('shipment_transfer_to_partner_not_eligible');
    });
});

// Post-handover state — current_holder = partner, status = in_transit,
// no route_chain hops, partner_id still present. After Slice 1 lands,
// admin/operations now see the partner outcome report (`report_delivered`)
// as the next action. Drivers continue to see no next action because the
// driver is no longer the current holder.
describe('resolveShipmentNextAction — post-partner-handoff outcome cascade', () => {
    function buildPostHandoverShipment(overrides = {}) {
        return buildPartnerShipment({
            current_holder: { holder_type: 'partner', partner_id: PARTNER_ID, acquired_at: new Date() },
            ...overrides,
        });
    }

    it('admin now sees report_delivered as the partner outcome report', () => {
        const action = shipmentsService.resolveShipmentNextAction({
            shipment: buildPostHandoverShipment(),
            ...adminContext(ACCOUNT_A),
        });
        expect(action).toEqual({
            key: 'report_delivered',
            label: 'Report Delivered',
            endpoint: `/shipments/${SHIPMENT_ID}/actions/report-delivered`,
            method: 'POST',
            requires: [],
            enabled: true,
            disabled_reason: null,
        });
    });

    it('operations sees report_delivered (same key/endpoint, same label as admin for to_address)', () => {
        const action = shipmentsService.resolveShipmentNextAction({
            shipment: buildPostHandoverShipment(),
            ...operationsContext(ACCOUNT_A),
        });
        expect(action?.key).toBe('report_delivered');
        expect(action?.label).toBe('Report Delivered');
    });

    it('admin sees label "Report Collected" for pickup_location partner-held shipments', () => {
        const action = shipmentsService.resolveShipmentNextAction({
            shipment: buildPostHandoverShipment({ delivery_type: 'pickup_location' }),
            ...adminContext(ACCOUNT_A),
        });
        expect(action?.key).toBe('report_delivered');
        expect(action?.label).toBe('Report Collected');
    });

    it('driver context returns null after partner handoff (no driver outcome action)', () => {
        const action = shipmentsService.resolveShipmentNextAction({
            shipment: buildPostHandoverShipment(),
            ...driverContext(ACCOUNT_A, DRIVER_USER_ID),
        });
        expect(action).toBeNull();
    });

    it('does NOT surface transfer_to_partner again (single-emission cascade)', () => {
        const action = shipmentsService.resolveShipmentNextAction({
            shipment: buildPostHandoverShipment(),
            ...adminContext(ACCOUNT_A),
        });
        expect(action?.key).not.toBe('transfer_to_partner');
    });
});
