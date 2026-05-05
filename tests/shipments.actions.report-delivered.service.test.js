// V1 escape-hatch — report_delivered service-level eligibility, cascade,
// and orchestrator tests. See
// docs/architecture/report-delivered-action-plan.md.
//
// Pickup tests live in tests/shipments.actions.pickup.service.test.js.
// Account-custody cascade tests live in
// tests/shipments.actions.account-custody.service.test.js. This file
// covers ONLY the report_delivered surface.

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
const ORIGIN_CUSTOMER = '507f1f77bcf86cd799439500';
const HOP_A = '507f1f77bcf86cd799439801';
const HOP_B = '507f1f77bcf86cd799439802';
const ADMIN_USER = '507f1f77bcf86cd799439011';

function buildShipment(overrides = {}) {
    return {
        _id: SHIPMENT_ID,
        tracking_id: '123456789012',
        current_status: 'in_transit',
        origin_account_id: ORIGIN_CUSTOMER,
        current_account_id: HOP_A,
        current_holder: { holder_type: 'account', account_id: HOP_A },
        route_chain: {
            hops: [{ index: 0, account_id: HOP_A, status: 'active', received_at: null }],
        },
        partner_id: null,
        ...overrides,
    };
}

function adminContext(accountId) {
    return {
        account: { _id: accountId, account_type: 'logistics' },
        user: { user_id: ADMIN_USER },
        userRoles: [],
        activeMembership: { role: 'admin' },
    };
}

function driverContext(accountId) {
    return {
        account: { _id: accountId, account_type: 'logistics' },
        user: { user_id: '507f1f77bcf86cd799439055' },
        userRoles: [],
        activeMembership: { role: 'driver' },
    };
}

beforeEach(() => {
    jest.clearAllMocks();
});

describe('resolveShipmentNextAction — report_delivered cascade', () => {
    it('origin sees report_delivered after a stuck reported transfer', () => {
        // origin = ORIGIN_CUSTOMER, route_chain has HOP_A active without
        // received_at, current_account_id moved to HOP_A by the reported
        // transfer. Active = ORIGIN admin.
        const action = shipmentsService.resolveShipmentNextAction({
            shipment: buildShipment(),
            ...adminContext(ORIGIN_CUSTOMER),
        });
        expect(action).toEqual({
            key: 'report_delivered',
            label: 'Report Delivered',
            endpoint: `/shipments/${SHIPMENT_ID}/actions/report-delivered`,
            method: 'POST',
            requires: [],
        });
    });

    it('route_chain account with received_at sees report_delivered after handing off', () => {
        const shipment = buildShipment({
            current_account_id: HOP_B,
            current_holder: { holder_type: 'account', account_id: HOP_B },
            route_chain: {
                hops: [
                    { index: 0, account_id: HOP_A, status: 'completed', received_at: new Date('2026-05-04') },
                    { index: 1, account_id: HOP_B, status: 'active', received_at: null },
                ],
            },
        });
        const action = shipmentsService.resolveShipmentNextAction({
            shipment,
            ...adminContext(HOP_A),
        });
        expect(action?.key).toBe('report_delivered');
    });

    it('pending receiver without received_at does NOT see report_delivered', () => {
        const shipment = buildShipment({
            current_account_id: HOP_A,
            route_chain: {
                hops: [
                    { index: 0, account_id: HOP_A, status: 'active', received_at: new Date() },
                    { index: 1, account_id: HOP_B, status: 'pending', received_at: null },
                ],
            },
        });
        const action = shipmentsService.resolveShipmentNextAction({
            shipment,
            ...adminContext(HOP_B),
        });
        expect(action?.key).not.toBe('report_delivered');
    });

    it('active unreceived receiver (post-reported-transfer) does NOT see report_delivered (sees receive_from_account instead)', () => {
        const action = shipmentsService.resolveShipmentNextAction({
            shipment: buildShipment(),
            ...adminContext(HOP_A),
        });
        expect(action?.key).toBe('receive_from_account');
    });

    it('driver role does NOT surface report_delivered', () => {
        const action = shipmentsService.resolveShipmentNextAction({
            shipment: buildShipment(),
            ...driverContext(ORIGIN_CUSTOMER),
        });
        expect(action?.key).not.toBe('report_delivered');
    });

    it('after origin reports delivered, receiver still sees receive_from_account in next_action cascade', () => {
        // Simulate the post-report state: status=delivered, hop unchanged.
        const shipment = buildShipment({
            current_status: 'delivered',
            current_holder: { holder_type: 'recipient', acquired_at: new Date('2026-05-04') },
        });
        const action = shipmentsService.resolveShipmentNextAction({
            shipment,
            ...adminContext(HOP_A),
        });
        expect(action?.key).toBe('receive_from_account');
    });

    it('status not in_transit excludes report_delivered (parametrized)', () => {
        for (const status of ['created', 'out_for_delivery', 'delivered', 'returned', 'cancelled']) {
            const action = shipmentsService.resolveShipmentNextAction({
                shipment: buildShipment({ current_status: status }),
                ...adminContext(ORIGIN_CUSTOMER),
            });
            // None of these statuses surface report_delivered.
            expect(action?.key).not.toBe('report_delivered');
        }
    });

    // Final-only narrowing: report_delivered must NOT be eligible while a
    // pending downstream route_chain hop still exists. The cascade surfaces
    // report_handover for that shape instead — see the
    // shipments.actions.report-handover.service.test.js suite.
    it('does NOT surface report_delivered when a pending downstream hop still exists (final-only narrowing)', () => {
        const shipment = buildShipment({
            current_status: 'in_transit',
            current_account_id: HOP_A,
            current_holder: { holder_type: 'account', account_id: HOP_A },
            route_chain: {
                hops: [
                    { index: 0, account_id: HOP_A, status: 'active', received_at: null },
                    { index: 1, account_id: '507f1f77bcf86cd799439901', status: 'pending', received_at: null },
                ],
            },
        });
        const action = shipmentsService.resolveShipmentNextAction({
            shipment,
            ...adminContext(ORIGIN_CUSTOMER),
        });
        expect(action?.key).not.toBe('report_delivered');
        expect(action?.key).toBe('report_handover');
    });
});

describe('performReportDeliveredAction', () => {
    function setup(shipmentOverrides = {}) {
        const shipment = buildShipment(shipmentOverrides);
        shipmentsRepository.findById.mockResolvedValue(shipment);
        shipmentsRepository.updateShipmentRouteChain.mockResolvedValue(shipment);
        const recordSpy = jest
            .spyOn(shipmentsService, 'recordShipmentEvent')
            .mockImplementation(async (_id, payload, opts = {}) => {
                // report_delivered intentionally does NOT pass an
                // afterProjectionWrite hook (no route_chain mutation).
                expect(opts.afterProjectionWrite).toBeUndefined();
                return {
                    event: { _id: 'evt_rd', event_type: 'delivered', confirmation_state: 'reported' },
                    projection: {
                        current_status: 'delivered',
                        current_holder: { holder_type: 'recipient', acquired_at: new Date() },
                        current_account_id: HOP_A,
                        last_event_at: new Date(),
                    },
                };
            });
        return { shipment, recordSpy };
    }

    afterEach(() => {
        jest.restoreAllMocks();
    });

    it('records a delivered event with to_holder=recipient when origin reports after stuck transfer', async () => {
        const { recordSpy } = setup();
        const result = await shipmentsService.performReportDeliveredAction(
            SHIPMENT_ID,
            {},
            adminContext(ORIGIN_CUSTOMER)
        );
        expect(recordSpy).toHaveBeenCalledTimes(1);
        const [, payload] = recordSpy.mock.calls[0];
        expect(payload).toEqual(expect.objectContaining({
            event_type: 'delivered',
            to_holder: { holder_type: 'recipient' },
        }));
        // from_holder is current_holder snapshot — typically the unconfirmed receiver's account.
        expect(payload.from_holder).toEqual(expect.objectContaining({
            holder_type: 'account',
            account_id: HOP_A,
        }));
        expect(result.projection.current_status).toBe('delivered');
        // route_chain not mutated by report_delivered.
        expect(shipmentsRepository.updateShipmentRouteChain).not.toHaveBeenCalled();
    });

    it('rejects when active account is the current_account_id (cannot self-report own pending receipt)', async () => {
        setup();
        await expect(
            shipmentsService.performReportDeliveredAction(
                SHIPMENT_ID,
                {},
                adminContext(HOP_A) // HOP_A IS current_account_id
            )
        ).rejects.toThrow('shipment_report_delivered_not_eligible');
    });

    it('rejects when active account has no accepted-custody history', async () => {
        // HOP_B has standing (pending hop) but no received_at and is not origin.
        setup({
            route_chain: {
                hops: [
                    { index: 0, account_id: HOP_A, status: 'active', received_at: null },
                    { index: 1, account_id: HOP_B, status: 'pending', received_at: null },
                ],
            },
        });
        await expect(
            shipmentsService.performReportDeliveredAction(
                SHIPMENT_ID,
                {},
                adminContext(HOP_B)
            )
        ).rejects.toThrow('shipment_report_delivered_not_eligible');
    });

    it('rejects when status is terminal (delivered)', async () => {
        setup({ current_status: 'delivered' });
        await expect(
            shipmentsService.performReportDeliveredAction(
                SHIPMENT_ID,
                {},
                adminContext(ORIGIN_CUSTOMER)
            )
        ).rejects.toThrow('shipment_report_delivered_not_eligible');
    });

    it('rejects driver role with role-specific error', async () => {
        setup();
        await expect(
            shipmentsService.performReportDeliveredAction(
                SHIPMENT_ID,
                {},
                driverContext(ORIGIN_CUSTOMER)
            )
        ).rejects.toThrow('shipment_report_delivered_role_invalid');
    });

    it('rejects a hostile body field', async () => {
        setup();
        await expect(
            shipmentsService.performReportDeliveredAction(
                SHIPMENT_ID,
                { recipient_account_id: 'hostile' },
                adminContext(ORIGIN_CUSTOMER)
            )
        ).rejects.toThrow('shipment_action_field_not_allowed');
    });

    it('does not leak shipment_transfer_to_account_not_eligible when current_holder is missing', async () => {
        // current_holder = null. Without the neutral helper, a missing
        // current_holder would surface the transfer-side error key. The
        // report_delivered orchestrator must surface its own error key.
        setup({ current_holder: null });
        let captured;
        try {
            await shipmentsService.performReportDeliveredAction(
                SHIPMENT_ID,
                {},
                adminContext(ORIGIN_CUSTOMER)
            );
        } catch (err) {
            captured = err;
        }
        expect(captured).toBeDefined();
        expect(captured.message).not.toBe('shipment_transfer_to_account_not_eligible');
        expect(captured.message).toBe('shipment_report_delivered_not_eligible');
    });

    it('rejects when a pending downstream hop still exists (final-only narrowing)', async () => {
        // Multi-hop route with a pending HOP_B downstream — report_delivered
        // is not the right escape hatch here; report_handover is. The
        // orchestrator must therefore reject with the report_delivered
        // not_eligible key (NOT leak the handover key).
        setup({
            current_account_id: HOP_A,
            current_holder: { holder_type: 'account', account_id: HOP_A },
            route_chain: {
                hops: [
                    { index: 0, account_id: HOP_A, status: 'active', received_at: null },
                    { index: 1, account_id: '507f1f77bcf86cd799439901', status: 'pending', received_at: null },
                ],
            },
        });
        await expect(
            shipmentsService.performReportDeliveredAction(
                SHIPMENT_ID,
                {},
                adminContext(ORIGIN_CUSTOMER)
            )
        ).rejects.toThrow('shipment_report_delivered_not_eligible');
    });

    it('preserves receiver hop data after origin reports delivered', async () => {
        const { shipment } = setup();
        await shipmentsService.performReportDeliveredAction(
            SHIPMENT_ID,
            {},
            adminContext(ORIGIN_CUSTOMER)
        );
        // The receiver's hop must remain { active, received_at: null }
        // — report_delivered does not mutate route_chain.
        expect(shipment.route_chain.hops[0]).toEqual(
            expect.objectContaining({
                account_id: HOP_A,
                status: 'active',
                received_at: null,
            })
        );
        expect(shipmentsRepository.updateShipmentRouteChain).not.toHaveBeenCalled();
    });
});
