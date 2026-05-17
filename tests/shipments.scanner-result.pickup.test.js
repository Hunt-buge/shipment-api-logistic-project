// GET /shipments/by-tracking/:tracking_id/scanner-result — driver pickup
// preflight tests.
//
// Pinning the four scanner outcomes for the v3 pickup action:
//   1. Eligible authenticated driver           → result_type: 'action' with
//                                                 the pickup descriptor.
//   2. Driver of a non-controlling account     → result_type: 'shipment_view'
//                                                 (no action emitted).
//   3. Non-created shipment (already picked up) → result_type: 'shipment_view'.
//   4. Admin/operations actor                  → result_type: 'shipment_view'
//                                                 (scanner is driver-only).
//
// The submit endpoint POST /shipments/:id/actions/pickup remains the final
// authority — it re-runs every check on submit. Scanner preflight is
// informational and a stale envelope cannot let an ineligible driver
// through. The submit-side authority is covered by the existing
// shipments.actions.pickup.* test suites; this file only covers the
// preflight discovery contract.

const express = require('express');
const request = require('supertest');

let mockAccountContext;

jest.mock('../src/middleware/auth.middleware', () => (req, res, next) => {
    req.user = { user_id: mockAccountContext?.user?.user_id ?? '507f1f77bcf86cd799439011' };
    next();
});

jest.mock('../src/middleware/requireAccountContext', () => (req, res, next) => {
    if (!mockAccountContext) {
        return res.status(400).json({ message: 'no_account_context' });
    }
    req.account = mockAccountContext.account;
    req.activeMembership = mockAccountContext.activeMembership;
    req.userRoles = mockAccountContext.userRoles;
    next();
});

jest.mock('../src/middleware/requireAccountRoles', () => () => (req, res, next) => next());
jest.mock('../src/middleware/requireOperatorAdmin', () => (req, res, next) => next());

// Drive the real controller + real resolveScannerAction. Only stub the
// shipment lookup so we control the scanner's view of the world.
jest.mock('../src/modules/shipments/shipments.service', () => {
    const actual = jest.requireActual('../src/modules/shipments/shipments.service');
    return {
        ...actual,
        getShipmentByTrackingId: jest.fn(),
    };
});

// Scan / Track Action Parity Slice 2 — `loadDriverConfirmDeliveryRunGate`
// short-circuits to `null` for any request shape that cannot produce
// driver `confirm_delivery` (here: status === 'awaiting_pickup' and the
// scanner emits a pickup descriptor). Pickup must therefore not depend
// on `deliveryRunsRepository.findCurrentRunByDriverAccount`.
//
// The mock implementation throws if anyone calls it. If the cheap
// shape-check in the gate helper regresses, the throw bubbles up and
// the test fails — proving the insulation invariant.
jest.mock('../src/modules/delivery_runs/delivery_runs.repository', () => ({
    findCurrentRunByDriverAccount: jest.fn(() => {
        throw new Error('delivery_runs repo must not be called for pickup-shape scanner requests');
    }),
    endRunIfNotEnded: jest.fn(() => {
        throw new Error('endRunIfNotEnded must not be called by visibility paths');
    }),
}));

const shipmentsRoutes = require('../src/modules/shipments/shipments.routes');
const shipmentsService = require('../src/modules/shipments/shipments.service');
const deliveryRunsRepository = require('../src/modules/delivery_runs/delivery_runs.repository');

function buildApp() {
    const app = express();
    app.use(express.json());
    app.use('/shipments', shipmentsRoutes);
    return app;
}

const TRACKING_ID = '123456789012';
const SHIPMENT_ID = '507f1f77bcf86cd799439030';
const ACTIVE_ACCOUNT = '507f1f77bcf86cd799439500';
const OTHER_ACCOUNT = '507f1f77bcf86cd799439999';
const DRIVER_USER_ID = '507f1f77bcf86cd799439040';
const ADMIN_USER_ID = '507f1f77bcf86cd799439050';

function setActiveDriverContext({ accountId = ACTIVE_ACCOUNT, userId = DRIVER_USER_ID, role = 'driver' } = {}) {
    mockAccountContext = {
        account: { _id: accountId, account_type: 'logistics', is_active: true },
        activeMembership: { _id: '507f1f77bcf86cd799439501', role },
        user: { user_id: userId },
        userRoles: [
            {
                role: 'driver',
                is_active: true,
                is_deleted: false,
                user_id: userId,
                account_id: accountId,
            },
        ],
    };
}

function setAdminContext() {
    mockAccountContext = {
        account: { _id: ACTIVE_ACCOUNT, account_type: 'logistics', is_active: true },
        activeMembership: { _id: '507f1f77bcf86cd799439501', role: 'admin' },
        user: { user_id: ADMIN_USER_ID },
        userRoles: [
            {
                role: 'admin',
                is_active: true,
                is_deleted: false,
                user_id: ADMIN_USER_ID,
                account_id: ACTIVE_ACCOUNT,
            },
        ],
    };
}

function buildShipment(overrides = {}) {
    return {
        _id: SHIPMENT_ID,
        tracking_id: TRACKING_ID,
        package_count: 1,
        current_status: 'awaiting_pickup',
        sender: { name: 'Sender', phone: '+963900111222' },
        recipient: { name: 'Recipient', phone: '+963900333444' },
        from_city_id: '507f1f77bcf86cd799439020',
        to_city_id: '507f1f77bcf86cd799439021',
        from_city_name: 'Damascus',
        to_city_name: 'Aleppo',
        delivery_type: 'to_address',
        handover_method: 'drop_off',
        is_cod: false,
        cod_amount: 0,
        fulfillment_type: 'network',
        origin_account_id: ACTIVE_ACCOUNT,
        current_account_id: ACTIVE_ACCOUNT,
        route_chain: { hops: [] },
        partner_id: null,
        // Pickup eligibility requires the holder to be the origin account
        // (resolvePickupFromSenderControllingAccount default rule).
        current_holder: { holder_type: 'account', account_id: ACTIVE_ACCOUNT },
        ...overrides,
    };
}

function setupTrackingFetch(shipmentOverrides = {}) {
    shipmentsService.getShipmentByTrackingId.mockResolvedValue({
        shipment: buildShipment(shipmentOverrides),
        packages: [],
        holder_display_name: 'Damascus Warehouse',
    });
}

const app = buildApp();

beforeEach(() => {
    mockAccountContext = null;
    jest.clearAllMocks();
});

describe('GET /shipments/by-tracking/:tracking_id/scanner-result — pickup action', () => {
    it('returns result_type=action with the pickup descriptor for an eligible driver', async () => {
        setActiveDriverContext();
        setupTrackingFetch();

        const response = await request(app).get(`/shipments/by-tracking/${TRACKING_ID}/scanner-result`);

        expect(response.status).toBe(200);
        expect(response.body.data.result_type).toBe('action');
        expect(response.body.data.action).toEqual(expect.objectContaining({
            key: 'pickup',
            label: 'Confirm Pickup',
            method: 'POST',
            endpoint: `/shipments/${SHIPMENT_ID}/actions/pickup`,
        }));
        // Scan / Track Action Parity Slice 1: scanner envelope mirrors
        // the detail-view next_action shape and includes `requires`.
        // Drivers still submit with no body for this action; the empty
        // array advertises that the descriptor takes no required input.
        expect(response.body.data.action.requires).toEqual([]);
        // Shipment summary is still emitted alongside the action so the
        // scanner client can show context to the driver.
        expect(response.body.data.shipment).toEqual(expect.objectContaining({
            id: SHIPMENT_ID,
            tracking_id: TRACKING_ID,
        }));
    });

    it('does NOT surface pickup for a created shipment (created is the birth event, not the pickup queue status)', async () => {
        setActiveDriverContext();
        setupTrackingFetch({ current_status: 'created' });

        const response = await request(app).get(`/shipments/by-tracking/${TRACKING_ID}/scanner-result`);

        expect(response.status).toBe(200);
        expect(response.body.data.result_type).toBe('shipment_view');
        expect(response.body.data.action).toBeUndefined();
    });

    it('falls back to result_type=shipment_view for a driver of a different account', async () => {
        setActiveDriverContext({ accountId: OTHER_ACCOUNT });
        setupTrackingFetch();

        const response = await request(app).get(`/shipments/by-tracking/${TRACKING_ID}/scanner-result`);

        expect(response.status).toBe(200);
        expect(response.body.data.result_type).toBe('shipment_view');
        expect(response.body.data.action).toBeUndefined();
        expect(response.body.data.shipment_view).toBeDefined();
    });

    it('falls back to result_type=shipment_view when the shipment is in a terminal state', async () => {
        // `delivered` is status-disjoint from every supported scanner
        // action and surfaces the read-only fallback. (An `in_transit`
        // account-held current-account shipment is now eligible for
        // the driver `dispatch_to_driver` self-pickup descriptor — see
        // the dispatch scanner-result tests for that path.)
        setActiveDriverContext();
        setupTrackingFetch({ current_status: 'delivered' });

        const response = await request(app).get(`/shipments/by-tracking/${TRACKING_ID}/scanner-result`);

        expect(response.status).toBe(200);
        expect(response.body.data.result_type).toBe('shipment_view');
        expect(response.body.data.action).toBeUndefined();
    });

    it('falls back to result_type=shipment_view for an admin actor (scanner is driver-only)', async () => {
        setAdminContext();
        setupTrackingFetch();

        const response = await request(app).get(`/shipments/by-tracking/${TRACKING_ID}/scanner-result`);

        expect(response.status).toBe(200);
        expect(response.body.data.result_type).toBe('shipment_view');
        expect(response.body.data.action).toBeUndefined();
    });

    it('does not emit any pre-v3 lifecycle action key or endpoint', async () => {
        setActiveDriverContext();
        setupTrackingFetch();

        const response = await request(app).get(`/shipments/by-tracking/${TRACKING_ID}/scanner-result`);

        const serialized = JSON.stringify(response.body);
        expect(serialized).not.toMatch(/pickup-from-sender/);
        expect(serialized).not.toMatch(/receive-at-location/);
        expect(serialized).not.toMatch(/handover-to-account/);
        expect(serialized).not.toMatch(/dispatch-to-driver/);
        expect(serialized).not.toMatch(/deliver-to-recipient/);
        expect(serialized).not.toMatch(/shipment\.pickup_from_sender/);
    });

    // Scan / Track Action Parity Slice 2 (insulation) — pickup is a
    // `created`-status scanner shape; the driver `confirm_delivery`
    // gate must short-circuit before any delivery-run read. The mock
    // throws on call (see `jest.mock` at the top of the file); this
    // assertion makes the invariant explicit alongside the throw-on-
    // call guard.
    it('does NOT call the delivery-run repository (gate short-circuits on non-OFD shape)', async () => {
        setActiveDriverContext();
        setupTrackingFetch();

        const response = await request(app).get(`/shipments/by-tracking/${TRACKING_ID}/scanner-result`);

        expect(response.status).toBe(200);
        expect(deliveryRunsRepository.findCurrentRunByDriverAccount).not.toHaveBeenCalled();
        expect(deliveryRunsRepository.endRunIfNotEnded).not.toHaveBeenCalled();
    });
});

describe('resolveScannerAction unit-level driver eligibility', () => {
    // These cases exercise the resolver through the public service export so
    // they pin the eligibility predicates without going through the HTTP
    // stack a second time.
    function call({ shipmentOverrides = {}, account = { _id: ACTIVE_ACCOUNT }, user = { user_id: DRIVER_USER_ID }, userRoles, role = 'driver' } = {}) {
        const driverRoles = userRoles ?? [
            {
                role: 'driver',
                is_active: true,
                is_deleted: false,
                user_id: DRIVER_USER_ID,
                account_id: ACTIVE_ACCOUNT,
            },
        ];
        return shipmentsService.resolveScannerAction(
            { shipment: buildShipment(shipmentOverrides) },
            {
                account,
                user,
                userRoles: driverRoles,
                activeMembership: { role },
            }
        );
    }

    it('returns the pickup descriptor for an eligible driver context', () => {
        const action = call();
        expect(action).toEqual({
            key: 'pickup',
            label: 'Confirm Pickup',
            screen: 'confirm',
            method: 'POST',
            endpoint: `/shipments/${SHIPMENT_ID}/actions/pickup`,
        });
    });

    it('returns null when the active membership role is not driver', () => {
        expect(call({ role: 'admin' })).toBeNull();
        expect(call({ role: 'operations' })).toBeNull();
    });

    it('returns null when the authenticated user has no active driver role on the controlling account', () => {
        expect(
            call({
                userRoles: [
                    {
                        role: 'driver',
                        is_active: true,
                        is_deleted: false,
                        user_id: DRIVER_USER_ID,
                        account_id: OTHER_ACCOUNT, // wrong account
                    },
                ],
            })
        ).toBeNull();
    });

    it('returns null when the active account has no shipment standing', () => {
        expect(
            call({
                account: { _id: OTHER_ACCOUNT },
            })
        ).toBeNull();
    });

    it('returns null when the shipment is in a terminal state outside the pickup cascade', () => {
        // The pickup descriptor is status-disjoint with `created`.
        // `delivered` / `cancelled` are terminal and fall through.
        // (An `in_transit` account-held shape is now eligible for the
        // dispatch_to_driver scanner descriptor — covered by the
        // dispatch scanner-result tests, not here.)
        expect(call({ shipmentOverrides: { current_status: 'delivered' } })).toBeNull();
        expect(call({ shipmentOverrides: { current_status: 'cancelled' } })).toBeNull();
    });
});
