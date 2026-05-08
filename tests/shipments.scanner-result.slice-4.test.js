// GET /shipments/by-tracking/:tracking_id/scanner-result — Slice 4
// driver-scanner extensions for own-network actions.
//
// Covers:
//   - confirm_delivery: out_for_delivery to_address own-network shipment
//     whose current driver is the authenticated user.
//   - transfer_to_location: in_transit own-network shipment whose
//     current driver is the authenticated user. Mobile submits an
//     empty body — the action endpoint server-derives the receiving
//     location from `shipment.pickup_location_id`, so the scanner
//     does NOT gate on the actor's membership default_location_id.
//
// Pickup (status='created') is covered by shipments.scanner-result.pickup.test.js.
// Scanner remains driver-only for Slice 4. confirm_collection is
// intentionally NOT exposed via scanner.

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

const shipmentsRoutes = require('../src/modules/shipments/shipments.routes');
const shipmentsService = require('../src/modules/shipments/shipments.service');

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
const OTHER_DRIVER_USER_ID = '507f1f77bcf86cd799439041';
const ADMIN_USER_ID = '507f1f77bcf86cd799439050';
const LOCATION_ID = '507f1f77bcf86cd799439060';
const PARTNER_ID = '507f1f77bcf86cd799439701';

function setDriverContext({ accountId = ACCOUNT_A, userId = DRIVER_USER_ID, defaultLocationId = LOCATION_ID } = {}) {
    mockAccountContext = {
        account: { _id: accountId, account_type: 'logistics', is_active: true },
        activeMembership: { _id: '507f1f77bcf86cd799439501', role: 'driver', default_location_id: defaultLocationId },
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
        userRoles: [],
    };
}

function buildOutForDeliveryShipment(overrides = {}) {
    return {
        _id: SHIPMENT_ID,
        tracking_id: TRACKING_ID,
        package_count: 1,
        current_status: 'out_for_delivery',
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
        origin_account_id: ACCOUNT_A,
        current_account_id: ACCOUNT_A,
        route_chain: { hops: [] },
        partner_id: null,
        current_holder: { holder_type: 'driver', user_id: DRIVER_USER_ID, acquired_at: new Date('2026-05-06T01:00:00Z') },
        ...overrides,
    };
}

function buildInTransitShipment(overrides = {}) {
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
        // transfer_to_location executes the shipment's predetermined
        // target. The fixture carries `pickup_location_id` so the
        // scanner-side resolver is exercised with an eligible shape.
        delivery_type: 'pickup_location',
        pickup_location_id: '507f1f77bcf86cd799439040',
        handover_method: 'drop_off',
        is_cod: false,
        cod_amount: 0,
        fulfillment_type: 'network',
        origin_account_id: ACCOUNT_A,
        current_account_id: ACCOUNT_A,
        route_chain: { hops: [] },
        partner_id: null,
        current_holder: { holder_type: 'driver', user_id: DRIVER_USER_ID, acquired_at: new Date('2026-05-06T00:30:00Z') },
        ...overrides,
    };
}

function setupTrackingFetch(shipment) {
    shipmentsService.getShipmentByTrackingId.mockResolvedValue({
        shipment,
        packages: [],
        holder_display_name: 'Damascus Warehouse',
    });
}

const app = buildApp();

beforeEach(() => {
    mockAccountContext = null;
    jest.clearAllMocks();
});

describe('GET /shipments/by-tracking/:tracking_id/scanner-result — confirm_delivery', () => {
    it('returns confirm_delivery action for the current driver on out_for_delivery to_address own-network shipment', async () => {
        setDriverContext();
        setupTrackingFetch(buildOutForDeliveryShipment());

        const response = await request(app).get(`/shipments/by-tracking/${TRACKING_ID}/scanner-result`);

        expect(response.status).toBe(200);
        expect(response.body.data.result_type).toBe('action');
        expect(response.body.data.action).toEqual({
            key: 'confirm_delivery',
            label: 'Confirm Delivery',
            screen: 'confirm',
            method: 'POST',
            endpoint: `/shipments/${SHIPMENT_ID}/actions/confirm-delivery`,
        });
    });

    it('non-current driver in the SAME controlling account now sees Take Over Delivery (Slice 4)', async () => {
        // Slice 4 of the Delivery Run lifecycle correction: when a
        // different active driver in the controlling account scans
        // an out_for_delivery shipment held by another driver, the
        // scanner surfaces `take_over_delivery`. The current-holder
        // driver still sees the existing `confirm_delivery` (test
        // above) — predicates are mutually exclusive on
        // `current_holder.user_id === user.user_id`.
        setDriverContext({ userId: OTHER_DRIVER_USER_ID });
        setupTrackingFetch(buildOutForDeliveryShipment());

        const response = await request(app).get(`/shipments/by-tracking/${TRACKING_ID}/scanner-result`);

        expect(response.status).toBe(200);
        expect(response.body.data.result_type).toBe('action');
        expect(response.body.data.action).toEqual({
            key: 'take_over_delivery',
            label: 'Take Over Delivery',
            screen: 'confirm',
            method: 'POST',
            endpoint: `/shipments/${SHIPMENT_ID}/actions/take-over-delivery`,
        });
    });

    it('foreign-account driver (no active driver role on the controlling account) does NOT see Take Over Delivery', async () => {
        // The driver context is scoped to a DIFFERENT account, not
        // ACCOUNT_A. Scanner falls back to shipment_view because the
        // takeover predicate's `hasActiveDriverRoleInAccount` clause
        // fails for the controlling account.
        const FOREIGN_ACCOUNT = '507f1f77bcf86cd799439999';
        setDriverContext({ accountId: FOREIGN_ACCOUNT, userId: OTHER_DRIVER_USER_ID });
        setupTrackingFetch(buildOutForDeliveryShipment());

        const response = await request(app).get(`/shipments/by-tracking/${TRACKING_ID}/scanner-result`);

        expect(response.status).toBe(200);
        expect(response.body.data.result_type).toBe('shipment_view');
        expect(response.body.data.action).toBeUndefined();
    });

    it('falls back to shipment_view for an admin actor (scanner is driver-only)', async () => {
        setAdminContext();
        setupTrackingFetch(buildOutForDeliveryShipment());

        const response = await request(app).get(`/shipments/by-tracking/${TRACKING_ID}/scanner-result`);

        expect(response.status).toBe(200);
        expect(response.body.data.result_type).toBe('shipment_view');
        expect(response.body.data.action).toBeUndefined();
    });

    it('falls back to shipment_view for delivery_type=pickup_location even when out_for_delivery (collection branch is admin/ops only)', async () => {
        setDriverContext();
        setupTrackingFetch(buildOutForDeliveryShipment({ delivery_type: 'pickup_location' }));

        const response = await request(app).get(`/shipments/by-tracking/${TRACKING_ID}/scanner-result`);

        expect(response.status).toBe(200);
        expect(response.body.data.result_type).toBe('shipment_view');
        expect(response.body.data.action).toBeUndefined();
    });

    it('does not return confirm_collection for any scanner caller (deferred — admin/ops detail-view only)', async () => {
        setDriverContext();
        setupTrackingFetch({
            ...buildOutForDeliveryShipment(),
            delivery_type: 'pickup_location',
            current_status: 'ready_for_pickup',
            current_holder: { holder_type: 'account', account_id: ACCOUNT_A },
            route_chain: {
                hops: [{ index: 0, account_id: ACCOUNT_A, status: 'active', received_at: new Date('2026-05-06T00:30:00Z') }],
            },
        });

        const response = await request(app).get(`/shipments/by-tracking/${TRACKING_ID}/scanner-result`);

        expect(response.status).toBe(200);
        expect(JSON.stringify(response.body)).not.toMatch(/confirm_collection/);
    });
});

describe('GET /shipments/by-tracking/:tracking_id/scanner-result — transfer_to_location', () => {
    it('returns transfer_to_location action for the current driver (server derives target; no default_location_id gating)', async () => {
        setDriverContext();
        setupTrackingFetch(buildInTransitShipment());

        const response = await request(app).get(`/shipments/by-tracking/${TRACKING_ID}/scanner-result`);

        expect(response.status).toBe(200);
        expect(response.body.data.result_type).toBe('action');
        expect(response.body.data.action).toEqual({
            key: 'transfer_to_location',
            label: 'Drop at Location',
            screen: 'confirm',
            method: 'POST',
            endpoint: `/shipments/${SHIPMENT_ID}/actions/transfer-to-location`,
        });
    });

    it('still surfaces transfer_to_location when the active membership has no default_location_id (server derives target from shipment plan)', async () => {
        setDriverContext({ defaultLocationId: null });
        setupTrackingFetch(buildInTransitShipment());

        const response = await request(app).get(`/shipments/by-tracking/${TRACKING_ID}/scanner-result`);

        expect(response.status).toBe(200);
        expect(response.body.data.result_type).toBe('action');
        expect(response.body.data.action?.key).toBe('transfer_to_location');
    });

    it('falls back to shipment_view for a non-current driver (current_holder.user_id mismatch)', async () => {
        setDriverContext({ userId: OTHER_DRIVER_USER_ID });
        setupTrackingFetch(buildInTransitShipment());

        const response = await request(app).get(`/shipments/by-tracking/${TRACKING_ID}/scanner-result`);

        expect(response.status).toBe(200);
        expect(response.body.data.result_type).toBe('shipment_view');
        expect(response.body.data.action).toBeUndefined();
    });

    it('falls back to shipment_view for admin/ops actors', async () => {
        setAdminContext();
        setupTrackingFetch(buildInTransitShipment());

        const response = await request(app).get(`/shipments/by-tracking/${TRACKING_ID}/scanner-result`);

        expect(response.status).toBe(200);
        expect(response.body.data.result_type).toBe('shipment_view');
        expect(response.body.data.action).toBeUndefined();
    });

    it('falls back to shipment_view for partner-handoff shipments (transfer_to_partner shape)', async () => {
        setDriverContext();
        setupTrackingFetch(buildInTransitShipment({ partner_id: PARTNER_ID }));

        const response = await request(app).get(`/shipments/by-tracking/${TRACKING_ID}/scanner-result`);

        expect(response.status).toBe(200);
        expect(response.body.data.result_type).toBe('shipment_view');
        expect(response.body.data.action).toBeUndefined();
    });

    it('falls back to shipment_view when current_holder is a partner (post-partner-handoff)', async () => {
        setDriverContext();
        setupTrackingFetch(buildInTransitShipment({
            current_holder: { holder_type: 'partner', partner_id: PARTNER_ID, acquired_at: new Date() },
            partner_id: PARTNER_ID,
        }));

        const response = await request(app).get(`/shipments/by-tracking/${TRACKING_ID}/scanner-result`);

        expect(response.status).toBe(200);
        expect(response.body.data.result_type).toBe('shipment_view');
        expect(response.body.data.action).toBeUndefined();
    });

    // Slice 1 regression — even after Slice 1 surfaces report_delivered
    // for the partner outcome report at the detail view, the scanner
    // must remain read-only for partner-held shapes. Scanner scope did
    // not widen: no transfer_to_partner, no report_delivered, no
    // report_handover, no confirm_collection. The action contract
    // exposed to mobile remains pickup / transfer_to_location /
    // confirm_delivery only.
    it('partner-held post-handoff to_address shipment still returns shipment_view (scanner does NOT surface report_delivered)', async () => {
        setDriverContext();
        setupTrackingFetch({
            ...buildInTransitShipment(),
            delivery_type: 'to_address',
            pickup_location_id: null,
            current_holder: { holder_type: 'partner', partner_id: PARTNER_ID, acquired_at: new Date() },
            partner_id: PARTNER_ID,
        });

        const response = await request(app).get(`/shipments/by-tracking/${TRACKING_ID}/scanner-result`);

        expect(response.status).toBe(200);
        expect(response.body.data.result_type).toBe('shipment_view');
        expect(response.body.data.action).toBeUndefined();
        expect(JSON.stringify(response.body)).not.toMatch(/report_delivered/);
    });

    it('partner-held post-handoff pickup_location shipment still returns shipment_view (scanner does NOT surface report_collected)', async () => {
        setDriverContext();
        setupTrackingFetch(buildInTransitShipment({
            delivery_type: 'pickup_location',
            current_holder: { holder_type: 'partner', partner_id: PARTNER_ID, acquired_at: new Date() },
            partner_id: PARTNER_ID,
        }));

        const response = await request(app).get(`/shipments/by-tracking/${TRACKING_ID}/scanner-result`);

        expect(response.status).toBe(200);
        expect(response.body.data.result_type).toBe('shipment_view');
        expect(response.body.data.action).toBeUndefined();
        expect(JSON.stringify(response.body)).not.toMatch(/report_delivered/);
        expect(JSON.stringify(response.body)).not.toMatch(/Report Collected/);
    });

    it('falls back to shipment_view when a pending downstream account hop exists', async () => {
        setDriverContext();
        setupTrackingFetch(buildInTransitShipment({
            route_chain: {
                hops: [{ index: 0, account_id: ACCOUNT_OTHER, status: 'pending', received_at: null }],
            },
        }));

        const response = await request(app).get(`/shipments/by-tracking/${TRACKING_ID}/scanner-result`);

        expect(response.status).toBe(200);
        expect(response.body.data.result_type).toBe('shipment_view');
        expect(response.body.data.action).toBeUndefined();
    });

    it('falls back to shipment_view for a pickup-location collection shape (in_transit + final-hop received_at set)', async () => {
        setDriverContext();
        setupTrackingFetch(buildInTransitShipment({
            delivery_type: 'pickup_location',
            current_holder: { holder_type: 'account', account_id: ACCOUNT_A, acquired_at: new Date() },
            route_chain: {
                hops: [
                    { index: 0, account_id: ACCOUNT_A, status: 'active', received_at: new Date('2026-05-06T01:00:00Z') },
                ],
            },
        }));

        const response = await request(app).get(`/shipments/by-tracking/${TRACKING_ID}/scanner-result`);

        expect(response.status).toBe(200);
        expect(response.body.data.result_type).toBe('shipment_view');
        expect(response.body.data.action).toBeUndefined();
    });
});

describe('resolveScannerAction unit-level Slice 4 dispatch', () => {
    function call({ shipment, account = { _id: ACCOUNT_A }, user = { user_id: DRIVER_USER_ID }, userRoles, role = 'driver' } = {}) {
        const driverRoles = userRoles ?? [
            {
                role: 'driver',
                is_active: true,
                is_deleted: false,
                user_id: DRIVER_USER_ID,
                account_id: ACCOUNT_A,
            },
        ];
        return shipmentsService.resolveScannerAction(
            { shipment },
            {
                account,
                user,
                userRoles: driverRoles,
                activeMembership: { role },
            }
        );
    }

    it('dispatches to confirm_delivery on out_for_delivery for an eligible current driver', () => {
        const action = call({ shipment: buildOutForDeliveryShipment() });
        expect(action?.key).toBe('confirm_delivery');
    });

    it('dispatches to transfer_to_location on in_transit for an eligible current driver (no default_location_id needed)', () => {
        const action = call({ shipment: buildInTransitShipment() });
        expect(action?.key).toBe('transfer_to_location');
    });

    it('returns null on delivered/ready_for_pickup/returned (not scanner-supported statuses)', () => {
        for (const current_status of ['delivered', 'ready_for_pickup', 'returned', 'cancelled']) {
            const shipment = { ...buildInTransitShipment(), current_status };
            expect(call({ shipment })).toBeNull();
        }
    });

    it('returns null for non-driver active membership across all statuses', () => {
        for (const role of ['admin', 'operations', 'sender']) {
            expect(call({ shipment: buildOutForDeliveryShipment(), role })).toBeNull();
            expect(call({ shipment: buildInTransitShipment(), role })).toBeNull();
        }
    });
});
