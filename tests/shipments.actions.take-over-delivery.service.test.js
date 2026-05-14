// Slice 4 of the Delivery Run lifecycle correction — driver-to-driver
// custody takeover during recipient-facing delivery.
//
// What this slice does:
//   - lets a different active driver in the same controlling account
//     scan an `out_for_delivery` shipment held by another driver and
//     take physical custody;
//   - records the existing `transferred` event;
//   - status stays `out_for_delivery` (projection's
//     PRESERVE_ON_TRANSFERRED preserves it);
//   - `current_holder.user_id` advances to the authenticated driver;
//   - `current_account_id` is unchanged;
//   - `route_chain` is NOT mutated;
//   - admin/operations cannot call this action;
//   - takeover does NOT require an active delivery run;
//   - Slice 2's confirm-delivery run gate stays intact (driver still
//     needs an active run to confirm delivery after taking over).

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
// Slice 4 must NOT consult `deliveryRunsRepository` from the takeover
// path. The mock surfaces a throw-on-call so any accidental coupling
// is caught immediately.
jest.mock('../src/modules/delivery_runs/delivery_runs.repository', () => ({
    findCurrentRunByDriverAccount: jest.fn(() => {
        throw new Error('takeover_must_not_consult_delivery_runs');
    }),
    endRunIfNotEnded: jest.fn(() => {
        throw new Error('takeover_must_not_consult_delivery_runs');
    }),
    createRun: jest.fn(() => {
        throw new Error('takeover_must_not_consult_delivery_runs');
    }),
    isDuplicateKeyError: () => false,
}));

const shipmentsService = require('../src/modules/shipments/shipments.service');
const shipmentsRepository = require('../src/modules/shipments/shipments.repository');
const deliveryRunsRepository = require('../src/modules/delivery_runs/delivery_runs.repository');

const SHIPMENT_ID = '507f1f77bcf86cd799439030';
const ACCOUNT_A = '507f1f77bcf86cd799439500';
const ACCOUNT_OTHER = '507f1f77bcf86cd799439999';
const DRIVER_B = '507f1f77bcf86cd799439055'; // taking over (auth user)
const DRIVER_A = '507f1f77bcf86cd799439056'; // current holder
const PARTNER_ID = '507f1f77bcf86cd799439701';
const LOCATION_ID = '507f1f77bcf86cd799439901';

function driverContext(accountId, userId = DRIVER_B, controllingAccountId = null) {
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

function adminContext(accountId) {
    return {
        account: { _id: accountId, account_type: 'logistics' },
        user: { user_id: '507f1f77bcf86cd799439011' },
        userRoles: [],
        activeMembership: { role: 'admin' },
    };
}

function operationsContext(accountId) {
    return {
        account: { _id: accountId, account_type: 'logistics' },
        user: { user_id: '507f1f77bcf86cd799439011' },
        userRoles: [],
        activeMembership: { role: 'operations' },
    };
}

function buildOutForDeliveryShipment(overrides = {}) {
    // Default: driver-A-held, out_for_delivery, to_address, account A
    // is current controller.
    return {
        _id: SHIPMENT_ID,
        tracking_id: '987654321040',
        delivery_type: 'to_address',
        current_status: 'out_for_delivery',
        origin_account_id: ACCOUNT_A,
        current_account_id: ACCOUNT_A,
        current_holder: { holder_type: 'driver', user_id: DRIVER_A, acquired_at: new Date('2026-05-08T10:00:00Z') },
        route_chain: { hops: [] },
        partner_id: null,
        ...overrides,
    };
}

beforeEach(() => {
    jest.clearAllMocks();
});

afterEach(() => {
    jest.restoreAllMocks();
});

// =====================================================================
// Scanner — eligibility-shaped resolver tests are exercised by the
// scanner-result suite. Here we focus on the orchestrator (and confirm
// the `resolveShipmentNextAction` cascade does NOT expose takeover
// from the broad detail-view path).
// =====================================================================

describe('resolveShipmentNextAction — take_over_delivery is NOT a broad next_action', () => {
    it('admin viewing an out_for_delivery shipment held by a different driver does NOT see take_over_delivery', () => {
        const shipment = buildOutForDeliveryShipment();
        const action = shipmentsService.resolveShipmentNextAction({
            shipment,
            ...adminContext(ACCOUNT_A),
        });
        // Admin/operations on this shape now see the Slice 3
        // current-controller `report_delivered` (rank 4) — never the
        // scanner-only takeover key.
        expect(action?.key).not.toBe('take_over_delivery');
    });

    it('non-holder driver viewing detail does NOT see take_over_delivery from the broad next_action cascade', () => {
        const shipment = buildOutForDeliveryShipment();
        const action = shipmentsService.resolveShipmentNextAction({
            shipment,
            ...driverContext(ACCOUNT_A, DRIVER_B),
        });
        // The broad `resolveShipmentNextAction` does NOT include any
        // `take_over_delivery` branch — the action is scanner-only.
        expect(action?.key).not.toBe('take_over_delivery');
    });
});

// =====================================================================
// Orchestrator — performTakeOverDeliveryAction
// =====================================================================
describe('performTakeOverDeliveryAction', () => {
    function setup(shipmentOverrides = {}, recordImpl) {
        const shipment = buildOutForDeliveryShipment(shipmentOverrides);
        shipmentsRepository.findById.mockResolvedValue(shipment);
        shipmentsRepository.updateShipmentRouteChain.mockResolvedValue(shipment);
        const recordSpy = jest
            .spyOn(shipmentsService, 'recordShipmentEvent')
            .mockImplementation(recordImpl || (async (_id, payload, opts = {}) => {
                // takeover does NOT pass an afterProjectionWrite hook
                // (no route_chain mutation).
                expect(opts.afterProjectionWrite).toBeUndefined();
                return {
                    event: { _id: 'evt_to', event_type: 'transferred', confirmation_state: 'confirmed' },
                    projection: {
                        // PRESERVE_ON_TRANSFERRED keeps out_for_delivery.
                        current_status: 'out_for_delivery',
                        current_holder: payload.to_holder,
                        current_account_id: shipment.current_account_id,
                        last_event_at: new Date(),
                    },
                };
            }));
        return { shipment, recordSpy };
    }

    it('same-account driver records a transferred event with from_holder=previous driver and to_holder=auth driver', async () => {
        const { shipment, recordSpy } = setup();
        const result = await shipmentsService.performTakeOverDeliveryAction(
            SHIPMENT_ID,
            {},
            driverContext(ACCOUNT_A, DRIVER_B)
        );

        expect(recordSpy).toHaveBeenCalledTimes(1);
        const [, payload] = recordSpy.mock.calls[0];
        expect(payload.event_type).toBe('transferred');
        expect(payload.to_holder).toEqual({ holder_type: 'driver', user_id: DRIVER_B });
        expect(payload.from_holder).toEqual(expect.objectContaining({
            holder_type: 'driver',
            user_id: DRIVER_A,
        }));
        // Status stays out_for_delivery; current_holder advances.
        expect(result.projection.current_status).toBe('out_for_delivery');
        expect(result.projection.current_holder).toEqual(payload.to_holder);
        // current_account_id is preserved (driver to_holder is non-account).
        expect(result.projection.current_account_id).toBe(shipment.current_account_id);
        // route_chain is NOT mutated.
        expect(shipmentsRepository.updateShipmentRouteChain).not.toHaveBeenCalled();
    });

    it('does NOT consult deliveryRunsRepository on the takeover path', async () => {
        // The repository mocks are configured to throw on any call.
        // If the orchestrator accidentally consults run state, this
        // test fails immediately.
        const { recordSpy } = setup();
        await shipmentsService.performTakeOverDeliveryAction(
            SHIPMENT_ID,
            {},
            driverContext(ACCOUNT_A, DRIVER_B)
        );
        expect(recordSpy).toHaveBeenCalledTimes(1);
        expect(deliveryRunsRepository.findCurrentRunByDriverAccount).not.toHaveBeenCalled();
        expect(deliveryRunsRepository.endRunIfNotEnded).not.toHaveBeenCalled();
        expect(deliveryRunsRepository.createRun).not.toHaveBeenCalled();
    });

    it('rejects when the authenticated driver is already the current holder (no-op shape)', async () => {
        setup({
            current_holder: { holder_type: 'driver', user_id: DRIVER_B, acquired_at: new Date() },
        });
        await expect(
            shipmentsService.performTakeOverDeliveryAction(
                SHIPMENT_ID,
                {},
                driverContext(ACCOUNT_A, DRIVER_B)
            )
        ).rejects.toThrow('shipment_take_over_delivery_not_eligible');
    });

    it('rejects when status is in_transit (status-disjoint with takeover)', async () => {
        setup({
            current_status: 'in_transit',
        });
        await expect(
            shipmentsService.performTakeOverDeliveryAction(
                SHIPMENT_ID,
                {},
                driverContext(ACCOUNT_A, DRIVER_B)
            )
        ).rejects.toThrow('shipment_take_over_delivery_not_eligible');
    });

    it('rejects when status is delivered (terminal)', async () => {
        setup({
            current_status: 'delivered',
            current_holder: { holder_type: 'recipient', acquired_at: new Date() },
        });
        await expect(
            shipmentsService.performTakeOverDeliveryAction(
                SHIPMENT_ID,
                {},
                driverContext(ACCOUNT_A, DRIVER_B)
            )
        ).rejects.toThrow('shipment_take_over_delivery_not_eligible');
    });

    it('rejects when current holder is an account', async () => {
        setup({
            current_holder: { holder_type: 'account', account_id: ACCOUNT_A },
        });
        await expect(
            shipmentsService.performTakeOverDeliveryAction(
                SHIPMENT_ID,
                {},
                driverContext(ACCOUNT_A, DRIVER_B)
            )
        ).rejects.toThrow('shipment_take_over_delivery_not_eligible');
    });

    it('rejects when current holder is a location', async () => {
        setup({
            current_holder: { holder_type: 'location', location_id: LOCATION_ID },
        });
        await expect(
            shipmentsService.performTakeOverDeliveryAction(
                SHIPMENT_ID,
                {},
                driverContext(ACCOUNT_A, DRIVER_B)
            )
        ).rejects.toThrow('shipment_take_over_delivery_not_eligible');
    });

    it('rejects when current holder is a partner', async () => {
        setup({
            partner_id: PARTNER_ID,
            current_holder: {
                holder_type: 'partner',
                partner_id: PARTNER_ID,
                acquired_at: new Date(),
            },
        });
        await expect(
            shipmentsService.performTakeOverDeliveryAction(
                SHIPMENT_ID,
                {},
                driverContext(ACCOUNT_A, DRIVER_B)
            )
        ).rejects.toThrow('shipment_take_over_delivery_not_eligible');
    });

    it('rejects when current holder is a recipient (defensive — terminal state should not reach here)', async () => {
        setup({
            current_holder: { holder_type: 'recipient', acquired_at: new Date() },
        });
        await expect(
            shipmentsService.performTakeOverDeliveryAction(
                SHIPMENT_ID,
                {},
                driverContext(ACCOUNT_A, DRIVER_B)
            )
        ).rejects.toThrow('shipment_take_over_delivery_not_eligible');
    });

    it('rejects a foreign-account driver (no driver role on the controlling account)', async () => {
        setup();
        // driver context with userRoles scoped to a DIFFERENT account
        // (ACCOUNT_OTHER). Active account is ACCOUNT_A, but the driver
        // has no driver role there.
        const ctx = {
            account: { _id: ACCOUNT_A, account_type: 'logistics' },
            user: { user_id: DRIVER_B },
            userRoles: [
                {
                    user_id: DRIVER_B,
                    account_id: ACCOUNT_OTHER,
                    role: 'driver',
                    is_active: true,
                    is_deleted: false,
                },
            ],
            activeMembership: { role: 'driver' },
        };
        await expect(
            shipmentsService.performTakeOverDeliveryAction(SHIPMENT_ID, {}, ctx)
        ).rejects.toThrow('shipment_take_over_delivery_not_eligible');
    });

    it('rejects when the active account is not the current controller of the shipment', async () => {
        setup({
            current_account_id: ACCOUNT_OTHER,
        });
        await expect(
            shipmentsService.performTakeOverDeliveryAction(
                SHIPMENT_ID,
                {},
                driverContext(ACCOUNT_A, DRIVER_B)
            )
        ).rejects.toThrow(/shipment_event_no_standing|shipment_take_over_delivery_not_eligible/);
    });

    it('rejects admin role at the orchestrator role check', async () => {
        setup();
        await expect(
            shipmentsService.performTakeOverDeliveryAction(
                SHIPMENT_ID,
                {},
                adminContext(ACCOUNT_A)
            )
        ).rejects.toThrow('shipment_take_over_delivery_role_invalid');
    });

    it('rejects operations role at the orchestrator role check', async () => {
        setup();
        await expect(
            shipmentsService.performTakeOverDeliveryAction(
                SHIPMENT_ID,
                {},
                operationsContext(ACCOUNT_A)
            )
        ).rejects.toThrow('shipment_take_over_delivery_role_invalid');
    });

    it('rejects a hostile body field at the orchestrator', async () => {
        setup();
        await expect(
            shipmentsService.performTakeOverDeliveryAction(
                SHIPMENT_ID,
                { driver_user_id: DRIVER_B },
                driverContext(ACCOUNT_A, DRIVER_B)
            )
        ).rejects.toThrow('shipment_action_field_not_allowed');
    });

    it('rejects when shipment is not found', async () => {
        shipmentsRepository.findById.mockResolvedValue(null);
        await expect(
            shipmentsService.performTakeOverDeliveryAction(
                SHIPMENT_ID,
                {},
                driverContext(ACCOUNT_A, DRIVER_B)
            )
        ).rejects.toThrow('shipment_not_found');
    });

    it('does NOT mutate route_chain (no updateShipmentRouteChain call, no afterProjectionWrite hook)', async () => {
        const { recordSpy } = setup({
            route_chain: {
                hops: [
                    { index: 0, type: 'account', account_id: ACCOUNT_A, status: 'active', received_at: new Date('2026-05-04T01:00:00Z') },
                ],
            },
        });
        await shipmentsService.performTakeOverDeliveryAction(
            SHIPMENT_ID,
            {},
            driverContext(ACCOUNT_A, DRIVER_B)
        );
        expect(shipmentsRepository.updateShipmentRouteChain).not.toHaveBeenCalled();
        // recordSpy assertion for missing afterProjectionWrite is in setup().
        expect(recordSpy).toHaveBeenCalledTimes(1);
    });

    it('preserves current_account_id (driver to_holder is non-account, applyAccountResponsibility no-op)', async () => {
        const { shipment } = setup();
        const result = await shipmentsService.performTakeOverDeliveryAction(
            SHIPMENT_ID,
            {},
            driverContext(ACCOUNT_A, DRIVER_B)
        );
        expect(result.projection.current_account_id).toBe(shipment.current_account_id);
    });
});
