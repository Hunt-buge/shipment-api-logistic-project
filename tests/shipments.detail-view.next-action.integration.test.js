// GET /shipments/:id/view — non-mocked next_action resolver integration.
//
// Most detail-view endpoint specs mock shipmentsService.resolveShipmentNextAction
// to pin controller wiring. This file keeps the real shipments service and
// mocks only repositories/middleware so route -> controller -> service resolver
// regressions are caught for account-custody actions.

const express = require('express');
const request = require('supertest');

// Slice 2 (corrected) — disabled-reason copy is owned by the shared
// message-key dictionary. Tests resolve the expected string through
// `mapReadableMessage(...)` so they continue to pass when the
// dictionary phrasing or locale changes.
const { mapReadableMessage } = require('../src/utils/responseMessages');
const messageKeys = require('../src/config/messageKeys.shared.json');

const RUN_REQUIRED_REASON_EN = mapReadableMessage(
    messageKeys.validation.shipmentConfirmDeliveryRunRequired,
    'en',
);
const RUN_EXPIRED_REASON_EN = mapReadableMessage(
    messageKeys.validation.shipmentConfirmDeliveryRunExpired,
    'en',
);

let mockAccountContext;

jest.mock('../src/middleware/auth.middleware', () => (req, _res, next) => {
    req.user = { user_id: '507f1f77bcf86cd799439011' };
    req.userRoles = [];
    next();
});


jest.mock('../src/middleware/requireAccountContext', () => (req, res, next) => {
    if (!mockAccountContext) {
        return res.status(400).json({ message: 'no_account_context' });
    }
    req.account = mockAccountContext.account;
    req.activeMembership = mockAccountContext.activeMembership;
    req.userRoles = mockAccountContext.userRoles || [];
    next();
});

jest.mock('../src/middleware/requireAccountRoles', () => () => (_req, _res, next) => next());
jest.mock('../src/middleware/requireOperatorAdmin', () => (_req, _res, next) => next());

jest.mock('../src/modules/shipments/shipments.repository', () => ({
    findById: jest.fn(),
}));
jest.mock('../src/modules/shipments/events/shipments.events.repository', () => ({
    findByShipmentId: jest.fn().mockResolvedValue([]),
}));
jest.mock('../src/modules/shipment_packages/shipment_packages.repository', () => ({
    findByShipmentId: jest.fn(),
}));
jest.mock('../src/modules/destinations/destinations.repository', () => ({
    findById: jest.fn(),
}));
jest.mock('../src/modules/accounts/accounts.repository', () => ({
    findById: jest.fn(),
}));
jest.mock('../src/modules/locations/locations.repository', () => ({
    findById: jest.fn(),
}));
jest.mock('../src/modules/partners/partners.service', () => ({
    getPartnerById: jest.fn(),
}));
jest.mock('../src/modules/users/users.repository', () => ({
    findById: jest.fn(),
}));

// Scan / Track Action Parity Slice 2 — driver confirm-delivery
// visibility may consult `deliveryRunsRepository.findCurrentRunByDriverAccount`
// via `loadDriverConfirmDeliveryRunGate`. The helper short-circuits
// before the repo read for any non-confirm shape (admin/operations
// actor, non-OFD status, non-holder-self driver, etc.), so most
// detail-view requests never touch this mock. The driver-OFD-self
// shape is the only path that actually reads it. `endRunIfNotEnded`
// is mocked too so the visibility path can be asserted read-only.
jest.mock('../src/modules/delivery_runs/delivery_runs.repository', () => ({
    findCurrentRunByDriverAccount: jest.fn(),
    endRunIfNotEnded: jest.fn(),
}));

const shipmentsRoutes = require('../src/modules/shipments/shipments.routes');
const shipmentsRepository = require('../src/modules/shipments/shipments.repository');
const shipmentPackagesRepository = require('../src/modules/shipment_packages/shipment_packages.repository');
const destinationsRepository = require('../src/modules/destinations/destinations.repository');
const accountsRepository = require('../src/modules/accounts/accounts.repository');
const partnersService = require('../src/modules/partners/partners.service');
const usersRepository = require('../src/modules/users/users.repository');
const deliveryRunsRepository = require('../src/modules/delivery_runs/delivery_runs.repository');

function buildApp() {
    const app = express();
    app.use(express.json());
    app.use('/shipments', shipmentsRoutes);
    return app;
}

const SHIPMENT_ID = '507f1f77bcf86cd799439030';
const ACCOUNT_A = '507f1f77bcf86cd799439801';
const ACCOUNT_B = '507f1f77bcf86cd799439802';
const ACCOUNT_C = '507f1f77bcf86cd799439803';

function setAccountAAdminContext() {
    mockAccountContext = {
        account: { _id: ACCOUNT_A, account_type: 'logistics', is_active: true },
        activeMembership: { _id: '507f1f77bcf86cd799439501', role: 'admin' },
        userRoles: [],
    };
}

// Scan / Track Action Parity Slice 2 — default live-run mock for the
// driver confirm-delivery visibility gate. Most detail-view tests do
// not exercise the driver branch but the controller still hits the
// run repo on every request via `loadDriverConfirmDeliveryRunGate`.
// A live default keeps non-driver tests unchanged; tests that
// exercise the missing/expired branch override the mock per-test.
function buildLiveDeliveryRun() {
    return {
        _id: '507f1f77bcf86cd799439701',
        account_id: ACCOUNT_A,
        driver_user_id: '507f1f77bcf86cd799439011',
        started_at: new Date('2026-05-09T08:00:00Z'),
        expires_at: new Date('2099-12-31T20:00:00Z'),
        ended_at: null,
    };
}

function buildExpiredDeliveryRun() {
    return {
        _id: '507f1f77bcf86cd799439702',
        account_id: ACCOUNT_A,
        driver_user_id: '507f1f77bcf86cd799439011',
        started_at: new Date('2020-01-01T00:00:00Z'),
        expires_at: new Date('2020-01-01T12:00:00Z'),
        ended_at: null,
    };
}

beforeEach(() => {
    deliveryRunsRepository.findCurrentRunByDriverAccount.mockResolvedValue(buildLiveDeliveryRun());
});

function buildHandoverShipment() {
    return {
        _id: SHIPMENT_ID,
        tracking_id: '123456789012',
        package_count: 1,
        current_status: 'in_transit',
        sender: { name: 'Sender', phone: '+963900111222' },
        recipient: { name: 'Recipient', phone: '+963900333444' },
        from_city_id: '507f1f77bcf86cd799439020',
        to_city_id: '507f1f77bcf86cd799439021',
        delivery_type: 'to_address',
        handover_method: 'drop_off',
        is_cod: false,
        cod_amount: 0,
        fulfillment_type: 'network',
        origin_account_id: ACCOUNT_A,
        current_account_id: ACCOUNT_B,
        current_holder: { holder_type: 'account', account_id: ACCOUNT_B },
        route_chain: {
            hops: [
                { index: 0, type: 'account', account_id: ACCOUNT_A, status: 'completed', received_at: new Date('2026-05-04T00:00:00Z') },
                { index: 1, type: 'account', account_id: ACCOUNT_B, status: 'active', received_at: null },
                { index: 2, type: 'account', account_id: ACCOUNT_C, status: 'pending', received_at: null },
            ],
        },
        partner_id: null,
        collection_location_id: null,
        last_event_at: new Date('2026-05-04T01:00:00Z'),
        created_at: new Date('2026-05-04T00:00:00Z'),
        updated_at: new Date('2026-05-04T01:00:00Z'),
    };
}

describe('GET /shipments/:id/view — real resolver next_action integration', () => {
    const app = buildApp();

    beforeEach(() => {
        jest.clearAllMocks();
        setAccountAAdminContext();
        shipmentsRepository.findById.mockResolvedValue(buildHandoverShipment());
        shipmentPackagesRepository.findByShipmentId.mockResolvedValue([]);
        destinationsRepository.findById.mockResolvedValue({ name: 'City', name_ar: 'City AR' });
        accountsRepository.findById.mockImplementation(async (id) => ({
            _id: id,
            name: `Account ${String(id).slice(-3)}`,
        }));
    });

    it('surfaces report_handover for prior accepted custodian when B is active unresolved and C is pending', async () => {
        const response = await request(app).get(`/shipments/${SHIPMENT_ID}/view`);

        expect(response.status).toBe(200);
        expect(response.body.data.next_action).toEqual({
            key: 'report_handover',
            label: mapReadableMessage(messageKeys.shipmentAction.reportHandover),
            endpoint: `/shipments/${SHIPMENT_ID}/actions/report-handover`,
            method: 'POST',
            requires: [],
            enabled: true,
            disabled_reason: null,
        });
        expect(response.body.data.available_actions).toBeUndefined();
    });
});

// Regression: logistics A creates a shipment whose route_chain has B as
// a pending hop, then records pickup. The resolver must surface
// transfer_to_account for A admin via the detail-view endpoint. Before
// the fix, the create-context defaulted current_account_id to null, so
// post-pickup `isCurrentControllingAccount(A)` returned false and the
// cascade fell through to null.
describe('GET /shipments/:id/view — post-pickup logistics A with B pending hop', () => {
    const app = buildApp();

    function buildLogisticsAPostPickupShipment() {
        return {
            _id: SHIPMENT_ID,
            tracking_id: '123456789013',
            package_count: 1,
            sender: { name: 'Sender', phone: '+963900111222' },
            recipient: { name: 'Recipient', phone: '+963900333444' },
            from_city_id: '507f1f77bcf86cd799439020',
            to_city_id: '507f1f77bcf86cd799439021',
            delivery_type: 'to_address',
            handover_method: null,
            is_cod: false,
            cod_amount: 0,
            fulfillment_type: 'network',
            current_status: 'in_transit',
            origin_account_id: ACCOUNT_A,
            // After the create-time fix, A is the controller.
            current_account_id: ACCOUNT_A,
            // After pickup, current_holder is the driver.
            current_holder: { holder_type: 'driver', user_id: '507f1f77bcf86cd799439055' },
            route_chain: {
                hops: [{ index: 0, type: 'account', account_id: ACCOUNT_B, status: 'pending', received_at: null }],
            },
            partner_id: null,
            collection_location_id: null,
            last_event_at: new Date('2026-05-04T01:00:00Z'),
            created_at: new Date('2026-05-04T00:00:00Z'),
            updated_at: new Date('2026-05-04T01:00:00Z'),
        };
    }

    beforeEach(() => {
        jest.clearAllMocks();
        setAccountAAdminContext();
        shipmentsRepository.findById.mockResolvedValue(buildLogisticsAPostPickupShipment());
        shipmentPackagesRepository.findByShipmentId.mockResolvedValue([]);
        destinationsRepository.findById.mockResolvedValue({ name: 'City', name_ar: 'City AR' });
        accountsRepository.findById.mockImplementation(async (id) => ({
            _id: id,
            name: `Account ${String(id).slice(-3)}`,
        }));
    });

    it('returns transfer_to_account (NOT null, NOT report_handover) for A admin', async () => {
        const response = await request(app).get(`/shipments/${SHIPMENT_ID}/view`);

        expect(response.status).toBe(200);
        expect(response.body.data.next_action).toEqual({
            key: 'transfer_to_account',
            label: mapReadableMessage(messageKeys.shipmentAction.reportHandover),
            endpoint: `/shipments/${SHIPMENT_ID}/actions/transfer-to-account`,
            method: 'POST',
            requires: [],
            enabled: true,
            disabled_reason: null,
        });
    });
});

// Regression: regular/off-platform partner shipment after pickup. The
// manual smoke shape — partner_id present, route_chain.hops empty,
// status in_transit, current_holder = driver — must surface
// transfer_to_partner with the role-appropriate label. Account-route
// fixtures above remain unchanged.
const PARTNER_ID = '507f1f77bcf86cd799439701';
const POST_PICKUP_DRIVER_USER_ID = '507f1f77bcf86cd799439055';

describe('GET /shipments/:id/view — regular partner handoff (transfer_to_partner)', () => {
    const app = buildApp();

    function buildPartnerHandoffShipment() {
        return {
            _id: SHIPMENT_ID,
            tracking_id: '123456789014',
            package_count: 1,
            sender: { name: 'Sender', phone: '+963900111222' },
            recipient: { name: 'Recipient', phone: '+963900333444' },
            from_city_id: '507f1f77bcf86cd799439020',
            to_city_id: '507f1f77bcf86cd799439021',
            delivery_type: 'to_address',
            handover_method: null,
            is_cod: false,
            cod_amount: 0,
            fulfillment_type: 'network',
            current_status: 'in_transit',
            origin_account_id: ACCOUNT_A,
            current_account_id: ACCOUNT_A,
            current_holder: { holder_type: 'driver', user_id: POST_PICKUP_DRIVER_USER_ID },
            // Typed partner hop is the route's next pending step;
            // top-level partner_id stays null — typed partner hops are
            // the only routing truth.
            route_chain: {
                hops: [
                    { index: 0, type: 'partner', partner_id: PARTNER_ID, status: 'pending' },
                ],
            },
            partner_id: null,
            collection_location_id: null,
            last_event_at: new Date('2026-05-04T01:00:00Z'),
            created_at: new Date('2026-05-04T00:00:00Z'),
            updated_at: new Date('2026-05-04T01:00:00Z'),
        };
    }

    beforeEach(() => {
        jest.clearAllMocks();
        shipmentsRepository.findById.mockResolvedValue(buildPartnerHandoffShipment());
        shipmentPackagesRepository.findByShipmentId.mockResolvedValue([]);
        destinationsRepository.findById.mockResolvedValue({ name: 'City', name_ar: 'City AR' });
        accountsRepository.findById.mockImplementation(async (id) => ({
            _id: id,
            name: `Account ${String(id).slice(-3)}`,
        }));
    });

    it('admin sees transfer_to_partner with label "Report Handover"', async () => {
        setAccountAAdminContext();
        const response = await request(app).get(`/shipments/${SHIPMENT_ID}/view`);

        expect(response.status).toBe(200);
        expect(response.body.data.next_action).toEqual({
            key: 'transfer_to_partner',
            label: mapReadableMessage(messageKeys.shipmentAction.reportHandover),
            endpoint: `/shipments/${SHIPMENT_ID}/actions/transfer-to-partner`,
            method: 'POST',
            requires: [],
            enabled: true,
            disabled_reason: null,
        });
    });

    it('current driver sees transfer_to_partner with label "Confirm Handover"', async () => {
        // Mock a current-driver context. The auth middleware mock fixes
        // req.user.user_id to '507f1f77bcf86cd799439011', and the holder
        // user_id matches, so the resolver's driver branch fires.
        // Slice 6B review fix: detail driver branch now also requires
        // an active driver role in the active account (parity with the
        // scanner resolver). Supply the matching role so this test
        // continues to assert the visible-descriptor case.
        mockAccountContext = {
            account: { _id: ACCOUNT_A, account_type: 'logistics', is_active: true },
            activeMembership: { _id: '507f1f77bcf86cd799439501', role: 'driver' },
            userRoles: [{
                user_id: '507f1f77bcf86cd799439011',
                account_id: ACCOUNT_A,
                role: 'driver',
                is_active: true,
                is_deleted: false,
            }],
        };
        // Use a fixture whose current_holder.user_id equals the auth
        // middleware's fixed user_id so the driver IS the current holder.
        shipmentsRepository.findById.mockResolvedValue({
            ...buildPartnerHandoffShipment(),
            current_holder: { holder_type: 'driver', user_id: '507f1f77bcf86cd799439011' },
        });

        const response = await request(app).get(`/shipments/${SHIPMENT_ID}/view`);

        expect(response.status).toBe(200);
        expect(response.body.data.next_action).toEqual({
            key: 'transfer_to_partner',
            label: mapReadableMessage(messageKeys.shipmentAction.confirmHandover),
            endpoint: `/shipments/${SHIPMENT_ID}/actions/transfer-to-partner`,
            method: 'POST',
            requires: [],
            enabled: true,
            disabled_reason: null,
        });
    });

    it('current driver transfer_to_partner label resolves through the shared message-key dictionary for Arabic (Translation Ownership Law 2)', async () => {
        mockAccountContext = {
            account: { _id: ACCOUNT_A, account_type: 'logistics', is_active: true },
            activeMembership: { _id: '507f1f77bcf86cd799439501', role: 'driver' },
            userRoles: [{
                user_id: '507f1f77bcf86cd799439011',
                account_id: ACCOUNT_A,
                role: 'driver',
                is_active: true,
                is_deleted: false,
            }],
        };
        shipmentsRepository.findById.mockResolvedValue({
            ...buildPartnerHandoffShipment(),
            current_holder: { holder_type: 'driver', user_id: '507f1f77bcf86cd799439011' },
        });

        const response = await request(app)
            .get(`/shipments/${SHIPMENT_ID}/view`)
            .set('Accept-Language', 'ar');

        expect(response.status).toBe(200);
        expect(response.body.data.next_action?.key).toBe('transfer_to_partner');
        expect(response.body.data.next_action?.label).toBe(
            mapReadableMessage(messageKeys.shipmentAction.confirmHandover, 'ar'),
        );
        expect(response.body.data.next_action?.label).not.toBe(
            mapReadableMessage(messageKeys.shipmentAction.confirmHandover),
        );
    });

    // Slice 6B review fix — current-holder driver WITHOUT an active
    // driver role in the active account must not see the descriptor.
    // Mirrors the scanner resolver, closing the Parity Law 1 gap.
    it('current-holder driver WITHOUT an active driver role sees no next_action (Slice 6B review fix)', async () => {
        mockAccountContext = {
            account: { _id: ACCOUNT_A, account_type: 'logistics', is_active: true },
            activeMembership: { _id: '507f1f77bcf86cd799439501', role: 'driver' },
            userRoles: [],
        };
        shipmentsRepository.findById.mockResolvedValue({
            ...buildPartnerHandoffShipment(),
            current_holder: { holder_type: 'driver', user_id: '507f1f77bcf86cd799439011' },
        });

        const response = await request(app).get(`/shipments/${SHIPMENT_ID}/view`);

        expect(response.status).toBe(200);
        expect(response.body.data.next_action).toBeNull();
    });

    it('non-current driver sees no next_action', async () => {
        // Driver context, but current_holder.user_id is a DIFFERENT user.
        mockAccountContext = {
            account: { _id: ACCOUNT_A, account_type: 'logistics', is_active: true },
            activeMembership: { _id: '507f1f77bcf86cd799439501', role: 'driver' },
            userRoles: [],
        };
        // Holder is a different driver from the auth user.
        shipmentsRepository.findById.mockResolvedValue({
            ...buildPartnerHandoffShipment(),
            current_holder: { holder_type: 'driver', user_id: '507f1f77bcf86cd799439999' },
        });

        const response = await request(app).get(`/shipments/${SHIPMENT_ID}/view`);

        expect(response.status).toBe(200);
        expect(response.body.data.next_action).toBeNull();
    });

    it('post-handoff (current_holder = partner) admin now sees report_delivered (partner outcome report)', async () => {
        setAccountAAdminContext();
        shipmentsRepository.findById.mockResolvedValue({
            ...buildPartnerHandoffShipment(),
            current_holder: { holder_type: 'partner', partner_id: PARTNER_ID, acquired_at: new Date('2026-05-04T02:00:00Z') },
            route_chain: {
                hops: [
                    { index: 0, type: 'partner', partner_id: PARTNER_ID, status: 'active', received_at: null },
                ],
            },
        });

        const response = await request(app).get(`/shipments/${SHIPMENT_ID}/view`);

        expect(response.status).toBe(200);
        expect(response.body.data.next_action).toEqual({
            key: 'report_delivered',
            label: mapReadableMessage(messageKeys.shipmentAction.reportDelivered),
            endpoint: `/shipments/${SHIPMENT_ID}/actions/report-delivered`,
            method: 'POST',
            requires: [],
            enabled: true,
            disabled_reason: null,
        });
    });

    // SHA-10 Slice 2: an off-platform partner collection target does
    // NOT close out directly from `in_transit`. The legacy
    // collection_location + partner-held + in_transit -> Report
    // Collected next_action is gone; the parcel must first
    // auto-transition to `ready_for_collection`.
    it('post-handoff collection_location partner shipment at in_transit does NOT surface report_delivered', async () => {
        setAccountAAdminContext();
        shipmentsRepository.findById.mockResolvedValue({
            ...buildPartnerHandoffShipment(),
            delivery_type: 'collection_location',
            current_holder: { holder_type: 'partner', partner_id: PARTNER_ID, acquired_at: new Date('2026-05-04T02:00:00Z') },
            route_chain: {
                hops: [
                    { index: 0, type: 'partner', partner_id: PARTNER_ID, status: 'active', received_at: null },
                ],
            },
        });

        const response = await request(app).get(`/shipments/${SHIPMENT_ID}/view`);

        expect(response.status).toBe(200);
        expect(response.body.data.next_action?.key).not.toBe('report_delivered');
    });

    it('collection_location partner shipment at ready_for_collection with matching collection_partner_id surfaces Report Collected', async () => {
        setAccountAAdminContext();
        shipmentsRepository.findById.mockResolvedValue({
            ...buildPartnerHandoffShipment(),
            delivery_type: 'collection_location',
            current_status: 'ready_for_collection',
            collection_partner_id: PARTNER_ID,
            current_holder: { holder_type: 'partner', partner_id: PARTNER_ID, acquired_at: new Date('2026-05-04T02:00:00Z') },
            route_chain: {
                hops: [
                    { index: 0, type: 'partner', partner_id: PARTNER_ID, status: 'active', received_at: null },
                ],
            },
        });

        const response = await request(app).get(`/shipments/${SHIPMENT_ID}/view`);

        expect(response.status).toBe(200);
        expect(response.body.data.next_action).toEqual({
            key: 'report_delivered',
            label: mapReadableMessage(messageKeys.shipmentAction.reportCollected),
            endpoint: `/shipments/${SHIPMENT_ID}/actions/report-delivered`,
            method: 'POST',
            requires: [],
            enabled: true,
            disabled_reason: null,
        });
    });

    it('collection_location partner at ready_for_collection with a LATER pending location hop does NOT surface report_delivered (non-terminal route defended at the integration layer)', async () => {
        setAccountAAdminContext();
        shipmentsRepository.findById.mockResolvedValue({
            ...buildPartnerHandoffShipment(),
            delivery_type: 'collection_location',
            current_status: 'ready_for_collection',
            collection_partner_id: PARTNER_ID,
            current_holder: { holder_type: 'partner', partner_id: PARTNER_ID, acquired_at: new Date('2026-05-04T02:00:00Z') },
            route_chain: {
                hops: [
                    { index: 0, type: 'partner', partner_id: PARTNER_ID, status: 'active', received_at: null },
                    { index: 1, type: 'location', account_id: ACCOUNT_A, location_id: '507f1f77bcf86cd799439aa1', status: 'pending' },
                ],
            },
        });

        const response = await request(app).get(`/shipments/${SHIPMENT_ID}/view`);

        expect(response.status).toBe(200);
        expect(response.body.data.next_action?.key).not.toBe('report_delivered');
    });

    it('post-outcome-report (status=delivered, holder=recipient) returns next_action: null', async () => {
        setAccountAAdminContext();
        shipmentsRepository.findById.mockResolvedValue({
            ...buildPartnerHandoffShipment(),
            current_status: 'delivered',
            current_holder: { holder_type: 'recipient', acquired_at: new Date('2026-05-04T03:00:00Z') },
        });

        const response = await request(app).get(`/shipments/${SHIPMENT_ID}/view`);

        expect(response.status).toBe(200);
        expect(response.body.data.next_action).toBeNull();
    });

    it('post-handoff driver context returns next_action: null (no driver outcome action)', async () => {
        // Driver context — current_holder is the partner, not the driver.
        mockAccountContext = {
            account: { _id: ACCOUNT_A, account_type: 'logistics', is_active: true },
            activeMembership: { _id: '507f1f77bcf86cd799439501', role: 'driver' },
            userRoles: [],
        };
        shipmentsRepository.findById.mockResolvedValue({
            ...buildPartnerHandoffShipment(),
            current_holder: { holder_type: 'partner', partner_id: PARTNER_ID, acquired_at: new Date('2026-05-04T02:00:00Z') },
            route_chain: {
                hops: [
                    { index: 0, type: 'partner', partner_id: PARTNER_ID, status: 'active', received_at: null },
                ],
            },
        });

        const response = await request(app).get(`/shipments/${SHIPMENT_ID}/view`);

        expect(response.status).toBe(200);
        expect(response.body.data.next_action).toBeNull();
    });
});

// =====================================================================
// Slice 6B (Scan / Track Action Parity) — driver downstream account-hop
// detail next_action coverage. Admin/ops `transfer_to_account` is
// already covered above ("transfer_to_account (NOT null, NOT
// report_handover) for A admin"). This block adds the new driver
// branch (`Confirm Handover`) plus negative cases.
// =====================================================================
describe('GET /shipments/:id/view — Slice 6B downstream account-hop driver handoff', () => {
    const app = buildApp();

    function buildPostPickupAccountHopShipment() {
        return {
            _id: SHIPMENT_ID,
            tracking_id: '123456789015',
            package_count: 1,
            sender: { name: 'Sender', phone: '+963900111222' },
            recipient: { name: 'Recipient', phone: '+963900333444' },
            from_city_id: '507f1f77bcf86cd799439020',
            to_city_id: '507f1f77bcf86cd799439021',
            delivery_type: 'to_address',
            handover_method: null,
            is_cod: false,
            cod_amount: 0,
            fulfillment_type: 'network',
            current_status: 'in_transit',
            origin_account_id: ACCOUNT_A,
            current_account_id: ACCOUNT_A,
            // Post-pickup state: current_holder is the driver who must
            // hand off to the next pending account hop.
            current_holder: { holder_type: 'driver', user_id: '507f1f77bcf86cd799439011' },
            route_chain: {
                hops: [{ index: 0, type: 'account', account_id: ACCOUNT_B, status: 'pending', received_at: null }],
            },
            partner_id: null,
            collection_location_id: null,
            last_event_at: new Date('2026-05-04T01:00:00Z'),
            created_at: new Date('2026-05-04T00:00:00Z'),
            updated_at: new Date('2026-05-04T01:00:00Z'),
        };
    }

    beforeEach(() => {
        jest.clearAllMocks();
        shipmentsRepository.findById.mockResolvedValue(buildPostPickupAccountHopShipment());
        shipmentPackagesRepository.findByShipmentId.mockResolvedValue([]);
        destinationsRepository.findById.mockResolvedValue({ name: 'City', name_ar: 'City AR' });
        accountsRepository.findById.mockImplementation(async (id) => ({
            _id: id,
            name: `Account ${String(id).slice(-3)}`,
        }));
    });

    it('current driver sees transfer_to_account with label "Confirm Handover" (Slice 6B)', async () => {
        // Driver context, with the matching active driver role so the
        // resolver's driver branch fires.
        mockAccountContext = {
            account: { _id: ACCOUNT_A, account_type: 'logistics', is_active: true },
            activeMembership: { _id: '507f1f77bcf86cd799439501', role: 'driver' },
            userRoles: [{
                user_id: '507f1f77bcf86cd799439011',
                account_id: ACCOUNT_A,
                role: 'driver',
                is_active: true,
                is_deleted: false,
            }],
        };

        const response = await request(app).get(`/shipments/${SHIPMENT_ID}/view`);

        expect(response.status).toBe(200);
        expect(response.body.data.next_action).toEqual({
            key: 'transfer_to_account',
            label: mapReadableMessage(messageKeys.shipmentAction.confirmHandover),
            endpoint: `/shipments/${SHIPMENT_ID}/actions/transfer-to-account`,
            method: 'POST',
            requires: [],
            enabled: true,
            disabled_reason: null,
        });
    });

    it('non-current driver sees no next_action even if active driver role holds (Slice 6B negative)', async () => {
        mockAccountContext = {
            account: { _id: ACCOUNT_A, account_type: 'logistics', is_active: true },
            activeMembership: { _id: '507f1f77bcf86cd799439501', role: 'driver' },
            userRoles: [{
                user_id: '507f1f77bcf86cd799439011',
                account_id: ACCOUNT_A,
                role: 'driver',
                is_active: true,
                is_deleted: false,
            }],
        };
        // Holder is a different driver — the current actor is not the
        // current holder.
        shipmentsRepository.findById.mockResolvedValue({
            ...buildPostPickupAccountHopShipment(),
            current_holder: { holder_type: 'driver', user_id: '507f1f77bcf86cd799439999' },
        });

        const response = await request(app).get(`/shipments/${SHIPMENT_ID}/view`);

        expect(response.status).toBe(200);
        expect(response.body.data.next_action).toBeNull();
    });

    it('driver without an active driver role in the active account sees no next_action (Slice 6B negative)', async () => {
        // Driver actor is the current holder, but their userRoles
        // are empty (no active row for ACCOUNT_A). Resolver gates
        // the descriptor before emit.
        mockAccountContext = {
            account: { _id: ACCOUNT_A, account_type: 'logistics', is_active: true },
            activeMembership: { _id: '507f1f77bcf86cd799439501', role: 'driver' },
            userRoles: [],
        };

        const response = await request(app).get(`/shipments/${SHIPMENT_ID}/view`);

        expect(response.status).toBe(200);
        expect(response.body.data.next_action).toBeNull();
    });
});

// Manual smoke display bug regression: after transfer_to_partner the
// shipment's current_holder is a partner, and the detail-view response
// must surface a partner-flavored type AND a populated display_name
// resolved from the partner record. Before the fix, the holder display-
// name resolver only handled account/location/driver, so display_name
// came back undefined and the UI showed "Partner" with no name.
describe('GET /shipments/:id/view — partner holder display_name', () => {
    const app = buildApp();

    function buildPartnerHeldShipment() {
        return {
            _id: SHIPMENT_ID,
            tracking_id: '123456789015',
            package_count: 1,
            sender: { name: 'Sender', phone: '+963900111222' },
            recipient: { name: 'Recipient', phone: '+963900333444' },
            from_city_id: '507f1f77bcf86cd799439020',
            to_city_id: '507f1f77bcf86cd799439021',
            delivery_type: 'to_address',
            handover_method: null,
            is_cod: false,
            cod_amount: 0,
            fulfillment_type: 'network',
            current_status: 'in_transit',
            origin_account_id: ACCOUNT_A,
            current_account_id: ACCOUNT_A,
            current_holder: { holder_type: 'partner', partner_id: PARTNER_ID, acquired_at: new Date('2026-05-04T02:00:00Z') },
            route_chain: { hops: [] },
            partner_id: PARTNER_ID,
            collection_location_id: null,
            last_event_at: new Date('2026-05-04T02:00:00Z'),
            created_at: new Date('2026-05-04T00:00:00Z'),
            updated_at: new Date('2026-05-04T02:00:00Z'),
        };
    }

    beforeEach(() => {
        jest.clearAllMocks();
        setAccountAAdminContext();
        shipmentsRepository.findById.mockResolvedValue(buildPartnerHeldShipment());
        shipmentPackagesRepository.findByShipmentId.mockResolvedValue([]);
        destinationsRepository.findById.mockResolvedValue({ name: 'City', name_ar: 'City AR' });
        accountsRepository.findById.mockImplementation(async (id) => ({
            _id: id,
            name: `Account ${String(id).slice(-3)}`,
        }));
        partnersService.getPartnerById.mockResolvedValue({
            _id: PARTNER_ID,
            name: 'Mountain Express Partner',
        });
    });

    it('returns partner type + partner name in context.current_holder', async () => {
        const response = await request(app).get(`/shipments/${SHIPMENT_ID}/view`);

        expect(response.status).toBe(200);
        expect(response.body.data.context?.current_holder).toEqual(expect.objectContaining({
            type: { key: 'holder.partner', label: 'Partner' },
            display_name: 'Mountain Express Partner',
        }));
    });

    it('omits display_name when the partner record cannot be loaded', async () => {
        partnersService.getPartnerById.mockResolvedValueOnce(null);

        const response = await request(app).get(`/shipments/${SHIPMENT_ID}/view`);

        expect(response.status).toBe(200);
        expect(response.body.data.context?.current_holder?.type).toEqual({
            key: 'holder.partner',
            label: 'Partner',
        });
        expect(response.body.data.context?.current_holder?.display_name).toBeUndefined();
    });
});

// Custody-handoff dispatch — admin sees Dispatch to Driver. Drivers no
// longer see a stale `Start Delivery` through `dispatch_to_driver`.
// Detail-view integration end-to-end through the real next_action
// resolver.
describe('GET /shipments/:id/view — dispatch_to_driver', () => {
    const app = buildApp();
    const DRIVER_USER_ID = '507f1f77bcf86cd799439011'; // matches auth middleware mock

    function setBAdminContext() {
        mockAccountContext = {
            account: { _id: ACCOUNT_B, account_type: 'logistics', is_active: true },
            activeMembership: { _id: '507f1f77bcf86cd799439501', role: 'admin' },
            userRoles: [],
        };
    }

    function setBDriverContext({ controllingAccountId = ACCOUNT_B } = {}) {
        mockAccountContext = {
            account: { _id: ACCOUNT_B, account_type: 'logistics', is_active: true },
            activeMembership: { _id: '507f1f77bcf86cd799439502', role: 'driver' },
            userRoles: [
                {
                    user_id: DRIVER_USER_ID,
                    account_id: controllingAccountId,
                    role: 'driver',
                    is_active: true,
                    is_deleted: false,
                },
            ],
        };
    }

    function buildBReadyForDispatchShipment(overrides = {}) {
        return {
            _id: SHIPMENT_ID,
            tracking_id: '123456789016',
            package_count: 1,
            sender: { name: 'Sender', phone: '+963900111222' },
            recipient: { name: 'Recipient', phone: '+963900333444' },
            from_city_id: '507f1f77bcf86cd799439020',
            to_city_id: '507f1f77bcf86cd799439021',
            delivery_type: 'to_address',
            handover_method: null,
            is_cod: false,
            cod_amount: 0,
            fulfillment_type: 'network',
            current_status: 'in_transit',
            origin_account_id: ACCOUNT_A,
            current_account_id: ACCOUNT_B,
            current_holder: { holder_type: 'account', account_id: ACCOUNT_B },
            route_chain: {
                hops: [
                    { index: 0, type: 'account', account_id: ACCOUNT_B, status: 'active', received_at: new Date('2026-05-04T01:00:00Z') },
                ],
            },
            partner_id: null,
            collection_location_id: null,
            last_event_at: new Date('2026-05-04T01:00:00Z'),
            created_at: new Date('2026-05-04T00:00:00Z'),
            updated_at: new Date('2026-05-04T01:00:00Z'),
            ...overrides,
        };
    }

    beforeEach(() => {
        jest.clearAllMocks();
        shipmentPackagesRepository.findByShipmentId.mockResolvedValue([]);
        destinationsRepository.findById.mockResolvedValue({ name: 'City', name_ar: 'City AR' });
        accountsRepository.findById.mockImplementation(async (id) => ({
            _id: id,
            name: `Account ${String(id).slice(-3)}`,
        }));
    });

    it('B admin (received_at set) sees Report Delivered — Slice 3 admin/ops vocabulary covers in_transit current controller', async () => {
        // The shipment has no predetermined target location
        // (`collection_location_id: null`) and no pending downstream hop.
        // Slice 3 introduces a current-controller `report_delivered`
        // path covering exactly this shape (current controller B,
        // in_transit, to_address, account-held, B's hop with
        // received_at set). Cascade ranks `report_delivered` (4)
        // above `dispatch_to_driver` (8), so admin/ops surface
        // `Report Delivered` here.
        setBAdminContext();
        shipmentsRepository.findById.mockResolvedValue(buildBReadyForDispatchShipment());

        const response = await request(app).get(`/shipments/${SHIPMENT_ID}/view`);

        expect(response.status).toBe(200);
        expect(response.body.data.next_action).toEqual({
            key: 'report_delivered',
            label: mapReadableMessage(messageKeys.shipmentAction.reportDelivered),
            endpoint: `/shipments/${SHIPMENT_ID}/actions/report-delivered`,
            method: 'POST',
            requires: [],
            enabled: true,
            disabled_reason: null,
        });
    });

    it('B driver (received_at set) sees Pick Up For Delivery for the to_address final-mile shape', async () => {
        // Slice 1 corrected: the driver branch of dispatch_to_driver
        // returns a pickup-for-route descriptor whose label is derived
        // from shipment plan fields. For `delivery_type: 'to_address'`
        // with no `collection_location_id`, the label is
        // `Pick Up For Delivery`.
        setBDriverContext();
        shipmentsRepository.findById.mockResolvedValue(buildBReadyForDispatchShipment());

        const response = await request(app).get(`/shipments/${SHIPMENT_ID}/view`);

        expect(response.status).toBe(200);
        expect(response.body.data.next_action).toEqual({
            key: 'dispatch_to_driver',
            label: 'Pick Up For Delivery',
            endpoint: `/shipments/${SHIPMENT_ID}/actions/dispatch-to-driver`,
            method: 'POST',
            requires: [],
            enabled: true,
            disabled_reason: null,
        });
    });

    it('B driver sees Pick Up For Dropoff when shipment has a collection_location_id', async () => {
        // Driver's cascade does NOT shadow dispatch with
        // transfer_to_location (which requires the driver to already
        // be the current_holder), so the dropoff label is reachable.
        const PICKUP_LOCATION_ID = '507f1f77bcf86cd799439901';
        setBDriverContext();
        shipmentsRepository.findById.mockResolvedValue(buildBReadyForDispatchShipment({
            collection_location_id: PICKUP_LOCATION_ID,
        }));

        const response = await request(app).get(`/shipments/${SHIPMENT_ID}/view`);

        expect(response.status).toBe(200);
        expect(response.body.data.next_action).toEqual({
            key: 'dispatch_to_driver',
            label: 'Pick Up For Dropoff',
            endpoint: `/shipments/${SHIPMENT_ID}/actions/dispatch-to-driver`,
            method: 'POST',
            requires: [],
            enabled: true,
            disabled_reason: null,
        });
    });

    it('B driver sees Pick Up For Dropoff when a pending typed `location` route hop is the next route step (detail-view parity)', async () => {
        // Same rule the scanner / dispatch unit tests pin: the next
        // pending non-cancelled hop is a typed `location`, so the route
        // is not exhausted and the driver pickup descriptor renders as
        // `Pick Up For Dropoff`. The detail view must match the
        // scanner label exactly.
        const NEXT_LOCATION = '507f1f77bcf86cd799439abc';
        setBDriverContext();
        shipmentsRepository.findById.mockResolvedValue(buildBReadyForDispatchShipment({
            route_chain: {
                hops: [
                    { index: 0, type: 'location', account_id: ACCOUNT_B, location_id: NEXT_LOCATION, status: 'pending' },
                ],
            },
        }));

        const response = await request(app).get(`/shipments/${SHIPMENT_ID}/view`);

        expect(response.status).toBe(200);
        expect(response.body.data.next_action).toEqual({
            key: 'dispatch_to_driver',
            label: 'Pick Up For Dropoff',
            endpoint: `/shipments/${SHIPMENT_ID}/actions/dispatch-to-driver`,
            method: 'POST',
            requires: [],
            enabled: true,
            disabled_reason: null,
        });
    });

    it('B admin with active hop received_at=null sees receive_from_account, NOT dispatch', async () => {
        setBAdminContext();
        shipmentsRepository.findById.mockResolvedValue(buildBReadyForDispatchShipment({
            route_chain: {
                hops: [{ index: 0, type: 'account', account_id: ACCOUNT_B, status: 'active', received_at: null }],
            },
        }));

        const response = await request(app).get(`/shipments/${SHIPMENT_ID}/view`);

        expect(response.status).toBe(200);
        expect(response.body.data.next_action?.key).toBe('receive_from_account');
    });

    it('B driver pickup label resolves through the shared message-key dictionary for non-English locales (Translation Ownership Law 2)', async () => {
        setBDriverContext();
        shipmentsRepository.findById.mockResolvedValue(buildBReadyForDispatchShipment());

        const response = await request(app)
            .get(`/shipments/${SHIPMENT_ID}/view`)
            .set('Accept-Language', 'ar');

        expect(response.status).toBe(200);
        expect(response.body.data.next_action?.key).toBe('dispatch_to_driver');
        // Arabic label resolved by `mapReadableMessage` for the
        // backend-owned `shipment.action.driver_pickup_for_delivery`
        // key. Mobile renders verbatim.
        expect(response.body.data.next_action?.label).toBe('استلام للتوصيل');
    });

    it('B driver with active hop received_at=null and no downstream hop sees Pick Up For Delivery (no-reliance + final-mile rule)', async () => {
        // Detail-view parity for the canonical final-mile rule. With
        // no downstream pending hop and `delivery_type: to_address`,
        // driver pickup IS the recipient delivery step — admin
        // receipt pending on the current active hop is an audit-only
        // concern and does NOT downgrade the label to dropoff.
        setBDriverContext();
        shipmentsRepository.findById.mockResolvedValue(buildBReadyForDispatchShipment({
            route_chain: {
                hops: [{ index: 0, type: 'account', account_id: ACCOUNT_B, status: 'active', received_at: null }],
            },
        }));

        const response = await request(app).get(`/shipments/${SHIPMENT_ID}/view`);

        expect(response.status).toBe(200);
        expect(response.body.data.next_action).toEqual({
            key: 'dispatch_to_driver',
            label: mapReadableMessage(messageKeys.shipmentAction.driverPickupForDelivery),
            endpoint: `/shipments/${SHIPMENT_ID}/actions/dispatch-to-driver`,
            method: 'POST',
            requires: [],
            enabled: true,
            disabled_reason: null,
        });
    });

    it('post-pickup driver-held in_transit shape: the picking-up driver receives a disabled confirm_delivery descriptor (Start Run is the only blocker)', async () => {
        // Once the driver has picked up custody, the re-dispatch block
        // in `isDispatchToDriverEligibleCommon` returns false for the
        // `current_holder.holder_type === 'driver'` shape. Without a
        // live delivery run the shipment sits in `in_transit` waiting
        // for Start Run's fanout, so the detail view emits a disabled
        // `confirm_delivery` descriptor pointing the driver at the
        // start-delivery-run action. Submit eligibility on
        // `performConfirmDeliveryAction` is unchanged.
        const AUTH_DRIVER_USER_ID = '507f1f77bcf86cd799439011';
        setBDriverContext();
        shipmentsRepository.findById.mockResolvedValue(buildBReadyForDispatchShipment({
            current_holder: { holder_type: 'driver', user_id: AUTH_DRIVER_USER_ID },
        }));
        deliveryRunsRepository.findCurrentRunByDriverAccount.mockResolvedValue(null);

        const response = await request(app).get(`/shipments/${SHIPMENT_ID}/view`);

        expect(response.status).toBe(200);
        expect(response.body.data.next_action).toEqual({
            key: 'confirm_delivery',
            label: 'Confirm Delivery',
            endpoint: `/shipments/${SHIPMENT_ID}/actions/confirm-delivery`,
            method: 'POST',
            requires: [],
            enabled: false,
            disabled_reason: RUN_REQUIRED_REASON_EN,
        });
    });

    it('post-dispatch admin/ops on a driver-held in_transit own-network to_address shipment now sees Report Delivered (Slice 3 closes the Slice 1 functional gap)', async () => {
        // Slice 1 left a deliberate functional gap: after admin
        // dispatched a driver, the cascade fell through to `null` for
        // admin (`dispatch_to_driver` predicate's re-dispatch block
        // returned null; `confirm_delivery` was status-disjoint).
        // Slice 3 closes the gap with the current-controller
        // `report_delivered` path — admin/ops can record delivery
        // truth from the driver-held in_transit shape directly.
        // The dispatch re-dispatch block stays in place; it just
        // doesn't shadow `report_delivered` (which ranks 4, above
        // dispatch's 8).
        setBAdminContext();
        shipmentsRepository.findById.mockResolvedValue(buildBReadyForDispatchShipment({
            current_holder: { holder_type: 'driver', user_id: '507f1f77bcf86cd799439055' },
        }));

        const response = await request(app).get(`/shipments/${SHIPMENT_ID}/view`);

        expect(response.status).toBe(200);
        expect(response.body.data.next_action).toEqual({
            key: 'report_delivered',
            label: mapReadableMessage(messageKeys.shipmentAction.reportDelivered),
            endpoint: `/shipments/${SHIPMENT_ID}/actions/report-delivered`,
            method: 'POST',
            requires: [],
            enabled: true,
            disabled_reason: null,
        });
    });

    it('A admin with B pending downstream still sees transfer_to_account (cascade precedence)', async () => {
        // Account A is the current controller; B is a pending downstream
        // hop. Account-handoff must own the next step.
        mockAccountContext = {
            account: { _id: ACCOUNT_A, account_type: 'logistics', is_active: true },
            activeMembership: { _id: '507f1f77bcf86cd799439501', role: 'admin' },
            userRoles: [],
        };
        shipmentsRepository.findById.mockResolvedValue({
            ...buildBReadyForDispatchShipment(),
            current_account_id: ACCOUNT_A,
            current_holder: { holder_type: 'driver', user_id: DRIVER_USER_ID },
            route_chain: {
                hops: [{ index: 0, type: 'account', account_id: ACCOUNT_B, status: 'pending', received_at: null }],
            },
        });

        const response = await request(app).get(`/shipments/${SHIPMENT_ID}/view`);

        expect(response.status).toBe(200);
        expect(response.body.data.next_action?.key).toBe('transfer_to_account');
    });

    it('B driver with B account-held + downstream pending account hop sees Pick Up For Dropoff (route position is dropoff; dispatch eligibility unblocked)', async () => {
        // Route position is owned by the route-plan rule layer
        // (`hasDownstreamPendingHop`); dispatch eligibility is owned
        // by the service-layer holder-state predicate
        // (`isDispatchPickupHolderState`). A pending downstream
        // account hop does not block dispatch — B driver picks up
        // the parcel for the dropoff leg, then a subsequent
        // driver-held `transfer_to_account` completes the handoff.
        const NEXT_ACCOUNT = '507f1f77bcf86cd799439aaa';
        setBDriverContext();
        shipmentsRepository.findById.mockResolvedValue(buildBReadyForDispatchShipment({
            current_holder: { holder_type: 'account', account_id: ACCOUNT_B },
            route_chain: {
                hops: [
                    { index: 0, type: 'account', account_id: ACCOUNT_B, status: 'active', received_at: new Date('2026-05-04T01:00:00Z') },
                    { index: 1, type: 'account', account_id: NEXT_ACCOUNT, status: 'pending' },
                ],
            },
        }));

        const response = await request(app).get(`/shipments/${SHIPMENT_ID}/view`);

        expect(response.status).toBe(200);
        expect(response.body.data.next_action?.key).toBe('dispatch_to_driver');
        expect(response.body.data.next_action?.label).toBe(
            mapReadableMessage(messageKeys.shipmentAction.driverPickupForDropoff),
        );
    });
});

// V1 collection_location auto-collection — final-hop received state surfaces
// status `ready_for_collection` with the user-facing label "Ready for
// Collection" and no next_action (recipient collection is deferred).
describe('GET /shipments/:id/view — collection_location ready_for_collection (Ready for Collection)', () => {
    const app = buildApp();

    function setBAdminContext() {
        mockAccountContext = {
            account: { _id: ACCOUNT_B, account_type: 'logistics', is_active: true },
            activeMembership: { _id: '507f1f77bcf86cd799439501', role: 'admin' },
            userRoles: [],
        };
    }

    function buildPickupLocationReadyShipment() {
        return {
            _id: SHIPMENT_ID,
            tracking_id: '123456789017',
            package_count: 1,
            sender: { name: 'Sender', phone: '+963900111222' },
            recipient: { name: 'Recipient', phone: '+963900333444' },
            from_city_id: '507f1f77bcf86cd799439020',
            to_city_id: '507f1f77bcf86cd799439021',
            delivery_type: 'collection_location',
            handover_method: null,
            is_cod: false,
            cod_amount: 0,
            fulfillment_type: 'network',
            current_status: 'ready_for_collection',
            origin_account_id: ACCOUNT_A,
            current_account_id: ACCOUNT_B,
            current_holder: { holder_type: 'account', account_id: ACCOUNT_B, acquired_at: new Date('2026-05-04T01:00:00Z') },
            route_chain: {
                hops: [
                    { index: 0, type: 'account', account_id: ACCOUNT_B, status: 'active', received_at: new Date('2026-05-04T01:00:00Z') },
                ],
            },
            partner_id: null,
            collection_location_id: '507f1f77bcf86cd799439040',
            last_event_at: new Date('2026-05-04T01:00:00Z'),
            created_at: new Date('2026-05-04T00:00:00Z'),
            updated_at: new Date('2026-05-04T01:00:00Z'),
        };
    }

    beforeEach(() => {
        jest.clearAllMocks();
        setBAdminContext();
        shipmentsRepository.findById.mockResolvedValue(buildPickupLocationReadyShipment());
        shipmentPackagesRepository.findByShipmentId.mockResolvedValue([]);
        destinationsRepository.findById.mockResolvedValue({ name: 'City', name_ar: 'City AR' });
        accountsRepository.findById.mockImplementation(async (id) => ({
            _id: id,
            name: `Account ${String(id).slice(-3)}`,
        }));
    });

    it('returns current_status with key shipment.status.ready_for_collection and label "Ready for Collection"', async () => {
        const response = await request(app).get(`/shipments/${SHIPMENT_ID}/view`);

        expect(response.status).toBe(200);
        expect(response.body.data.current_status).toEqual({
            key: 'shipment.status.ready_for_collection',
            label: 'Ready for Collection',
        });
    });

    it('B admin now sees confirm_collection (Slice 2 — recipient collection by admin/ops is supported)', async () => {
        const response = await request(app).get(`/shipments/${SHIPMENT_ID}/view`);

        expect(response.status).toBe(200);
        expect(response.body.data.next_action).toEqual({
            key: 'confirm_collection',
            label: mapReadableMessage(messageKeys.shipmentAction.confirmCollection),
            endpoint: `/shipments/${SHIPMENT_ID}/actions/confirm-collection`,
            method: 'POST',
            requires: [],
            enabled: true,
            disabled_reason: null,
        });
    });
});

// V1 corrected collection_location final-handover cascade. After A reports a
// transfer to the final collection-location account, projection moves status
// to ready_for_collection and B (the final account) still sees Confirm
// Receipt. Pins the end-to-end shape that the original review-correction
// flagged: status MUST NOT remain in_transit after A's reported handover.
describe('GET /shipments/:id/view — collection_location B sees Confirm Receipt while status = ready_for_collection', () => {
    const app = buildApp();

    function setBAdminContext() {
        mockAccountContext = {
            account: { _id: ACCOUNT_B, account_type: 'logistics', is_active: true },
            activeMembership: { _id: '507f1f77bcf86cd799439501', role: 'admin' },
            userRoles: [],
        };
    }

    function buildPickupLocationPostReportedHandoverShipment() {
        // Post-A-reported-handover state for a collection_location shipment:
        //   - delivery_type: collection_location
        //   - current_status: ready_for_collection (set by projection on A's
        //     reported transfer to final B)
        //   - current_account_id: B (projection moved it)
        //   - route_chain has B active+null (B has not yet confirmed
        //     receipt)
        return {
            _id: SHIPMENT_ID,
            tracking_id: '123456789018',
            package_count: 1,
            sender: { name: 'Sender', phone: '+963900111222' },
            recipient: { name: 'Recipient', phone: '+963900333444' },
            from_city_id: '507f1f77bcf86cd799439020',
            to_city_id: '507f1f77bcf86cd799439021',
            delivery_type: 'collection_location',
            handover_method: null,
            is_cod: false,
            cod_amount: 0,
            fulfillment_type: 'network',
            current_status: 'ready_for_collection',
            origin_account_id: ACCOUNT_A,
            current_account_id: ACCOUNT_B,
            current_holder: { holder_type: 'account', account_id: ACCOUNT_B, acquired_at: new Date('2026-05-04T01:00:00Z') },
            route_chain: {
                hops: [
                    { index: 0, type: 'account', account_id: ACCOUNT_B, status: 'active', received_at: null },
                ],
            },
            partner_id: null,
            collection_location_id: '507f1f77bcf86cd799439040',
            last_event_at: new Date('2026-05-04T01:00:00Z'),
            created_at: new Date('2026-05-04T00:00:00Z'),
            updated_at: new Date('2026-05-04T01:00:00Z'),
        };
    }

    beforeEach(() => {
        jest.clearAllMocks();
        setBAdminContext();
        shipmentsRepository.findById.mockResolvedValue(buildPickupLocationPostReportedHandoverShipment());
        shipmentPackagesRepository.findByShipmentId.mockResolvedValue([]);
        destinationsRepository.findById.mockResolvedValue({ name: 'City', name_ar: 'City AR' });
        accountsRepository.findById.mockImplementation(async (id) => ({
            _id: id,
            name: `Account ${String(id).slice(-3)}`,
        }));
    });

    it('current_status is "Ready for Collection" (status was already advanced by A’s reported handover)', async () => {
        const response = await request(app).get(`/shipments/${SHIPMENT_ID}/view`);

        expect(response.status).toBe(200);
        expect(response.body.data.current_status).toEqual({
            key: 'shipment.status.ready_for_collection',
            label: 'Ready for Collection',
        });
    });

    it('B admin still sees receive_from_account (Confirm Receipt) — receipt confirmation is still required for custody', async () => {
        const response = await request(app).get(`/shipments/${SHIPMENT_ID}/view`);

        expect(response.status).toBe(200);
        expect(response.body.data.next_action).toEqual(expect.objectContaining({
            key: 'receive_from_account',
            label: mapReadableMessage(messageKeys.shipmentAction.confirmReceipt),
            endpoint: `/shipments/${SHIPMENT_ID}/actions/receive-from-account`,
            method: 'POST',
            requires: [],
        }));
    });
});

// V1 recipient holder display_name — after report_delivered, projection
// moves current_holder to `{ holder_type: 'recipient' }`. The detail
// response's current_holder.type already maps to "Recipient", but the
// service-level holder display resolver did not have a recipient branch
// — display_name was missing/unknown. The fix reads the recipient
// snapshot from the shipment (company_name || name).
describe('GET /shipments/:id/view — recipient/sender holder display_name resolution', () => {
    const app = buildApp();

    function buildPostReportDeliveredShipment(overrides = {}) {
        return {
            _id: SHIPMENT_ID,
            tracking_id: '123456789019',
            package_count: 1,
            sender: { name: 'Origin Sender', phone: '+963900111222' },
            recipient: { name: 'Final Recipient', phone: '+963900333444' },
            from_city_id: '507f1f77bcf86cd799439020',
            to_city_id: '507f1f77bcf86cd799439021',
            delivery_type: 'to_address',
            handover_method: null,
            is_cod: false,
            cod_amount: 0,
            fulfillment_type: 'network',
            // After report_delivered: projection sets status delivered
            // and current_holder to { holder_type: 'recipient', acquired_at }.
            current_status: 'delivered',
            origin_account_id: ACCOUNT_A,
            current_account_id: ACCOUNT_A,
            current_holder: { holder_type: 'recipient', acquired_at: new Date('2026-05-04T02:00:00Z') },
            route_chain: {
                hops: [
                    { index: 0, type: 'account', account_id: ACCOUNT_A, status: 'completed', received_at: new Date('2026-05-04T01:00:00Z') },
                ],
            },
            partner_id: null,
            collection_location_id: null,
            last_event_at: new Date('2026-05-04T02:00:00Z'),
            created_at: new Date('2026-05-04T00:00:00Z'),
            updated_at: new Date('2026-05-04T02:00:00Z'),
            ...overrides,
        };
    }

    function setAccountAAdminContext() {
        mockAccountContext = {
            account: { _id: ACCOUNT_A, account_type: 'logistics', is_active: true },
            activeMembership: { _id: '507f1f77bcf86cd799439501', role: 'admin' },
            userRoles: [],
        };
    }

    beforeEach(() => {
        jest.clearAllMocks();
        setAccountAAdminContext();
        shipmentPackagesRepository.findByShipmentId.mockResolvedValue([]);
        destinationsRepository.findById.mockResolvedValue({ name: 'City', name_ar: 'City AR' });
        accountsRepository.findById.mockImplementation(async (id) => ({
            _id: id,
            name: `Account ${String(id).slice(-3)}`,
        }));
    });

    it('returns recipient holder type AND display_name from shipment.recipient.name', async () => {
        shipmentsRepository.findById.mockResolvedValue(buildPostReportDeliveredShipment());

        const response = await request(app).get(`/shipments/${SHIPMENT_ID}/view`);

        expect(response.status).toBe(200);
        expect(response.body.data.context?.current_holder).toEqual(expect.objectContaining({
            type: { key: 'holder.recipient', label: 'Recipient' },
            display_name: 'Final Recipient',
        }));
    });

    it('recipient.company_name wins over recipient.name when both are present (mirrors list-builder precedence)', async () => {
        shipmentsRepository.findById.mockResolvedValue(buildPostReportDeliveredShipment({
            recipient: { name: 'Final Recipient', company_name: 'Acme Holdings', phone: '+963900333444' },
        }));

        const response = await request(app).get(`/shipments/${SHIPMENT_ID}/view`);

        expect(response.status).toBe(200);
        expect(response.body.data.context?.current_holder?.display_name).toBe('Acme Holdings');
    });

    it('omits display_name when recipient snapshot has neither company_name nor name', async () => {
        shipmentsRepository.findById.mockResolvedValue(buildPostReportDeliveredShipment({
            recipient: { name: '', phone: '+963900333444' },
        }));

        const response = await request(app).get(`/shipments/${SHIPMENT_ID}/view`);

        expect(response.status).toBe(200);
        expect(response.body.data.context?.current_holder?.type).toEqual({
            key: 'holder.recipient',
            label: 'Recipient',
        });
        expect(response.body.data.context?.current_holder?.display_name).toBeUndefined();
    });

    it('sender holder resolves display_name from shipment.sender (company_name || name)', async () => {
        // No V1 action moves current_holder to sender, but the resolver
        // covers the type symmetrically. Construct the shape directly to
        // pin behavior.
        shipmentsRepository.findById.mockResolvedValue(buildPostReportDeliveredShipment({
            current_holder: { holder_type: 'sender', acquired_at: new Date() },
            sender: { name: 'Anwar Logistics', company_name: 'Anwar LLC', phone: '+963900111222' },
        }));

        const response = await request(app).get(`/shipments/${SHIPMENT_ID}/view`);

        expect(response.status).toBe(200);
        expect(response.body.data.context?.current_holder).toEqual(expect.objectContaining({
            type: { key: 'holder.sender', label: 'Sender' },
            display_name: 'Anwar LLC',
        }));
    });
});

// Slice 1 own-network terminal action — confirm_delivery surfaces in the
// detail view for the to_address own-network out_for_delivery shape. The
// resolver gates: admin/ops always; current driver when
// current_holder.user_id === auth user; same-account non-holder driver
// returns null; unrelated account returns null. Collection_location must NOT
// surface confirm_delivery.
describe('GET /shipments/:id/view — confirm_delivery (own-network to_address)', () => {
    const app = buildApp();
    const DRIVER_USER_ID = '507f1f77bcf86cd799439011'; // matches auth middleware mock
    const OTHER_DRIVER_USER_ID = '507f1f77bcf86cd799439055';

    function setAccountAAdminContext() {
        mockAccountContext = {
            account: { _id: ACCOUNT_A, account_type: 'logistics', is_active: true },
            activeMembership: { _id: '507f1f77bcf86cd799439501', role: 'admin' },
            userRoles: [],
        };
    }

    function setAccountAOperationsContext() {
        mockAccountContext = {
            account: { _id: ACCOUNT_A, account_type: 'logistics', is_active: true },
            activeMembership: { _id: '507f1f77bcf86cd799439503', role: 'operations' },
            userRoles: [],
        };
    }

    function setAccountADriverContext({ controllingAccountId = ACCOUNT_A } = {}) {
        mockAccountContext = {
            account: { _id: ACCOUNT_A, account_type: 'logistics', is_active: true },
            activeMembership: { _id: '507f1f77bcf86cd799439502', role: 'driver' },
            userRoles: [
                {
                    user_id: DRIVER_USER_ID,
                    account_id: controllingAccountId,
                    role: 'driver',
                    is_active: true,
                    is_deleted: false,
                },
            ],
        };
    }

    function buildOwnNetworkOutForDeliveryShipment(overrides = {}) {
        return {
            _id: SHIPMENT_ID,
            tracking_id: '123456789020',
            package_count: 1,
            sender: { name: 'Sender', phone: '+963900111222' },
            recipient: { name: 'Recipient', phone: '+963900333444' },
            from_city_id: '507f1f77bcf86cd799439020',
            to_city_id: '507f1f77bcf86cd799439021',
            delivery_type: 'to_address',
            handover_method: null,
            is_cod: false,
            cod_amount: 0,
            fulfillment_type: 'network',
            current_status: 'out_for_delivery',
            origin_account_id: ACCOUNT_A,
            current_account_id: ACCOUNT_A,
            current_holder: { holder_type: 'driver', user_id: DRIVER_USER_ID, acquired_at: new Date('2026-05-04T01:00:00Z') },
            route_chain: { hops: [] },
            partner_id: null,
            collection_location_id: null,
            last_event_at: new Date('2026-05-04T01:00:00Z'),
            created_at: new Date('2026-05-04T00:00:00Z'),
            updated_at: new Date('2026-05-04T01:00:00Z'),
            ...overrides,
        };
    }

    beforeEach(() => {
        jest.clearAllMocks();
        shipmentPackagesRepository.findByShipmentId.mockResolvedValue([]);
        destinationsRepository.findById.mockResolvedValue({ name: 'City', name_ar: 'City AR' });
        accountsRepository.findById.mockImplementation(async (id) => ({
            _id: id,
            name: `Account ${String(id).slice(-3)}`,
        }));
    });

    it('A admin sees Report Delivered (Slice 3 admin/ops vocabulary, no requires)', async () => {
        // Slice 3 of the Delivery Run lifecycle correction adds a
        // current-controller `report_delivered` path covering the
        // out_for_delivery to_address own-network shape. Cascade ranks
        // `report_delivered` (4) above `confirm_delivery` (9) — the
        // plan §3.3 explicitly assigns `Confirm Delivery` to drivers
        // and `Report Delivered` to admin/ops.
        setAccountAAdminContext();
        shipmentsRepository.findById.mockResolvedValue(buildOwnNetworkOutForDeliveryShipment());

        const response = await request(app).get(`/shipments/${SHIPMENT_ID}/view`);

        expect(response.status).toBe(200);
        expect(response.body.data.next_action).toEqual({
            key: 'report_delivered',
            label: mapReadableMessage(messageKeys.shipmentAction.reportDelivered),
            endpoint: `/shipments/${SHIPMENT_ID}/actions/report-delivered`,
            method: 'POST',
            requires: [],
            enabled: true,
            disabled_reason: null,
        });
        expect(response.body.data.available_actions).toBeUndefined();
    });

    it('A operations sees Report Delivered (Slice 3)', async () => {
        setAccountAOperationsContext();
        shipmentsRepository.findById.mockResolvedValue(buildOwnNetworkOutForDeliveryShipment());

        const response = await request(app).get(`/shipments/${SHIPMENT_ID}/view`);

        expect(response.status).toBe(200);
        expect(response.body.data.next_action?.key).toBe('report_delivered');
        expect(response.body.data.next_action?.label).toBe(mapReadableMessage(messageKeys.shipmentAction.reportDelivered));
    });

    it('current driver (current_holder.user_id === auth user) sees Confirm Delivery', async () => {
        setAccountADriverContext();
        shipmentsRepository.findById.mockResolvedValue(buildOwnNetworkOutForDeliveryShipment());

        const response = await request(app).get(`/shipments/${SHIPMENT_ID}/view`);

        expect(response.status).toBe(200);
        expect(response.body.data.next_action).toEqual({
            key: 'confirm_delivery',
            label: 'Confirm Delivery',
            endpoint: `/shipments/${SHIPMENT_ID}/actions/confirm-delivery`,
            method: 'POST',
            requires: [],
            enabled: true,
            disabled_reason: null,
        });
    });

    it('same-account non-holder driver sees null next_action', async () => {
        setAccountADriverContext();
        shipmentsRepository.findById.mockResolvedValue(buildOwnNetworkOutForDeliveryShipment({
            current_holder: { holder_type: 'driver', user_id: OTHER_DRIVER_USER_ID, acquired_at: new Date() },
        }));

        const response = await request(app).get(`/shipments/${SHIPMENT_ID}/view`);

        expect(response.status).toBe(200);
        expect(response.body.data.next_action).toBeNull();
    });

    it('unrelated account receives 404 (no standing — strict-standing gate fires)', async () => {
        // ACCOUNT_C is not origin, not current, and not in route_chain.
        // The detail view's standing gate returns 404 with no payload.
        mockAccountContext = {
            account: { _id: ACCOUNT_C, account_type: 'logistics', is_active: true },
            activeMembership: { _id: '507f1f77bcf86cd799439501', role: 'admin' },
            userRoles: [],
        };
        shipmentsRepository.findById.mockResolvedValue(buildOwnNetworkOutForDeliveryShipment());

        const response = await request(app).get(`/shipments/${SHIPMENT_ID}/view`);

        expect(response.status).toBe(404);
    });

    it('collection_location out_for_delivery does NOT surface confirm_delivery', async () => {
        setAccountAAdminContext();
        shipmentsRepository.findById.mockResolvedValue(buildOwnNetworkOutForDeliveryShipment({
            delivery_type: 'collection_location',
        }));

        const response = await request(app).get(`/shipments/${SHIPMENT_ID}/view`);

        expect(response.status).toBe(200);
        expect(response.body.data.next_action?.key).not.toBe('confirm_delivery');
    });

    // Scan / Track Action Parity Slice 2 (corrected) — driver
    // confirm-delivery visibility is run-aware, but the descriptor is
    // still emitted with `enabled: false` and a backend-supplied
    // `disabled_reason` when the only blocker is a missing or expired
    // delivery run. Admin/operations visibility is unchanged.
    describe('Slice 2 — driver run visibility', () => {
        it('current driver with NO active run sees a disabled confirm_delivery descriptor (key-backed reason)', async () => {
            setAccountADriverContext();
            shipmentsRepository.findById.mockResolvedValue(buildOwnNetworkOutForDeliveryShipment());
            deliveryRunsRepository.findCurrentRunByDriverAccount.mockResolvedValue(null);

            const response = await request(app).get(`/shipments/${SHIPMENT_ID}/view`);

            expect(response.status).toBe(200);
            expect(response.body.data.next_action).toEqual({
                key: 'confirm_delivery',
                label: 'Confirm Delivery',
                endpoint: `/shipments/${SHIPMENT_ID}/actions/confirm-delivery`,
                method: 'POST',
                requires: [],
                enabled: false,
                disabled_reason: RUN_REQUIRED_REASON_EN,
            });
        });

        it('current driver with NO active run + Accept-Language: ar emits the Arabic disabled reason (not English fallback)', async () => {
            // Translation Ownership Law 2: the disabled reason is
            // routed through `mapReadableMessage` and the Arabic
            // dictionary carries an entry for the missing-run key,
            // so `ar` requests must receive the actual Arabic copy —
            // not the English fallback. The not-equal-to-English
            // check guards against a regression that drops the AR
            // entry or breaks locale threading.
            setAccountADriverContext();
            shipmentsRepository.findById.mockResolvedValue(buildOwnNetworkOutForDeliveryShipment());
            deliveryRunsRepository.findCurrentRunByDriverAccount.mockResolvedValue(null);

            const response = await request(app)
                .get(`/shipments/${SHIPMENT_ID}/view`)
                .set('Accept-Language', 'ar');

            const arRequiredReason = mapReadableMessage(
                messageKeys.validation.shipmentConfirmDeliveryRunRequired,
                'ar',
            );

            expect(response.status).toBe(200);
            expect(response.body.data.next_action.enabled).toBe(false);
            expect(response.body.data.next_action.disabled_reason).toBe(arRequiredReason);
            expect(arRequiredReason).not.toBe(RUN_REQUIRED_REASON_EN);
            expect(response.body.data.next_action.disabled_reason).not.toBe(RUN_REQUIRED_REASON_EN);
        });

        it('current driver with EXPIRED active run + Accept-Language: ar emits the Arabic expired-run reason (not English fallback)', async () => {
            setAccountADriverContext();
            shipmentsRepository.findById.mockResolvedValue(buildOwnNetworkOutForDeliveryShipment());
            deliveryRunsRepository.findCurrentRunByDriverAccount.mockResolvedValue(buildExpiredDeliveryRun());

            const response = await request(app)
                .get(`/shipments/${SHIPMENT_ID}/view`)
                .set('Accept-Language', 'ar');

            const arExpiredReason = mapReadableMessage(
                messageKeys.validation.shipmentConfirmDeliveryRunExpired,
                'ar',
            );

            expect(response.status).toBe(200);
            expect(response.body.data.next_action.enabled).toBe(false);
            expect(response.body.data.next_action.disabled_reason).toBe(arExpiredReason);
            expect(arExpiredReason).not.toBe(RUN_EXPIRED_REASON_EN);
            expect(response.body.data.next_action.disabled_reason).not.toBe(RUN_EXPIRED_REASON_EN);
        });

        it('current driver with EXPIRED active run sees a disabled confirm_delivery descriptor with the expired-run reason (key-backed)', async () => {
            setAccountADriverContext();
            shipmentsRepository.findById.mockResolvedValue(buildOwnNetworkOutForDeliveryShipment());
            deliveryRunsRepository.findCurrentRunByDriverAccount.mockResolvedValue(buildExpiredDeliveryRun());

            const response = await request(app).get(`/shipments/${SHIPMENT_ID}/view`);

            expect(response.status).toBe(200);
            expect(response.body.data.next_action).toEqual({
                key: 'confirm_delivery',
                label: 'Confirm Delivery',
                endpoint: `/shipments/${SHIPMENT_ID}/actions/confirm-delivery`,
                method: 'POST',
                requires: [],
                enabled: false,
                disabled_reason: RUN_EXPIRED_REASON_EN,
            });
        });

        it('expired-run resolver path is read-only and does NOT lazy-end the delivery_runs row', async () => {
            // Visibility is read-only; `endRunIfNotEnded` is owned by
            // `ensureActiveDeliveryRun` (Start Delivery Run). The
            // visibility helper must never mutate the row.
            setAccountADriverContext();
            shipmentsRepository.findById.mockResolvedValue(buildOwnNetworkOutForDeliveryShipment());
            deliveryRunsRepository.findCurrentRunByDriverAccount.mockResolvedValue(buildExpiredDeliveryRun());

            await request(app).get(`/shipments/${SHIPMENT_ID}/view`);

            expect(deliveryRunsRepository.endRunIfNotEnded).not.toHaveBeenCalled();
        });

        it('admin/operations visibility is unchanged when the driver-branch run gate is null/expired', async () => {
            // The run gate helper only returns a non-null value for
            // driver actors. Admin/ops should still surface
            // Report Delivered (cascade rank 4) regardless of the run
            // repo state.
            setAccountAAdminContext();
            shipmentsRepository.findById.mockResolvedValue(buildOwnNetworkOutForDeliveryShipment());
            deliveryRunsRepository.findCurrentRunByDriverAccount.mockResolvedValue(buildExpiredDeliveryRun());

            const response = await request(app).get(`/shipments/${SHIPMENT_ID}/view`);

            expect(response.status).toBe(200);
            expect(response.body.data.next_action?.key).toBe('report_delivered');
        });

        it('admin/operations request never queries the delivery-run repo (gate skipped for non-driver)', async () => {
            setAccountAAdminContext();
            shipmentsRepository.findById.mockResolvedValue(buildOwnNetworkOutForDeliveryShipment());

            await request(app).get(`/shipments/${SHIPMENT_ID}/view`);

            expect(deliveryRunsRepository.findCurrentRunByDriverAccount).not.toHaveBeenCalled();
        });
    });
});

// Slice 2 own-network terminal action — confirm_collection surfaces in
// the detail view for the collection_location own-network ready_for_collection
// shape. Admin/ops only; drivers receive null in this slice.
// Confirm_delivery never surfaces for this branch.
describe('GET /shipments/:id/view — confirm_collection (own-network collection_location)', () => {
    const app = buildApp();
    const PICKUP_LOCATION_ID = '507f1f77bcf86cd799439040';

    function setAccountAAdminContext() {
        mockAccountContext = {
            account: { _id: ACCOUNT_A, account_type: 'logistics', is_active: true },
            activeMembership: { _id: '507f1f77bcf86cd799439501', role: 'admin' },
            userRoles: [],
        };
    }

    function setAccountAOperationsContext() {
        mockAccountContext = {
            account: { _id: ACCOUNT_A, account_type: 'logistics', is_active: true },
            activeMembership: { _id: '507f1f77bcf86cd799439503', role: 'operations' },
            userRoles: [],
        };
    }

    function setAccountADriverContext() {
        mockAccountContext = {
            account: { _id: ACCOUNT_A, account_type: 'logistics', is_active: true },
            activeMembership: { _id: '507f1f77bcf86cd799439502', role: 'driver' },
            userRoles: [
                {
                    user_id: '507f1f77bcf86cd799439011',
                    account_id: ACCOUNT_A,
                    role: 'driver',
                    is_active: true,
                    is_deleted: false,
                },
            ],
        };
    }

    function buildOwnNetworkReadyForPickupShipment(overrides = {}) {
        return {
            _id: SHIPMENT_ID,
            tracking_id: '123456789021',
            package_count: 1,
            sender: { name: 'Sender', phone: '+963900111222' },
            recipient: { name: 'Recipient', phone: '+963900333444' },
            from_city_id: '507f1f77bcf86cd799439020',
            to_city_id: '507f1f77bcf86cd799439021',
            delivery_type: 'collection_location',
            handover_method: null,
            is_cod: false,
            cod_amount: 0,
            fulfillment_type: 'network',
            current_status: 'ready_for_collection',
            origin_account_id: ACCOUNT_A,
            current_account_id: ACCOUNT_A,
            current_holder: { holder_type: 'account', account_id: ACCOUNT_A, acquired_at: new Date('2026-05-05T01:00:00Z') },
            route_chain: {
                hops: [
                    { index: 0, type: 'account', account_id: ACCOUNT_A, status: 'active', received_at: new Date('2026-05-05T01:00:00Z') },
                ],
            },
            partner_id: null,
            collection_location_id: PICKUP_LOCATION_ID,
            last_event_at: new Date('2026-05-05T01:00:00Z'),
            created_at: new Date('2026-05-05T00:00:00Z'),
            updated_at: new Date('2026-05-05T01:00:00Z'),
            ...overrides,
        };
    }

    beforeEach(() => {
        jest.clearAllMocks();
        shipmentPackagesRepository.findByShipmentId.mockResolvedValue([]);
        destinationsRepository.findById.mockResolvedValue({ name: 'City', name_ar: 'City AR' });
        accountsRepository.findById.mockImplementation(async (id) => ({
            _id: id,
            name: `Account ${String(id).slice(-3)}`,
        }));
    });

    it('A admin sees Confirm Collection (no requires)', async () => {
        setAccountAAdminContext();
        shipmentsRepository.findById.mockResolvedValue(buildOwnNetworkReadyForPickupShipment());

        const response = await request(app).get(`/shipments/${SHIPMENT_ID}/view`);

        expect(response.status).toBe(200);
        expect(response.body.data.next_action).toEqual({
            key: 'confirm_collection',
            label: mapReadableMessage(messageKeys.shipmentAction.confirmCollection),
            endpoint: `/shipments/${SHIPMENT_ID}/actions/confirm-collection`,
            method: 'POST',
            requires: [],
            enabled: true,
            disabled_reason: null,
        });
        expect(response.body.data.available_actions).toBeUndefined();
    });

    it('A operations sees Confirm Collection', async () => {
        setAccountAOperationsContext();
        shipmentsRepository.findById.mockResolvedValue(buildOwnNetworkReadyForPickupShipment());

        const response = await request(app).get(`/shipments/${SHIPMENT_ID}/view`);

        expect(response.status).toBe(200);
        expect(response.body.data.next_action?.key).toBe('confirm_collection');
    });

    it('A admin Confirm Collection label resolves through the shared message-key dictionary for Arabic (Translation Ownership Law 2)', async () => {
        setAccountAAdminContext();
        shipmentsRepository.findById.mockResolvedValue(buildOwnNetworkReadyForPickupShipment());

        const response = await request(app)
            .get(`/shipments/${SHIPMENT_ID}/view`)
            .set('Accept-Language', 'ar');

        expect(response.status).toBe(200);
        expect(response.body.data.next_action?.key).toBe('confirm_collection');
        expect(response.body.data.next_action?.label).toBe(
            mapReadableMessage(messageKeys.shipmentAction.confirmCollection, 'ar'),
        );
        expect(response.body.data.next_action?.label).not.toBe(
            mapReadableMessage(messageKeys.shipmentAction.confirmCollection),
        );
    });

    it('driver receives null next_action (driver collection confirmation is deferred in Slice 2)', async () => {
        setAccountADriverContext();
        shipmentsRepository.findById.mockResolvedValue(buildOwnNetworkReadyForPickupShipment());

        const response = await request(app).get(`/shipments/${SHIPMENT_ID}/view`);

        expect(response.status).toBe(200);
        expect(response.body.data.next_action).toBeNull();
    });

    it('unrelated account receives 404 (no standing — strict-standing gate fires)', async () => {
        // ACCOUNT_C is not origin, not current, and not in route_chain.
        mockAccountContext = {
            account: { _id: ACCOUNT_C, account_type: 'logistics', is_active: true },
            activeMembership: { _id: '507f1f77bcf86cd799439501', role: 'admin' },
            userRoles: [],
        };
        shipmentsRepository.findById.mockResolvedValue(buildOwnNetworkReadyForPickupShipment());

        const response = await request(app).get(`/shipments/${SHIPMENT_ID}/view`);

        expect(response.status).toBe(404);
    });

    it('to_address out_for_delivery NEVER surfaces confirm_collection — admin/ops see Report Delivered post-Slice-3, drivers see Confirm Delivery', async () => {
        // The original test intent is to prove `confirm_collection`
        // does not fire for `to_address` shipments (branch separation
        // between the to_address and collection_location terminals). That
        // intent is preserved below. Slice 3 changes the surfaced key
        // for admin/ops from `confirm_delivery` to `report_delivered`
        // (Slice 3 admin/ops vocabulary).
        setAccountAAdminContext();
        shipmentsRepository.findById.mockResolvedValue(buildOwnNetworkReadyForPickupShipment({
            delivery_type: 'to_address',
            current_status: 'out_for_delivery',
            current_holder: { holder_type: 'driver', user_id: '507f1f77bcf86cd799439055', acquired_at: new Date() },
            route_chain: { hops: [] },
            collection_location_id: null,
        }));

        const response = await request(app).get(`/shipments/${SHIPMENT_ID}/view`);

        expect(response.status).toBe(200);
        expect(response.body.data.next_action?.key).toBe('report_delivered');
        expect(response.body.data.next_action?.key).not.toBe('confirm_collection');
    });

    it('collection_location ready_for_collection never surfaces confirm_delivery (branch separation)', async () => {
        setAccountAAdminContext();
        shipmentsRepository.findById.mockResolvedValue(buildOwnNetworkReadyForPickupShipment());

        const response = await request(app).get(`/shipments/${SHIPMENT_ID}/view`);

        expect(response.status).toBe(200);
        expect(response.body.data.next_action?.key).not.toBe('confirm_delivery');
    });

    // Post-transfer_to_location end state: parcel sits at the
    // shipment's collection_location, current_holder is the location, and
    // the projection has moved to ready_for_collection. Admin/ops should
    // see confirm_collection; the action must NOT loop back to
    // transfer_to_location, and must NOT degrade to dispatch_to_driver.
    describe('post transfer_to_location: location-holder + ready_for_collection', () => {
        function buildLocationHeldReadyForPickupShipment(overrides = {}) {
            return buildOwnNetworkReadyForPickupShipment({
                current_holder: {
                    holder_type: 'location',
                    location_id: PICKUP_LOCATION_ID,
                    acquired_at: new Date('2026-05-06T02:00:00Z'),
                },
                ...overrides,
            });
        }

        it('A admin sees Confirm Collection (not transfer_to_location, not dispatch_to_driver)', async () => {
            setAccountAAdminContext();
            shipmentsRepository.findById.mockResolvedValue(buildLocationHeldReadyForPickupShipment());

            const response = await request(app).get(`/shipments/${SHIPMENT_ID}/view`);

            expect(response.status).toBe(200);
            expect(response.body.data.next_action).toEqual({
                key: 'confirm_collection',
                label: mapReadableMessage(messageKeys.shipmentAction.confirmCollection),
                endpoint: `/shipments/${SHIPMENT_ID}/actions/confirm-collection`,
                method: 'POST',
                requires: [],
                enabled: true,
                disabled_reason: null,
            });
        });

        it('A operations sees Confirm Collection', async () => {
            setAccountAOperationsContext();
            shipmentsRepository.findById.mockResolvedValue(buildLocationHeldReadyForPickupShipment());

            const response = await request(app).get(`/shipments/${SHIPMENT_ID}/view`);

            expect(response.status).toBe(200);
            expect(response.body.data.next_action?.key).toBe('confirm_collection');
        });

        it('driver receives null next_action (driver collection confirmation deferred)', async () => {
            setAccountADriverContext();
            shipmentsRepository.findById.mockResolvedValue(buildLocationHeldReadyForPickupShipment());

            const response = await request(app).get(`/shipments/${SHIPMENT_ID}/view`);

            expect(response.status).toBe(200);
            expect(response.body.data.next_action).toBeNull();
        });

        it('does not loop back to transfer_to_location for the location-held state', async () => {
            setAccountAAdminContext();
            shipmentsRepository.findById.mockResolvedValue(buildLocationHeldReadyForPickupShipment());

            const response = await request(app).get(`/shipments/${SHIPMENT_ID}/view`);

            expect(response.status).toBe(200);
            expect(response.body.data.next_action?.key).not.toBe('transfer_to_location');
            expect(response.body.data.next_action?.key).not.toBe('dispatch_to_driver');
        });
    });
});

// Slice 3 own-location custody — transfer_to_location surfaces in the
// detail view for the in_transit own-network shape (no pending hop, no
// partner). Admin/ops/current-driver only; same-account non-holder
// drivers receive null. Pending account hop and partner-handoff shapes
// keep their existing handoff actions.
describe('GET /shipments/:id/view — transfer_to_location (own-location custody)', () => {
    const app = buildApp();
    const PARTNER_ID = '507f1f77bcf86cd799439701';
    const DRIVER_USER_ID = '507f1f77bcf86cd799439011'; // matches auth middleware mock
    const OTHER_DRIVER_USER_ID = '507f1f77bcf86cd799439055';

    function setAccountAAdminContext() {
        mockAccountContext = {
            account: { _id: ACCOUNT_A, account_type: 'logistics', is_active: true },
            activeMembership: { _id: '507f1f77bcf86cd799439501', role: 'admin' },
            userRoles: [],
        };
    }

    function setAccountAOperationsContext() {
        mockAccountContext = {
            account: { _id: ACCOUNT_A, account_type: 'logistics', is_active: true },
            activeMembership: { _id: '507f1f77bcf86cd799439503', role: 'operations' },
            userRoles: [],
        };
    }

    function setAccountADriverContext() {
        mockAccountContext = {
            account: { _id: ACCOUNT_A, account_type: 'logistics', is_active: true },
            activeMembership: { _id: '507f1f77bcf86cd799439502', role: 'driver' },
            userRoles: [
                {
                    user_id: DRIVER_USER_ID,
                    account_id: ACCOUNT_A,
                    role: 'driver',
                    is_active: true,
                    is_deleted: false,
                },
            ],
        };
    }

    const PICKUP_LOCATION_ID = '507f1f77bcf86cd799439040';

    function buildOwnNetworkInTransitShipment(overrides = {}) {
        return {
            _id: SHIPMENT_ID,
            tracking_id: '123456789022',
            package_count: 1,
            sender: { name: 'Sender', phone: '+963900111222' },
            recipient: { name: 'Recipient', phone: '+963900333444' },
            from_city_id: '507f1f77bcf86cd799439020',
            to_city_id: '507f1f77bcf86cd799439021',
            // The shipment's route_chain carries a typed `location` hop
            // as the next pending step — that hop is the plan the
            // action executes. `collection_location_id` is set to the same
            // location id so the recipient-collection branch of
            // projection fires on transfer.
            delivery_type: 'collection_location',
            handover_method: null,
            is_cod: false,
            cod_amount: 0,
            fulfillment_type: 'network',
            current_status: 'in_transit',
            origin_account_id: ACCOUNT_A,
            current_account_id: ACCOUNT_A,
            current_holder: { holder_type: 'driver', user_id: DRIVER_USER_ID, acquired_at: new Date('2026-05-06T01:00:00Z') },
            route_chain: {
                hops: [
                    { index: 0, type: 'location', account_id: ACCOUNT_A, location_id: PICKUP_LOCATION_ID, status: 'pending' },
                ],
            },
            partner_id: null,
            collection_location_id: PICKUP_LOCATION_ID,
            last_event_at: new Date('2026-05-06T01:00:00Z'),
            created_at: new Date('2026-05-06T00:00:00Z'),
            updated_at: new Date('2026-05-06T01:00:00Z'),
            ...overrides,
        };
    }

    beforeEach(() => {
        jest.clearAllMocks();
        shipmentPackagesRepository.findByShipmentId.mockResolvedValue([]);
        destinationsRepository.findById.mockResolvedValue({ name: 'City', name_ar: 'City AR' });
        accountsRepository.findById.mockImplementation(async (id) => ({
            _id: id,
            name: `Account ${String(id).slice(-3)}`,
        }));
    });

    it('A admin sees Transfer to Location with requires:[] (server derives target from shipment plan)', async () => {
        setAccountAAdminContext();
        shipmentsRepository.findById.mockResolvedValue(buildOwnNetworkInTransitShipment());

        const response = await request(app).get(`/shipments/${SHIPMENT_ID}/view`);

        expect(response.status).toBe(200);
        expect(response.body.data.next_action).toEqual({
            key: 'transfer_to_location',
            label: mapReadableMessage(messageKeys.shipmentAction.transferToLocation),
            endpoint: `/shipments/${SHIPMENT_ID}/actions/transfer-to-location`,
            method: 'POST',
            requires: [],
            enabled: true,
            disabled_reason: null,
        });
        expect(response.body.data.available_actions).toBeUndefined();
    });

    it('A operations sees Transfer to Location', async () => {
        setAccountAOperationsContext();
        shipmentsRepository.findById.mockResolvedValue(buildOwnNetworkInTransitShipment());

        const response = await request(app).get(`/shipments/${SHIPMENT_ID}/view`);

        expect(response.status).toBe(200);
        expect(response.body.data.next_action?.key).toBe('transfer_to_location');
    });

    it('current driver sees Drop at Location with requires:[] (no client-side picker)', async () => {
        setAccountADriverContext();
        shipmentsRepository.findById.mockResolvedValue(buildOwnNetworkInTransitShipment());

        const response = await request(app).get(`/shipments/${SHIPMENT_ID}/view`);

        expect(response.status).toBe(200);
        expect(response.body.data.next_action).toEqual({
            key: 'transfer_to_location',
            label: mapReadableMessage(messageKeys.shipmentAction.dropAtLocation),
            endpoint: `/shipments/${SHIPMENT_ID}/actions/transfer-to-location`,
            method: 'POST',
            requires: [],
            enabled: true,
            disabled_reason: null,
        });
    });

    it('same-account non-holder driver does NOT see transfer_to_location', async () => {
        setAccountADriverContext();
        shipmentsRepository.findById.mockResolvedValue(buildOwnNetworkInTransitShipment({
            current_holder: { holder_type: 'driver', user_id: OTHER_DRIVER_USER_ID, acquired_at: new Date() },
        }));

        const response = await request(app).get(`/shipments/${SHIPMENT_ID}/view`);

        expect(response.status).toBe(200);
        expect(response.body.data.next_action?.key).not.toBe('transfer_to_location');
    });

    it('pending account hop shape still receives transfer_to_account, not transfer_to_location', async () => {
        setAccountAAdminContext();
        shipmentsRepository.findById.mockResolvedValue(buildOwnNetworkInTransitShipment({
            route_chain: {
                hops: [{ index: 0, type: 'account', account_id: ACCOUNT_B, status: 'pending', received_at: null }],
            },
        }));

        const response = await request(app).get(`/shipments/${SHIPMENT_ID}/view`);

        expect(response.status).toBe(200);
        expect(response.body.data.next_action?.key).toBe('transfer_to_account');
    });

    it('typed partner-hop shipment receives transfer_to_partner, not transfer_to_location', async () => {
        // A typed partner hop is the route's next pending step;
        // transfer_to_partner is the correct next action regardless of
        // any `collection_location_id` on the record. The eligibility
        // cascade defers transfer_to_location to transfer_to_partner.
        setAccountAAdminContext();
        shipmentsRepository.findById.mockResolvedValue(buildOwnNetworkInTransitShipment({
            partner_id: null,
            route_chain: {
                hops: [
                    { index: 0, type: 'partner', partner_id: PARTNER_ID, status: 'pending' },
                ],
            },
        }));

        const response = await request(app).get(`/shipments/${SHIPMENT_ID}/view`);

        expect(response.status).toBe(200);
        expect(response.body.data.next_action?.key).toBe('transfer_to_partner');
    });

    it('post-partner-handoff (collection_location, current_holder=partner, in_transit) surfaces neither transfer_to_location nor the legacy direct report_delivered', async () => {
        // SHA-10 Slice 2: an off-platform partner collection target at
        // `in_transit` must NOT close out directly. It also must not
        // loop back to transfer_to_location. The state resolves only
        // after the projection terminal-partner auto-transition to
        // `ready_for_collection`.
        setAccountAAdminContext();
        shipmentsRepository.findById.mockResolvedValue(buildOwnNetworkInTransitShipment({
            current_holder: { holder_type: 'partner', partner_id: PARTNER_ID, acquired_at: new Date() },
            partner_id: null,
            route_chain: {
                hops: [
                    { index: 0, type: 'partner', partner_id: PARTNER_ID, status: 'active', received_at: null },
                ],
            },
        }));

        const response = await request(app).get(`/shipments/${SHIPMENT_ID}/view`);

        expect(response.status).toBe(200);
        expect(response.body.data.next_action?.key).not.toBe('transfer_to_location');
        expect(response.body.data.next_action?.key).not.toBe('report_delivered');
    });

    it('post-transfer location-held shape does NOT loop back to transfer_to_location', async () => {
        // After a successful transfer_to_location the projection sets
        // current_holder = { holder_type: 'location', location_id }. The
        // resolver must not surface transfer_to_location again for this
        // state — it would let the client repeatedly POST the same
        // action.
        setAccountAAdminContext();
        shipmentsRepository.findById.mockResolvedValue(buildOwnNetworkInTransitShipment({
            current_holder: { holder_type: 'location', location_id: PICKUP_LOCATION_ID, acquired_at: new Date() },
        }));

        const response = await request(app).get(`/shipments/${SHIPMENT_ID}/view`);

        expect(response.status).toBe(200);
        expect(response.body.data.next_action?.key).not.toBe('transfer_to_location');
    });

    it('shipment without a typed location hop on route_chain does NOT surface transfer_to_location (the route plan, not membership default, is the source of authority)', async () => {
        setAccountAAdminContext();
        shipmentsRepository.findById.mockResolvedValue(buildOwnNetworkInTransitShipment({
            delivery_type: 'to_address',
            collection_location_id: null,
            route_chain: { hops: [] },
        }));

        const response = await request(app).get(`/shipments/${SHIPMENT_ID}/view`);

        expect(response.status).toBe(200);
        expect(response.body.data.next_action?.key).not.toBe('transfer_to_location');
    });
});
// receive_from_account Path B (pending-receiver no-reliance) must not
// claim receipt before the shipment is picked up. The canonical
// eligibility predicate gates Path B on `in_transit`; `created` is
// excluded across every surface that consumes the resolver.
describe('GET /shipments/:id/view — receive_from_account Path B requires pickup (in_transit), not awaiting_pickup', () => {
    const app = buildApp();

    function buildPendingReceiverShipment(currentStatus) {
        return {
            _id: SHIPMENT_ID,
            tracking_id: '123456789055',
            package_count: 1,
            sender: { name: 'S', phone: '+963900000000' },
            recipient: { name: 'R', phone: '+963900000001' },
            from_city_id: '507f1f77bcf86cd799439020',
            to_city_id: '507f1f77bcf86cd799439021',
            delivery_type: 'to_address',
            handover_method: null,
            is_cod: false,
            cod_amount: 0,
            fulfillment_type: 'network',
            current_status: currentStatus,
            origin_account_id: ACCOUNT_A,
            current_account_id: ACCOUNT_A,
            current_holder: { holder_type: 'account', account_id: ACCOUNT_A },
            route_chain: {
                hops: [
                    { index: 0, type: 'account', account_id: ACCOUNT_B, status: 'pending', received_at: null },
                ],
            },
            last_event_at: new Date('2026-05-04T01:00:00Z'),
            created_at: new Date('2026-05-04T00:00:00Z'),
            updated_at: new Date('2026-05-04T01:00:00Z'),
        };
    }

    beforeEach(() => {
        jest.clearAllMocks();
        mockAccountContext = {
            account: { _id: ACCOUNT_B, account_type: 'logistics', is_active: true },
            activeMembership: { _id: '507f1f77bcf86cd799439501', role: 'admin' },
            userRoles: [],
        };
        shipmentPackagesRepository.findByShipmentId.mockResolvedValue([]);
        destinationsRepository.findById.mockResolvedValue({ name: 'City', name_ar: 'City AR' });
        accountsRepository.findById.mockImplementation(async (id) => ({
            _id: id,
            name: `Account ${String(id).slice(-3)}`,
        }));
    });

    it('awaiting_pickup => next_action is NOT receive_from_account (cannot receive before pickup)', async () => {
        shipmentsRepository.findById.mockResolvedValue(buildPendingReceiverShipment('awaiting_pickup'));
        const response = await request(app).get(`/shipments/${SHIPMENT_ID}/view`);
        expect(response.status).toBe(200);
        expect(response.body.data.next_action?.key).not.toBe('receive_from_account');
    });

    it('in_transit => next_action.key === receive_from_account (lazy receipt allowed post-pickup)', async () => {
        shipmentsRepository.findById.mockResolvedValue(buildPendingReceiverShipment('in_transit'));
        const response = await request(app).get(`/shipments/${SHIPMENT_ID}/view`);
        expect(response.status).toBe(200);
        expect(response.body.data.next_action?.key).toBe('receive_from_account');
    });
});
