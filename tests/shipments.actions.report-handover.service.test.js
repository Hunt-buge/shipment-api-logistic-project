// V1 escape-hatch — report_handover service-level eligibility, cascade,
// and orchestrator tests. See
// docs/architecture/report-delivered-action-plan.md.
//
// Pickup tests live in tests/shipments.actions.pickup.service.test.js.
// Account-custody cascade tests live in
// tests/shipments.actions.account-custody.service.test.js. Final-only
// report_delivered tests live in
// tests/shipments.actions.report-delivered.service.test.js. This file
// covers ONLY the report_handover surface.

jest.mock('../src/modules/shipments/shipments.repository', () => ({
    findById: jest.fn(),
    updateShipmentRouteChain: jest.fn(),
}));
jest.mock('../src/modules/shipment_packages/shipment_packages.repository', () => ({
    findByShipmentId: jest.fn(),
}));
jest.mock('../src/modules/shipments/events/shipments.events.repository', () => ({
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
const HOP_C = '507f1f77bcf86cd799439803';
const ADMIN_USER = '507f1f77bcf86cd799439011';

function buildShipment(overrides = {}) {
    return {
        _id: SHIPMENT_ID,
        tracking_id: '123456789012',
        current_status: 'in_transit',
        origin_account_id: ORIGIN_CUSTOMER,
        // post-reported-transfer state: HOP_A is the unconfirmed receiver,
        // HOP_B is pending downstream.
        current_account_id: HOP_A,
        current_holder: { holder_type: 'account', account_id: HOP_A },
        route_chain: {
            hops: [
                { index: 0, type: 'account', account_id: HOP_A, status: 'active', received_at: null },
                { index: 1, type: 'account', account_id: HOP_B, status: 'pending', received_at: null },
            ],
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

describe('resolveShipmentNextAction — report_handover cascade', () => {
    it('origin sees report_handover when HOP_A is stuck and HOP_B is pending downstream', () => {
        const action = shipmentsService.resolveShipmentNextAction({
            shipment: buildShipment(),
            ...adminContext(ORIGIN_CUSTOMER),
        });
        expect(action).toEqual({
            key: 'report_handover',
            label: 'Report Handover',
            endpoint: `/shipments/${SHIPMENT_ID}/actions/report-handover`,
            method: 'POST',
            requires: [],
            enabled: true,
            disabled_reason: null,
        });
    });

    it('prior accepted custodian (mid-chain hop with received_at) sees report_handover when next hop is stuck and a pending hop exists after', () => {
        // Three hops: HOP_A completed+received, HOP_B active+null (stuck),
        // HOP_C pending. Active = HOP_A admin.
        const shipment = buildShipment({
            current_account_id: HOP_B,
            current_holder: { holder_type: 'account', account_id: HOP_B },
            route_chain: {
                hops: [
                    { index: 0, type: 'account', account_id: HOP_A, status: 'completed', received_at: new Date('2026-05-04') },
                    { index: 1, type: 'account', account_id: HOP_B, status: 'active', received_at: null },
                    { index: 2, type: 'account', account_id: HOP_C, status: 'pending', received_at: null },
                ],
            },
        });
        const action = shipmentsService.resolveShipmentNextAction({
            shipment,
            ...adminContext(HOP_A),
        });
        expect(action?.key).toBe('report_handover');
    });

    it('does NOT surface report_handover when the active receiver is current_account_id', () => {
        // The stuck receiver HOP_A is itself; it sees Confirm Receipt, not
        // handover.
        const action = shipmentsService.resolveShipmentNextAction({
            shipment: buildShipment(),
            ...adminContext(HOP_A),
        });
        expect(action?.key).toBe('receive_from_account');
    });

    it('does NOT surface report_handover when no pending downstream hop exists (final-only territory)', () => {
        // HOP_B is the last hop and active+null. No downstream pending →
        // report_delivered is the right escape hatch, not handover.
        const shipment = buildShipment({
            current_account_id: HOP_B,
            current_holder: { holder_type: 'account', account_id: HOP_B },
            route_chain: {
                hops: [
                    { index: 0, type: 'account', account_id: HOP_A, status: 'completed', received_at: new Date('2026-05-04') },
                    { index: 1, type: 'account', account_id: HOP_B, status: 'active', received_at: null },
                ],
            },
        });
        const action = shipmentsService.resolveShipmentNextAction({
            shipment,
            ...adminContext(HOP_A),
        });
        expect(action?.key).toBe('report_delivered');
    });

    it('does NOT surface report_handover when active hop has already been received (no stuck receiver)', () => {
        const shipment = buildShipment({
            current_account_id: HOP_A,
            route_chain: {
                hops: [
                    { index: 0, type: 'account', account_id: HOP_A, status: 'active', received_at: new Date('2026-05-04') },
                    { index: 1, type: 'account', account_id: HOP_B, status: 'pending', received_at: null },
                ],
            },
        });
        const action = shipmentsService.resolveShipmentNextAction({
            shipment,
            ...adminContext(ORIGIN_CUSTOMER),
        });
        expect(action?.key).not.toBe('report_handover');
    });

    it('does NOT surface report_handover for an account without accepted-custody history', () => {
        // HOP_C has standing (pending hop) but no accepted custody.
        const shipment = buildShipment({
            route_chain: {
                hops: [
                    { index: 0, type: 'account', account_id: HOP_A, status: 'active', received_at: null },
                    { index: 1, type: 'account', account_id: HOP_B, status: 'pending', received_at: null },
                    { index: 2, type: 'account', account_id: HOP_C, status: 'pending', received_at: null },
                ],
            },
        });
        const action = shipmentsService.resolveShipmentNextAction({
            shipment,
            ...adminContext(HOP_C),
        });
        expect(action?.key).not.toBe('report_handover');
    });

    it('drivers do NOT see report_handover', () => {
        const action = shipmentsService.resolveShipmentNextAction({
            shipment: buildShipment(),
            ...driverContext(ORIGIN_CUSTOMER),
        });
        expect(action?.key).not.toBe('report_handover');
    });

    it('status not in_transit excludes report_handover (parametrized)', () => {
        for (const status of ['created', 'out_for_delivery', 'delivered', 'returned', 'cancelled']) {
            const action = shipmentsService.resolveShipmentNextAction({
                shipment: buildShipment({ current_status: status }),
                ...adminContext(ORIGIN_CUSTOMER),
            });
            expect(action?.key).not.toBe('report_handover');
        }
    });
});

describe('performReportHandoverAction', () => {
    function setup(shipmentOverrides = {}) {
        const shipment = buildShipment(shipmentOverrides);
        shipmentsRepository.findById.mockResolvedValue(shipment);
        shipmentsRepository.updateShipmentRouteChain.mockImplementation(async (_id, hops) => ({
            ...shipment,
            route_chain: { hops },
        }));
        const recordSpy = jest
            .spyOn(shipmentsService, 'recordShipmentEvent')
            .mockImplementation(async (_id, _payload, opts = {}) => {
                if (typeof opts.afterProjectionWrite === 'function') {
                    await opts.afterProjectionWrite({ session: { id: 'mock-session' }, shipment });
                }
                return {
                    event: { _id: 'evt_rh', event_type: 'transferred', confirmation_state: 'reported' },
                    projection: {
                        current_status: 'in_transit',
                        current_holder: { holder_type: 'account', account_id: HOP_B },
                        current_account_id: HOP_B,
                        last_event_at: new Date(),
                    },
                };
            });
        return { shipment, recordSpy };
    }

    afterEach(() => {
        jest.restoreAllMocks();
    });

    it('records a transferred event with to_holder = next pending hop account', async () => {
        const { recordSpy } = setup();
        const result = await shipmentsService.performReportHandoverAction(
            SHIPMENT_ID,
            {},
            adminContext(ORIGIN_CUSTOMER)
        );
        expect(recordSpy).toHaveBeenCalledTimes(1);
        const [, payload] = recordSpy.mock.calls[0];
        expect(payload).toEqual(expect.objectContaining({
            event_type: 'transferred',
            to_holder: { holder_type: 'account', account_id: HOP_B },
        }));
        // from_holder is current_holder snapshot — typically the
        // unconfirmed receiver's account.
        expect(payload.from_holder).toEqual(expect.objectContaining({
            holder_type: 'account',
            account_id: HOP_A,
        }));
        expect(result.projection.current_status).toBe('in_transit');
    });

    it('atomically advances route_chain: stuck active hop → completed (received_at stays null), next pending → active', async () => {
        setup();
        await shipmentsService.performReportHandoverAction(
            SHIPMENT_ID,
            {},
            adminContext(ORIGIN_CUSTOMER)
        );
        const persistedHops = shipmentsRepository.updateShipmentRouteChain.mock.calls[0][1];
        const hopA = persistedHops.find((h) => String(h.account_id) === String(HOP_A));
        expect(hopA.status).toBe('completed');
        expect(hopA.received_at).toBeNull(); // audit evidence preserved
        const hopB = persistedHops.find((h) => String(h.account_id) === String(HOP_B));
        expect(hopB.status).toBe('active');
        expect(hopB.received_at).toBeNull();
    });

    it('rejects when active account is the current_account_id (cannot self-handover own pending receipt)', async () => {
        setup();
        await expect(
            shipmentsService.performReportHandoverAction(
                SHIPMENT_ID,
                {},
                adminContext(HOP_A) // HOP_A IS current_account_id
            )
        ).rejects.toThrow('shipment_report_handover_not_eligible');
    });

    it('rejects when no pending downstream hop exists (final-only territory — use report_delivered instead)', async () => {
        setup({
            current_account_id: HOP_B,
            current_holder: { holder_type: 'account', account_id: HOP_B },
            route_chain: {
                hops: [
                    { index: 0, type: 'account', account_id: HOP_A, status: 'completed', received_at: new Date('2026-05-04') },
                    { index: 1, type: 'account', account_id: HOP_B, status: 'active', received_at: null },
                ],
            },
        });
        await expect(
            shipmentsService.performReportHandoverAction(
                SHIPMENT_ID,
                {},
                adminContext(HOP_A)
            )
        ).rejects.toThrow('shipment_report_handover_not_eligible');
    });

    it('rejects when active account has no accepted-custody history', async () => {
        setup({
            route_chain: {
                hops: [
                    { index: 0, type: 'account', account_id: HOP_A, status: 'active', received_at: null },
                    { index: 1, type: 'account', account_id: HOP_B, status: 'pending', received_at: null },
                    { index: 2, type: 'account', account_id: HOP_C, status: 'pending', received_at: null },
                ],
            },
        });
        await expect(
            shipmentsService.performReportHandoverAction(
                SHIPMENT_ID,
                {},
                adminContext(HOP_C)
            )
        ).rejects.toThrow('shipment_report_handover_not_eligible');
    });

    it('rejects when the active hop is already received (no stuck receiver — falls under transfer flow)', async () => {
        setup({
            current_account_id: HOP_A,
            current_holder: { holder_type: 'account', account_id: HOP_A },
            route_chain: {
                hops: [
                    { index: 0, type: 'account', account_id: HOP_A, status: 'active', received_at: new Date('2026-05-04') },
                    { index: 1, type: 'account', account_id: HOP_B, status: 'pending', received_at: null },
                ],
            },
        });
        await expect(
            shipmentsService.performReportHandoverAction(
                SHIPMENT_ID,
                {},
                adminContext(ORIGIN_CUSTOMER)
            )
        ).rejects.toThrow('shipment_report_handover_not_eligible');
    });

    it('rejects when status is terminal (delivered)', async () => {
        setup({ current_status: 'delivered' });
        await expect(
            shipmentsService.performReportHandoverAction(
                SHIPMENT_ID,
                {},
                adminContext(ORIGIN_CUSTOMER)
            )
        ).rejects.toThrow('shipment_report_handover_not_eligible');
    });

    it('rejects driver role with role-specific error', async () => {
        setup();
        await expect(
            shipmentsService.performReportHandoverAction(
                SHIPMENT_ID,
                {},
                driverContext(ORIGIN_CUSTOMER)
            )
        ).rejects.toThrow('shipment_report_handover_role_invalid');
    });

    it('rejects a hostile body field', async () => {
        setup();
        await expect(
            shipmentsService.performReportHandoverAction(
                SHIPMENT_ID,
                { recipient_account_id: 'hostile' },
                adminContext(ORIGIN_CUSTOMER)
            )
        ).rejects.toThrow('shipment_action_field_not_allowed');
    });

    it('does not leak shipment_transfer_to_account_not_eligible when current_holder is missing', async () => {
        // current_holder = null. The action-neutral helper must surface the
        // handover error key, not the transfer one.
        setup({ current_holder: null });
        let captured;
        try {
            await shipmentsService.performReportHandoverAction(
                SHIPMENT_ID,
                {},
                adminContext(ORIGIN_CUSTOMER)
            );
        } catch (err) {
            captured = err;
        }
        expect(captured).toBeDefined();
        expect(captured.message).not.toBe('shipment_transfer_to_account_not_eligible');
        expect(captured.message).toBe('shipment_report_handover_not_eligible');
    });

    // Drifted route — stale pending hop BEFORE the active-unresolved
    // hop must NOT be the handover target. Both the recorded event's
    // to_holder.account_id AND the route_chain activation must point at
    // the pending hop AFTER the active-unresolved hop (D), not at the
    // stale pending hop at index 0 (C).
    it('targets the next pending hop AFTER the active-unresolved hop, not a stale pending hop at a lower index', async () => {
        const HOP_D = '507f1f77bcf86cd799439804';
        const driftedShipment = buildShipment({
            current_account_id: HOP_B,
            current_holder: { holder_type: 'account', account_id: HOP_B },
            route_chain: {
                hops: [
                    { index: 0, type: 'account', account_id: HOP_C, status: 'pending', received_at: null },
                    { index: 1, type: 'account', account_id: HOP_A, status: 'completed', received_at: new Date('2026-05-04') },
                    { index: 2, type: 'account', account_id: HOP_B, status: 'active', received_at: null },
                    { index: 3, type: 'account', account_id: HOP_D, status: 'pending', received_at: null },
                ],
            },
        });
        shipmentsRepository.findById.mockResolvedValue(driftedShipment);
        shipmentsRepository.updateShipmentRouteChain.mockImplementation(async (_id, hops) => ({
            ...driftedShipment,
            route_chain: { hops },
        }));
        const recordSpy = jest
            .spyOn(shipmentsService, 'recordShipmentEvent')
            .mockImplementation(async (_id, _payload, opts = {}) => {
                if (typeof opts.afterProjectionWrite === 'function') {
                    await opts.afterProjectionWrite({ session: { id: 'mock-session' }, shipment: driftedShipment });
                }
                return {
                    event: { _id: 'evt_rh_d', event_type: 'transferred', confirmation_state: 'reported' },
                    projection: {
                        current_status: 'in_transit',
                        current_account_id: HOP_D,
                        current_holder: { holder_type: 'account', account_id: HOP_D },
                        last_event_at: new Date(),
                    },
                };
            });

        // Cascade resolver also sees the same target as the orchestrator.
        const action = shipmentsService.resolveShipmentNextAction({
            shipment: driftedShipment,
            ...adminContext(HOP_A),
        });
        expect(action?.key).toBe('report_handover');

        await shipmentsService.performReportHandoverAction(
            SHIPMENT_ID,
            {},
            adminContext(HOP_A)
        );

        const [, payload] = recordSpy.mock.calls[0];
        expect(payload.to_holder).toEqual({ holder_type: 'account', account_id: HOP_D });

        const persistedHops = shipmentsRepository.updateShipmentRouteChain.mock.calls[0][1];
        // Stale pending hop at index 0 stays pending.
        expect(persistedHops[0].status).toBe('pending');
        expect(persistedHops[0].account_id).toBe(HOP_C);
        // Stuck active HOP_B is completed; received_at preserved as null.
        expect(persistedHops[2].status).toBe('completed');
        expect(persistedHops[2].received_at).toBeNull();
        // Downstream pending HOP_D is activated.
        expect(persistedHops[3].status).toBe('active');
        expect(persistedHops[3].account_id).toBe(HOP_D);
    });

    // No downstream pending — only stale pending hops BEFORE the active-
    // unresolved hop. Resolver must not surface report_handover, and the
    // orchestrator must reject before calling recordShipmentEvent or
    // touching route_chain.
    it('rejects (and does not record an event or touch route_chain) when no pending hop exists after the active-unresolved hop', async () => {
        const noDownstreamShipment = buildShipment({
            current_account_id: HOP_B,
            current_holder: { holder_type: 'account', account_id: HOP_B },
            route_chain: {
                hops: [
                    { index: 0, type: 'account', account_id: HOP_C, status: 'pending', received_at: null },
                    { index: 1, type: 'account', account_id: HOP_A, status: 'completed', received_at: new Date('2026-05-04') },
                    { index: 2, type: 'account', account_id: HOP_B, status: 'active', received_at: null },
                ],
            },
        });
        shipmentsRepository.findById.mockResolvedValue(noDownstreamShipment);
        const recordSpy = jest
            .spyOn(shipmentsService, 'recordShipmentEvent')
            .mockResolvedValue({ event: {}, projection: {} });

        // Cascade does not surface report_handover for this shape.
        const action = shipmentsService.resolveShipmentNextAction({
            shipment: noDownstreamShipment,
            ...adminContext(HOP_A),
        });
        expect(action?.key).not.toBe('report_handover');

        await expect(
            shipmentsService.performReportHandoverAction(
                SHIPMENT_ID,
                {},
                adminContext(HOP_A)
            )
        ).rejects.toThrow('shipment_report_handover_not_eligible');
        expect(recordSpy).not.toHaveBeenCalled();
        expect(shipmentsRepository.updateShipmentRouteChain).not.toHaveBeenCalled();
    });

    it('idempotency: a retry that runs against the post-state is rejected (active account is no longer eligible)', async () => {
        const { recordSpy } = setup();
        await shipmentsService.performReportHandoverAction(
            SHIPMENT_ID,
            {},
            adminContext(ORIGIN_CUSTOMER)
        );
        expect(recordSpy).toHaveBeenCalledTimes(1);

        // Simulate the post-handover state: HOP_A completed (received_at
        // null), HOP_B now active+null. Re-applying the same advance must
        // not produce a second event.
        const persistedHops = shipmentsRepository.updateShipmentRouteChain.mock.calls[0][1];
        const advancedShipment = buildShipment({
            current_account_id: HOP_B,
            current_holder: { holder_type: 'account', account_id: HOP_B },
            route_chain: { hops: persistedHops },
        });
        shipmentsRepository.findById.mockResolvedValue(advancedShipment);

        // Origin retries — but now there's no further pending hop after HOP_B.
        // Eligibility's expected-receiver check fails → throws. No second event.
        await expect(
            shipmentsService.performReportHandoverAction(
                SHIPMENT_ID,
                {},
                adminContext(ORIGIN_CUSTOMER)
            )
        ).rejects.toThrow('shipment_report_handover_not_eligible');
        expect(recordSpy).toHaveBeenCalledTimes(1);
    });
});
