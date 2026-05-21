// Service-layer tests for `performTakeCustodyAction` — the scanner-only
// same-account driver-to-driver custody substitution orchestrator.
//
// What this orchestrator does:
//   - lets a different active driver in the same controlling account
//     scan a shipment held by another driver and take physical custody;
//   - records a single `transferred` event;
//   - status is preserved by projection (`in_transit` stays `in_transit`;
//     `out_for_delivery` stays `out_for_delivery` via
//     `PRESERVE_ON_TRANSFERRED`);
//   - `current_holder.user_id` advances to the authenticated driver;
//   - `current_account_id` is unchanged;
//   - `route_chain` is NOT mutated;
//   - admin/operations cannot call this action;
//   - take_custody does NOT require an active delivery run;
//   - confirm-delivery's own run gate stays intact (the new holder still
//     needs an active run to confirm delivery after taking custody).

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
// The take_custody orchestrator must NOT consult `deliveryRunsRepository`.
// The mocks surface a throw-on-call so any accidental coupling is caught
// immediately.
jest.mock('../src/modules/delivery_runs/delivery_runs.repository', () => ({
    findCurrentRunByDriverAccount: jest.fn(() => {
        throw new Error('take_custody_must_not_consult_delivery_runs');
    }),
    endRunIfNotEnded: jest.fn(() => {
        throw new Error('take_custody_must_not_consult_delivery_runs');
    }),
    createRun: jest.fn(() => {
        throw new Error('take_custody_must_not_consult_delivery_runs');
    }),
    isDuplicateKeyError: () => false,
}));

const shipmentsService = require('../src/modules/shipments/shipments.service');
const shipmentsRepository = require('../src/modules/shipments/shipments.repository');
const deliveryRunsRepository = require('../src/modules/delivery_runs/delivery_runs.repository');

const SHIPMENT_ID = '507f1f77bcf86cd799439030';
const ACCOUNT_A = '507f1f77bcf86cd799439500';
const ACCOUNT_B = '507f1f77bcf86cd799439501';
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
    // Default: driver-A-held, out_for_delivery, to_address, account A is
    // current controller.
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

function buildInTransitShipment(overrides = {}) {
    return buildOutForDeliveryShipment({ current_status: 'in_transit', ...overrides });
}

beforeEach(() => {
    jest.clearAllMocks();
});

afterEach(() => {
    jest.restoreAllMocks();
});

// =====================================================================
// Detail next_action cascade — take_custody is scanner-only
// =====================================================================
describe('resolveShipmentNextAction — take_custody is NOT a broad next_action', () => {
    it('admin viewing an out_for_delivery shipment held by a different driver does NOT see take_custody', () => {
        const shipment = buildOutForDeliveryShipment();
        const action = shipmentsService.resolveShipmentNextAction({
            shipment,
            ...adminContext(ACCOUNT_A),
        });
        expect(action?.key).not.toBe('take_custody');
    });

    it('non-holder driver viewing detail does NOT see take_custody from the broad next_action cascade', () => {
        const shipment = buildOutForDeliveryShipment();
        const action = shipmentsService.resolveShipmentNextAction({
            shipment,
            ...driverContext(ACCOUNT_A, DRIVER_B),
        });
        expect(action?.key).not.toBe('take_custody');
    });

    it('non-holder driver viewing an in_transit detail does NOT see take_custody from the broad next_action cascade', () => {
        const shipment = buildInTransitShipment();
        const action = shipmentsService.resolveShipmentNextAction({
            shipment,
            ...driverContext(ACCOUNT_A, DRIVER_B),
        });
        expect(action?.key).not.toBe('take_custody');
    });
});

// =====================================================================
// Orchestrator — performTakeCustodyAction
// =====================================================================
describe('performTakeCustodyAction', () => {
    function setup(shipmentBuilder, shipmentOverrides = {}, recordImpl) {
        const shipment = shipmentBuilder(shipmentOverrides);
        shipmentsRepository.findById.mockResolvedValue(shipment);
        shipmentsRepository.updateShipmentRouteChain.mockResolvedValue(shipment);
        const recordSpy = jest
            .spyOn(shipmentsService, 'recordShipmentEvent')
            .mockImplementation(recordImpl || (async (_id, payload, opts = {}) => {
                // take_custody does NOT pass an afterProjectionWrite hook
                // (no route_chain mutation).
                expect(opts.afterProjectionWrite).toBeUndefined();
                return {
                    event: { _id: 'evt_tc', event_type: 'transferred', confirmation_state: 'confirmed' },
                    projection: {
                        // applyTransferred preserves the input status:
                        // out_for_delivery via PRESERVE_ON_TRANSFERRED;
                        // in_transit via the base case.
                        current_status: shipment.current_status,
                        current_holder: payload.to_holder,
                        current_account_id: shipment.current_account_id,
                        last_event_at: new Date(),
                    },
                };
            }));
        return { shipment, recordSpy };
    }

    function setupOfd(shipmentOverrides = {}, recordImpl) {
        return setup(buildOutForDeliveryShipment, shipmentOverrides, recordImpl);
    }

    function setupInTransit(shipmentOverrides = {}, recordImpl) {
        return setup(buildInTransitShipment, shipmentOverrides, recordImpl);
    }

    it('OFD same-account driver substitution records transferred with from_holder=previous driver and to_holder=auth driver', async () => {
        const { shipment, recordSpy } = setupOfd();
        const result = await shipmentsService.performTakeCustodyAction(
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
        // PRESERVE_ON_TRANSFERRED keeps out_for_delivery.
        expect(result.projection.current_status).toBe('out_for_delivery');
        expect(result.projection.current_holder).toEqual(payload.to_holder);
        // current_account_id is preserved (driver to_holder is non-account).
        expect(result.projection.current_account_id).toBe(shipment.current_account_id);
        // route_chain is NOT mutated.
        expect(shipmentsRepository.updateShipmentRouteChain).not.toHaveBeenCalled();
    });

    it('in_transit same-account driver substitution records transferred and preserves in_transit', async () => {
        const { shipment, recordSpy } = setupInTransit({
            // A downstream pending account hop — driver-B would normally
            // see Take Over Handover after substitution. The orchestrator
            // does not execute the follow-up; it only records custody.
            route_chain: {
                hops: [
                    { index: 0, type: 'account', account_id: ACCOUNT_B, status: 'pending', received_at: null },
                ],
            },
        });
        const result = await shipmentsService.performTakeCustodyAction(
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
        expect(result.projection.current_status).toBe('in_transit');
        expect(result.projection.current_holder).toEqual(payload.to_holder);
        expect(result.projection.current_account_id).toBe(shipment.current_account_id);
        expect(shipmentsRepository.updateShipmentRouteChain).not.toHaveBeenCalled();
    });

    it('does NOT consult deliveryRunsRepository on the take_custody path', async () => {
        const { recordSpy } = setupOfd();
        await shipmentsService.performTakeCustodyAction(
            SHIPMENT_ID,
            {},
            driverContext(ACCOUNT_A, DRIVER_B)
        );
        expect(recordSpy).toHaveBeenCalledTimes(1);
        expect(deliveryRunsRepository.findCurrentRunByDriverAccount).not.toHaveBeenCalled();
        expect(deliveryRunsRepository.endRunIfNotEnded).not.toHaveBeenCalled();
        expect(deliveryRunsRepository.createRun).not.toHaveBeenCalled();
    });

    it('rejects when the authenticated driver is already the current holder (self-scan)', async () => {
        setupOfd({
            current_holder: { holder_type: 'driver', user_id: DRIVER_B, acquired_at: new Date() },
        });
        await expect(
            shipmentsService.performTakeCustodyAction(
                SHIPMENT_ID,
                {},
                driverContext(ACCOUNT_A, DRIVER_B)
            )
        ).rejects.toThrow('shipment_take_custody_not_eligible');
    });

    it('rejects on awaiting_pickup (account-holder shape)', async () => {
        setupOfd({
            current_status: 'awaiting_pickup',
            current_holder: { holder_type: 'account', account_id: ACCOUNT_A },
        });
        await expect(
            shipmentsService.performTakeCustodyAction(
                SHIPMENT_ID,
                {},
                driverContext(ACCOUNT_A, DRIVER_B)
            )
        ).rejects.toThrow('shipment_take_custody_not_eligible');
    });

    it('rejects on delivered (terminal)', async () => {
        setupOfd({
            current_status: 'delivered',
            current_holder: { holder_type: 'recipient', acquired_at: new Date() },
        });
        await expect(
            shipmentsService.performTakeCustodyAction(
                SHIPMENT_ID,
                {},
                driverContext(ACCOUNT_A, DRIVER_B)
            )
        ).rejects.toThrow('shipment_take_custody_not_eligible');
    });

    it('rejects on ready_for_collection (terminal-shaped)', async () => {
        setupOfd({
            current_status: 'ready_for_collection',
            current_holder: { holder_type: 'location', location_id: LOCATION_ID },
        });
        await expect(
            shipmentsService.performTakeCustodyAction(
                SHIPMENT_ID,
                {},
                driverContext(ACCOUNT_A, DRIVER_B)
            )
        ).rejects.toThrow('shipment_take_custody_not_eligible');
    });

    it('rejects when current holder is an account', async () => {
        setupOfd({
            current_holder: { holder_type: 'account', account_id: ACCOUNT_A },
        });
        await expect(
            shipmentsService.performTakeCustodyAction(
                SHIPMENT_ID,
                {},
                driverContext(ACCOUNT_A, DRIVER_B)
            )
        ).rejects.toThrow('shipment_take_custody_not_eligible');
    });

    it('rejects when current holder is a location', async () => {
        setupOfd({
            current_holder: { holder_type: 'location', location_id: LOCATION_ID },
        });
        await expect(
            shipmentsService.performTakeCustodyAction(
                SHIPMENT_ID,
                {},
                driverContext(ACCOUNT_A, DRIVER_B)
            )
        ).rejects.toThrow('shipment_take_custody_not_eligible');
    });

    it('rejects when current holder is a partner', async () => {
        setupOfd({
            partner_id: PARTNER_ID,
            current_holder: {
                holder_type: 'partner',
                partner_id: PARTNER_ID,
                acquired_at: new Date(),
            },
        });
        await expect(
            shipmentsService.performTakeCustodyAction(
                SHIPMENT_ID,
                {},
                driverContext(ACCOUNT_A, DRIVER_B)
            )
        ).rejects.toThrow('shipment_take_custody_not_eligible');
    });

    it('rejects when current holder is a recipient (defensive)', async () => {
        setupOfd({
            current_holder: { holder_type: 'recipient', acquired_at: new Date() },
        });
        await expect(
            shipmentsService.performTakeCustodyAction(
                SHIPMENT_ID,
                {},
                driverContext(ACCOUNT_A, DRIVER_B)
            )
        ).rejects.toThrow('shipment_take_custody_not_eligible');
    });

    it('rejects a foreign-account driver (no driver role on the controlling account)', async () => {
        setupOfd();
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
            shipmentsService.performTakeCustodyAction(SHIPMENT_ID, {}, ctx)
        ).rejects.toThrow('shipment_take_custody_not_eligible');
    });

    it('rejects when the active account is not the current controller of the shipment', async () => {
        setupOfd({
            current_account_id: ACCOUNT_OTHER,
        });
        await expect(
            shipmentsService.performTakeCustodyAction(
                SHIPMENT_ID,
                {},
                driverContext(ACCOUNT_A, DRIVER_B)
            )
        ).rejects.toThrow(/shipment_event_no_standing|shipment_take_custody_not_eligible/);
    });

    it('rejects admin role at the orchestrator role check', async () => {
        setupOfd();
        await expect(
            shipmentsService.performTakeCustodyAction(
                SHIPMENT_ID,
                {},
                adminContext(ACCOUNT_A)
            )
        ).rejects.toThrow('shipment_take_custody_role_invalid');
    });

    it('rejects operations role at the orchestrator role check', async () => {
        setupOfd();
        await expect(
            shipmentsService.performTakeCustodyAction(
                SHIPMENT_ID,
                {},
                operationsContext(ACCOUNT_A)
            )
        ).rejects.toThrow('shipment_take_custody_role_invalid');
    });

    it('rejects a hostile body field at the orchestrator', async () => {
        setupOfd();
        await expect(
            shipmentsService.performTakeCustodyAction(
                SHIPMENT_ID,
                { driver_user_id: DRIVER_B },
                driverContext(ACCOUNT_A, DRIVER_B)
            )
        ).rejects.toThrow('shipment_action_field_not_allowed');
    });

    it('rejects when shipment is not found', async () => {
        shipmentsRepository.findById.mockResolvedValue(null);
        await expect(
            shipmentsService.performTakeCustodyAction(
                SHIPMENT_ID,
                {},
                driverContext(ACCOUNT_A, DRIVER_B)
            )
        ).rejects.toThrow('shipment_not_found');
    });

    it('does NOT mutate route_chain (no updateShipmentRouteChain call, no afterProjectionWrite hook)', async () => {
        const { recordSpy } = setupOfd({
            route_chain: {
                hops: [
                    { index: 0, type: 'account', account_id: ACCOUNT_A, status: 'active', received_at: new Date('2026-05-04T01:00:00Z') },
                ],
            },
        });
        await shipmentsService.performTakeCustodyAction(
            SHIPMENT_ID,
            {},
            driverContext(ACCOUNT_A, DRIVER_B)
        );
        expect(shipmentsRepository.updateShipmentRouteChain).not.toHaveBeenCalled();
        expect(recordSpy).toHaveBeenCalledTimes(1);
    });

    it('preserves current_account_id (driver to_holder is non-account, applyAccountResponsibility no-op)', async () => {
        const { shipment } = setupOfd();
        const result = await shipmentsService.performTakeCustodyAction(
            SHIPMENT_ID,
            {},
            driverContext(ACCOUNT_A, DRIVER_B)
        );
        expect(result.projection.current_account_id).toBe(shipment.current_account_id);
    });
});
