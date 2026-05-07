// V1 last-mile dispatch — service-level eligibility, resolver labels,
// and orchestrator tests for dispatch_to_driver.
//
// This file covers ONLY the dispatch_to_driver surface. Pickup, account-
// custody actions, transfer_to_partner, and report_* live in their own
// suites. Cascade-protection assertions in this file pin the shapes
// that must NOT collide with dispatch (pending account hop, partner
// handoff, post-partner-handoff partner holder).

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
const userRolesRepository = require('../src/modules/user_roles/user_roles.repository');

const SHIPMENT_ID = '507f1f77bcf86cd799439030';
const ACCOUNT_A = '507f1f77bcf86cd799439500';
const ACCOUNT_B = '507f1f77bcf86cd799439501';
const ACCOUNT_C = '507f1f77bcf86cd799439502';
const PARTNER_ID = '507f1f77bcf86cd799439701';

const ADMIN_USER_ID = '507f1f77bcf86cd799439011';
const DRIVER_USER_ID = '507f1f77bcf86cd799439055';
const OTHER_DRIVER_USER_ID = '507f1f77bcf86cd799439056';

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

function driverContext(accountId, userId = DRIVER_USER_ID, controllingAccountId = null) {
    // hasActiveDriverRoleInAccount inspects userRoles. Synthesize a
    // membership entry that grants the driver role on the controlling
    // account so the resolver/orchestrator's driver-membership check
    // passes. Defaults to the same account for convenience.
    const targetAccountId = controllingAccountId || accountId;
    return {
        account: { _id: accountId, account_type: 'logistics' },
        user: { user_id: userId },
        userRoles: [
            {
                user_id: userId,
                account_id: targetAccountId,
                role: 'driver',
                is_active: true,
                is_deleted: false,
            },
        ],
        activeMembership: { role: 'driver' },
    };
}

beforeEach(() => {
    jest.clearAllMocks();
});

// =====================================================================
// Resolver — labels and eligibility shapes
// =====================================================================
describe('resolveShipmentNextAction — dispatch_to_driver cascade', () => {
    it('B admin in in_transit own-network shape sees dispatch_to_driver when shipment has no predetermined pickup_location_id', () => {
        // transfer_to_location only surfaces when the shipment carries a
        // predetermined target location (`pickup_location_id`). Without
        // one, the cascade falls through to last-mile dispatch.
        const shipment = {
            _id: SHIPMENT_ID,
            current_status: 'in_transit',
            origin_account_id: ACCOUNT_A,
            current_account_id: ACCOUNT_B,
            current_holder: { holder_type: 'account', account_id: ACCOUNT_B },
            route_chain: {
                hops: [
                    { index: 0, account_id: ACCOUNT_B, status: 'active', received_at: new Date('2026-05-04T01:00:00Z') },
                ],
            },
            partner_id: null,
        };
        const action = shipmentsService.resolveShipmentNextAction({
            shipment,
            ...adminContext(ACCOUNT_B),
        });
        expect(action?.key).toBe('dispatch_to_driver');
        expect(action?.key).not.toBe('transfer_to_location');
    });

    it('customer origin admin sees dispatch_to_driver for a private-fleet customer shipment after pickup', () => {
        // Slice 6: customer create derives current_account_id to the
        // customer origin. Private-fleet customer shipments have no
        // route_chain hops and no partner_id, so after pickup the
        // dispatch cascade must surface for origin admin/ops.
        const shipment = {
            _id: SHIPMENT_ID,
            current_status: 'in_transit',
            origin_account_id: ACCOUNT_A,
            current_account_id: ACCOUNT_A,
            current_holder: { holder_type: 'driver', user_id: DRIVER_USER_ID },
            route_chain: { hops: [] },
            partner_id: null,
            fulfillment_type: 'private',
        };
        const action = shipmentsService.resolveShipmentNextAction({
            shipment,
            account: { _id: ACCOUNT_A, account_type: 'customer' },
            user: { user_id: ADMIN_USER_ID },
            userRoles: [],
            activeMembership: { role: 'admin' },
        });
        expect(action?.key).toBe('dispatch_to_driver');
        expect(action?.label).toBe('Dispatch to Driver');
        expect(action?.endpoint).toBe(
            `/shipments/${SHIPMENT_ID}/actions/dispatch-to-driver`,
        );
    });

    it('B operations under the same eligibility (no pickup_location_id) also falls through to dispatch_to_driver', () => {
        const shipment = {
            _id: SHIPMENT_ID,
            current_status: 'in_transit',
            origin_account_id: ACCOUNT_A,
            current_account_id: ACCOUNT_B,
            current_holder: { holder_type: 'account', account_id: ACCOUNT_B },
            route_chain: {
                hops: [
                    { index: 0, account_id: ACCOUNT_B, status: 'active', received_at: new Date() },
                ],
            },
            partner_id: null,
        };
        const action = shipmentsService.resolveShipmentNextAction({
            shipment,
            ...operationsContext(ACCOUNT_B),
        });
        expect(action?.key).toBe('dispatch_to_driver');
        expect(action?.key).not.toBe('transfer_to_location');
    });

    it('B driver sees Start Delivery (no requires) when authenticated user has driver role on B', () => {
        const shipment = {
            _id: SHIPMENT_ID,
            current_status: 'in_transit',
            origin_account_id: ACCOUNT_A,
            current_account_id: ACCOUNT_B,
            current_holder: { holder_type: 'account', account_id: ACCOUNT_B },
            route_chain: {
                hops: [
                    { index: 0, account_id: ACCOUNT_B, status: 'active', received_at: new Date() },
                ],
            },
            partner_id: null,
        };
        const action = shipmentsService.resolveShipmentNextAction({
            shipment,
            ...driverContext(ACCOUNT_B, DRIVER_USER_ID),
        });
        expect(action).toEqual({
            key: 'dispatch_to_driver',
            label: 'Start Delivery',
            endpoint: `/shipments/${SHIPMENT_ID}/actions/dispatch-to-driver`,
            method: 'POST',
            requires: [],
        });
    });

    it('Driver from a wrong account (no membership in B) sees null', () => {
        const shipment = {
            _id: SHIPMENT_ID,
            current_status: 'in_transit',
            origin_account_id: ACCOUNT_A,
            current_account_id: ACCOUNT_B,
            current_holder: { holder_type: 'account', account_id: ACCOUNT_B },
            route_chain: {
                hops: [
                    { index: 0, account_id: ACCOUNT_B, status: 'active', received_at: new Date() },
                ],
            },
            partner_id: null,
        };
        // Driver belongs to ACCOUNT_C, not ACCOUNT_B. Active account is
        // ACCOUNT_B (the current controller); driver lacks membership.
        const action = shipmentsService.resolveShipmentNextAction({
            shipment,
            ...driverContext(ACCOUNT_B, OTHER_DRIVER_USER_ID, ACCOUNT_C),
        });
        expect(action).toBeNull();
    });

    // Cascade protection — a pending downstream account hop means
    // transfer_to_account / report_handover own the next step, NOT
    // dispatch.
    it('A admin after pickup with B pending downstream still sees transfer_to_account, not dispatch_to_driver', () => {
        const shipment = {
            _id: SHIPMENT_ID,
            current_status: 'in_transit',
            origin_account_id: ACCOUNT_A,
            current_account_id: ACCOUNT_A,
            current_holder: { holder_type: 'driver', user_id: DRIVER_USER_ID },
            route_chain: {
                hops: [{ index: 0, account_id: ACCOUNT_B, status: 'pending', received_at: null }],
            },
            partner_id: null,
        };
        const action = shipmentsService.resolveShipmentNextAction({
            shipment,
            ...adminContext(ACCOUNT_A),
        });
        expect(action?.key).toBe('transfer_to_account');
    });

    it('Regular partner shipment after pickup still surfaces transfer_to_partner, not dispatch_to_driver', () => {
        const shipment = {
            _id: SHIPMENT_ID,
            current_status: 'in_transit',
            origin_account_id: ACCOUNT_A,
            current_account_id: ACCOUNT_A,
            current_holder: { holder_type: 'driver', user_id: DRIVER_USER_ID },
            route_chain: { hops: [] },
            partner_id: PARTNER_ID,
        };
        const action = shipmentsService.resolveShipmentNextAction({
            shipment,
            ...adminContext(ACCOUNT_A),
        });
        expect(action?.key).toBe('transfer_to_partner');
    });

    it('After transfer_to_partner, current_holder=partner does NOT surface dispatch_to_driver (Slice 1 surfaces report_delivered instead)', () => {
        // After Slice 1, the partner outcome report (`report_delivered`)
        // owns this state. What this test pins for the dispatch_to_driver
        // suite is that dispatch is NOT eligible for partner-held
        // shipments — the partner-handoff cascade owns the next step.
        const shipment = {
            _id: SHIPMENT_ID,
            current_status: 'in_transit',
            origin_account_id: ACCOUNT_A,
            current_account_id: ACCOUNT_A,
            current_holder: { holder_type: 'partner', partner_id: PARTNER_ID, acquired_at: new Date() },
            route_chain: { hops: [] },
            partner_id: PARTNER_ID,
        };
        const action = shipmentsService.resolveShipmentNextAction({
            shipment,
            ...adminContext(ACCOUNT_A),
        });
        expect(action?.key).not.toBe('dispatch_to_driver');
        expect(action?.key).toBe('report_delivered');
    });

    // No-reliance rule — admin/ops MUST wait for receive confirmation,
    // but driver MUST NOT.
    it('B admin with B active hop received_at=null sees receive_from_account, NOT dispatch_to_driver', () => {
        const shipment = {
            _id: SHIPMENT_ID,
            current_status: 'in_transit',
            origin_account_id: ACCOUNT_A,
            current_account_id: ACCOUNT_B,
            current_holder: { holder_type: 'account', account_id: ACCOUNT_B },
            route_chain: {
                hops: [{ index: 0, account_id: ACCOUNT_B, status: 'active', received_at: null }],
            },
            partner_id: null,
        };
        const action = shipmentsService.resolveShipmentNextAction({
            shipment,
            ...adminContext(ACCOUNT_B),
        });
        expect(action?.key).toBe('receive_from_account');
    });

    it('B driver with B active hop received_at=null sees Start Delivery (driver does not require receive confirmation)', () => {
        const shipment = {
            _id: SHIPMENT_ID,
            current_status: 'in_transit',
            origin_account_id: ACCOUNT_A,
            current_account_id: ACCOUNT_B,
            current_holder: { holder_type: 'account', account_id: ACCOUNT_B },
            route_chain: {
                hops: [{ index: 0, account_id: ACCOUNT_B, status: 'active', received_at: null }],
            },
            partner_id: null,
        };
        const action = shipmentsService.resolveShipmentNextAction({
            shipment,
            ...driverContext(ACCOUNT_B, DRIVER_USER_ID),
        });
        expect(action).toEqual({
            key: 'dispatch_to_driver',
            label: 'Start Delivery',
            endpoint: `/shipments/${SHIPMENT_ID}/actions/dispatch-to-driver`,
            method: 'POST',
            requires: [],
        });
    });

    it('does not surface dispatch when status is not in_transit', () => {
        const shipment = {
            _id: SHIPMENT_ID,
            current_status: 'created',
            origin_account_id: ACCOUNT_A,
            current_account_id: ACCOUNT_A,
            current_holder: { holder_type: 'account', account_id: ACCOUNT_A },
            route_chain: { hops: [] },
            partner_id: null,
        };
        const action = shipmentsService.resolveShipmentNextAction({
            shipment,
            ...adminContext(ACCOUNT_A),
        });
        expect(action?.key).not.toBe('dispatch_to_driver');
    });
});

// =====================================================================
// Orchestrator — performDispatchToDriverAction
// =====================================================================
describe('performDispatchToDriverAction', () => {
    function buildBShipment(overrides = {}) {
        return {
            _id: SHIPMENT_ID,
            current_status: 'in_transit',
            origin_account_id: ACCOUNT_A,
            current_account_id: ACCOUNT_B,
            current_holder: { holder_type: 'account', account_id: ACCOUNT_B },
            route_chain: {
                hops: [
                    { index: 0, account_id: ACCOUNT_B, status: 'active', received_at: new Date('2026-05-04') },
                ],
            },
            partner_id: null,
            ...overrides,
        };
    }

    function setup(shipmentOverrides = {}, recordImpl) {
        const shipment = buildBShipment(shipmentOverrides);
        shipmentsRepository.findById.mockResolvedValue(shipment);
        const recordSpy = jest
            .spyOn(shipmentsService, 'recordShipmentEvent')
            .mockImplementation(recordImpl || (async (_id, payload, opts = {}) => {
                expect(opts.afterProjectionWrite).toBeUndefined();
                return {
                    event: { _id: 'evt_d', event_type: 'out_for_delivery', confirmation_state: 'reported' },
                    projection: {
                        current_status: 'out_for_delivery',
                        current_holder: payload.to_holder,
                        current_account_id: shipment.current_account_id,
                        last_event_at: new Date(),
                    },
                };
            }));
        return { shipment, recordSpy };
    }

    afterEach(() => {
        jest.restoreAllMocks();
    });

    it('admin records out_for_delivery to the selected driver', async () => {
        const { recordSpy } = setup();
        userRolesRepository.findUserRole.mockResolvedValueOnce({
            user_id: DRIVER_USER_ID,
            account_id: ACCOUNT_B,
            role: 'driver',
            is_active: true,
        });

        await shipmentsService.performDispatchToDriverAction(
            SHIPMENT_ID,
            { driver_user_id: DRIVER_USER_ID },
            adminContext(ACCOUNT_B)
        );

        expect(recordSpy).toHaveBeenCalledTimes(1);
        const [, payload] = recordSpy.mock.calls[0];
        expect(payload.event_type).toBe('out_for_delivery');
        expect(payload.to_holder).toEqual({ holder_type: 'driver', user_id: DRIVER_USER_ID });
        expect(payload.from_holder).toEqual(expect.objectContaining({
            holder_type: 'account',
            account_id: ACCOUNT_B,
        }));
    });

    it('driver records out_for_delivery to self (ignores body driver_user_id when it matches authenticated user)', async () => {
        const { recordSpy } = setup({
            route_chain: {
                hops: [
                    { index: 0, account_id: ACCOUNT_B, status: 'active', received_at: null },
                ],
            },
        });

        await shipmentsService.performDispatchToDriverAction(
            SHIPMENT_ID,
            { driver_user_id: DRIVER_USER_ID },
            driverContext(ACCOUNT_B, DRIVER_USER_ID)
        );

        expect(recordSpy).toHaveBeenCalledTimes(1);
        const [, payload] = recordSpy.mock.calls[0];
        expect(payload.to_holder).toEqual({ holder_type: 'driver', user_id: DRIVER_USER_ID });
    });

    it('admin missing driver_user_id is rejected', async () => {
        setup();
        await expect(
            shipmentsService.performDispatchToDriverAction(
                SHIPMENT_ID,
                {},
                adminContext(ACCOUNT_B)
            )
        ).rejects.toThrow('shipment_dispatch_driver_user_id_required');
    });

    it('admin with an invalid driver (no active driver membership) is rejected', async () => {
        setup();
        userRolesRepository.findUserRole.mockResolvedValueOnce(null);

        await expect(
            shipmentsService.performDispatchToDriverAction(
                SHIPMENT_ID,
                { driver_user_id: DRIVER_USER_ID },
                adminContext(ACCOUNT_B)
            )
        ).rejects.toThrow('shipment_dispatch_driver_invalid');
    });

    it('driver cannot dispatch another driver via body driver_user_id', async () => {
        setup();
        await expect(
            shipmentsService.performDispatchToDriverAction(
                SHIPMENT_ID,
                { driver_user_id: OTHER_DRIVER_USER_ID },
                driverContext(ACCOUNT_B, DRIVER_USER_ID)
            )
        ).rejects.toThrow('shipment_dispatch_driver_invalid');
    });

    it('admin rejected when active route_chain hop exists but received_at is null', async () => {
        setup({
            route_chain: {
                hops: [
                    { index: 0, account_id: ACCOUNT_B, status: 'active', received_at: null },
                ],
            },
        });
        await expect(
            shipmentsService.performDispatchToDriverAction(
                SHIPMENT_ID,
                { driver_user_id: DRIVER_USER_ID },
                adminContext(ACCOUNT_B)
            )
        ).rejects.toThrow('shipment_dispatch_to_driver_not_eligible');
    });

    it('driver allowed even when active route_chain hop received_at is null (no-reliance rule)', async () => {
        const { recordSpy } = setup({
            route_chain: {
                hops: [
                    { index: 0, account_id: ACCOUNT_B, status: 'active', received_at: null },
                ],
            },
        });
        await shipmentsService.performDispatchToDriverAction(
            SHIPMENT_ID,
            {},
            driverContext(ACCOUNT_B, DRIVER_USER_ID)
        );
        expect(recordSpy).toHaveBeenCalledTimes(1);
    });

    it('pending account receiver blocks dispatch (cascade-protection at the orchestrator)', async () => {
        setup({
            current_account_id: ACCOUNT_A,
            current_holder: { holder_type: 'driver', user_id: DRIVER_USER_ID },
            route_chain: {
                hops: [
                    { index: 0, account_id: ACCOUNT_B, status: 'pending', received_at: null },
                ],
            },
        });
        await expect(
            shipmentsService.performDispatchToDriverAction(
                SHIPMENT_ID,
                { driver_user_id: DRIVER_USER_ID },
                adminContext(ACCOUNT_A)
            )
        ).rejects.toThrow('shipment_dispatch_to_driver_not_eligible');
    });

    it('partner-handoff shape blocks dispatch (transfer_to_partner owns this step)', async () => {
        setup({
            current_account_id: ACCOUNT_A,
            current_holder: { holder_type: 'driver', user_id: DRIVER_USER_ID },
            route_chain: { hops: [] },
            partner_id: PARTNER_ID,
        });
        await expect(
            shipmentsService.performDispatchToDriverAction(
                SHIPMENT_ID,
                { driver_user_id: DRIVER_USER_ID },
                adminContext(ACCOUNT_A)
            )
        ).rejects.toThrow('shipment_dispatch_to_driver_not_eligible');
    });

    it('post-partner-handoff (current_holder=partner) is rejected', async () => {
        setup({
            current_holder: { holder_type: 'partner', partner_id: PARTNER_ID, acquired_at: new Date() },
            route_chain: { hops: [] },
            partner_id: PARTNER_ID,
        });
        await expect(
            shipmentsService.performDispatchToDriverAction(
                SHIPMENT_ID,
                { driver_user_id: DRIVER_USER_ID },
                adminContext(ACCOUNT_B)
            )
        ).rejects.toThrow('shipment_dispatch_to_driver_not_eligible');
    });

    it('does NOT mutate route_chain (no updateShipmentRouteChain call, no afterProjectionWrite hook)', async () => {
        const { recordSpy } = setup();
        userRolesRepository.findUserRole.mockResolvedValueOnce({
            user_id: DRIVER_USER_ID,
            account_id: ACCOUNT_B,
            role: 'driver',
            is_active: true,
        });
        await shipmentsService.performDispatchToDriverAction(
            SHIPMENT_ID,
            { driver_user_id: DRIVER_USER_ID },
            adminContext(ACCOUNT_B)
        );
        expect(shipmentsRepository.updateShipmentRouteChain).not.toHaveBeenCalled();
        // recordSpy assertion for missing afterProjectionWrite is in setup().
        expect(recordSpy).toHaveBeenCalledTimes(1);
    });

    it('preserves current_account_id (driver to_holder is non-account, applyAccountResponsibility no-op)', async () => {
        const { shipment } = setup();
        userRolesRepository.findUserRole.mockResolvedValueOnce({
            user_id: DRIVER_USER_ID,
            account_id: ACCOUNT_B,
            role: 'driver',
            is_active: true,
        });
        const result = await shipmentsService.performDispatchToDriverAction(
            SHIPMENT_ID,
            { driver_user_id: DRIVER_USER_ID },
            adminContext(ACCOUNT_B)
        );
        expect(result.projection.current_account_id).toBe(shipment.current_account_id);
    });

    it('admin/ops path produces reported confirmation_state via the existing event-recording derivation', async () => {
        const { recordSpy } = setup({}, async (_id, payload, opts = {}) => {
            // Simulate recordShipmentEvent's confirmation derivation:
            // an admin actor on a driver to_holder is the receiving side
            // mismatch shape → derives 'reported'.
            expect(opts.afterProjectionWrite).toBeUndefined();
            return {
                event: { _id: 'evt_a', event_type: 'out_for_delivery', confirmation_state: 'reported' },
                projection: {
                    current_status: 'out_for_delivery',
                    current_holder: payload.to_holder,
                    current_account_id: ACCOUNT_B,
                    last_event_at: new Date(),
                },
            };
        });
        userRolesRepository.findUserRole.mockResolvedValueOnce({
            user_id: DRIVER_USER_ID,
            account_id: ACCOUNT_B,
            role: 'driver',
            is_active: true,
        });
        const result = await shipmentsService.performDispatchToDriverAction(
            SHIPMENT_ID,
            { driver_user_id: DRIVER_USER_ID },
            adminContext(ACCOUNT_B)
        );
        expect(result.event.confirmation_state).toBe('reported');
        expect(recordSpy).toHaveBeenCalledTimes(1);
    });

    it('driver path produces confirmed confirmation_state via the existing event-recording derivation', async () => {
        const { recordSpy } = setup({}, async (_id, payload, opts = {}) => {
            expect(opts.afterProjectionWrite).toBeUndefined();
            // Driver-as-actor on a driver to_holder where actor.user_id
            // matches to_holder.user_id is the receiving-side match shape
            // → derives 'confirmed'.
            return {
                event: { _id: 'evt_d', event_type: 'out_for_delivery', confirmation_state: 'confirmed' },
                projection: {
                    current_status: 'out_for_delivery',
                    current_holder: payload.to_holder,
                    current_account_id: ACCOUNT_B,
                    last_event_at: new Date(),
                },
            };
        });
        const result = await shipmentsService.performDispatchToDriverAction(
            SHIPMENT_ID,
            {},
            driverContext(ACCOUNT_B, DRIVER_USER_ID)
        );
        expect(result.event.confirmation_state).toBe('confirmed');
        expect(recordSpy).toHaveBeenCalledTimes(1);
    });

    it('rejects when shipment is not found', async () => {
        shipmentsRepository.findById.mockResolvedValue(null);
        await expect(
            shipmentsService.performDispatchToDriverAction(
                SHIPMENT_ID,
                { driver_user_id: DRIVER_USER_ID },
                adminContext(ACCOUNT_B)
            )
        ).rejects.toThrow('shipment_not_found');
    });

    it('rejects when active account has no standing', async () => {
        setup();
        await expect(
            shipmentsService.performDispatchToDriverAction(
                SHIPMENT_ID,
                { driver_user_id: DRIVER_USER_ID },
                adminContext('507f1f77bcf86cd799439999')
            )
        ).rejects.toThrow('shipment_event_no_standing');
    });

    it('rejects an unsupported role', async () => {
        setup();
        await expect(
            shipmentsService.performDispatchToDriverAction(
                SHIPMENT_ID,
                { driver_user_id: DRIVER_USER_ID },
                {
                    account: { _id: ACCOUNT_B, account_type: 'logistics' },
                    user: { user_id: ADMIN_USER_ID },
                    userRoles: [],
                    activeMembership: { role: 'sender' },
                }
            )
        ).rejects.toThrow('shipment_dispatch_to_driver_role_invalid');
    });
});

// V1 pickup_location auto-collection — dispatch_to_driver is for last-
// mile delivery to an address, NOT for recipient pickup collection. The
// shipment auto-transitions to ready_for_pickup on final-hop receipt
// (see projection rule). The dispatch resolver/orchestrator must
// therefore NOT surface for the collection shape, and must block
// defensively even if a stale current_status still reads in_transit.
describe('dispatch_to_driver — pickup_location collection state', () => {
    function buildBFinalReceivedShipment(overrides = {}) {
        return {
            _id: SHIPMENT_ID,
            current_status: 'in_transit', // intentionally stale to exercise the defensive guard
            origin_account_id: ACCOUNT_A,
            current_account_id: ACCOUNT_B,
            current_holder: { holder_type: 'account', account_id: ACCOUNT_B, acquired_at: new Date() },
            route_chain: {
                hops: [
                    { index: 0, account_id: ACCOUNT_B, status: 'active', received_at: new Date('2026-05-04T01:00:00Z') },
                ],
            },
            partner_id: null,
            delivery_type: 'pickup_location',
            ...overrides,
        };
    }

    it('admin does NOT see dispatch_to_driver for the pickup_location final-hop received shape (returns null next_action)', () => {
        const action = shipmentsService.resolveShipmentNextAction({
            shipment: buildBFinalReceivedShipment(),
            ...adminContext(ACCOUNT_B),
        });
        expect(action).toBeNull();
    });

    it('driver does NOT see dispatch_to_driver for the pickup_location final-hop received shape (returns null next_action)', () => {
        const action = shipmentsService.resolveShipmentNextAction({
            shipment: buildBFinalReceivedShipment(),
            ...driverContext(ACCOUNT_B, DRIVER_USER_ID),
        });
        expect(action).toBeNull();
    });

    it('admin orchestrator rejects dispatch with shipment_dispatch_to_driver_not_eligible for the pickup_location final-hop received shape', async () => {
        shipmentsRepository.findById.mockResolvedValue(buildBFinalReceivedShipment());
        await expect(
            shipmentsService.performDispatchToDriverAction(
                SHIPMENT_ID,
                { driver_user_id: DRIVER_USER_ID },
                adminContext(ACCOUNT_B)
            )
        ).rejects.toThrow('shipment_dispatch_to_driver_not_eligible');
    });

    it('driver orchestrator rejects dispatch with shipment_dispatch_to_driver_not_eligible for the pickup_location final-hop received shape', async () => {
        shipmentsRepository.findById.mockResolvedValue(buildBFinalReceivedShipment());
        await expect(
            shipmentsService.performDispatchToDriverAction(
                SHIPMENT_ID,
                {},
                driverContext(ACCOUNT_B, DRIVER_USER_ID)
            )
        ).rejects.toThrow('shipment_dispatch_to_driver_not_eligible');
    });

    it('to_address final-hop received shape (same route_chain) does NOT trigger pickup-location collection scope guards', () => {
        // The test's intent is to prove the dispatch_to_driver scope
        // guard is gated on delivery_type (pickup_location is the
        // excluded shape). For a to_address shipment without a
        // predetermined pickup_location_id, transfer_to_location is not
        // eligible, and the cascade surfaces dispatch_to_driver — never
        // the pickup-location-collection branch (`confirm_collection`).
        const action = shipmentsService.resolveShipmentNextAction({
            shipment: buildBFinalReceivedShipment({ delivery_type: 'to_address' }),
            ...adminContext(ACCOUNT_B),
        });
        expect(action?.key).toBe('dispatch_to_driver');
        expect(action?.key).not.toBe('confirm_collection');
        expect(action?.key).not.toBe('transfer_to_location');
    });

    it('pickup_location with status already projected as ready_for_pickup never surfaces dispatch_to_driver', () => {
        // Pre-Slice-2 this returned null; Slice 2 now correctly surfaces
        // confirm_collection for own-network admin/ops on this exact
        // shape. Dispatch_to_driver remains correctly excluded — the
        // dispatch resolver/orchestrator scope guard is what this test
        // suite is asserting; the cascade can return the right
        // collection action instead.
        const action = shipmentsService.resolveShipmentNextAction({
            shipment: buildBFinalReceivedShipment({ current_status: 'ready_for_pickup' }),
            ...adminContext(ACCOUNT_B),
        });
        expect(action?.key).not.toBe('dispatch_to_driver');
        expect(action?.key).toBe('confirm_collection');
    });
});
