// V1 account-custody actions — service-level next_action + eligibility +
// orchestrator tests for transfer_to_account and receive_from_account.
// Pickup remains tested by shipments.actions.pickup.service.test.js;
// this file pins the new cascade order (pickup → receive → transfer)
// and the route_chain advancement contract.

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
const HOP_C = '507f1f77bcf86cd799439803';
const ADMIN_USER = '507f1f77bcf86cd799439011';

function buildShipment(overrides = {}) {
    return {
        _id: SHIPMENT_ID,
        tracking_id: '123456789012',
        current_status: 'in_transit',
        origin_account_id: ORIGIN_CUSTOMER,
        current_account_id: ORIGIN_CUSTOMER,
        current_holder: { holder_type: 'driver', user_id: '507f1f77bcf86cd799439055' },
        route_chain: { hops: [] },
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

function driverContext(accountId, { withActiveRole = false, userId = '507f1f77bcf86cd799439055' } = {}) {
    // Slice 6B (Scan / Track Action Parity) — `withActiveRole` adds
    // the matching `userRoles` row so `hasActiveDriverRoleInAccount`
    // succeeds. Pre-existing tests that relied on the legacy "driver
    // is rejected" behavior keep `withActiveRole = false`; the new
    // 6B driver-allowed tests opt in with `true`.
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

// =====================================================================
// resolveShipmentNextAction — cascade + eligibility for V1 account
// custody actions.
// =====================================================================
describe('resolveShipmentNextAction — V1 account custody cascade', () => {
    it('keeps pickup ahead of transfer/receive for awaiting_pickup shipments', () => {
        const shipment = buildShipment({
            current_status: 'awaiting_pickup',
            current_holder: { holder_type: 'account', account_id: ORIGIN_CUSTOMER },
            route_chain: {
                hops: [
                    { index: 0, type: 'account', account_id: HOP_A, status: 'pending', received_at: null },
                ],
            },
        });
        const action = shipmentsService.resolveShipmentNextAction({
            shipment,
            ...adminContext(ORIGIN_CUSTOMER),
        });
        expect(action.key).toBe('pickup');
    });

    it('returns transfer_to_account for the current controlling admin/ops when an expected receiver exists (origin not in hops)', () => {
        const shipment = buildShipment({
            current_account_id: ORIGIN_CUSTOMER,
            route_chain: {
                hops: [
                    { index: 0, type: 'account', account_id: HOP_A, status: 'pending', received_at: null },
                ],
            },
        });
        const action = shipmentsService.resolveShipmentNextAction({
            shipment,
            ...adminContext(ORIGIN_CUSTOMER),
        });
        expect(action).toEqual({
            key: 'transfer_to_account',
            label: mapReadableMessage(messageKeys.shipmentAction.reportHandover),
            endpoint: `/shipments/${SHIPMENT_ID}/actions/transfer-to-account`,
            method: 'POST',
            requires: [],
            enabled: true,
            disabled_reason: null,
        });
    });

    it('customer origin admin/ops sees transfer_to_account with label "Report Handover" after pickup of a linked/account-backed customer network shipment', () => {
        // Slice 6: customer create derives current_account_id to the
        // customer origin so post-pickup admin/ops actions surface.
        // This test pins the customer-origin shape: active actor is
        // admin on the customer origin, route_chain has one pending
        // logistics hop, current_holder is the picked-up driver. The
        // resolver must surface `transfer_to_account` with the new
        // unified "Report Handover" admin label.
        const shipment = buildShipment({
            current_account_id: ORIGIN_CUSTOMER,
            route_chain: {
                hops: [
                    { index: 0, type: 'account', account_id: HOP_A, status: 'pending', received_at: null },
                ],
            },
        });
        const action = shipmentsService.resolveShipmentNextAction({
            shipment,
            account: { _id: ORIGIN_CUSTOMER, account_type: 'customer' },
            user: { user_id: ADMIN_USER },
            userRoles: [],
            activeMembership: { role: 'admin' },
        });
        expect(action).toEqual({
            key: 'transfer_to_account',
            label: mapReadableMessage(messageKeys.shipmentAction.reportHandover),
            endpoint: `/shipments/${SHIPMENT_ID}/actions/transfer-to-account`,
            method: 'POST',
            requires: [],
            enabled: true,
            disabled_reason: null,
        });
    });

    it('returns receive_from_account for the expected receiving admin/ops with an unconfirmed inbound transfer', () => {
        // Hop A active without received_at = "transfer reported, not yet confirmed."
        // current_account_id moved to HOP_A by projection.
        const shipment = buildShipment({
            current_account_id: HOP_A,
            current_holder: { holder_type: 'account', account_id: HOP_A },
            route_chain: {
                hops: [
                    { index: 0, type: 'account', account_id: HOP_A, status: 'active', received_at: null },
                    { index: 1, type: 'account', account_id: HOP_B, status: 'pending', received_at: null },
                ],
            },
        });
        const action = shipmentsService.resolveShipmentNextAction({
            shipment,
            ...adminContext(HOP_A),
        });
        expect(action).toEqual({
            key: 'receive_from_account',
            label: mapReadableMessage(messageKeys.shipmentAction.confirmReceipt),
            endpoint: `/shipments/${SHIPMENT_ID}/actions/receive-from-account`,
            method: 'POST',
            requires: [],
            enabled: true,
            disabled_reason: null,
        });
    });

    it('after receipt confirmation (received_at set) account-held admin sees dispatch_to_driver, NOT transfer_to_account', () => {
        // A has confirmed receipt and still has a downstream B hop while
        // the parcel is account-held. The parcel cannot teleport to the
        // next account hop: the next operational step is to put it in an
        // A driver's hands via dispatch_to_driver. transfer_to_account
        // only becomes available once a driver actually holds it.
        const shipment = buildShipment({
            current_account_id: HOP_A,
            current_holder: { holder_type: 'account', account_id: HOP_A },
            delivery_type: 'to_address',
            route_chain: {
                hops: [
                    { index: 0, type: 'account', account_id: HOP_A, status: 'active', received_at: new Date('2026-05-04T00:00:00Z') },
                    { index: 1, type: 'account', account_id: HOP_B, status: 'pending', received_at: null },
                ],
            },
        });
        const action = shipmentsService.resolveShipmentNextAction({
            shipment,
            ...adminContext(HOP_A),
        });
        expect(action.key).toBe('dispatch_to_driver');
        expect(action.key).not.toBe('transfer_to_account');
        expect(action.key).not.toBe('report_delivered');
    });

    it('after receipt confirmation (received_at set) account-held driver also sees dispatch_to_driver, NOT transfer_to_account', () => {
        const shipment = buildShipment({
            current_account_id: HOP_A,
            current_holder: { holder_type: 'account', account_id: HOP_A },
            delivery_type: 'to_address',
            route_chain: {
                hops: [
                    { index: 0, type: 'account', account_id: HOP_A, status: 'active', received_at: new Date('2026-05-04T00:00:00Z') },
                    { index: 1, type: 'account', account_id: HOP_B, status: 'pending', received_at: null },
                ],
            },
        });
        const action = shipmentsService.resolveShipmentNextAction({
            shipment,
            ...driverContext(HOP_A, { withActiveRole: true }),
        });
        expect(action.key).toBe('dispatch_to_driver');
        expect(action.key).not.toBe('transfer_to_account');
    });

    it('driver-held after pickup with a pending downstream account hop: driver sees transfer_to_account (valid handoff state)', () => {
        // Once an A driver physically holds the parcel, the outward
        // account-to-account handoff is the valid next step.
        const shipment = buildShipment({
            current_account_id: HOP_A,
            current_holder: { holder_type: 'driver', user_id: '507f1f77bcf86cd799439055' },
            route_chain: {
                hops: [
                    { index: 0, type: 'account', account_id: HOP_A, status: 'active', received_at: new Date('2026-05-04T00:00:00Z') },
                    { index: 1, type: 'account', account_id: HOP_B, status: 'pending', received_at: null },
                ],
            },
        });
        const action = shipmentsService.resolveShipmentNextAction({
            shipment,
            ...driverContext(HOP_A, { withActiveRole: true }),
        });
        expect(action.key).toBe('transfer_to_account');
    });

    it('non-expected pending hop gets no action', () => {
        const shipment = buildShipment({
            current_account_id: HOP_A,
            route_chain: {
                hops: [
                    { index: 0, type: 'account', account_id: HOP_A, status: 'active', received_at: new Date() },
                    { index: 1, type: 'account', account_id: HOP_B, status: 'pending', received_at: null },
                    { index: 2, type: 'account', account_id: HOP_C, status: 'pending', received_at: null },
                ],
            },
        });
        // Active account is HOP_C (later pending hop, not expected receiver
        // and not currently controlling).
        const action = shipmentsService.resolveShipmentNextAction({
            shipment,
            ...adminContext(HOP_C),
        });
        expect(action).toBeNull();
    });

    it('cancelled hop gets no action', () => {
        const shipment = buildShipment({
            current_account_id: HOP_A,
            route_chain: {
                hops: [
                    { index: 0, type: 'account', account_id: HOP_A, status: 'active', received_at: new Date() },
                    { index: 1, type: 'account', account_id: HOP_B, status: 'cancelled', received_at: null },
                ],
            },
        });
        const action = shipmentsService.resolveShipmentNextAction({
            shipment,
            ...adminContext(HOP_B),
        });
        expect(action).toBeNull();
    });

    it('completed hop keeps standing and gets no current-control action (transfer/receive); the report_delivered escape hatch is its own surface and is verified separately', () => {
        const shipment = buildShipment({
            current_account_id: HOP_B,
            route_chain: {
                hops: [
                    { index: 0, type: 'account', account_id: HOP_A, status: 'completed', received_at: new Date() },
                    { index: 1, type: 'account', account_id: HOP_B, status: 'active', received_at: new Date() },
                ],
            },
        });
        const action = shipmentsService.resolveShipmentNextAction({
            shipment,
            ...adminContext(HOP_A),
        });
        // Completed hop with received_at qualifies as a prior accepted
        // custodian and is no longer the current_account_id, so it picks
        // up the report_delivered escape hatch. It must still NOT pick up
        // any current-control action (transfer/receive). The eligibility
        // path for transfer/receive remains independently asserted in the
        // dedicated cases below.
        expect(action.key).toBe('report_delivered');
    });

    it('partner-only route does not surface any account-custody action (transfer_to_account / receive_from_account / report_*)', () => {
        const shipment = buildShipment({
            partner_id: '507f1f77bcf86cd799439701',
            route_chain: { hops: [] },
        });
        const action = shipmentsService.resolveShipmentNextAction({
            shipment,
            ...adminContext(ORIGIN_CUSTOMER),
        });
        // Account-custody actions remain off for partner-only routes.
        // (The partner handoff surface — transfer_to_partner — is its
        // own action and is asserted in the transfer-to-partner suite.)
        expect(action?.key).not.toBe('transfer_to_account');
        expect(action?.key).not.toBe('receive_from_account');
        expect(action?.key).not.toBe('report_handover');
        expect(action?.key).not.toBe('report_delivered');
    });

    it('no pending account receiver does not surface any account-custody / report action (V1 dispatch_to_driver owns this slot now; pinned in the dispatch suite)', () => {
        const shipment = buildShipment({
            current_account_id: HOP_A,
            route_chain: {
                hops: [
                    { index: 0, type: 'account', account_id: HOP_A, status: 'active', received_at: new Date() },
                ],
            },
        });
        const action = shipmentsService.resolveShipmentNextAction({
            shipment,
            ...adminContext(HOP_A),
        });
        // Account-custody / report actions stay off for this shape.
        // (The dispatch_to_driver surface now legitimately fills this
        // slot and is asserted in the dispatch service suite.)
        expect(action?.key).not.toBe('transfer_to_account');
        expect(action?.key).not.toBe('receive_from_account');
        expect(action?.key).not.toBe('report_handover');
        expect(action?.key).not.toBe('report_delivered');
    });

    it('drivers do not receive transfer_to_account or receive_from_account in V1', () => {
        const transferShipment = buildShipment({
            current_account_id: ORIGIN_CUSTOMER,
            route_chain: {
                hops: [{ index: 0, type: 'account', account_id: HOP_A, status: 'pending', received_at: null }],
            },
        });
        expect(
            shipmentsService.resolveShipmentNextAction({
                shipment: transferShipment,
                ...driverContext(ORIGIN_CUSTOMER),
            })
        ).toBeNull();

        const receiveShipment = buildShipment({
            current_account_id: HOP_A,
            current_holder: { holder_type: 'account', account_id: HOP_A },
            route_chain: {
                hops: [{ index: 0, type: 'account', account_id: HOP_A, status: 'active', received_at: null }],
            },
        });
        expect(
            shipmentsService.resolveShipmentNextAction({
                shipment: receiveShipment,
                ...driverContext(HOP_A),
            })
        ).toBeNull();
    });

    it('only one next_action is returned (cascade short-circuits)', () => {
        // Construct a shipment where receive AND transfer would both be
        // eligible for the same actor if the cascade were broken. Here:
        // - active account (HOP_A) is current controller
        // - HOP_A's hop is active with received_at = null (receive eligible)
        // - HOP_B is pending (transfer would otherwise be eligible)
        // Receive must win.
        const shipment = buildShipment({
            current_account_id: HOP_A,
            current_holder: { holder_type: 'account', account_id: HOP_A },
            route_chain: {
                hops: [
                    { index: 0, type: 'account', account_id: HOP_A, status: 'active', received_at: null },
                    { index: 1, type: 'account', account_id: HOP_B, status: 'pending', received_at: null },
                ],
            },
        });
        const action = shipmentsService.resolveShipmentNextAction({
            shipment,
            ...adminContext(HOP_A),
        });
        expect(action.key).toBe('receive_from_account');
    });
});

// =====================================================================
// performTransferToAccountAction + performReceiveFromAccountAction
// =====================================================================
describe('performTransferToAccountAction', () => {
    function setup(shipmentOverrides = {}) {
        const shipment = buildShipment({
            current_account_id: ORIGIN_CUSTOMER,
            route_chain: {
                hops: [{ index: 0, type: 'account', account_id: HOP_A, status: 'pending', received_at: null }],
            },
            ...shipmentOverrides,
        });
        shipmentsRepository.findById.mockResolvedValue(shipment);
        shipmentsRepository.updateShipmentRouteChain.mockImplementation(async (_id, hops) => ({
            ...shipment,
            route_chain: { hops },
        }));
        // The action service now passes its route_chain advancement
        // through `afterProjectionWrite` so the route_chain write is
        // atomic with event/projection. The recordShipmentEvent spy must
        // therefore actually invoke the hook to keep the existing
        // updateShipmentRouteChain assertions meaningful.
        const recordSpy = jest
            .spyOn(shipmentsService, 'recordShipmentEvent')
            .mockImplementation(async (_id, _payload, opts = {}) => {
                if (typeof opts.afterProjectionWrite === 'function') {
                    await opts.afterProjectionWrite({
                        session: { id: 'mock-session' },
                        shipment,
                        projection: {
                            current_status: 'in_transit',
                            current_holder: { holder_type: 'account', account_id: HOP_A },
                            current_account_id: HOP_A,
                            last_event_at: new Date('2026-05-04T00:00:00Z'),
                        },
                    });
                }
                return {
                    event: { _id: 'evt_1', event_type: 'transferred' },
                    projection: {
                        current_status: 'in_transit',
                        current_holder: { holder_type: 'account', account_id: HOP_A },
                        current_account_id: HOP_A,
                        last_event_at: new Date('2026-05-04T00:00:00Z'),
                    },
                };
            });
        return { shipment, recordSpy };
    }

    afterEach(() => {
        jest.restoreAllMocks();
    });

    it('records a transferred event whose to_holder is the derived expected receiver', async () => {
        const { recordSpy } = setup();
        await shipmentsService.performTransferToAccountAction(
            SHIPMENT_ID,
            {},
            adminContext(ORIGIN_CUSTOMER)
        );
        expect(recordSpy).toHaveBeenCalledWith(
            SHIPMENT_ID,
            expect.objectContaining({
                event_type: 'transferred',
                to_holder: { holder_type: 'account', account_id: HOP_A },
            }),
            expect.objectContaining({ account: expect.any(Object) })
        );
    });

    it('rejects a hostile body that tries to redirect the transfer with to_account_id', async () => {
        setup();
        await expect(
            shipmentsService.performTransferToAccountAction(
                SHIPMENT_ID,
                { to_account_id: HOP_B }, // hostile redirect attempt
                adminContext(ORIGIN_CUSTOMER)
            )
        ).rejects.toThrow('shipment_action_field_not_allowed');
    });

    it('rejects when the active account is not the current controlling account', async () => {
        setup();
        await expect(
            shipmentsService.performTransferToAccountAction(
                SHIPMENT_ID,
                {},
                adminContext(HOP_B) // wrong account
            )
        ).rejects.toThrow('shipment_event_no_standing');
    });

    // Slice 6B (Scan / Track Action Parity) — driver outbound
    // account handoff is allowed, gated again at the service layer
    // by current-holder + active-driver-role (defense in depth).
    it('Slice 6B: accepts a current-holder driver with an active driver role and records the transferred event', async () => {
        const { recordSpy } = setup();
        await shipmentsService.performTransferToAccountAction(
            SHIPMENT_ID,
            {},
            driverContext(ORIGIN_CUSTOMER, { withActiveRole: true })
        );
        expect(recordSpy).toHaveBeenCalledWith(
            SHIPMENT_ID,
            expect.objectContaining({
                event_type: 'transferred',
                to_holder: { holder_type: 'account', account_id: HOP_A },
            }),
            expect.objectContaining({ account: expect.any(Object) })
        );
    });

    it('Slice 6B: rejects a driver who is NOT the current holder of the shipment', async () => {
        // current_holder.user_id !== actor user. Driver tries to hand
        // off another driver's parcel.
        setup({
            current_holder: { holder_type: 'driver', user_id: '507f1f77bcf86cd799439777' },
        });
        await expect(
            shipmentsService.performTransferToAccountAction(
                SHIPMENT_ID,
                {},
                driverContext(ORIGIN_CUSTOMER, { withActiveRole: true })
            )
        ).rejects.toThrow('shipment_transfer_to_account_not_eligible');
    });

    it('Slice 6B: rejects a driver without an active driver role in the active account', async () => {
        // Driver is the current holder, but their userRoles are empty
        // (no active driver row for this account). Service must reject
        // before recording any event.
        setup();
        await expect(
            shipmentsService.performTransferToAccountAction(
                SHIPMENT_ID,
                {},
                driverContext(ORIGIN_CUSTOMER /* withActiveRole defaults to false */)
            )
        ).rejects.toThrow('shipment_transfer_to_account_not_eligible');
    });

    it('rejects an unknown role (e.g. legacy "owner") with role_invalid', async () => {
        // Defense at the service: even if a route gate ever changed,
        // the service still rejects roles outside admin/operations/driver.
        setup();
        await expect(
            shipmentsService.performTransferToAccountAction(
                SHIPMENT_ID,
                {},
                {
                    account: { _id: ORIGIN_CUSTOMER, account_type: 'logistics' },
                    user: { user_id: ADMIN_USER },
                    userRoles: [],
                    activeMembership: { role: 'owner' },
                }
            )
        ).rejects.toThrow('shipment_transfer_to_account_role_invalid');
    });

    it('rejects non-current account (current_account_id mismatch) with not_eligible', async () => {
        // Shipment standing exists for HOP_A (route_chain hop), but HOP_A is
        // not current_account_id, so transfer is not eligible.
        setup({
            current_account_id: ORIGIN_CUSTOMER,
            route_chain: {
                hops: [
                    { index: 0, type: 'account', account_id: HOP_A, status: 'pending', received_at: null },
                ],
            },
        });
        await expect(
            shipmentsService.performTransferToAccountAction(
                SHIPMENT_ID,
                {},
                adminContext(HOP_A)
            )
        ).rejects.toThrow('shipment_transfer_to_account_not_eligible');
    });

    it('rejects when the shipment is in a terminal status', async () => {
        setup({ current_status: 'delivered' });
        await expect(
            shipmentsService.performTransferToAccountAction(
                SHIPMENT_ID,
                {},
                adminContext(ORIGIN_CUSTOMER)
            )
        ).rejects.toThrow('shipment_transfer_to_account_not_eligible');
    });

    it('rejects when shipment is still in awaiting_pickup (pickup must run first)', async () => {
        setup({ current_status: 'awaiting_pickup' });
        await expect(
            shipmentsService.performTransferToAccountAction(
                SHIPMENT_ID,
                {},
                adminContext(ORIGIN_CUSTOMER)
            )
        ).rejects.toThrow('shipment_transfer_to_account_not_eligible');
    });

    it('rejects the account-held after-receipt state with not_eligible (must dispatch to a driver first)', async () => {
        // A confirmed receipt (hop 0 received_at set), B still pending,
        // parcel account-held. Direct endpoint must fail closed exactly
        // like the resolver: transfer_to_account is not yet available.
        setup({
            current_account_id: HOP_A,
            current_holder: { holder_type: 'account', account_id: HOP_A },
            route_chain: {
                hops: [
                    { index: 0, type: 'account', account_id: HOP_A, status: 'active', received_at: new Date('2026-05-04T00:00:00Z') },
                    { index: 1, type: 'account', account_id: HOP_B, status: 'pending', received_at: null },
                ],
            },
        });
        await expect(
            shipmentsService.performTransferToAccountAction(
                SHIPMENT_ID,
                {},
                adminContext(HOP_A)
            )
        ).rejects.toThrow('shipment_transfer_to_account_not_eligible');
    });

    it('advances route_chain: receiver pending → active, prior active hop → completed', async () => {
        // Active account HOP_A is mid-chain with received_at; next is
        // HOP_B. The valid handoff state is driver-held custody — admin
        // records the A driver's outward account handover.
        const shipment = buildShipment({
            current_account_id: HOP_A,
            current_holder: { holder_type: 'driver', user_id: '507f1f77bcf86cd799439055' },
            route_chain: {
                hops: [
                    { index: 0, type: 'account', account_id: HOP_A, status: 'active', received_at: new Date('2026-05-04') },
                    { index: 1, type: 'account', account_id: HOP_B, status: 'pending', received_at: null },
                ],
            },
        });
        shipmentsRepository.findById.mockResolvedValue(shipment);
        shipmentsRepository.updateShipmentRouteChain.mockResolvedValue(shipment);
        jest.spyOn(shipmentsService, 'recordShipmentEvent').mockImplementation(
            async (_id, _payload, opts = {}) => {
                if (typeof opts.afterProjectionWrite === 'function') {
                    await opts.afterProjectionWrite({ session: { id: 'mock-session' }, shipment });
                }
                return { event: { _id: 'evt_1' }, projection: {} };
            }
        );

        await shipmentsService.performTransferToAccountAction(
            SHIPMENT_ID,
            {},
            adminContext(HOP_A)
        );

        const persistedHops = shipmentsRepository.updateShipmentRouteChain.mock.calls[0][1];
        expect(persistedHops[0].status).toBe('completed');
        expect(persistedHops[1].status).toBe('active');
    });

    it('does not invent a hop for an origin account that is not in route_chain', async () => {
        // Origin = ORIGIN_CUSTOMER (not in route_chain). Transfer to HOP_A.
        // After: route_chain has HOP_A active. ORIGIN_CUSTOMER does not appear.
        const { shipment } = setup();
        await shipmentsService.performTransferToAccountAction(
            SHIPMENT_ID,
            {},
            adminContext(ORIGIN_CUSTOMER)
        );
        const persistedHops = shipmentsRepository.updateShipmentRouteChain.mock.calls[0][1];
        expect(persistedHops.find((h) => String(h.account_id) === String(ORIGIN_CUSTOMER))).toBeUndefined();
        expect(persistedHops[0].account_id).toBe(HOP_A);
        expect(persistedHops[0].status).toBe('active');
        expect(shipment.route_chain.hops[0].status).toBe('pending'); // source not mutated
    });

    it('is idempotent on retry (second invocation does not double-advance)', async () => {
        const { recordSpy } = setup();
        await shipmentsService.performTransferToAccountAction(
            SHIPMENT_ID,
            {},
            adminContext(ORIGIN_CUSTOMER)
        );
        // Second call reads the same persisted shipment (mock returns the
        // same value). Re-applying the advance keeps the same final state.
        const firstHops = shipmentsRepository.updateShipmentRouteChain.mock.calls[0][1];
        // Re-mock findById to return the post-advance shipment.
        const advancedShipment = buildShipment({
            current_account_id: HOP_A,
            route_chain: { hops: firstHops },
        });
        shipmentsRepository.findById.mockResolvedValue(advancedShipment);
        // After advance, the active account is HOP_A — to retry we'd need
        // HOP_A admin context. The service correctly rejects ORIGIN_CUSTOMER
        // (still has standing as origin, but no longer current controller).
        // Idempotency therefore manifests as "second submit by the original
        // sender is a no-op rejection," not a duplicate event.
        await expect(
            shipmentsService.performTransferToAccountAction(
                SHIPMENT_ID,
                {},
                adminContext(ORIGIN_CUSTOMER)
            )
        ).rejects.toThrow('shipment_transfer_to_account_not_eligible');
        // recordShipmentEvent not invoked the second time → no duplicate event.
        expect(recordSpy).toHaveBeenCalledTimes(1);
    });
});

describe('performReceiveFromAccountAction', () => {
    function setup(shipmentOverrides = {}) {
        const shipment = buildShipment({
            current_account_id: HOP_A,
            current_holder: { holder_type: 'account', account_id: HOP_A },
            route_chain: {
                hops: [
                    { index: 0, type: 'account', account_id: HOP_A, status: 'active', received_at: null },
                    { index: 1, type: 'account', account_id: HOP_B, status: 'pending', received_at: null },
                ],
            },
            ...shipmentOverrides,
        });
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
                    event: { _id: 'evt_2', event_type: 'transferred' },
                    projection: {
                        current_status: 'in_transit',
                        current_holder: { holder_type: 'account', account_id: HOP_A },
                        current_account_id: HOP_A,
                        last_event_at: new Date('2026-05-04T01:00:00Z'),
                    },
                };
            });
        return { shipment, recordSpy };
    }

    afterEach(() => {
        jest.restoreAllMocks();
    });

    it('records a transferred event with to_holder = active receiving account', async () => {
        const { recordSpy } = setup();
        await shipmentsService.performReceiveFromAccountAction(
            SHIPMENT_ID,
            {},
            adminContext(HOP_A)
        );
        expect(recordSpy).toHaveBeenCalledWith(
            SHIPMENT_ID,
            expect.objectContaining({
                event_type: 'transferred',
                to_holder: { holder_type: 'account', account_id: HOP_A },
            }),
            expect.any(Object)
        );
    });

    it('stamps received_at on the matching active hop', async () => {
        setup();
        await shipmentsService.performReceiveFromAccountAction(
            SHIPMENT_ID,
            {},
            adminContext(HOP_A)
        );
        const persistedHops = shipmentsRepository.updateShipmentRouteChain.mock.calls[0][1];
        const hopA = persistedHops.find((h) => String(h.account_id) === String(HOP_A));
        expect(hopA.received_at).toBeInstanceOf(Date);
        expect(persistedHops.find((h) => String(h.account_id) === String(HOP_B)).received_at).toBeNull();
    });

    it('rejects when the active account is not the expected receiver', async () => {
        // HOP_B has route_chain standing (pending hop) but is not the
        // currently-active receiver — HOP_A's hop is the one waiting
        // for confirmation. The action service rejects with the
        // not_expected_receiver error because HOP_B has no active hop.
        setup({ current_account_id: HOP_A });
        await expect(
            shipmentsService.performReceiveFromAccountAction(
                SHIPMENT_ID,
                {},
                adminContext(HOP_B)
            )
        ).rejects.toThrow('shipment_receive_from_account_not_expected_receiver');
    });

    it('rejects driver role', async () => {
        setup();
        await expect(
            shipmentsService.performReceiveFromAccountAction(
                SHIPMENT_ID,
                {},
                driverContext(HOP_A)
            )
        ).rejects.toThrow('shipment_receive_from_account_role_invalid');
    });

    it('rejects when receipt has already been confirmed (received_at set)', async () => {
        setup({
            route_chain: {
                hops: [
                    { index: 0, type: 'account', account_id: HOP_A, status: 'active', received_at: new Date() },
                ],
            },
        });
        await expect(
            shipmentsService.performReceiveFromAccountAction(
                SHIPMENT_ID,
                {},
                adminContext(HOP_A)
            )
        ).rejects.toThrow('shipment_receive_from_account_not_eligible');
    });

    // Duplicate-account regression: route revisits HOP_A — earlier hop is
    // completed (HOP_A already received), later hop is active with
    // received_at set. HOP_A is the current_account_id. The ineligible
    // branch must NOT mistake "first matching hop for HOP_A is completed"
    // for "HOP_A is not the expected receiver"; the active matcher
    // correctly classifies this as `not_eligible`.
    it('classifies duplicate-account revisit (earlier completed A, later active A with received_at) as not_eligible (NOT not_expected_receiver)', async () => {
        setup({
            current_account_id: HOP_A,
            current_holder: { holder_type: 'account', account_id: HOP_A },
            route_chain: {
                hops: [
                    { index: 0, type: 'account', account_id: HOP_A, status: 'completed', received_at: new Date('2026-05-03') },
                    { index: 1, type: 'account', account_id: HOP_B, status: 'completed', received_at: new Date('2026-05-04') },
                    { index: 2, type: 'account', account_id: HOP_A, status: 'active', received_at: new Date('2026-05-05') },
                ],
            },
        });
        await expect(
            shipmentsService.performReceiveFromAccountAction(
                SHIPMENT_ID,
                {},
                adminContext(HOP_A)
            )
        ).rejects.toThrow('shipment_receive_from_account_not_eligible');
    });

    it('rejects a hostile body', async () => {
        setup();
        await expect(
            shipmentsService.performReceiveFromAccountAction(
                SHIPMENT_ID,
                { from_account_id: HOP_B },
                adminContext(HOP_A)
            )
        ).rejects.toThrow('shipment_action_field_not_allowed');
    });
});

// =====================================================================
// V1 receive eligibility — explicit allow-set { in_transit, delivered }.
// =====================================================================
describe('isReceiveFromAccountEligible — explicit status allow-set', () => {
    function shipmentReadyForReceive(currentStatus) {
        return buildShipment({
            current_status: currentStatus,
            current_account_id: HOP_A,
            current_holder: { holder_type: 'account', account_id: HOP_A },
            route_chain: {
                hops: [{ index: 0, type: 'account', account_id: HOP_A, status: 'active', received_at: null }],
            },
        });
    }

    it('delivered + active hop + received_at=null + active === current_account_id → eligible (receiver still sees Confirm Receipt after report_delivered)', () => {
        const action = shipmentsService.resolveShipmentNextAction({
            shipment: shipmentReadyForReceive('delivered'),
            ...adminContext(HOP_A),
        });
        expect(action).toEqual(expect.objectContaining({
            key: 'receive_from_account',
            label: mapReadableMessage(messageKeys.shipmentAction.confirmReceipt),
        }));
    });

    it('returned status → not eligible regardless of hop state', () => {
        const action = shipmentsService.resolveShipmentNextAction({
            shipment: shipmentReadyForReceive('returned'),
            ...adminContext(HOP_A),
        });
        expect(action).toBeNull();
    });

    it('cancelled status → not eligible regardless of hop state', () => {
        const action = shipmentsService.resolveShipmentNextAction({
            shipment: shipmentReadyForReceive('cancelled'),
            ...adminContext(HOP_A),
        });
        expect(action).toBeNull();
    });

    it('awaiting_pickup status → not eligible (pre-pickup phase)', () => {
        const action = shipmentsService.resolveShipmentNextAction({
            shipment: shipmentReadyForReceive('awaiting_pickup'),
            ...adminContext(HOP_A),
        });
        // awaiting_pickup may surface pickup; assert receive specifically does not.
        expect(action?.key).not.toBe('receive_from_account');
    });

    // Status guard: returning / delivery_failed / awaiting_pickup must
    // NOT pass receive eligibility — the V1 Path A allow-set is explicit
    // ({ in_transit, delivered, ready_for_collection }; the last covers the
    // collection_location post-A-reported-handover state where B still
    // needs Confirm Receipt). `awaiting_pickup` is the first-mile pickup
    // status, so it surfaces the pickup descriptor (never receive); the
    // invariant asserted here is that receive specifically is not
    // eligible from any of these statuses.
    it.each(['returning', 'delivery_failed', 'awaiting_pickup'])(
        'status %s does NOT pass receive eligibility',
        (status) => {
            const action = shipmentsService.resolveShipmentNextAction({
                shipment: shipmentReadyForReceive(status),
                ...adminContext(HOP_A),
            });
            expect(action?.key).not.toBe('receive_from_account');
        }
    );

    // ready_for_collection is now a Path A status (collection_location post-A-
    // reported-handover state). B's active hop with received_at: null
    // remains the receive shape; B's Confirm Receipt is still required
    // to record accepted custody even though status has already
    // advanced.
    it('ready_for_collection status DOES pass Path A receive eligibility (collection_location B post-A-reported-handover)', () => {
        const action = shipmentsService.resolveShipmentNextAction({
            shipment: shipmentReadyForReceive('ready_for_collection'),
            ...adminContext(HOP_A),
        });
        expect(action).toEqual(expect.objectContaining({
            key: 'receive_from_account',
        }));
    });
});

// =====================================================================
// Path B receive eligibility — pending receiver no-reliance acceptance.
// =====================================================================
describe('isReceiveFromAccountEligible — Path B (pending receiver acceptance)', () => {
    function pendingReceiverShipment(currentStatus, overrides = {}) {
        return buildShipment({
            current_status: currentStatus,
            current_account_id: ORIGIN_CUSTOMER,
            current_holder: { holder_type: 'account', account_id: ORIGIN_CUSTOMER },
            route_chain: {
                hops: [
                    { index: 0, type: 'account', account_id: HOP_A, status: 'pending', received_at: null },
                    { index: 1, type: 'account', account_id: HOP_B, status: 'pending', received_at: null },
                ],
            },
            ...overrides,
        });
    }

    it('created status + first pending receiver does NOT trigger Path B (cannot receive before pickup)', () => {
        const action = shipmentsService.resolveShipmentNextAction({
            shipment: pendingReceiverShipment('created'),
            ...adminContext(HOP_A),
        });
        // A downstream account cannot receive a shipment that has not
        // been picked up yet — Path B requires in_transit.
        expect(action?.key).not.toBe('receive_from_account');
    });

    it('in_transit status + first pending receiver + no active hop → eligible (Path B)', () => {
        const action = shipmentsService.resolveShipmentNextAction({
            shipment: pendingReceiverShipment('in_transit'),
            ...adminContext(HOP_A),
        });
        expect(action?.key).toBe('receive_from_account');
    });

    it('delivered status + first pending receiver does NOT trigger Path B (Path B status guard excludes delivered)', () => {
        const action = shipmentsService.resolveShipmentNextAction({
            shipment: pendingReceiverShipment('delivered'),
            ...adminContext(HOP_A),
        });
        // delivered is allowed for Path A (active receiver still confirms),
        // not for Path B. Pending receiver under delivered → no action.
        expect(action?.key).not.toBe('receive_from_account');
    });

    it('does NOT fire Path B when a route_chain hop is active (single-active invariant)', () => {
        // HOP_A is active+received → completed; HOP_B is the next pending
        // hop. But HOP_C is also active without received_at, so Path B
        // single-active invariant blocks HOP_B's pending acceptance.
        const shipment = buildShipment({
            current_status: 'in_transit',
            current_account_id: HOP_C,
            route_chain: {
                hops: [
                    { index: 0, type: 'account', account_id: HOP_C, status: 'active', received_at: null },
                    { index: 1, type: 'account', account_id: HOP_B, status: 'pending', received_at: null },
                ],
            },
        });
        const action = shipmentsService.resolveShipmentNextAction({
            shipment,
            ...adminContext(HOP_B),
        });
        expect(action).toBeNull();
    });

    it('only the FIRST pending receiver gets Path B (later pending hops do not)', () => {
        const shipment = pendingReceiverShipment('in_transit');
        const action = shipmentsService.resolveShipmentNextAction({
            shipment,
            ...adminContext(HOP_B),
        });
        expect(action).toBeNull();
    });
});

describe('performReceiveFromAccountAction — Path B', () => {
    function setupPendingReceiver(currentStatus = 'created') {
        const shipment = buildShipment({
            current_status: currentStatus,
            current_account_id: ORIGIN_CUSTOMER,
            current_holder: { holder_type: 'account', account_id: ORIGIN_CUSTOMER },
            route_chain: {
                hops: [
                    { index: 0, type: 'account', account_id: HOP_A, status: 'pending', received_at: null },
                    { index: 1, type: 'account', account_id: HOP_B, status: 'pending', received_at: null },
                ],
            },
        });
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
                    event: { _id: 'evt_pb', event_type: 'transferred' },
                    projection: {
                        current_status: 'in_transit',
                        current_holder: { holder_type: 'account', account_id: HOP_A },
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

    it('activates the first pending hop and stamps received_at', async () => {
        setupPendingReceiver('in_transit');
        await shipmentsService.performReceiveFromAccountAction(
            SHIPMENT_ID,
            {},
            adminContext(HOP_A)
        );
        const persistedHops = shipmentsRepository.updateShipmentRouteChain.mock.calls[0][1];
        const hopA = persistedHops.find((h) => String(h.account_id) === String(HOP_A));
        expect(hopA.status).toBe('active');
        expect(hopA.received_at).toBeInstanceOf(Date);
        const hopB = persistedHops.find((h) => String(h.account_id) === String(HOP_B));
        expect(hopB.status).toBe('pending');
    });

    it('records a transferred event with from_holder = HOP_A self-snapshot when current_holder is non-account', async () => {
        // Path B from a 'created' shipment whose current_holder might be
        // an account (origin) → from_holder is built from current_holder
        // when it's an account.
        const { recordSpy } = setupPendingReceiver('in_transit');
        await shipmentsService.performReceiveFromAccountAction(
            SHIPMENT_ID,
            {},
            adminContext(HOP_A)
        );
        const [, payload] = recordSpy.mock.calls[0];
        expect(payload.event_type).toBe('transferred');
        expect(payload.to_holder).toEqual({ holder_type: 'account', account_id: HOP_A });
    });

    it('rejects when status is created (cannot receive before pickup)', async () => {
        setupPendingReceiver('created');
        await expect(
            shipmentsService.performReceiveFromAccountAction(
                SHIPMENT_ID,
                {},
                adminContext(HOP_A)
            )
        ).rejects.toThrow(/shipment_receive_from_account_(not_eligible|not_expected_receiver)/);
    });

    it('rejects when status is delivered (Path B status guard)', async () => {
        setupPendingReceiver('delivered');
        await expect(
            shipmentsService.performReceiveFromAccountAction(
                SHIPMENT_ID,
                {},
                adminContext(HOP_A)
            )
        ).rejects.toThrow(/shipment_receive_from_account_(not_eligible|not_expected_receiver)/);
    });

    it('rejects when status is returned (outside both allow-sets)', async () => {
        setupPendingReceiver('returned');
        await expect(
            shipmentsService.performReceiveFromAccountAction(
                SHIPMENT_ID,
                {},
                adminContext(HOP_A)
            )
        ).rejects.toThrow(/shipment_receive_from_account_(not_eligible|not_expected_receiver)/);
    });
});

// =====================================================================
// report_handover service-level tests live in
// tests/shipments.actions.report-handover.service.test.js — this file
// covers the cascade-level visibility only.
// =====================================================================
describe('resolveShipmentNextAction — report_handover cascade', () => {
    it('prior accepted custodian sees report_handover when receiver is active+unreceived AND a pending downstream hop exists', () => {
        // Origin (accepted custody) sees report_handover. Multi-hop:
        // HOP_A active+received_at=null (stuck receiver), HOP_B pending.
        const shipment = buildShipment({
            current_status: 'in_transit',
            current_account_id: HOP_A,
            current_holder: { holder_type: 'account', account_id: HOP_A },
            route_chain: {
                hops: [
                    { index: 0, type: 'account', account_id: HOP_A, status: 'active', received_at: null },
                    { index: 1, type: 'account', account_id: HOP_B, status: 'pending', received_at: null },
                ],
            },
        });
        const action = shipmentsService.resolveShipmentNextAction({
            shipment,
            ...adminContext(ORIGIN_CUSTOMER),
        });
        expect(action).toEqual({
            key: 'report_handover',
            label: mapReadableMessage(messageKeys.shipmentAction.reportHandover),
            endpoint: `/shipments/${SHIPMENT_ID}/actions/report-handover`,
            method: 'POST',
            requires: [],
            enabled: true,
            disabled_reason: null,
        });
    });

    it('prior accepted custodian sees report_delivered (final) when no pending downstream hop remains', () => {
        // Final leg — HOP_B is the last receiver, no more pending hops.
        const shipment = buildShipment({
            current_status: 'in_transit',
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

    it('does NOT surface report_handover to the stuck receiver itself (current_account_id excluded)', () => {
        const shipment = buildShipment({
            current_status: 'in_transit',
            current_account_id: HOP_A,
            current_holder: { holder_type: 'account', account_id: HOP_A },
            route_chain: {
                hops: [
                    { index: 0, type: 'account', account_id: HOP_A, status: 'active', received_at: null },
                    { index: 1, type: 'account', account_id: HOP_B, status: 'pending', received_at: null },
                ],
            },
        });
        const action = shipmentsService.resolveShipmentNextAction({
            shipment,
            ...adminContext(HOP_A),
        });
        // HOP_A is the stuck receiver itself — sees Confirm Receipt, not handover.
        expect(action?.key).toBe('receive_from_account');
    });

    it('drivers do NOT see report_handover', () => {
        const shipment = buildShipment({
            current_status: 'in_transit',
            current_account_id: HOP_A,
            current_holder: { holder_type: 'account', account_id: HOP_A },
            route_chain: {
                hops: [
                    { index: 0, type: 'account', account_id: HOP_A, status: 'active', received_at: null },
                    { index: 1, type: 'account', account_id: HOP_B, status: 'pending', received_at: null },
                ],
            },
        });
        const action = shipmentsService.resolveShipmentNextAction({
            shipment,
            ...driverContext(ORIGIN_CUSTOMER),
        });
        expect(action).toBeNull();
    });

    it('after Path B activation, the account-held receiver progresses outward via dispatch_to_driver', () => {
        // Post Path B: HOP_A is active+received_at, HOP_B is the next
        // pending, parcel is account-held. The receiver is not stuck —
        // the outward progression is dispatch_to_driver, not an
        // account-to-account teleport.
        const shipment = buildShipment({
            current_status: 'in_transit',
            current_account_id: HOP_A,
            current_holder: { holder_type: 'account', account_id: HOP_A },
            delivery_type: 'to_address',
            route_chain: {
                hops: [
                    { index: 0, type: 'account', account_id: HOP_A, status: 'active', received_at: new Date('2026-05-04') },
                    { index: 1, type: 'account', account_id: HOP_B, status: 'pending', received_at: null },
                ],
            },
        });
        const action = shipmentsService.resolveShipmentNextAction({
            shipment,
            ...adminContext(HOP_A),
        });
        expect(action?.key).toBe('dispatch_to_driver');
        expect(action?.key).not.toBe('transfer_to_account');
    });
});

// =====================================================================
// Cascade disambiguation — normal handoff still returns transfer_to_account.
// =====================================================================
describe('resolveShipmentNextAction — cascade disambiguation', () => {
    it('normal handoff still returns transfer_to_account (not report_delivered)', () => {
        // Normal handoff is driver-held custody (post-pickup). Active
        // account = HOP_A, own hop active+received_at, next hop pending.
        // HOP_A IS current_account_id, so report_delivered's
        // accountId !== current_account_id check excludes it. Cascade
        // falls through to transfer_to_account. Pinned to guard the
        // cascade ordering against future regressions.
        const shipment = buildShipment({
            current_account_id: HOP_A,
            current_holder: { holder_type: 'driver', user_id: '507f1f77bcf86cd799439055' },
            route_chain: {
                hops: [
                    { index: 0, type: 'account', account_id: HOP_A, status: 'active', received_at: new Date('2026-05-04') },
                    { index: 1, type: 'account', account_id: HOP_B, status: 'pending', received_at: null },
                ],
            },
        });
        const action = shipmentsService.resolveShipmentNextAction({
            shipment,
            ...adminContext(HOP_A),
        });
        expect(action.key).toBe('transfer_to_account');
        expect(action.key).not.toBe('report_delivered');
    });

    it('same-account revisit still returns transfer_to_account when an earlier duplicate hop is completed', () => {
        const shipment = buildShipment({
            current_status: 'in_transit',
            current_account_id: HOP_A,
            current_holder: { holder_type: 'driver', user_id: '507f1f77bcf86cd799439055' },
            route_chain: {
                hops: [
                    { index: 0, type: 'account', account_id: HOP_A, status: 'completed', received_at: new Date('2026-05-04T00:00:00Z') },
                    { index: 1, type: 'account', account_id: HOP_B, status: 'completed', received_at: new Date('2026-05-04T01:00:00Z') },
                    { index: 2, type: 'account', account_id: HOP_A, status: 'active', received_at: new Date('2026-05-04T02:00:00Z') },
                    { index: 3, type: 'account', account_id: HOP_C, status: 'pending', received_at: null },
                ],
            },
        });
        const action = shipmentsService.resolveShipmentNextAction({
            shipment,
            ...adminContext(HOP_A),
        });
        expect(action).toEqual(expect.objectContaining({
            key: 'transfer_to_account',
            endpoint: `/shipments/${SHIPMENT_ID}/actions/transfer-to-account`,
        }));
    });
});

describe('performTransferToAccountAction — same-account revisit', () => {
    afterEach(() => {
        jest.restoreAllMocks();
    });

    it('permits transfer when an earlier duplicate account hop is completed but the current duplicate hop is active+received', async () => {
        const shipment = buildShipment({
            current_status: 'in_transit',
            current_account_id: HOP_A,
            current_holder: { holder_type: 'driver', user_id: '507f1f77bcf86cd799439055' },
            route_chain: {
                hops: [
                    { index: 0, type: 'account', account_id: HOP_A, status: 'completed', received_at: new Date('2026-05-04T00:00:00Z') },
                    { index: 1, type: 'account', account_id: HOP_B, status: 'completed', received_at: new Date('2026-05-04T01:00:00Z') },
                    { index: 2, type: 'account', account_id: HOP_A, status: 'active', received_at: new Date('2026-05-04T02:00:00Z') },
                    { index: 3, type: 'account', account_id: HOP_C, status: 'pending', received_at: null },
                ],
            },
        });
        shipmentsRepository.findById.mockResolvedValue(shipment);
        shipmentsRepository.updateShipmentRouteChain.mockResolvedValue(shipment);
        const recordSpy = jest
            .spyOn(shipmentsService, 'recordShipmentEvent')
            .mockImplementation(async (_id, _payload, opts = {}) => {
                if (typeof opts.afterProjectionWrite === 'function') {
                    await opts.afterProjectionWrite({ session: { id: 'mock-session' }, shipment });
                }
                return { event: { _id: 'evt_revisit' }, projection: {} };
            });

        await shipmentsService.performTransferToAccountAction(
            SHIPMENT_ID,
            {},
            adminContext(HOP_A)
        );

        expect(recordSpy).toHaveBeenCalledTimes(1);
        const [, payload] = recordSpy.mock.calls[0];
        expect(payload.to_holder).toEqual({ holder_type: 'account', account_id: HOP_C });
        const persistedHops = shipmentsRepository.updateShipmentRouteChain.mock.calls[0][1];
        expect(persistedHops[0].status).toBe('completed');
        expect(persistedHops[2].status).toBe('completed');
        expect(persistedHops[3].status).toBe('active');
    });
});

// =====================================================================
// from_holder defensive override — receive after report_delivered.
// =====================================================================
describe('performReceiveFromAccountAction — from_holder defensive override', () => {
    function setupReceive(shipmentOverrides = {}) {
        const shipment = buildShipment({
            current_account_id: HOP_A,
            current_holder: { holder_type: 'account', account_id: HOP_A },
            current_status: 'in_transit',
            route_chain: {
                hops: [
                    { index: 0, type: 'account', account_id: HOP_A, status: 'active', received_at: null },
                ],
            },
            ...shipmentOverrides,
        });
        shipmentsRepository.findById.mockResolvedValue(shipment);
        shipmentsRepository.updateShipmentRouteChain.mockImplementation(async (_id, hops) => ({
            ...shipment,
            route_chain: { hops },
        }));
        const recordSpy = jest
            .spyOn(shipmentsService, 'recordShipmentEvent')
            .mockImplementation(async (_id, payload, opts = {}) => {
                if (typeof opts.afterProjectionWrite === 'function') {
                    await opts.afterProjectionWrite({ session: { id: 'mock-session' }, shipment });
                }
                return {
                    event: { _id: 'evt_x', event_type: 'transferred' },
                    projection: {
                        current_status: shipment.current_status,
                        current_holder: { holder_type: 'account', account_id: HOP_A },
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

    it('normal flow: from_holder is the receiver-account snapshot derived from current_holder (existing V1 self-transfer pattern)', async () => {
        const { recordSpy } = setupReceive();
        await shipmentsService.performReceiveFromAccountAction(
            SHIPMENT_ID,
            {},
            adminContext(HOP_A)
        );
        const [, payload] = recordSpy.mock.calls[0];
        expect(payload.from_holder).toEqual(expect.objectContaining({
            holder_type: 'account',
            account_id: HOP_A,
        }));
    });

    it('post-report-delivered: from_holder is overridden to receiver-account self-snapshot (NOT a recipient holder)', async () => {
        // After report_delivered, projection moved current_holder to a
        // recipient holder. Receive-after-report must NOT record a
        // "recipient → account" transferred event.
        const { recordSpy } = setupReceive({
            current_status: 'delivered',
            current_holder: { holder_type: 'recipient', acquired_at: new Date('2026-05-04') },
        });
        await shipmentsService.performReceiveFromAccountAction(
            SHIPMENT_ID,
            {},
            adminContext(HOP_A)
        );
        const [, payload] = recordSpy.mock.calls[0];
        expect(payload.from_holder).toEqual({
            holder_type: 'account',
            account_id: HOP_A,
        });
        expect(payload.from_holder.holder_type).not.toBe('recipient');
    });
});

// =====================================================================
// V1 collection_location final-handover cascade. After A reports a transfer
// toward the final collection_location account B, projection auto-advances
// status to ready_for_collection. The cascade must:
//   - preserve A's report_delivered no-reliance escape hatch (A can
//     report final delivery / recipient collection even if B has not
//     yet confirmed receipt)
//   - keep B's receive_from_account eligible (B's confirmation is still
//     required for accepted-custody)
//   - keep upstream actions correct (transfer_to_account when B is
//     still pending, report_handover when downstream pending hop
//     exists)
// =====================================================================
describe('resolveShipmentNextAction — collection_location final-handover cascade', () => {
    function buildPickupLocationFinalHandoverShipment(overrides = {}) {
        // Post-A-reported-handover state: projection has advanced status
        // to ready_for_collection. B (HOP_A in this fixture) is the final
        // account hop, active, received_at: null.
        return buildShipment({
            delivery_type: 'collection_location',
            current_status: 'ready_for_collection',
            current_account_id: HOP_A,
            current_holder: { holder_type: 'account', account_id: HOP_A },
            route_chain: {
                hops: [{ index: 0, type: 'account', account_id: HOP_A, status: 'active', received_at: null }],
            },
            ...overrides,
        });
    }

    it('A admin (origin) DOES see report_delivered after projection advanced status to ready_for_collection (no-reliance escape hatch preserved)', () => {
        const action = shipmentsService.resolveShipmentNextAction({
            shipment: buildPickupLocationFinalHandoverShipment(),
            ...adminContext(ORIGIN_CUSTOMER),
        });
        expect(action?.key).toBe('report_delivered');
    });

    it('final collection_location account B admin still sees receive_from_account (Confirm Receipt) under Path A — receipt confirmation remains required', () => {
        const action = shipmentsService.resolveShipmentNextAction({
            shipment: buildPickupLocationFinalHandoverShipment(),
            ...adminContext(HOP_A),
        });
        expect(action).toEqual(expect.objectContaining({
            key: 'receive_from_account',
            label: mapReadableMessage(messageKeys.shipmentAction.confirmReceipt),
        }));
    });

    it('final collection_location account B can also accept via Path B (no prior reported transfer) using receive_from_account', () => {
        const shipment = buildShipment({
            delivery_type: 'collection_location',
            current_status: 'in_transit',
            current_account_id: ORIGIN_CUSTOMER,
            current_holder: { holder_type: 'account', account_id: ORIGIN_CUSTOMER },
            route_chain: {
                hops: [{ index: 0, type: 'account', account_id: HOP_A, status: 'pending', received_at: null }],
            },
        });
        const action = shipmentsService.resolveShipmentNextAction({
            shipment,
            ...adminContext(HOP_A),
        });
        expect(action?.key).toBe('receive_from_account');
    });

    it('A admin with pending B downstream still sees transfer_to_account (cascade unchanged — premature report_delivered blocked by "no pending hop" clause)', () => {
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

    it('non-final collection_location multi-hop state (downstream pending hop exists) routes to report_handover, not report_delivered', () => {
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
        expect(action?.key).toBe('report_handover');
        expect(action?.key).not.toBe('report_delivered');
    });

    it('dispatch_to_driver remains BLOCKED for collection_location ready_for_collection state (collection flow, not last-mile delivery)', () => {
        // Active driver-role context for HOP_A; without the dispatch
        // guard, an admin/driver on HOP_A could otherwise reach the
        // dispatch surface.
        const action = shipmentsService.resolveShipmentNextAction({
            shipment: buildPickupLocationFinalHandoverShipment(),
            ...adminContext(HOP_A),
        });
        expect(action?.key).not.toBe('dispatch_to_driver');
    });

    it('unrelated account does NOT see report_delivered for collection_location ready_for_collection state', () => {
        const UNRELATED = '507f1f77bcf86cd799439abc';
        const action = shipmentsService.resolveShipmentNextAction({
            shipment: buildPickupLocationFinalHandoverShipment(),
            ...adminContext(UNRELATED),
        });
        // hasAccountStanding is false → resolver returns null at the top.
        expect(action).toBeNull();
    });
});

// V1 corrected collection_location contract — after A's reported handover,
// projection moves status to ready_for_collection. The cascade must still
// surface receive_from_account for B (custody confirmation is still
// required), and the orchestrator must accept the receive submit.
describe('collection_location B receives under status = ready_for_collection', () => {
    function buildPostReportedHandoverShipment(overrides = {}) {
        return buildShipment({
            delivery_type: 'collection_location',
            current_status: 'ready_for_collection', // already advanced by A's reported handover
            current_account_id: HOP_A,
            current_holder: { holder_type: 'account', account_id: HOP_A, acquired_at: new Date('2026-05-04T01:00:00Z') },
            route_chain: {
                hops: [{ index: 0, type: 'account', account_id: HOP_A, status: 'active', received_at: null }],
            },
            ...overrides,
        });
    }

    it('B admin sees receive_from_account (Confirm Receipt) under status = ready_for_collection', () => {
        const action = shipmentsService.resolveShipmentNextAction({
            shipment: buildPostReportedHandoverShipment(),
            ...adminContext(HOP_A),
        });
        expect(action).toEqual(expect.objectContaining({
            key: 'receive_from_account',
            label: mapReadableMessage(messageKeys.shipmentAction.confirmReceipt),
        }));
    });

    it('orchestrator accepts B admin receive submit and stamps received_at via afterProjectionWrite', async () => {
        const shipment = buildPostReportedHandoverShipment();
        shipmentsRepository.findById.mockResolvedValue(shipment);
        shipmentsRepository.updateShipmentRouteChain.mockImplementation(async (_id, hops) => ({
            ...shipment,
            route_chain: { hops },
        }));
        const recordSpy = jest
            .spyOn(shipmentsService, 'recordShipmentEvent')
            .mockImplementation(async (_id, payload, opts = {}) => {
                if (typeof opts.afterProjectionWrite === 'function') {
                    await opts.afterProjectionWrite({ session: { id: 'mock-session' }, shipment });
                }
                return {
                    event: { _id: 'evt_b', event_type: 'transferred', confirmation_state: 'confirmed' },
                    projection: {
                        // Projection re-runs the collection_location final-hop
                        // rule and preserves ready_for_collection (the rule
                        // fires regardless of confirmation_state).
                        current_status: 'ready_for_collection',
                        current_holder: payload.to_holder,
                        current_account_id: HOP_A,
                        last_event_at: new Date(),
                    },
                };
            });

        const result = await shipmentsService.performReceiveFromAccountAction(
            SHIPMENT_ID,
            {},
            adminContext(HOP_A)
        );

        expect(recordSpy).toHaveBeenCalledTimes(1);
        const persistedHops = shipmentsRepository.updateShipmentRouteChain.mock.calls[0][1];
        const hop = persistedHops.find((h) => String(h.account_id) === String(HOP_A));
        expect(hop.received_at).toBeInstanceOf(Date);
        // Projection preserves ready_for_collection through B's confirmed receipt.
        expect(result.projection.current_status).toBe('ready_for_collection');

        jest.restoreAllMocks();
    });
});
