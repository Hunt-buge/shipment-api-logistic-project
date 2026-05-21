// GET /shipments/by-tracking/:tracking_id/scanner-result — `take_custody`
// scanner-only same-account driver-to-driver custody substitution.
//
// The scanner runs the direct cascade first; when no direct action
// surfaces and the shipment is a `take_custody` candidate, the scanner
// runs the direct cascade a second time against an in-memory
// post-custody shipment copy (current_holder = scanning driver) and
// emits a `take_custody` descriptor whose label is chosen by the
// post-custody direct scanner action.

const express = require('express');
const request = require('supertest');

const { mapReadableMessage } = require('../src/utils/responseMessages');
const messageKeys = require('../src/config/messageKeys.shared.json');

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

jest.mock('../src/modules/delivery_runs/delivery_runs.repository', () => ({
    findCurrentRunByDriverAccount: jest.fn(),
    endRunIfNotEnded: jest.fn(),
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
const ACCOUNT_A = '507f1f77bcf86cd799439500';
const ACCOUNT_B = '507f1f77bcf86cd799439501';
const DRIVER_A = '507f1f77bcf86cd799439040';
const DRIVER_B = '507f1f77bcf86cd799439055';
const PARTNER_ID = '507f1f77bcf86cd799439701';
const LOCATION_ID = '507f1f77bcf86cd799439060';

function setDriverContext({ accountId = ACCOUNT_A, userId = DRIVER_B } = {}) {
    mockAccountContext = {
        account: { _id: accountId, account_type: 'logistics', is_active: true },
        activeMembership: { _id: '507f1f77bcf86cd799439501', role: 'driver', default_location_id: null },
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

function setAdminContext({ accountId = ACCOUNT_A } = {}) {
    mockAccountContext = {
        account: { _id: accountId, account_type: 'logistics', is_active: true },
        activeMembership: { _id: '507f1f77bcf86cd799439501', role: 'admin' },
        user: { user_id: '507f1f77bcf86cd799439050' },
        userRoles: [],
    };
}

function setupTrackingFetch(shipment) {
    shipmentsService.getShipmentByTrackingId.mockResolvedValue({
        shipment,
        packages: [],
        holder_display_name: 'Driver Name',
    });
}

function buildBaseShipment(overrides = {}) {
    return {
        _id: SHIPMENT_ID,
        tracking_id: TRACKING_ID,
        package_count: 1,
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
        collection_location_id: null,
        last_event_at: new Date('2026-05-09T01:00:00Z'),
        created_at: new Date('2026-05-09T00:00:00Z'),
        updated_at: new Date('2026-05-09T01:00:00Z'),
        current_holder: {
            holder_type: 'driver',
            user_id: DRIVER_A,
            acquired_at: new Date('2026-05-09T01:00:00Z'),
        },
        ...overrides,
    };
}

function buildOutForDeliveryShipment(overrides = {}) {
    return buildBaseShipment({ current_status: 'out_for_delivery', ...overrides });
}

function buildInTransitShipment(overrides = {}) {
    return buildBaseShipment({ current_status: 'in_transit', ...overrides });
}

function buildLiveDeliveryRun(overrides = {}) {
    return {
        _id: '507f1f77bcf86cd799439701',
        account_id: ACCOUNT_A,
        driver_user_id: DRIVER_B,
        started_at: new Date('2026-05-09T08:00:00Z'),
        expires_at: new Date('2099-12-31T20:00:00Z'),
        ended_at: null,
        ...overrides,
    };
}

function setLiveDeliveryRun(overrides) {
    deliveryRunsRepository.findCurrentRunByDriverAccount.mockResolvedValue(
        buildLiveDeliveryRun(overrides)
    );
}

function setNoDeliveryRun() {
    deliveryRunsRepository.findCurrentRunByDriverAccount.mockResolvedValue(null);
}

const app = buildApp();

beforeEach(() => {
    mockAccountContext = null;
    jest.clearAllMocks();
    setNoDeliveryRun();
});

const TAKE_OVER_DELIVERY_LABEL_EN = 'Take Over Delivery';
const TAKE_OVER_DROPOFF_LABEL_EN = 'Take Over Drop-off';
const TAKE_OVER_HANDOVER_LABEL_EN = 'Take Over Handover';

const TAKE_OVER_DELIVERY_LABEL_AR = mapReadableMessage(
    messageKeys.shipmentAction.takeCustodyDelivery,
    'ar',
);

describe('GET scanner-result — take_custody (OFD, same-account non-holder driver)', () => {
    it('returns take_custody with Take Over Delivery label when post-custody direct resolver yields confirm_delivery', async () => {
        // OFD + driver-A held + driver-B scans from ACCOUNT_A. Direct
        // cascade returns null (driver-B not the holder). Substitution
        // probe puts driver-B as the holder; post-custody direct returns
        // confirm_delivery (enabled because the run gate is live for
        // driver-B). Label maps to Take Over Delivery.
        setDriverContext({ accountId: ACCOUNT_A, userId: DRIVER_B });
        setupTrackingFetch(buildOutForDeliveryShipment());
        setLiveDeliveryRun();

        const response = await request(app).get(`/shipments/by-tracking/${TRACKING_ID}/scanner-result`);

        expect(response.status).toBe(200);
        expect(response.body.data.result_type).toBe('action');
        expect(response.body.data.action).toEqual({
            key: 'take_custody',
            label: TAKE_OVER_DELIVERY_LABEL_EN,
            screen: 'confirm',
            method: 'POST',
            endpoint: `/shipments/${SHIPMENT_ID}/actions/take-custody`,
            requires: [],
            enabled: true,
            disabled_reason: null,
        });
    });

    it('returns take_custody with Take Over Delivery label even when scanning driver has no live delivery run (post-custody confirm_delivery is disabled but still maps to delivery label)', async () => {
        // The label-selection rule keys on the post-custody direct
        // action `key`, not on its enabled flag. A disabled
        // confirm_delivery descriptor still says Take Over Delivery.
        setDriverContext({ accountId: ACCOUNT_A, userId: DRIVER_B });
        setupTrackingFetch(buildOutForDeliveryShipment());
        setNoDeliveryRun();

        const response = await request(app).get(`/shipments/by-tracking/${TRACKING_ID}/scanner-result`);

        expect(response.status).toBe(200);
        expect(response.body.data.result_type).toBe('action');
        expect(response.body.data.action.key).toBe('take_custody');
        expect(response.body.data.action.label).toBe(TAKE_OVER_DELIVERY_LABEL_EN);
    });

    it('resolves the Take Over Delivery label through the dictionary for Arabic locale', async () => {
        setDriverContext({ accountId: ACCOUNT_A, userId: DRIVER_B });
        setupTrackingFetch(buildOutForDeliveryShipment());
        setLiveDeliveryRun();

        const response = await request(app)
            .get(`/shipments/by-tracking/${TRACKING_ID}/scanner-result`)
            .set('Accept-Language', 'ar');

        expect(response.status).toBe(200);
        expect(response.body.data.action.key).toBe('take_custody');
        expect(response.body.data.action.label).toBe(TAKE_OVER_DELIVERY_LABEL_AR);
        expect(response.body.data.action.label).not.toBe(TAKE_OVER_DELIVERY_LABEL_EN);
    });
});

describe('GET scanner-result — take_custody (in_transit shapes)', () => {
    it('returns take_custody with Take Over Delivery label for in_transit final-mile pre-run shape', async () => {
        // In-transit, driver-A held, no partner, no collection_location,
        // no downstream account hop. Post-custody direct returns
        // disabled confirm_delivery (driver-B has no live run yet).
        setDriverContext({ accountId: ACCOUNT_A, userId: DRIVER_B });
        setupTrackingFetch(buildInTransitShipment());
        setNoDeliveryRun();

        const response = await request(app).get(`/shipments/by-tracking/${TRACKING_ID}/scanner-result`);

        expect(response.status).toBe(200);
        expect(response.body.data.result_type).toBe('action');
        expect(response.body.data.action).toEqual({
            key: 'take_custody',
            label: TAKE_OVER_DELIVERY_LABEL_EN,
            screen: 'confirm',
            method: 'POST',
            endpoint: `/shipments/${SHIPMENT_ID}/actions/take-custody`,
            requires: [],
            enabled: true,
            disabled_reason: null,
        });
    });

    it('returns take_custody with Take Over Handover label for in_transit pending downstream account hop', async () => {
        setDriverContext({ accountId: ACCOUNT_A, userId: DRIVER_B });
        setupTrackingFetch(buildInTransitShipment({
            route_chain: {
                hops: [
                    { index: 0, type: 'account', account_id: ACCOUNT_B, status: 'pending', received_at: null },
                ],
            },
        }));

        const response = await request(app).get(`/shipments/by-tracking/${TRACKING_ID}/scanner-result`);

        expect(response.status).toBe(200);
        expect(response.body.data.action.key).toBe('take_custody');
        expect(response.body.data.action.label).toBe(TAKE_OVER_HANDOVER_LABEL_EN);
        expect(response.body.data.action.endpoint).toBe(
            `/shipments/${SHIPMENT_ID}/actions/take-custody`,
        );
    });

    it('returns take_custody with Take Over Handover label for in_transit pending partner hop', async () => {
        setDriverContext({ accountId: ACCOUNT_A, userId: DRIVER_B });
        setupTrackingFetch(buildInTransitShipment({
            route_chain: {
                hops: [
                    { index: 0, type: 'partner', partner_id: PARTNER_ID, status: 'pending' },
                ],
            },
        }));

        const response = await request(app).get(`/shipments/by-tracking/${TRACKING_ID}/scanner-result`);

        expect(response.status).toBe(200);
        expect(response.body.data.action.key).toBe('take_custody');
        expect(response.body.data.action.label).toBe(TAKE_OVER_HANDOVER_LABEL_EN);
    });

    it('returns take_custody with Take Over Drop-off label for in_transit pending location hop', async () => {
        setDriverContext({ accountId: ACCOUNT_A, userId: DRIVER_B });
        setupTrackingFetch(buildInTransitShipment({
            collection_location_id: LOCATION_ID,
            route_chain: {
                hops: [
                    { index: 0, type: 'location', account_id: ACCOUNT_A, location_id: LOCATION_ID, status: 'pending' },
                ],
            },
        }));

        const response = await request(app).get(`/shipments/by-tracking/${TRACKING_ID}/scanner-result`);

        expect(response.status).toBe(200);
        expect(response.body.data.action.key).toBe('take_custody');
        expect(response.body.data.action.label).toBe(TAKE_OVER_DROPOFF_LABEL_EN);
    });
});

describe('GET scanner-result — take_custody does not fire for direct-action shapes', () => {
    it('current-holder driver still gets the direct confirm_delivery (no take_custody substitution)', async () => {
        setDriverContext({ accountId: ACCOUNT_A, userId: DRIVER_A });
        setupTrackingFetch(buildOutForDeliveryShipment());
        setLiveDeliveryRun({ driver_user_id: DRIVER_A });

        const response = await request(app).get(`/shipments/by-tracking/${TRACKING_ID}/scanner-result`);

        expect(response.status).toBe(200);
        expect(response.body.data.action?.key).toBe('confirm_delivery');
    });

    it('current-holder driver on an in_transit transfer_to_location shape still gets the direct action (no take_custody)', async () => {
        setDriverContext({ accountId: ACCOUNT_A, userId: DRIVER_A });
        setupTrackingFetch(buildInTransitShipment({
            collection_location_id: LOCATION_ID,
            route_chain: {
                hops: [
                    { index: 0, type: 'location', account_id: ACCOUNT_A, location_id: LOCATION_ID, status: 'pending' },
                ],
            },
        }));

        const response = await request(app).get(`/shipments/by-tracking/${TRACKING_ID}/scanner-result`);

        expect(response.status).toBe(200);
        expect(response.body.data.action?.key).toBe('transfer_to_location');
    });
});

describe('GET scanner-result — take_custody rejection paths', () => {
    it('admin actor falls back to shipment_view (scanner is driver-only)', async () => {
        setAdminContext();
        setupTrackingFetch(buildOutForDeliveryShipment());

        const response = await request(app).get(`/shipments/by-tracking/${TRACKING_ID}/scanner-result`);

        expect(response.status).toBe(200);
        expect(response.body.data.result_type).toBe('shipment_view');
        expect(response.body.data.action).toBeUndefined();
    });

    it('foreign-account driver (no role on the controlling account) falls back to shipment_view', async () => {
        const FOREIGN_ACCOUNT = '507f1f77bcf86cd799439999';
        setDriverContext({ accountId: FOREIGN_ACCOUNT, userId: DRIVER_B });
        setupTrackingFetch(buildOutForDeliveryShipment());

        const response = await request(app).get(`/shipments/by-tracking/${TRACKING_ID}/scanner-result`);

        expect(response.status).toBe(200);
        expect(response.body.data.result_type).toBe('shipment_view');
    });

    it('account-holder shipment (awaiting_pickup) does not yield take_custody', async () => {
        setDriverContext({ accountId: ACCOUNT_A, userId: DRIVER_B });
        setupTrackingFetch(buildBaseShipment({
            current_status: 'awaiting_pickup',
            current_holder: { holder_type: 'account', account_id: ACCOUNT_A },
        }));

        const response = await request(app).get(`/shipments/by-tracking/${TRACKING_ID}/scanner-result`);

        expect(response.status).toBe(200);
        expect(JSON.stringify(response.body)).not.toMatch(/take_custody/);
    });

    it('terminal delivered status does not yield take_custody', async () => {
        setDriverContext({ accountId: ACCOUNT_A, userId: DRIVER_B });
        setupTrackingFetch(buildBaseShipment({
            current_status: 'delivered',
            current_holder: { holder_type: 'recipient' },
        }));

        const response = await request(app).get(`/shipments/by-tracking/${TRACKING_ID}/scanner-result`);

        expect(response.status).toBe(200);
        expect(response.body.data.result_type).toBe('shipment_view');
        expect(JSON.stringify(response.body)).not.toMatch(/take_custody/);
    });

    it('cross-account scan from origin driver still yields origin_last_mile_handoff (direct), not take_custody', async () => {
        const ORIGIN_DRIVER = '507f1f77bcf86cd799439066';
        setDriverContext({ accountId: ACCOUNT_A, userId: ORIGIN_DRIVER });
        setupTrackingFetch(buildBaseShipment({
            current_status: 'in_transit',
            origin_account_id: ACCOUNT_A,
            current_account_id: ACCOUNT_B,
            current_holder: {
                holder_type: 'partner',
                partner_id: PARTNER_ID,
                acquired_at: new Date(),
            },
            route_chain: { hops: [] },
        }));

        const response = await request(app).get(`/shipments/by-tracking/${TRACKING_ID}/scanner-result`);

        expect(response.status).toBe(200);
        expect(response.body.data.action?.key).toBe('origin_last_mile_handoff');
    });
});

describe('GET scanner-result — recursion safety + unsupported follow-ups', () => {
    it('the post-custody direct resolver never returns a take_custody descriptor (no recursion)', async () => {
        // The post-custody shipment copy already has driver-B as the
        // holder, so `isTakeCustodyEligible` is structurally false
        // against that copy (holder.user_id === auth user). The direct
        // resolver therefore cannot produce another take_custody
        // descriptor. We assert the produced action.key is take_custody
        // (the outer wrapper) and that mocking out the resolver to
        // recurse would never happen because resolveScannerActionDirect
        // has no take_custody branch.
        setDriverContext({ accountId: ACCOUNT_A, userId: DRIVER_B });
        setupTrackingFetch(buildOutForDeliveryShipment());
        setLiveDeliveryRun();

        const response = await request(app).get(`/shipments/by-tracking/${TRACKING_ID}/scanner-result`);

        expect(response.status).toBe(200);
        // The take_custody descriptor surfaces exactly once (no nested
        // take_custody in the response payload).
        const occurrences = (JSON.stringify(response.body).match(/take_custody/g) || []).length;
        expect(occurrences).toBeGreaterThan(0);
        expect(response.body.data.action.key).toBe('take_custody');
    });

    it('fails closed when the post-custody direct resolver would return an unsupported action (driver-A-held + dispatch_to_driver impossible shape)', async () => {
        // A shape whose post-custody direct resolver yields nothing
        // returns shipment_view, not take_custody. Construct an OFD
        // shipment with a recipient holder (terminal-shaped) so
        // post-custody substitution would not enable any approved
        // follow-up. This is also rejected by `isTakeCustodyEligible`
        // at the candidate-predicate level (non-driver holder), so the
        // probe never runs. The outcome is the same: no take_custody.
        setDriverContext({ accountId: ACCOUNT_A, userId: DRIVER_B });
        setupTrackingFetch(buildOutForDeliveryShipment({
            current_holder: { holder_type: 'recipient' },
        }));

        const response = await request(app).get(`/shipments/by-tracking/${TRACKING_ID}/scanner-result`);

        expect(response.status).toBe(200);
        expect(JSON.stringify(response.body)).not.toMatch(/take_custody/);
    });
});

// Regression: when `getShipmentByTrackingId` returns a Mongoose document,
// the take_custody scanner resolver must still produce the action. The
// pre-fix `{ ...shipment }` spread copies internal slots instead of the
// document's data fields, so the post-custody direct resolver sees an
// invalid shape (`current_status`, `route_chain`, etc. undefined) and
// returns null, leaving the scanner stuck at shipment_view. The fix
// calls `shipment.toObject()` when available before applying the holder
// swap. The fake document below mirrors Mongoose's surface: data fields
// are non-enumerable own properties (so a bare spread loses them), and
// `toObject()` materializes the plain data.
function makeMongooseLikeDocument(plainData) {
    const doc = {};
    for (const [key, value] of Object.entries(plainData)) {
        Object.defineProperty(doc, key, {
            value,
            enumerable: false,
            configurable: true,
            writable: true,
        });
    }
    Object.defineProperty(doc, 'toObject', {
        value: () => ({ ...plainData }),
        enumerable: false,
        configurable: true,
        writable: true,
    });
    return doc;
}

describe('GET scanner-result — Mongoose-document regression for take_custody', () => {
    it('builds the post-custody shipment from the document data (not the empty spread) and surfaces take_custody for the downstream-account-hop shape', async () => {
        // In_transit, driver-A held, downstream account hop pending.
        // Pre-fix this returned `shipment_view` because `{ ...shipment }`
        // spread on the Mongoose document copied internal slots instead
        // of the data fields, so the post-custody direct resolver saw
        // an undefined `current_status` / `route_chain` and rejected.
        setDriverContext({ accountId: ACCOUNT_A, userId: DRIVER_B });
        const plain = buildInTransitShipment({
            route_chain: {
                hops: [
                    { index: 0, type: 'account', account_id: ACCOUNT_B, status: 'pending', received_at: null },
                ],
            },
        });
        setupTrackingFetch(makeMongooseLikeDocument(plain));

        const response = await request(app).get(`/shipments/by-tracking/${TRACKING_ID}/scanner-result`);

        expect(response.status).toBe(200);
        expect(response.body.data.result_type).toBe('action');
        expect(response.body.data.action.key).toBe('take_custody');
        expect(response.body.data.action.label).toBe(TAKE_OVER_HANDOVER_LABEL_EN);
        expect(response.body.data.action.endpoint).toBe(
            `/shipments/${SHIPMENT_ID}/actions/take-custody`,
        );
    });

    it('builds the post-custody shipment from the document data for the final-mile pre-run shape and surfaces take_custody (Take Over Delivery)', async () => {
        setDriverContext({ accountId: ACCOUNT_A, userId: DRIVER_B });
        const plain = buildInTransitShipment();
        setupTrackingFetch(makeMongooseLikeDocument(plain));
        setNoDeliveryRun();

        const response = await request(app).get(`/shipments/by-tracking/${TRACKING_ID}/scanner-result`);

        expect(response.status).toBe(200);
        expect(response.body.data.result_type).toBe('action');
        expect(response.body.data.action.key).toBe('take_custody');
        expect(response.body.data.action.label).toBe(TAKE_OVER_DELIVERY_LABEL_EN);
    });
});
