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

// Slice 1 — regular/off-platform partner outcome report (Path B).
//
// Resolver and orchestrator must surface and accept `report_delivered`
// for a partner-held shipment after `transfer_to_partner`. The label
// varies by `delivery_type` (`Report Delivered` for to_address,
// `Report Collected` for pickup_location) but the key, endpoint, and
// recorded event_type remain identical across the two branches. This
// suite pins the partner branch explicitly so a future cascade refactor
// cannot collapse the two predicates by accident. See
// docs/architecture/regular-partner-360-completion-plan.md.
describe('Slice 1 — regular partner outcome report (Path B)', () => {
    const SLICE_PARTNER_ID = '507f1f77bcf86cd799439701';
    const SLICE_DRIVER_USER_ID = '507f1f77bcf86cd799439055';

    function buildPartnerHeldShipment(overrides = {}) {
        // Post-transfer_to_partner state: current controller A still
        // owns the shipment, off-platform partner is holding the parcel.
        return {
            _id: SHIPMENT_ID,
            tracking_id: '123456789030',
            current_status: 'in_transit',
            origin_account_id: ORIGIN_CUSTOMER,
            current_account_id: ORIGIN_CUSTOMER,
            current_holder: {
                holder_type: 'partner',
                partner_id: SLICE_PARTNER_ID,
                acquired_at: new Date('2026-05-05T01:00:00Z'),
            },
            route_chain: { hops: [] },
            partner_id: SLICE_PARTNER_ID,
            delivery_type: 'to_address',
            ...overrides,
        };
    }

    describe('resolveShipmentNextAction — partner-held cascade', () => {
        it('to_address partner-held + admin sees report_delivered with label "Report Delivered"', () => {
            const action = shipmentsService.resolveShipmentNextAction({
                shipment: buildPartnerHeldShipment(),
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

        it('to_address partner-held + operations sees report_delivered with label "Report Delivered"', () => {
            const action = shipmentsService.resolveShipmentNextAction({
                shipment: buildPartnerHeldShipment(),
                account: { _id: ORIGIN_CUSTOMER, account_type: 'logistics' },
                user: { user_id: ADMIN_USER },
                userRoles: [],
                activeMembership: { role: 'operations' },
            });
            expect(action?.key).toBe('report_delivered');
            expect(action?.label).toBe('Report Delivered');
        });

        it('pickup_location partner-held + admin sees report_delivered with label "Report Collected"', () => {
            const action = shipmentsService.resolveShipmentNextAction({
                shipment: buildPartnerHeldShipment({ delivery_type: 'pickup_location' }),
                ...adminContext(ORIGIN_CUSTOMER),
            });
            expect(action).toEqual({
                key: 'report_delivered',
                label: 'Report Collected',
                endpoint: `/shipments/${SHIPMENT_ID}/actions/report-delivered`,
                method: 'POST',
                requires: [],
            });
        });

        // Optional coverage from the review: operations actor on the
        // pickup_location partner-held shape gets the same role-aware
        // treatment as admin and the same `Report Collected` label
        // override. Pins symmetry between admin and operations on the
        // collection branch.
        it('pickup_location partner-held + operations sees report_delivered with label "Report Collected"', () => {
            const action = shipmentsService.resolveShipmentNextAction({
                shipment: buildPartnerHeldShipment({ delivery_type: 'pickup_location' }),
                account: { _id: ORIGIN_CUSTOMER, account_type: 'logistics' },
                user: { user_id: ADMIN_USER },
                userRoles: [],
                activeMembership: { role: 'operations' },
            });
            expect(action?.key).toBe('report_delivered');
            expect(action?.label).toBe('Report Collected');
        });

        it('driver context after partner handoff returns null (no driver outcome action)', () => {
            const action = shipmentsService.resolveShipmentNextAction({
                shipment: buildPartnerHeldShipment(),
                ...driverContext(ORIGIN_CUSTOMER),
            });
            expect(action).toBeNull();
        });

        it('non-current account with no standing returns null', () => {
            const UNRELATED = '507f1f77bcf86cd799439abc';
            const action = shipmentsService.resolveShipmentNextAction({
                shipment: buildPartnerHeldShipment(),
                ...adminContext(UNRELATED),
            });
            // No standing → resolver short-circuits at the top.
            expect(action).toBeNull();
        });

        it('does NOT fire when current_holder.partner_id mismatches shipment.partner_id', () => {
            const action = shipmentsService.resolveShipmentNextAction({
                shipment: buildPartnerHeldShipment({
                    current_holder: {
                        holder_type: 'partner',
                        partner_id: '507f1f77bcf86cd799439999',
                        acquired_at: new Date(),
                    },
                }),
                ...adminContext(ORIGIN_CUSTOMER),
            });
            expect(action?.key).not.toBe('report_delivered');
        });

        it('does NOT fire while current_holder is still a driver (pre-handoff state surfaces transfer_to_partner instead)', () => {
            const action = shipmentsService.resolveShipmentNextAction({
                shipment: buildPartnerHeldShipment({
                    current_holder: { holder_type: 'driver', user_id: SLICE_DRIVER_USER_ID },
                }),
                ...adminContext(ORIGIN_CUSTOMER),
            });
            expect(action?.key).toBe('transfer_to_partner');
        });

        it('does NOT fire when route_chain has any hop (linked-partner traceability — account-handoff cascade owns the next step)', () => {
            const action = shipmentsService.resolveShipmentNextAction({
                shipment: buildPartnerHeldShipment({
                    route_chain: {
                        hops: [{ index: 0, account_id: HOP_B, status: 'pending', received_at: null }],
                    },
                }),
                ...adminContext(ORIGIN_CUSTOMER),
            });
            expect(action?.key).not.toBe('report_delivered');
        });

        it('partner-held + status delivered returns null (terminal — second submit is naturally ineligible)', () => {
            const action = shipmentsService.resolveShipmentNextAction({
                shipment: buildPartnerHeldShipment({
                    current_status: 'delivered',
                    current_holder: { holder_type: 'recipient', acquired_at: new Date() },
                }),
                ...adminContext(ORIGIN_CUSTOMER),
            });
            expect(action).toBeNull();
        });

        // Reviewer finding 1: a Shanoo account with shipment standing
        // but NOT current control must be denied the regular partner
        // outcome report. Standing here comes from a non-cancelled
        // `completed` hop (HOP_B). The hop's `received_at` is null —
        // the post-report_handover audit shape — so HOP_B does NOT
        // have accepted custody history, which keeps Path A out of
        // play. Receive cascades are also out: Path A receive needs
        // an `active` hop, Path B receive needs HOP_B to be the first
        // pending hop. Path B (regular partner outcome report) rejects
        // on both `isCurrentControllingAccount(HOP_B) === false` AND
        // the empty-hops requirement; the relevant clause for this
        // test is current-control. Combined result: resolver returns
        // null.
        it('standing-but-not-current account is denied the partner outcome report (resolver returns null)', () => {
            const shipment = buildPartnerHeldShipment({
                current_account_id: ORIGIN_CUSTOMER,
                route_chain: {
                    hops: [{ index: 0, account_id: HOP_B, status: 'completed', received_at: null }],
                },
            });
            const action = shipmentsService.resolveShipmentNextAction({
                shipment,
                ...adminContext(HOP_B),
            });
            expect(action).toBeNull();
        });

        // Reviewer finding 2: any non-empty `route_chain.hops` must
        // block the regular partner branch — including the all-
        // cancelled-hops shape, which is the trickiest case (cancelled
        // hops grant no standing of their own, so the only thing they
        // do is signal "this shipment was wired with a route chain at
        // some point"). The Path B predicate's `hops.length > 0` clause
        // mirrors `isTransferToPartnerEligible`'s strictness and must
        // reject this shape. The active actor here is the current
        // controlling account (ORIGIN_CUSTOMER), which has standing
        // through `current_account_id`; cancelled hops do NOT grant
        // standing on their own. Path A also rejects (the actor is
        // current → fails `!isCurrentControllingAccount`).
        it('all-cancelled route_chain.hops blocks the partner outcome report (resolver returns null)', () => {
            const shipment = buildPartnerHeldShipment({
                route_chain: {
                    hops: [
                        { index: 0, account_id: HOP_A, status: 'cancelled', received_at: null },
                        { index: 1, account_id: HOP_B, status: 'cancelled', received_at: null },
                    ],
                },
            });
            const action = shipmentsService.resolveShipmentNextAction({
                shipment,
                ...adminContext(ORIGIN_CUSTOMER),
            });
            expect(action).toBeNull();
        });
    });

    describe('performReportDeliveredAction — partner-held orchestrator', () => {
        function setupPartner(shipmentOverrides = {}) {
            const shipment = buildPartnerHeldShipment(shipmentOverrides);
            shipmentsRepository.findById.mockResolvedValue(shipment);
            shipmentsRepository.updateShipmentRouteChain.mockResolvedValue(shipment);
            const recordSpy = jest
                .spyOn(shipmentsService, 'recordShipmentEvent')
                .mockImplementation(async (_id, _payload, opts = {}) => {
                    // Partner outcome report does NOT mutate route_chain
                    // — no afterProjectionWrite hook should be passed.
                    expect(opts.afterProjectionWrite).toBeUndefined();
                    return {
                        event: {
                            _id: 'evt_rd_partner',
                            event_type: 'delivered',
                            confirmation_state: 'reported',
                        },
                        projection: {
                            current_status: 'delivered',
                            current_holder: { holder_type: 'recipient', acquired_at: new Date() },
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

        it('records a delivered event with from_holder=partner and to_holder=recipient', async () => {
            const { recordSpy } = setupPartner();
            await shipmentsService.performReportDeliveredAction(
                SHIPMENT_ID,
                {},
                adminContext(ORIGIN_CUSTOMER)
            );
            expect(recordSpy).toHaveBeenCalledTimes(1);
            const [, payload] = recordSpy.mock.calls[0];
            expect(payload.event_type).toBe('delivered');
            expect(payload.from_holder).toEqual(expect.objectContaining({
                holder_type: 'partner',
                partner_id: SLICE_PARTNER_ID,
            }));
            expect(payload.to_holder).toEqual({ holder_type: 'recipient' });
        });

        it('preserves route_chain, current_account_id, and partner_id (no mutations)', async () => {
            const { shipment, recordSpy } = setupPartner();
            const result = await shipmentsService.performReportDeliveredAction(
                SHIPMENT_ID,
                {},
                adminContext(ORIGIN_CUSTOMER)
            );
            // route_chain advance helper is never called.
            expect(shipmentsRepository.updateShipmentRouteChain).not.toHaveBeenCalled();
            // recordShipmentEvent receives no afterProjectionWrite hook
            // (asserted inside the spy implementation as well).
            const [, , opts] = recordSpy.mock.calls[0];
            expect(opts.afterProjectionWrite).toBeUndefined();
            // Projection result mirrors the partner-held shape — current
            // account preserved, partner_id preserved, status delivered.
            expect(result.projection.current_account_id).toBe(shipment.current_account_id);
            expect(shipment.partner_id).toBe(SLICE_PARTNER_ID);
            expect(result.projection.current_status).toBe('delivered');
        });

        it('rejects driver role with role-specific error', async () => {
            setupPartner();
            await expect(
                shipmentsService.performReportDeliveredAction(
                    SHIPMENT_ID,
                    {},
                    driverContext(ORIGIN_CUSTOMER)
                )
            ).rejects.toThrow('shipment_report_delivered_role_invalid');
        });

        it('rejects a hostile body field with the shared error key', async () => {
            setupPartner();
            await expect(
                shipmentsService.performReportDeliveredAction(
                    SHIPMENT_ID,
                    { partner_id: 'hostile' },
                    adminContext(ORIGIN_CUSTOMER)
                )
            ).rejects.toThrow('shipment_action_field_not_allowed');
        });

        it('rejects when status is no longer in_transit (second submit after delivered)', async () => {
            setupPartner({
                current_status: 'delivered',
                current_holder: { holder_type: 'recipient', acquired_at: new Date() },
            });
            await expect(
                shipmentsService.performReportDeliveredAction(
                    SHIPMENT_ID,
                    {},
                    adminContext(ORIGIN_CUSTOMER)
                )
            ).rejects.toThrow('shipment_report_delivered_not_eligible');
        });

        it('rejects with the SAME not-eligible error key as Path A when the shape does not match either predicate', async () => {
            // Holder is still a driver — Path A predicate is false
            // (current controller) AND Path B predicate is false
            // (holder is not partner). Orchestrator must throw the
            // shared error key, not invent a partner-specific one.
            setupPartner({
                current_holder: { holder_type: 'driver', user_id: SLICE_DRIVER_USER_ID },
            });
            await expect(
                shipmentsService.performReportDeliveredAction(
                    SHIPMENT_ID,
                    {},
                    adminContext(ORIGIN_CUSTOMER)
                )
            ).rejects.toThrow('shipment_report_delivered_not_eligible');
        });

        it('still uses neutral error key when current_holder is missing', async () => {
            setupPartner({ current_holder: null });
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
            expect(captured?.message).toBe('shipment_report_delivered_not_eligible');
        });

        // Reviewer finding 1 (orchestrator side): a non-current account
        // with shipment standing must be rejected with the shared
        // `shipment_report_delivered_not_eligible` key — not an
        // event_no_standing 403 (HOP_B has standing through the
        // completed hop) and not a partner-specific not-eligible
        // vocabulary. Mirrors the resolver-level shape above (completed
        // hop without received_at — post-report_handover audit shape).
        it('rejects a standing-but-not-current account with the shared not-eligible error key', async () => {
            setupPartner({
                current_account_id: ORIGIN_CUSTOMER,
                route_chain: {
                    hops: [{ index: 0, account_id: HOP_B, status: 'completed', received_at: null }],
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

        // Reviewer finding 2 (orchestrator side): an all-cancelled
        // route_chain.hops shape must be rejected by the orchestrator
        // with the shared `shipment_report_delivered_not_eligible` key.
        // The active actor is the current controller (origin) so
        // standing passes — the rejection must come from the predicate
        // disjunction, not from the standing gate.
        it('rejects all-cancelled route_chain.hops with the shared not-eligible error key', async () => {
            setupPartner({
                route_chain: {
                    hops: [
                        { index: 0, account_id: HOP_A, status: 'cancelled', received_at: null },
                        { index: 1, account_id: HOP_B, status: 'cancelled', received_at: null },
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
    });
});
