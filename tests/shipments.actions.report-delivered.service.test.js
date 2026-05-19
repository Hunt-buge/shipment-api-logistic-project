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

const { mapReadableMessage } = require('../src/utils/responseMessages');
const messageKeys = require('../src/config/messageKeys.shared.json');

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
            hops: [{ index: 0, type: 'account', account_id: HOP_A, status: 'active', received_at: null }],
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
            label: mapReadableMessage(messageKeys.shipmentAction.reportDelivered),
            endpoint: `/shipments/${SHIPMENT_ID}/actions/report-delivered`,
            method: 'POST',
            requires: [],
            enabled: true,
            disabled_reason: null,
        });
    });

    it('route_chain account with received_at sees report_delivered after handing off', () => {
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

    it('pending receiver without received_at does NOT see report_delivered', () => {
        const shipment = buildShipment({
            current_account_id: HOP_A,
            route_chain: {
                hops: [
                    { index: 0, type: 'account', account_id: HOP_A, status: 'active', received_at: new Date() },
                    { index: 1, type: 'account', account_id: HOP_B, status: 'pending', received_at: null },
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
                    { index: 0, type: 'account', account_id: HOP_A, status: 'active', received_at: null },
                    { index: 1, type: 'account', account_id: '507f1f77bcf86cd799439901', status: 'pending', received_at: null },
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

    // V1 collection_location no-reliance escape hatch. After A reports a
    // transfer toward the final collection_location account B, projection
    // moves status to `ready_for_collection` (see projection's
    // applyTransferred). A must STILL be able to use the report_delivered
    // escape hatch from that state — A's ability to report final delivery
    // (e.g., the recipient collected) must not depend on B confirming
    // receipt first. This is the cross-account no-reliance invariant.
    describe('collection_location escape hatch — A retains report_delivered under ready_for_collection', () => {
        it('A admin DOES see report_delivered after projection advances collection_location status to ready_for_collection', () => {
            const shipment = buildShipment({
                delivery_type: 'collection_location',
                current_status: 'ready_for_collection', // projection-advanced state
                current_account_id: HOP_A,
                current_holder: { holder_type: 'account', account_id: HOP_A },
                route_chain: {
                    hops: [{ index: 0, type: 'account', account_id: HOP_A, status: 'active', received_at: null }],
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
                    hops: [{ index: 0, type: 'account', account_id: HOP_A, status: 'active', received_at: null }],
                },
            });
            const action = shipmentsService.resolveShipmentNextAction({
                shipment,
                ...adminContext(ORIGIN_CUSTOMER),
            });
            expect(action?.key).toBe('report_delivered');
        });

        it('multi-hop collection_location with downstream pending hop still surfaces report_handover (non-final state — premature report_delivered blocked)', () => {
            const HOP_C = '507f1f77bcf86cd799439901';
            const shipment = buildShipment({
                delivery_type: 'collection_location',
                current_status: 'in_transit',
                current_account_id: HOP_A,
                current_holder: { holder_type: 'account', account_id: HOP_A },
                route_chain: {
                    hops: [
                        { index: 0, type: 'account', account_id: HOP_A, status: 'active', received_at: null },
                        { index: 1, type: 'account', account_id: HOP_C, status: 'pending', received_at: null },
                    ],
                },
            });
            const action = shipmentsService.resolveShipmentNextAction({
                shipment,
                ...adminContext(ORIGIN_CUSTOMER),
            });
            // collection_location does not change report_handover semantics —
            // mid-route advancement still uses it. The "no pending hop"
            // clause keeps non-final states from surfacing report_delivered.
            expect(action?.key).toBe('report_handover');
            expect(action?.key).not.toBe('report_delivered');
        });

        it('A after pickup with pending B downstream still sees transfer_to_account (NOT report_delivered) for collection_location', () => {
            // Pre-handover state: A is still current, B is the only
            // pending hop. The route still has a pending receiver, so
            // report_delivered is naturally blocked by the "no pending
            // hop" clause; A's surface is the outbound handoff.
            const shipment = buildShipment({
                delivery_type: 'collection_location',
                current_status: 'in_transit',
                current_account_id: ORIGIN_CUSTOMER,
                current_holder: { holder_type: 'driver', user_id: '507f1f77bcf86cd799439055' },
                route_chain: {
                    hops: [{ index: 0, type: 'account', account_id: HOP_A, status: 'pending', received_at: null }],
                },
            });
            const action = shipmentsService.resolveShipmentNextAction({
                shipment,
                ...adminContext(ORIGIN_CUSTOMER),
            });
            expect(action?.key).toBe('transfer_to_account');
            expect(action?.key).not.toBe('report_delivered');
        });

        it('unrelated account does NOT see report_delivered for collection_location ready_for_collection state (no standing → cascade returns null)', () => {
            const UNRELATED = '507f1f77bcf86cd799439abc';
            const shipment = buildShipment({
                delivery_type: 'collection_location',
                current_status: 'ready_for_collection',
                current_account_id: HOP_A,
                current_holder: { holder_type: 'account', account_id: HOP_A },
                route_chain: {
                    hops: [{ index: 0, type: 'account', account_id: HOP_A, status: 'active', received_at: null }],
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

        it('orchestrator accepts report_delivered for collection_location ready_for_collection and records a delivered event', async () => {
            const shipment = buildShipment({
                delivery_type: 'collection_location',
                current_status: 'ready_for_collection',
                current_account_id: HOP_A,
                current_holder: { holder_type: 'account', account_id: HOP_A },
                route_chain: {
                    hops: [{ index: 0, type: 'account', account_id: HOP_A, status: 'active', received_at: null }],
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

// SHA-10 Slice 2 — off-platform partner collection close-out. After
// transfer_to_partner to the terminal collection_partner_id partner,
// projection moves the shipment to `ready_for_collection`. The
// controlling account closes it out via the SAME report_delivered
// action/endpoint; next_action flips the label to Report Collected
// from the backend `reportCollected` message key. The off-platform
// partner is a custody point, never an actor.
describe('collection_partner Report Collection close-out (report_delivered Path B at ready_for_collection)', () => {
    const COLLECTION_PARTNER = '507f1f77bcf86cd799439777';

    function buildPartnerCollectionReady(overrides = {}) {
        return buildShipment({
            delivery_type: 'collection_location',
            collection_partner_id: COLLECTION_PARTNER,
            current_status: 'ready_for_collection',
            current_account_id: HOP_A,
            current_holder: { holder_type: 'partner', partner_id: COLLECTION_PARTNER },
            route_chain: {
                hops: [{ index: 0, type: 'partner', partner_id: COLLECTION_PARTNER, status: 'active' }],
            },
            ...overrides,
        });
    }

    it('controlling account sees Report Collection (report_delivered key, reportCollected label) at ready_for_collection', () => {
        const action = shipmentsService.resolveShipmentNextAction({
            shipment: buildPartnerCollectionReady(),
            ...adminContext(HOP_A),
        });
        expect(action?.key).toBe('report_delivered');
        // Label comes from the backend message-key path, not hardcoded.
        expect(action?.label).toBe(
            mapReadableMessage(messageKeys.shipmentAction.reportCollected),
        );
        // It is NOT Confirm Collection.
        expect(action?.key).not.toBe('confirm_collection');
    });

    it('regular partner outcome at in_transit is unchanged (to_address still report_delivered, not reportCollected)', () => {
        const action = shipmentsService.resolveShipmentNextAction({
            shipment: buildPartnerCollectionReady({
                delivery_type: 'to_address',
                current_status: 'in_transit',
            }),
            ...adminContext(HOP_A),
        });
        expect(action?.key).toBe('report_delivered');
        expect(action?.label).toBe(
            mapReadableMessage(messageKeys.shipmentAction.reportDelivered),
        );
    });

    it('an unrelated account does NOT see report_delivered for the partner collection-ready shipment', () => {
        const action = shipmentsService.resolveShipmentNextAction({
            shipment: buildPartnerCollectionReady(),
            ...adminContext('507f1f77bcf86cd799439abc'),
        });
        expect(action).toBeNull();
    });

    it('orchestrator: controlling account closes out → records a delivered/recipient event', async () => {
        shipmentsRepository.findById.mockResolvedValue(buildPartnerCollectionReady());
        const recordSpy = jest
            .spyOn(shipmentsService, 'recordShipmentEvent')
            .mockResolvedValue({
                event: { _id: 'evt_rc', event_type: 'delivered', confirmation_state: 'reported' },
                projection: {
                    current_status: 'delivered',
                    current_holder: { holder_type: 'recipient', acquired_at: new Date() },
                    current_account_id: HOP_A,
                    last_event_at: new Date(),
                },
            });
        const result = await shipmentsService.performReportDeliveredAction(
            SHIPMENT_ID,
            {},
            adminContext(HOP_A),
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

    it('an account with no standing on the shipment cannot execute the close-out (fail-closed)', async () => {
        // The off-platform partner is not an account and can never call
        // the endpoint; the closest representable actor is an unrelated
        // account, which is rejected fail-closed before eligibility is
        // even evaluated.
        shipmentsRepository.findById.mockResolvedValue(buildPartnerCollectionReady());
        await expect(shipmentsService.performReportDeliveredAction(
            SHIPMENT_ID,
            {},
            adminContext('507f1f77bcf86cd799439abc'),
        )).rejects.toThrow('shipment_event_no_standing');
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
                    { index: 0, type: 'account', account_id: HOP_A, status: 'active', received_at: null },
                    { index: 1, type: 'account', account_id: HOP_B, status: 'pending', received_at: null },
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
                    { index: 0, type: 'account', account_id: HOP_A, status: 'active', received_at: null },
                    { index: 1, type: 'account', account_id: '507f1f77bcf86cd799439901', status: 'pending', received_at: null },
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
// `Report Collected` for collection_location) but the key, endpoint, and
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
        // The route_chain carries the typed partner hop in `active`
        // status (the post-handoff state); top-level partner_id stays
        // null because typed partner hops are the only routing truth.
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
            route_chain: {
                hops: [
                    { index: 0, type: 'partner', partner_id: SLICE_PARTNER_ID, status: 'active', received_at: null },
                ],
            },
            partner_id: null,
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
                label: mapReadableMessage(messageKeys.shipmentAction.reportDelivered),
                endpoint: `/shipments/${SHIPMENT_ID}/actions/report-delivered`,
                method: 'POST',
                requires: [],
                enabled: true,
                disabled_reason: null,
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
            expect(action?.label).toBe(mapReadableMessage(messageKeys.shipmentAction.reportDelivered));
        });

        // SHA-10 Slice 2: an off-platform partner collection target must
        // NOT close out directly from `in_transit`. It must flow through
        // transfer_to_partner -> ready_for_collection -> Report
        // Collection. The legacy direct `collection_location` +
        // partner-held + `in_transit` -> report_delivered path is gone.
        it('collection_location partner-held + in_transit does NOT surface report_delivered (no legacy direct close-out)', () => {
            const action = shipmentsService.resolveShipmentNextAction({
                shipment: buildPartnerHeldShipment({ delivery_type: 'collection_location' }),
                ...adminContext(ORIGIN_CUSTOMER),
            });
            expect(action?.key).not.toBe('report_delivered');
        });

        it('collection_location partner-held + in_transit is not report_delivered for operations either', () => {
            const action = shipmentsService.resolveShipmentNextAction({
                shipment: buildPartnerHeldShipment({ delivery_type: 'collection_location' }),
                account: { _id: ORIGIN_CUSTOMER, account_type: 'logistics' },
                user: { user_id: ADMIN_USER },
                userRoles: [],
                activeMembership: { role: 'operations' },
            });
            expect(action?.key).not.toBe('report_delivered');
        });

        // The valid collection close-out: AFTER the projection
        // terminal-partner auto-transition to `ready_for_collection`,
        // with the held partner equal to the recipient
        // `collection_partner_id`, the controlling account sees
        // report_delivered relabeled "Report Collected".
        it('collection_location partner-held + ready_for_collection + matching collection_partner_id sees Report Collected', () => {
            const action = shipmentsService.resolveShipmentNextAction({
                shipment: buildPartnerHeldShipment({
                    delivery_type: 'collection_location',
                    current_status: 'ready_for_collection',
                    collection_partner_id: SLICE_PARTNER_ID,
                }),
                ...adminContext(ORIGIN_CUSTOMER),
            });
            expect(action).toEqual({
                key: 'report_delivered',
                label: mapReadableMessage(messageKeys.shipmentAction.reportCollected),
                endpoint: `/shipments/${SHIPMENT_ID}/actions/report-delivered`,
                method: 'POST',
                requires: [],
                enabled: true,
                disabled_reason: null,
            });
        });

        it('collection_location partner-held + ready_for_collection WITHOUT collection_partner_id is not eligible', () => {
            const action = shipmentsService.resolveShipmentNextAction({
                shipment: buildPartnerHeldShipment({
                    delivery_type: 'collection_location',
                    current_status: 'ready_for_collection',
                }),
                ...adminContext(ORIGIN_CUSTOMER),
            });
            expect(action?.key).not.toBe('report_delivered');
        });

        it('collection_location partner-held + ready_for_collection with NON-matching collection_partner_id is not eligible', () => {
            const action = shipmentsService.resolveShipmentNextAction({
                shipment: buildPartnerHeldShipment({
                    delivery_type: 'collection_location',
                    current_status: 'ready_for_collection',
                    collection_partner_id: '507f1f77bcf86cd799439999',
                }),
                ...adminContext(ORIGIN_CUSTOMER),
            });
            expect(action?.key).not.toBe('report_delivered');
        });

        // P1: eligibility must defend the terminal-route invariant
        // itself. A `ready_for_collection` + matching-partner-holder
        // shape with a later pending hop of ANY type is NOT terminal and
        // must be rejected at BOTH the next_action and the direct action
        // execution layers — never trusting create/projection to have
        // prevented the shape, and never using an account-only route
        // helper that a later pending location/partner hop defeats.
        describe('non-terminal partner route is rejected (terminal-route invariant defended)', () => {
            function malformed(laterHop) {
                return buildPartnerHeldShipment({
                    delivery_type: 'collection_location',
                    current_status: 'ready_for_collection',
                    collection_partner_id: SLICE_PARTNER_ID,
                    route_chain: {
                        hops: [
                            { index: 0, type: 'partner', partner_id: SLICE_PARTNER_ID, status: 'active', received_at: null },
                            laterHop,
                        ],
                    },
                });
            }

            const cases = [
                ['later pending location hop', { index: 1, type: 'location', account_id: HOP_B, location_id: '507f1f77bcf86cd799439aa1', status: 'pending' }],
                ['later pending different partner hop', { index: 1, type: 'partner', partner_id: '507f1f77bcf86cd799439aa2', status: 'pending' }],
                ['later pending account hop', { index: 1, type: 'account', account_id: HOP_B, status: 'pending', received_at: null }],
            ];

            for (const [name, laterHop] of cases) {
                it(`next_action does NOT surface report_delivered with a ${name}`, () => {
                    const action = shipmentsService.resolveShipmentNextAction({
                        shipment: malformed(laterHop),
                        ...adminContext(ORIGIN_CUSTOMER),
                    });
                    expect(action?.key).not.toBe('report_delivered');
                });

                it(`direct action execution rejects with a ${name}`, async () => {
                    shipmentsRepository.findById.mockResolvedValue(malformed(laterHop));
                    await expect(shipmentsService.performReportDeliveredAction(
                        SHIPMENT_ID,
                        {},
                        adminContext(ORIGIN_CUSTOMER),
                    )).rejects.toThrow('shipment_report_delivered_not_eligible');
                });
            }

            it('the valid terminal partner route still executes the close-out', async () => {
                shipmentsRepository.findById.mockResolvedValue(buildPartnerHeldShipment({
                    delivery_type: 'collection_location',
                    current_status: 'ready_for_collection',
                    collection_partner_id: SLICE_PARTNER_ID,
                }));
                const recordSpy = jest
                    .spyOn(shipmentsService, 'recordShipmentEvent')
                    .mockResolvedValue({
                        event: { _id: 'evt_rc', event_type: 'delivered', confirmation_state: 'reported' },
                        projection: {
                            current_status: 'delivered',
                            current_holder: { holder_type: 'recipient', acquired_at: new Date() },
                            current_account_id: ORIGIN_CUSTOMER,
                            last_event_at: new Date(),
                        },
                    });
                const result = await shipmentsService.performReportDeliveredAction(
                    SHIPMENT_ID,
                    {},
                    adminContext(ORIGIN_CUSTOMER),
                );
                expect(recordSpy).toHaveBeenCalledTimes(1);
                expect(result.projection.current_status).toBe('delivered');
                jest.restoreAllMocks();
            });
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

        it('does NOT fire when current_holder.partner_id does not match the active route-chain partner hop', () => {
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
            // Pre-handoff: partner hop is pending (the route's next
            // step), current_holder is the driver who picked up the
            // parcel. transfer_to_partner is the correct action.
            const action = shipmentsService.resolveShipmentNextAction({
                shipment: buildPartnerHeldShipment({
                    current_holder: { holder_type: 'driver', user_id: SLICE_DRIVER_USER_ID },
                    route_chain: {
                        hops: [
                            { index: 0, type: 'partner', partner_id: SLICE_PARTNER_ID, status: 'pending' },
                        ],
                    },
                }),
                ...adminContext(ORIGIN_CUSTOMER),
            });
            expect(action?.key).toBe('transfer_to_partner');
        });

        it('does NOT fire when route_chain has a non-cancelled hop (account-backed routing owns the next step)', () => {
            const action = shipmentsService.resolveShipmentNextAction({
                shipment: buildPartnerHeldShipment({
                    route_chain: {
                        hops: [{ index: 0, type: 'account', account_id: HOP_B, status: 'pending', received_at: null }],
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
                    hops: [{ index: 0, type: 'account', account_id: HOP_B, status: 'completed', received_at: null }],
                },
            });
            const action = shipmentsService.resolveShipmentNextAction({
                shipment,
                ...adminContext(HOP_B),
            });
            expect(action).toBeNull();
        });

        // Earlier cancelled account hops grant no active route
        // standing. A partner-held typed-route shipment where the
        // active partner hop sits after a cancelled account hop still
        // surfaces the partner outcome report for the current
        // controlling account — the post-handoff truth is the active
        // typed partner hop.
        it('an earlier cancelled account hop does NOT suppress the partner outcome report', () => {
            const shipment = buildPartnerHeldShipment({
                route_chain: {
                    hops: [
                        { index: 0, type: 'account', account_id: HOP_A, status: 'cancelled', received_at: null },
                        { index: 1, type: 'partner', partner_id: SLICE_PARTNER_ID, status: 'active', received_at: null },
                    ],
                },
            });
            const action = shipmentsService.resolveShipmentNextAction({
                shipment,
                ...adminContext(ORIGIN_CUSTOMER),
            });
            expect(action?.key).toBe('report_delivered');
        });

        // Negative complement: the post-handoff truth requires an
        // ACTIVE typed partner hop matching `current_holder.partner_id`.
        // A route chain without an active partner hop (only an account
        // hop) means there is no typed-route partner outcome to report,
        // and the predicate must not fire.
        it('a route_chain with no active partner hop suppresses the partner outcome report', () => {
            const shipment = buildPartnerHeldShipment({
                route_chain: {
                    hops: [
                        { index: 0, type: 'account', account_id: HOP_B, status: 'pending', received_at: null },
                    ],
                },
            });
            const action = shipmentsService.resolveShipmentNextAction({
                shipment,
                ...adminContext(ORIGIN_CUSTOMER),
            });
            expect(action?.key).not.toBe('report_delivered');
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

        it('preserves route_chain and current_account_id (no mutations)', async () => {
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
            // account preserved, status delivered.
            expect(result.projection.current_account_id).toBe(shipment.current_account_id);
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

        it('rejects with the SAME not-eligible error key as Path A when the shape is the typed partner pre-handoff state', async () => {
            // Pre-handoff typed-partner state: route_chain has a
            // pending partner hop AND current_holder is still the
            // driver. Path B (partner outcome) is false because the
            // holder is not partner. The new current-controller path
            // is also false because `isTransferToPartnerEligible` is
            // true (the route's next step is the partner handoff).
            // Orchestrator must throw the shared error key, not
            // invent a partner-specific one.
            setupPartner({
                current_holder: { holder_type: 'driver', user_id: SLICE_DRIVER_USER_ID },
                route_chain: {
                    hops: [
                        { index: 0, type: 'partner', partner_id: SLICE_PARTNER_ID, status: 'pending' },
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
                    hops: [{ index: 0, type: 'account', account_id: HOP_B, status: 'completed', received_at: null }],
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

        // Earlier cancelled hops grant no active route standing. A
        // partner-held shipment whose route chain has an earlier
        // cancelled account hop followed by the active partner hop is
        // still the post-handoff typed-partner shape; the orchestrator
        // records the partner outcome event.
        it('records the partner outcome event when an earlier hop is cancelled and the partner hop is active', async () => {
            const { recordSpy } = setupPartner({
                route_chain: {
                    hops: [
                        { index: 0, type: 'account', account_id: HOP_A, status: 'cancelled', received_at: null },
                        { index: 1, type: 'partner', partner_id: SLICE_PARTNER_ID, status: 'active', received_at: null },
                    ],
                },
            });
            await shipmentsService.performReportDeliveredAction(
                SHIPMENT_ID,
                {},
                adminContext(ORIGIN_CUSTOMER)
            );
            expect(recordSpy).toHaveBeenCalledTimes(1);
            expect(recordSpy.mock.calls[0][1].event_type).toBe('delivered');
            expect(recordSpy.mock.calls[0][1].to_holder).toEqual({ holder_type: 'recipient' });
        });
    });
});

// =====================================================================
// Slice 3 — current-controller `report_delivered` path
// =====================================================================
//
// Refines the existing `report_delivered` action so admin/operations
// users in the current controlling account can record delivery truth
// for to-address shipments in `in_transit` or `out_for_delivery`
// without faking a driver-facing out_for_delivery step and without
// depending on Slice 2's delivery-run state.
//
// Mutual exclusion vs Path A / Path B is enforced by the predicates:
//   - Path A requires `!isCurrentControllingAccount`; new path requires
//     `isCurrentControllingAccount`.
//   - Path B requires `current_holder.holder_type === 'partner'`; new
//     path rejects partner holders (and rejects the partner pre-handoff
//     shape via `isTransferToPartnerEligible`).
//
// Cascade rank is unchanged: `report_delivered` stays at rank 4.
// Higher-priority `pickup` / `receive_from_account` / `report_handover`
// actions remain mutually exclusive with the new path on either status
// or `getExpectedRouteReceiverAccountId === null`.
const SLICE_3_DRIVER_USER_ID = '507f1f77bcf86cd799439055';
const SLICE_3_LOCATION_ID = '507f1f77bcf86cd799439901';
const COLLECTION_LOCATION_ID = '507f1f77bcf86cd799439902';
const SLICE_3_PARTNER_ID = '507f1f77bcf86cd799439701';
const SLICE_3_HOP_C = '507f1f77bcf86cd799439803';

function operationsContext(accountId) {
    return {
        account: { _id: accountId, account_type: 'logistics' },
        user: { user_id: ADMIN_USER },
        userRoles: [],
        activeMembership: { role: 'operations' },
    };
}

function buildCurrentControllerToAddressShipment(overrides = {}) {
    // Default: current controller HOP_A, status in_transit, account
    // holder, no route_chain hops, no partner — the simplest shape that
    // matches the new current-controller predicate (e.g. customer
    // private fleet pre-pickup with already-in-transit data).
    return {
        _id: SHIPMENT_ID,
        tracking_id: '123456789040',
        delivery_type: 'to_address',
        current_status: 'in_transit',
        origin_account_id: HOP_A,
        current_account_id: HOP_A,
        current_holder: { holder_type: 'account', account_id: HOP_A },
        route_chain: { hops: [] },
        partner_id: null,
        collection_location_id: null,
        ...overrides,
    };
}

describe('resolveShipmentNextAction — Slice 3 current-controller report_delivered', () => {
    it('admin in current-controller in_transit to_address account-held shape sees Report Delivered', () => {
        const action = shipmentsService.resolveShipmentNextAction({
            shipment: buildCurrentControllerToAddressShipment(),
            ...adminContext(HOP_A),
        });
        expect(action).toEqual({
            key: 'report_delivered',
            label: mapReadableMessage(messageKeys.shipmentAction.reportDelivered),
            endpoint: `/shipments/${SHIPMENT_ID}/actions/report-delivered`,
            method: 'POST',
            requires: [],
            enabled: true,
            disabled_reason: null,
        });
    });

    it('operations in current-controller in_transit to_address account-held shape sees Report Delivered', () => {
        const action = shipmentsService.resolveShipmentNextAction({
            shipment: buildCurrentControllerToAddressShipment(),
            ...operationsContext(HOP_A),
        });
        expect(action?.key).toBe('report_delivered');
        expect(action?.label).toBe(mapReadableMessage(messageKeys.shipmentAction.reportDelivered));
    });

    it('admin in current-controller in_transit to_address driver-held shape (post-pickup gap) sees Report Delivered', () => {
        const shipment = buildCurrentControllerToAddressShipment({
            current_holder: { holder_type: 'driver', user_id: SLICE_3_DRIVER_USER_ID },
        });
        const action = shipmentsService.resolveShipmentNextAction({
            shipment,
            ...adminContext(HOP_A),
        });
        expect(action?.key).toBe('report_delivered');
    });

    it('admin in current-controller in_transit to_address location-held shape does NOT see Report Delivered (parcel is mid-transit at a location)', () => {
        // An internal location holder is a warehouse / hub stop, not
        // a deliverable recipient state. The correct next action for
        // admin is `dispatch_to_driver` (send a driver to pick the
        // parcel back up and continue the route), not premature
        // `report_delivered`. The collection-location recipient
        // terminal state is gated by `delivery_type === 'collection_location'`
        // + `confirm_collection`, not by this predicate.
        const shipment = buildCurrentControllerToAddressShipment({
            current_holder: { holder_type: 'location', location_id: SLICE_3_LOCATION_ID },
        });
        const action = shipmentsService.resolveShipmentNextAction({
            shipment,
            ...adminContext(HOP_A),
        });
        expect(action?.key).not.toBe('report_delivered');
        expect(action?.key).toBe('dispatch_to_driver');
    });

    it('admin in current-controller out_for_delivery to_address shape sees Report Delivered (cascade ranks above confirm_delivery)', () => {
        const shipment = buildCurrentControllerToAddressShipment({
            current_status: 'out_for_delivery',
            current_holder: { holder_type: 'driver', user_id: SLICE_3_DRIVER_USER_ID, acquired_at: new Date() },
        });
        const action = shipmentsService.resolveShipmentNextAction({
            shipment,
            ...adminContext(HOP_A),
        });
        expect(action?.key).toBe('report_delivered');
        expect(action?.label).toBe(mapReadableMessage(messageKeys.shipmentAction.reportDelivered));
    });

    it('current-controller in_transit shape with completed-then-active+received_at hops surfaces Report Delivered', () => {
        const shipment = buildCurrentControllerToAddressShipment({
            current_holder: { holder_type: 'account', account_id: HOP_A },
            route_chain: {
                hops: [
                    { index: 0, type: 'account', account_id: ORIGIN_CUSTOMER, status: 'completed', received_at: new Date('2026-05-04T00:00:00Z') },
                    { index: 1, type: 'account', account_id: HOP_A, status: 'active', received_at: new Date('2026-05-04T01:00:00Z') },
                ],
            },
        });
        const action = shipmentsService.resolveShipmentNextAction({
            shipment,
            ...adminContext(HOP_A),
        });
        expect(action?.key).toBe('report_delivered');
    });

    it('current-controller in_transit shape with all-cancelled hops surfaces Report Delivered', () => {
        const shipment = buildCurrentControllerToAddressShipment({
            route_chain: {
                hops: [
                    { index: 0, type: 'account', account_id: HOP_B, status: 'cancelled', received_at: null },
                ],
            },
        });
        const action = shipmentsService.resolveShipmentNextAction({
            shipment,
            ...adminContext(HOP_A),
        });
        expect(action?.key).toBe('report_delivered');
    });

    it('driver role does NOT surface Report Delivered (admin/ops only)', () => {
        const action = shipmentsService.resolveShipmentNextAction({
            shipment: buildCurrentControllerToAddressShipment(),
            ...driverContext(HOP_A),
        });
        expect(action?.key).not.toBe('report_delivered');
    });

    it('non-current-controller account does NOT surface the new current-controller path', () => {
        // HOP_B has standing through a pending hop but is NOT the
        // current controller. Path A also fails (HOP_B has no
        // received_at history); cascade returns receive/handover for
        // its own pending shape.
        const shipment = buildCurrentControllerToAddressShipment({
            current_account_id: HOP_A,
            route_chain: {
                hops: [
                    { index: 0, type: 'account', account_id: HOP_B, status: 'pending', received_at: null },
                ],
            },
        });
        const action = shipmentsService.resolveShipmentNextAction({
            shipment,
            ...adminContext(HOP_B),
        });
        // HOP_B is the pending receiver; cascade picks
        // `receive_from_account` (rank 2). The new path's predicate
        // also fails for HOP_B because HOP_B is not the current
        // controller.
        expect(action?.key).not.toBe('report_delivered');
    });

    it('collection-location delivery_type does NOT surface the new path (collection uses confirm_collection)', () => {
        const shipment = buildCurrentControllerToAddressShipment({
            delivery_type: 'collection_location',
            collection_location_id: COLLECTION_LOCATION_ID,
        });
        const action = shipmentsService.resolveShipmentNextAction({
            shipment,
            ...adminContext(HOP_A),
        });
        expect(action?.key).not.toBe('report_delivered');
    });

    it('pending downstream account hop blocks the new path (Slice 3 deferral)', () => {
        // Pending hop means `transfer_to_account` / `report_handover`
        // / `receive_from_account` should still own the next step.
        // Slice 3 explicitly defers route-chain cleanup/supersede.
        const shipment = buildCurrentControllerToAddressShipment({
            route_chain: {
                hops: [
                    { index: 0, type: 'account', account_id: HOP_A, status: 'active', received_at: new Date('2026-05-04T01:00:00Z') },
                    { index: 1, type: 'account', account_id: SLICE_3_HOP_C, status: 'pending', received_at: null },
                ],
            },
        });
        const action = shipmentsService.resolveShipmentNextAction({
            shipment,
            ...adminContext(HOP_A),
        });
        expect(action?.key).not.toBe('report_delivered');
        // The cascade should fall through to either transfer_to_account
        // (rank 5) or stay null. Either way, the new path is excluded.
    });

    it('current-controller active+received_at=null inbound hop surfaces receive_from_account, NOT Report Delivered', () => {
        // The current account's own active hop with `received_at: null`
        // means the inbound receipt is unconfirmed. The cascade ranks
        // `receive_from_account` (rank 2) above `report_delivered`
        // (rank 4); the new path additionally rejects this shape at
        // the predicate level so the orchestrator-level direct call
        // also fails fast.
        const shipment = buildCurrentControllerToAddressShipment({
            route_chain: {
                hops: [
                    { index: 0, type: 'account', account_id: HOP_A, status: 'active', received_at: null },
                ],
            },
        });
        const action = shipmentsService.resolveShipmentNextAction({
            shipment,
            ...adminContext(HOP_A),
        });
        expect(action?.key).toBe('receive_from_account');
    });

    it('partner-held shape continues to use Path B (Report Delivered / Report Collected) and is not stolen by the new path', () => {
        // Path B requires partner holder backed by an active typed
        // partner hop; the new path requires NOT partner. Disjoint
        // by construction.
        const partnerShipment = {
            ...buildCurrentControllerToAddressShipment(),
            partner_id: null,
            current_holder: {
                holder_type: 'partner',
                partner_id: SLICE_3_PARTNER_ID,
                acquired_at: new Date(),
            },
            route_chain: {
                hops: [
                    { index: 0, type: 'partner', partner_id: SLICE_3_PARTNER_ID, status: 'active', received_at: null },
                ],
            },
        };
        const action = shipmentsService.resolveShipmentNextAction({
            shipment: partnerShipment,
            ...adminContext(HOP_A),
        });
        // Path B fires; label is `Report Delivered` for to_address.
        expect(action?.key).toBe('report_delivered');
        expect(action?.label).toBe(mapReadableMessage(messageKeys.shipmentAction.reportDelivered));
    });

    it('typed partner pre-handoff shape (driver-held + pending partner hop) surfaces transfer_to_partner, not Report Delivered', () => {
        // The new path rejects the partner pre-handoff shape via
        // `isTransferToPartnerEligible`, leaving the cascade free to
        // surface `transfer_to_partner` (rank 6). Pre-handoff state:
        // route_chain carries a pending partner hop and the driver
        // who picked up holds the parcel.
        const shipment = {
            ...buildCurrentControllerToAddressShipment(),
            partner_id: null,
            current_holder: { holder_type: 'driver', user_id: SLICE_3_DRIVER_USER_ID },
            route_chain: {
                hops: [
                    { index: 0, type: 'partner', partner_id: SLICE_3_PARTNER_ID, status: 'pending' },
                ],
            },
        };
        const action = shipmentsService.resolveShipmentNextAction({
            shipment,
            ...adminContext(HOP_A),
        });
        expect(action?.key).toBe('transfer_to_partner');
    });

    it('terminal status (`delivered`) does NOT surface the new path', () => {
        const shipment = buildCurrentControllerToAddressShipment({
            current_status: 'delivered',
            current_holder: { holder_type: 'recipient', acquired_at: new Date() },
        });
        const action = shipmentsService.resolveShipmentNextAction({
            shipment,
            ...adminContext(HOP_A),
        });
        expect(action).toBeNull();
    });
});

describe('performReportDeliveredAction — Slice 3 current-controller orchestrator', () => {
    function setupCurrentController(shipmentOverrides = {}) {
        const shipment = buildCurrentControllerToAddressShipment(shipmentOverrides);
        shipmentsRepository.findById.mockResolvedValue(shipment);
        shipmentsRepository.updateShipmentRouteChain.mockResolvedValue(shipment);
        const recordSpy = jest
            .spyOn(shipmentsService, 'recordShipmentEvent')
            .mockImplementation(async (_id, payload, opts = {}) => {
                expect(opts.afterProjectionWrite).toBeUndefined();
                return {
                    event: { _id: 'evt_rd_cc', event_type: 'delivered', confirmation_state: 'reported' },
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

    it('admin records a delivered event with recipient to_holder for an in_transit account-held shipment', async () => {
        const { recordSpy } = setupCurrentController();
        const result = await shipmentsService.performReportDeliveredAction(
            SHIPMENT_ID,
            {},
            adminContext(HOP_A)
        );
        expect(recordSpy).toHaveBeenCalledTimes(1);
        const [, payload] = recordSpy.mock.calls[0];
        expect(payload).toEqual(expect.objectContaining({
            event_type: 'delivered',
            to_holder: { holder_type: 'recipient' },
        }));
        expect(payload.from_holder).toEqual(expect.objectContaining({
            holder_type: 'account',
            account_id: HOP_A,
        }));
        expect(result.projection.current_status).toBe('delivered');
        // route_chain is NOT mutated.
        expect(shipmentsRepository.updateShipmentRouteChain).not.toHaveBeenCalled();
    });

    it('operations records a delivered event for the same shape', async () => {
        const { recordSpy } = setupCurrentController();
        await shipmentsService.performReportDeliveredAction(
            SHIPMENT_ID,
            {},
            operationsContext(HOP_A)
        );
        expect(recordSpy).toHaveBeenCalledTimes(1);
    });

    it('admin records delivered for an in_transit driver-held shipment (customer-private-fleet post-pickup gap)', async () => {
        const { recordSpy } = setupCurrentController({
            current_holder: { holder_type: 'driver', user_id: SLICE_3_DRIVER_USER_ID, acquired_at: new Date() },
        });
        await shipmentsService.performReportDeliveredAction(
            SHIPMENT_ID,
            {},
            adminContext(HOP_A)
        );
        expect(recordSpy).toHaveBeenCalledTimes(1);
        const [, payload] = recordSpy.mock.calls[0];
        expect(payload.from_holder).toEqual(expect.objectContaining({
            holder_type: 'driver',
            user_id: SLICE_3_DRIVER_USER_ID,
        }));
    });

    it('admin records delivered from out_for_delivery (the post-start_delivery_run shape)', async () => {
        const { recordSpy } = setupCurrentController({
            current_status: 'out_for_delivery',
            current_holder: { holder_type: 'driver', user_id: SLICE_3_DRIVER_USER_ID, acquired_at: new Date() },
        });
        const result = await shipmentsService.performReportDeliveredAction(
            SHIPMENT_ID,
            {},
            adminContext(HOP_A)
        );
        expect(recordSpy).toHaveBeenCalledTimes(1);
        expect(result.projection.current_status).toBe('delivered');
    });

    it('rejects when active account is not the current controller (pending-hop receiver standing)', async () => {
        setupCurrentController({
            route_chain: {
                hops: [
                    { index: 0, type: 'account', account_id: HOP_A, status: 'active', received_at: new Date('2026-05-04T01:00:00Z') },
                    { index: 1, type: 'account', account_id: SLICE_3_HOP_C, status: 'pending', received_at: null },
                ],
            },
        });
        // HOP_C has standing through the pending hop but is NOT the
        // current controller AND has no accepted-custody history;
        // Path A and the new path both reject. Path B rejects (no
        // partner). Orchestrator surfaces the shared not-eligible key
        // (NOT no-standing — HOP_C's pending hop grants standing).
        await expect(
            shipmentsService.performReportDeliveredAction(
                SHIPMENT_ID,
                {},
                adminContext(SLICE_3_HOP_C)
            )
        ).rejects.toThrow('shipment_report_delivered_not_eligible');
    });

    it('rejects collection-location delivery_type', async () => {
        setupCurrentController({
            delivery_type: 'collection_location',
            collection_location_id: COLLECTION_LOCATION_ID,
        });
        await expect(
            shipmentsService.performReportDeliveredAction(
                SHIPMENT_ID,
                {},
                adminContext(HOP_A)
            )
        ).rejects.toThrow('shipment_report_delivered_not_eligible');
    });

    it('current-controller path defers to Path B for partner-held shipments (typed partner hop active)', async () => {
        // Post-handoff typed-partner shape: current_holder is the
        // partner AND the route chain carries the matching partner hop
        // in `active` status. The current-controller branch (this
        // section) rejects on the `current_holder !== partner` clause
        // and leaves the orchestrator to record the partner outcome
        // event via Path B (`isRegularPartnerOutcomeReportEligible`).
        const { recordSpy } = setupCurrentController({
            partner_id: null,
            current_holder: {
                holder_type: 'partner',
                partner_id: SLICE_3_PARTNER_ID,
                acquired_at: new Date(),
            },
            route_chain: {
                hops: [
                    { index: 0, type: 'partner', partner_id: SLICE_3_PARTNER_ID, status: 'active', received_at: null },
                ],
            },
        });
        await shipmentsService.performReportDeliveredAction(
            SHIPMENT_ID,
            {},
            adminContext(HOP_A)
        );
        expect(recordSpy).toHaveBeenCalledTimes(1);
        expect(recordSpy.mock.calls[0][1].event_type).toBe('delivered');
        expect(recordSpy.mock.calls[0][1].to_holder).toEqual({ holder_type: 'recipient' });
    });

    it('rejects pending-downstream-hop shape with the existing not-eligible key (Slice 3 deferral)', async () => {
        setupCurrentController({
            route_chain: {
                hops: [
                    { index: 0, type: 'account', account_id: HOP_A, status: 'active', received_at: new Date('2026-05-04T01:00:00Z') },
                    { index: 1, type: 'account', account_id: SLICE_3_HOP_C, status: 'pending', received_at: null },
                ],
            },
        });
        await expect(
            shipmentsService.performReportDeliveredAction(
                SHIPMENT_ID,
                {},
                adminContext(HOP_A)
            )
        ).rejects.toThrow('shipment_report_delivered_not_eligible');
    });

    it('rejects current-controller with active+received_at=null inbound hop (defer to receive_from_account)', async () => {
        setupCurrentController({
            route_chain: {
                hops: [
                    { index: 0, type: 'account', account_id: HOP_A, status: 'active', received_at: null },
                ],
            },
        });
        await expect(
            shipmentsService.performReportDeliveredAction(
                SHIPMENT_ID,
                {},
                adminContext(HOP_A)
            )
        ).rejects.toThrow('shipment_report_delivered_not_eligible');
    });

    it('driver actor is rejected with role_invalid (admin/ops only)', async () => {
        setupCurrentController();
        await expect(
            shipmentsService.performReportDeliveredAction(
                SHIPMENT_ID,
                {},
                driverContext(HOP_A)
            )
        ).rejects.toThrow('shipment_report_delivered_role_invalid');
    });

    it('admin/ops report_delivered does NOT consult delivery-run state', async () => {
        // Slice 2's run gate is on `confirm_delivery`'s driver branch
        // only. `report_delivered` must not call into the
        // delivery-runs repository — admin/ops never need an active
        // run. Spy on the service's `deliveryRunsRepository` indirectly
        // by asserting `recordShipmentEvent` is invoked (i.e. the
        // action got past eligibility gating) without any run-related
        // pre-check side effect. The dedicated coupling regression
        // test in the start-delivery-run suite proves the repository
        // module is mocked there only — never imported by report
        // tests.
        const { recordSpy } = setupCurrentController({
            current_status: 'out_for_delivery',
            current_holder: { holder_type: 'driver', user_id: SLICE_3_DRIVER_USER_ID, acquired_at: new Date() },
        });
        await shipmentsService.performReportDeliveredAction(
            SHIPMENT_ID,
            {},
            adminContext(HOP_A)
        );
        expect(recordSpy).toHaveBeenCalledTimes(1);
        // The `deliveryRunsRepository` is not mocked or imported in
        // this file. If the implementation accidentally added a call
        // through the production module, the test would either fail
        // (real DB lookup) or hang.
    });

    it('does NOT mutate route_chain when reporting delivered for the new path', async () => {
        const { recordSpy } = setupCurrentController({
            route_chain: {
                hops: [
                    { index: 0, type: 'account', account_id: HOP_A, status: 'active', received_at: new Date('2026-05-04T01:00:00Z') },
                ],
            },
        });
        await shipmentsService.performReportDeliveredAction(
            SHIPMENT_ID,
            {},
            adminContext(HOP_A)
        );
        expect(shipmentsRepository.updateShipmentRouteChain).not.toHaveBeenCalled();
        expect(recordSpy).toHaveBeenCalledTimes(1);
    });
});
