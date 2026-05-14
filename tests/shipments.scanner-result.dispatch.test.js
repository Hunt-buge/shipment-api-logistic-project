// GET /shipments/by-tracking/:tracking_id/scanner-result — driver
// dispatch_to_driver self-pickup tests.
//
// A customer-origin shipment is handed off by the customer driver to a
// logistics account. The logistics account becomes the current_account_id /
// account current holder. A logistics driver who scans the shipment must
// see `dispatch_to_driver` as "Pick Up For Delivery" / "Pick Up For
// Dropoff" and may confirm that scan action to take custody under the
// driver no-reliance rule (no admin/operations receipt required).
//
// The submit endpoint POST /shipments/:id/actions/dispatch-to-driver
// re-runs every eligibility predicate on submit; this file pins the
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

jest.mock('../src/modules/shipments/shipments.service', () => {
    const actual = jest.requireActual('../src/modules/shipments/shipments.service');
    return {
        ...actual,
        getShipmentByTrackingId: jest.fn(),
    };
});

// The driver dispatch-to-driver scanner shape (`in_transit`, account-
// held, not a confirm-delivery scenario) does not consume the
// confirm-delivery run gate — the gate helper short-circuits before
// the repo read. Mocked methods throw if called so a regression that
// pulls the gate into the dispatch path fails loudly.
jest.mock('../src/modules/delivery_runs/delivery_runs.repository', () => ({
    findCurrentRunByDriverAccount: jest.fn(() => {
        throw new Error('delivery_runs repo must not be called for dispatch-shape scanner requests');
    }),
    endRunIfNotEnded: jest.fn(() => {
        throw new Error('endRunIfNotEnded must not be called by visibility paths');
    }),
}));

const shipmentsRoutes = require('../src/modules/shipments/shipments.routes');
const shipmentsService = require('../src/modules/shipments/shipments.service');

const { mapReadableMessage } = require('../src/utils/responseMessages');
const messageKeys = require('../src/config/messageKeys.shared.json');

function buildApp() {
    const app = express();
    app.use(express.json());
    app.use('/shipments', shipmentsRoutes);
    return app;
}

const TRACKING_ID = '123456789012';
const SHIPMENT_ID = '507f1f77bcf86cd799439030';
const ACCOUNT_A = '507f1f77bcf86cd799439500';
const ACCOUNT_OTHER = '507f1f77bcf86cd799439999';
const DRIVER_USER_ID = '507f1f77bcf86cd799439040';
const ADMIN_USER_ID = '507f1f77bcf86cd799439050';
const PARTNER_ID = '507f1f77bcf86cd799439701';
const PICKUP_LOCATION_ID = '507f1f77bcf86cd799439060';
const HOP_ACCOUNT_NEXT = '507f1f77bcf86cd799439700';

function setActiveDriverContext({ accountId = ACCOUNT_A, userId = DRIVER_USER_ID, role = 'driver' } = {}) {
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
        account: { _id: ACCOUNT_A, account_type: 'logistics', is_active: true },
        activeMembership: { _id: '507f1f77bcf86cd799439501', role: 'admin' },
        user: { user_id: ADMIN_USER_ID },
        userRoles: [
            {
                role: 'admin',
                is_active: true,
                is_deleted: false,
                user_id: ADMIN_USER_ID,
                account_id: ACCOUNT_A,
            },
        ],
    };
}

// Account-held `in_transit` shipment ready for the active account's
// driver to self-pick up. The active hop carries `received_at` set so
// the route is exhausted by default — the dispatch label is the
// final-mile delivery one. Tests that exercise the no-reliance rule
// (active hop with `received_at: null`) override the route_chain
// explicitly.
function buildAccountHeldShipment(overrides = {}) {
    return {
        _id: SHIPMENT_ID,
        tracking_id: TRACKING_ID,
        package_count: 1,
        current_status: 'in_transit',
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
        origin_account_id: '507f1f77bcf86cd799439800',
        current_account_id: ACCOUNT_A,
        current_holder: { holder_type: 'account', account_id: ACCOUNT_A },
        route_chain: {
            hops: [
                { index: 0, type: 'account', account_id: ACCOUNT_A, status: 'active', received_at: new Date('2026-05-04T01:00:00Z') },
            ],
        },
        partner_id: null,
        collection_location_id: null,
        ...overrides,
    };
}

function setupTrackingFetch(shipmentOverrides = {}) {
    shipmentsService.getShipmentByTrackingId.mockResolvedValue({
        shipment: buildAccountHeldShipment(shipmentOverrides),
        packages: [],
        holder_display_name: 'Damascus Warehouse',
    });
}

const app = buildApp();

beforeEach(() => {
    mockAccountContext = null;
    jest.clearAllMocks();
});

describe('GET /shipments/by-tracking/:tracking_id/scanner-result — dispatch_to_driver self-pickup', () => {
    it('returns Pick Up For Delivery for a to_address final-mile account-held shipment scanned by the controlling-account driver', async () => {
        setActiveDriverContext();
        setupTrackingFetch();

        const response = await request(app).get(`/shipments/by-tracking/${TRACKING_ID}/scanner-result`);

        expect(response.status).toBe(200);
        expect(response.body.data.result_type).toBe('action');
        expect(response.body.data.action).toEqual({
            key: 'dispatch_to_driver',
            label: 'Pick Up For Delivery',
            screen: 'confirm',
            method: 'POST',
            endpoint: `/shipments/${SHIPMENT_ID}/actions/dispatch-to-driver`,
            requires: [],
            enabled: true,
            disabled_reason: null,
        });
    });

    it('resolves the driver pickup label through the shared message-key dictionary for non-English locales (Translation Ownership Law 2)', async () => {
        setActiveDriverContext();
        setupTrackingFetch();

        const response = await request(app)
            .get(`/shipments/by-tracking/${TRACKING_ID}/scanner-result`)
            .set('Accept-Language', 'ar');

        expect(response.status).toBe(200);
        expect(response.body.data.result_type).toBe('action');
        // Arabic label resolved by `mapReadableMessage` for the
        // backend-owned `shipment.action.driver_pickup_for_delivery`
        // key. Mobile renders verbatim — there is no client-side
        // translation of action labels.
        expect(response.body.data.action.key).toBe('dispatch_to_driver');
        expect(response.body.data.action.label).toBe('استلام للتوصيل');
        expect(response.body.data.action.label).not.toBe('Pick Up For Delivery');
    });

    it('surfaces the dispatch action with Pick Up For Delivery when the active hop `received_at` is null and no downstream hop remains (no-reliance + final-mile rule)', async () => {
        // Scanner parity for the canonical final-mile rule. With no
        // downstream pending hop, driver pickup IS the recipient
        // delivery step — admin receipt pending (`received_at: null`)
        // on the current active account hop is an audit-only concern
        // and does NOT downgrade the label to dropoff.
        setActiveDriverContext();
        setupTrackingFetch({
            route_chain: {
                hops: [
                    { index: 0, type: 'account', account_id: ACCOUNT_A, status: 'active', received_at: null },
                ],
            },
        });

        const response = await request(app).get(`/shipments/by-tracking/${TRACKING_ID}/scanner-result`);

        expect(response.status).toBe(200);
        expect(response.body.data.result_type).toBe('action');
        expect(response.body.data.action.key).toBe('dispatch_to_driver');
        expect(response.body.data.action.label).toBe(
            mapReadableMessage(messageKeys.shipmentAction.driverPickupForDelivery),
        );
    });

    it('returns Pick Up For Dropoff when the shipment has a collection_location_id (delivery_type still to_address)', async () => {
        // Driver pickup label is derived from durable shipment plan
        // fields: `to_address` + no `collection_location_id` → final-mile
        // `Pick Up For Delivery`; anything else (any `collection_location_id`
        // set, or `delivery_type === 'collection_location'`) →
        // `Pick Up For Dropoff`. The driver is not yet the current
        // holder, so the scanner does not surface
        // `transfer_to_location` (that requires the actor to already
        // be the current holder); dispatch surfaces instead.
        setActiveDriverContext();
        setupTrackingFetch({
            delivery_type: 'to_address',
            collection_location_id: PICKUP_LOCATION_ID,
        });

        const response = await request(app).get(`/shipments/by-tracking/${TRACKING_ID}/scanner-result`);

        expect(response.status).toBe(200);
        expect(response.body.data.result_type).toBe('action');
        expect(response.body.data.action.key).toBe('dispatch_to_driver');
        expect(response.body.data.action.label).toBe('Pick Up For Dropoff');
    });

    it('matches the detail-view `next_action` for the same shipment / driver shape (Scan / Track parity)', async () => {
        // The dispatch scanner descriptor must reuse the same eligibility
        // predicate as the detail-view next_action so Scan and Track
        // surface the same available action for the same backend state.
        setActiveDriverContext();
        const shipment = buildAccountHeldShipment();

        // Detail-view emission via the same service (mirrors what
        // `getShipmentViewById` ultimately calls — we go through the
        // `resolveShipmentNextAction` export directly to avoid a second
        // HTTP layer).
        const next = shipmentsService.resolveShipmentNextAction({
            shipment,
            account: mockAccountContext.account,
            user: mockAccountContext.user,
            userRoles: mockAccountContext.userRoles,
            activeMembership: mockAccountContext.activeMembership,
            confirmDeliveryDriverRunGate: null,
        });
        const scanner = shipmentsService.resolveScannerAction(
            { shipment },
            {
                account: mockAccountContext.account,
                user: mockAccountContext.user,
                userRoles: mockAccountContext.userRoles,
                activeMembership: mockAccountContext.activeMembership,
                confirmDeliveryDriverRunGate: null,
            },
        );

        // Both surfaces must agree on the action key, endpoint, method,
        // and label. The scanner adds `screen: 'confirm'` as scanner-
        // routing metadata; detail does not carry it.
        expect(next?.key).toBe('dispatch_to_driver');
        expect(scanner?.key).toBe('dispatch_to_driver');
        expect(scanner?.endpoint).toBe(next?.endpoint);
        expect(scanner?.method).toBe(next?.method);
        expect(scanner?.label).toBe(next?.label);
    });

    it('does not require admin/operations receipt for driver self-pickup', async () => {
        // Pinning the no-reliance contract: admin/ops would have needed
        // the active hop's `received_at` to be set (see
        // `isDispatchToDriverEligibleAdmin`); the driver branch
        // (`isDispatchToDriverEligibleDriver`) intentionally does NOT
        // require it. The fixture has `received_at: null` by default.
        setActiveDriverContext();
        setupTrackingFetch({
            route_chain: {
                hops: [
                    { index: 0, type: 'account', account_id: ACCOUNT_A, status: 'active', received_at: null },
                ],
            },
        });

        const response = await request(app).get(`/shipments/by-tracking/${TRACKING_ID}/scanner-result`);

        expect(response.status).toBe(200);
        expect(response.body.data.action.enabled).toBe(true);
    });

    it('does NOT surface dispatch_to_driver for an admin/operations actor (scanner is driver-only)', async () => {
        setAdminContext();
        setupTrackingFetch();

        const response = await request(app).get(`/shipments/by-tracking/${TRACKING_ID}/scanner-result`);

        expect(response.status).toBe(200);
        expect(response.body.data.result_type).toBe('shipment_view');
    });

    it('does NOT surface dispatch_to_driver when the driver role is on a different account', async () => {
        setActiveDriverContext();
        // Override the driver's role to a different account so the
        // current controlling account has no active driver role for
        // this user.
        mockAccountContext.userRoles = [
            {
                role: 'driver',
                is_active: true,
                is_deleted: false,
                user_id: DRIVER_USER_ID,
                account_id: ACCOUNT_OTHER,
            },
        ];
        setupTrackingFetch();

        const response = await request(app).get(`/shipments/by-tracking/${TRACKING_ID}/scanner-result`);

        expect(response.status).toBe(200);
        expect(response.body.data.result_type).toBe('shipment_view');
    });

    it('does NOT surface dispatch_to_driver when the driver role is not active', async () => {
        setActiveDriverContext();
        mockAccountContext.userRoles = [
            {
                role: 'driver',
                is_active: false,
                is_deleted: false,
                user_id: DRIVER_USER_ID,
                account_id: ACCOUNT_A,
            },
        ];
        setupTrackingFetch();

        const response = await request(app).get(`/shipments/by-tracking/${TRACKING_ID}/scanner-result`);

        expect(response.status).toBe(200);
        expect(response.body.data.result_type).toBe('shipment_view');
    });

    it('surfaces dispatch_to_driver with Pick Up For Dropoff when an account-held shipment has a pending downstream account hop (route position is dropoff, not blocker)', async () => {
        // Route position is owned by the route-plan rule layer
        // (`hasDownstreamPendingHop`); dispatch eligibility is owned by
        // the service layer (`isDispatchPickupHolderState`). A
        // downstream pending account hop changes the driver's pickup
        // label to `Pick Up For Dropoff` (the driver will hand off
        // to the next account at the next stop) but it does NOT
        // prevent the driver from picking up the parcel from the
        // current account holder.
        setActiveDriverContext();
        setupTrackingFetch({
            route_chain: {
                hops: [
                    { index: 0, type: 'account', account_id: ACCOUNT_A, status: 'active', received_at: null },
                    { index: 1, type: 'account', account_id: HOP_ACCOUNT_NEXT, status: 'pending', received_at: null },
                ],
            },
        });

        const response = await request(app).get(`/shipments/by-tracking/${TRACKING_ID}/scanner-result`);

        expect(response.status).toBe(200);
        expect(response.body.data.result_type).toBe('action');
        expect(response.body.data.action.key).toBe('dispatch_to_driver');
        expect(response.body.data.action.label).toBe(
            mapReadableMessage(messageKeys.shipmentAction.driverPickupForDropoff),
        );
    });

    it('does NOT surface dispatch_to_driver when the shipment is partner-handed-off', async () => {
        setActiveDriverContext();
        setupTrackingFetch({
            partner_id: PARTNER_ID,
            current_holder: { holder_type: 'partner', partner_id: PARTNER_ID },
        });

        const response = await request(app).get(`/shipments/by-tracking/${TRACKING_ID}/scanner-result`);

        expect(response.status).toBe(200);
        expect(response.body.data.result_type).toBe('shipment_view');
    });

    it('does NOT re-dispatch when the current holder is already a driver — pre-run confirm_delivery descriptor surfaces instead', async () => {
        // Driver-held in_transit to-address with no live run is the
        // pre-run confirm-delivery shape: the scanner emits the
        // disabled `confirm_delivery` descriptor (start-delivery-run
        // copy) rather than re-dispatching. The mock allows the
        // delivery-run repo read for this shape; submit eligibility
        // on `performConfirmDeliveryAction` is unchanged.
        const deliveryRunsRepository = require('../src/modules/delivery_runs/delivery_runs.repository');
        deliveryRunsRepository.findCurrentRunByDriverAccount.mockImplementation(async () => null);

        setActiveDriverContext();
        setupTrackingFetch({
            current_holder: { holder_type: 'driver', user_id: DRIVER_USER_ID },
        });

        const response = await request(app).get(`/shipments/by-tracking/${TRACKING_ID}/scanner-result`);

        expect(response.status).toBe(200);
        expect(response.body.data.result_type).toBe('action');
        expect(response.body.data.action.key).toBe('confirm_delivery');
        expect(response.body.data.action.enabled).toBe(false);
        expect(response.body.data.action.disabled_reason).toMatch(/start delivery run/i);
    });
});
