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

    // V1 pickup_location no-reliance escape hatch. After A reports a
    // transfer toward the final pickup_location account B, projection
    // moves status to `ready_for_pickup` (see projection's
    // applyTransferred). A must STILL be able to use the report_delivered
    // escape hatch from that state — A's ability to report final delivery
    // (e.g., the recipient collected) must not depend on B confirming
    // receipt first. This is the cross-account no-reliance invariant.
    describe('pickup_location escape hatch — A retains report_delivered under ready_for_pickup', () => {
        it('A admin DOES see report_delivered after projection advances pickup_location status to ready_for_pickup', () => {
            const shipment = buildShipment({
                delivery_type: 'pickup_location',
                current_status: 'ready_for_pickup', // projection-advanced state
                current_account_id: HOP_A,
                current_holder: { holder_type: 'account', account_id: HOP_A },
                route_chain: {
                    hops: [{ index: 0, account_id: HOP_A, status: 'active', received_at: null }],
                },
            });
            const action = shipmentsService.resolveShipmentNextAction({
                shipment,
                ...adminContext(ORIGIN_CUSTOMER),
            });
            expect(action?.key).toBe('report_delivered');
        });

        it('to_address equivalent (status=in_transit, same route_chain shape) STILL surfaces report_delivered — to_address behavior unchanged', () => {
            const shipment = buildShipment({
                delivery_type: 'to_address',
                current_status: 'in_transit',
                current_account_id: HOP_A,
                current_holder: { holder_type: 'account', account_id: HOP_A },
                route_chain: {
                    hops: [{ index: 0, account_id: HOP_A, status: 'active', received_at: null }],
                },
            });
            const action = shipmentsService.resolveShipmentNextAction({
                shipment,
                ...adminContext(ORIGIN_CUSTOMER),
            });
            expect(action?.key).toBe('report_delivered');
        });

        it('multi-hop pickup_location with downstream pending hop still surfaces report_handover (non-final state — premature report_delivered blocked)', () => {
            const HOP_C = '507f1f77bcf86cd799439901';
            const shipment = buildShipment({
                delivery_type: 'pickup_location',
                current_status: 'in_transit',
                current_account_id: HOP_A,
                current_holder: { holder_type: 'account', account_id: HOP_A },
                route_chain: {
                    hops: [
                        { index: 0, account_id: HOP_A, status: 'active', received_at: null },
                        { index: 1, account_id: HOP_C, status: 'pending', received_at: null },
                    ],
                },
            });
            const action = shipmentsService.resolveShipmentNextAction({
                shipment,
                ...adminContext(ORIGIN_CUSTOMER),
            });
            // pickup_location does not change report_handover semantics —
            // mid-route advancement still uses it. The "no pending hop"
            // clause keeps non-final states from surfacing report_delivered.
            expect(action?.key).toBe('report_handover');
            expect(action?.key).not.toBe('report_delivered');
        });

        it('A after pickup with pending B downstream still sees transfer_to_account (NOT report_delivered) for pickup_location', () => {
            // Pre-handover state: A is still current, B is the only
            // pending hop. The route still has a pending receiver, so
            // report_delivered is naturally blocked by the "no pending
            // hop" clause; A's surface is the outbound handoff.
            const shipment = buildShipment({
                delivery_type: 'pickup_location',
                current_status: 'in_transit',
                current_account_id: ORIGIN_CUSTOMER,
                current_holder: { holder_type: 'driver', user_id: '507f1f77bcf86cd799439055' },
                route_chain: {
                    hops: [{ index: 0, account_id: HOP_A, status: 'pending', received_at: null }],
                },
            });
            const action = shipmentsService.resolveShipmentNextAction({
                shipment,
                ...adminContext(ORIGIN_CUSTOMER),
            });
            expect(action?.key).toBe('transfer_to_account');
            expect(action?.key).not.toBe('report_delivered');
        });

        it('unrelated account does NOT see report_delivered for pickup_location ready_for_pickup state (no standing → cascade returns null)', () => {
            const UNRELATED = '507f1f77bcf86cd799439abc';
            const shipment = buildShipment({
                delivery_type: 'pickup_location',
                current_status: 'ready_for_pickup',
                current_account_id: HOP_A,
                current_holder: { holder_type: 'account', account_id: HOP_A },
                route_chain: {
                    hops: [{ index: 0, account_id: HOP_A, status: 'active', received_at: null }],
                },
            });
            const action = shipmentsService.resolveShipmentNextAction({
                shipment,
                ...adminContext(UNRELATED),
            });
            // hasAccountStanding is false for an unrelated account, so the
            // resolver returns null at the top of resolveShipmentNextAction.
            expect(action).toBeNull();
        });

        it('orchestrator accepts report_delivered for pickup_location ready_for_pickup and records a delivered event', async () => {
            const shipment = buildShipment({
                delivery_type: 'pickup_location',
                current_status: 'ready_for_pickup',
                current_account_id: HOP_A,
                current_holder: { holder_type: 'account', account_id: HOP_A },
                route_chain: {
                    hops: [{ index: 0, account_id: HOP_A, status: 'active', received_at: null }],
                },
            });
            shipmentsRepository.findById.mockResolvedValue(shipment);
            const recordSpy = jest
                .spyOn(shipmentsService, 'recordShipmentEvent')
                .mockImplementation(async (_id, payload, opts = {}) => {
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
            expect(result.projection.current_status).toBe('delivered');
            jest.restoreAllMocks();
        });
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
