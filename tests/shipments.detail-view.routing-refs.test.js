// Detail-only routing-refs slice — endpoint test.
//
// Pinning: GET /shipments/:id/view emits a detail-only `context.routing`
// block with raw routing IDs plus resolved refs. The same block must NOT
// appear in:
//   * the public tracking view (formatShipmentView)
//   * the list mapper (listShipments)
//   * the create response (formatShipment)
//
// Resolved refs are non-fatal: when a side document cannot be loaded,
// the resolved ref returns null while the raw ID stays visible.

const express = require('express');
const request = require('supertest');

let mockAccountContext;

jest.mock('../src/middleware/auth.middleware', () => (req, res, next) => {
    req.user = { user_id: '507f1f77bcf86cd799439011' };
    next();
});

jest.mock('../src/middleware/requireAccountContext', () => (req, res, next) => {
    if (!mockAccountContext) {
        return res.status(400).json({ message: 'no_account_context' });
    }
    req.account = mockAccountContext.account;
    req.activeMembership = mockAccountContext.activeMembership;
    next();
});

jest.unmock('../src/middleware/requireCapability');
jest.mock('../src/middleware/requireOperatorAdmin', () => (req, res, next) => next());
jest.mock('../src/middleware/requireAccountRoles', () => () => (req, res, next) => next());

jest.mock('../src/modules/shipments/shipments.service', () => ({
    createShipment: jest.fn(),
    generateLabels: jest.fn(),
    getShipmentById: jest.fn(),
    getShipmentByTrackingId: jest.fn(),
    getShipmentViewById: jest.fn(),
    listShipments: jest.fn(),
    resolveShipmentNextAction: jest.fn().mockReturnValue(null),
    performPickupAction: jest.fn(),
    // Scan / Track Action Parity Slice 2 — the controller pre-fetches
    // the driver confirm-delivery run gate before calling
    // `resolveShipmentNextAction`. This mock returns null (non-driver
    // default) so existing tests in this file are unaffected.
    loadDriverConfirmDeliveryRunGate: jest.fn().mockResolvedValue(null),
}));

const shipmentsRoutes = require('../src/modules/shipments/shipments.routes');
const shipmentsService = require('../src/modules/shipments/shipments.service');

function buildApp() {
    const app = express();
    app.use(express.json());
    app.use('/shipments', shipmentsRoutes);
    return app;
}

const ACTIVE_ACCOUNT = '507f1f77bcf86cd799439500';
const SHIPMENT_ID = '507f1f77bcf86cd799439030';
const PICKUP_LOCATION_ID = '507f1f77bcf86cd799439601';
const PARTNER_ID = '507f1f77bcf86cd799439701';
const HOP_ACCOUNT_A = '507f1f77bcf86cd799439801';
const HOP_ACCOUNT_B = '507f1f77bcf86cd799439802';

function setActiveAccountContext() {
    mockAccountContext = {
        account: {
            _id: ACTIVE_ACCOUNT,
            name: 'logistics test',
            account_type: 'logistics',
            is_active: true,
        },
        activeMembership: { _id: '507f1f77bcf86cd799439501', role: 'admin' },
    };
}

function buildShipment(overrides = {}) {
    return {
        _id: SHIPMENT_ID,
        tracking_id: '123456789012',
        package_count: 1,
        current_status: 'in_transit',
        sender: { name: 'Sender', phone: '+963900111222' },
        recipient: { name: 'Recipient', phone: '+963900333444' },
        from_city_id: '507f1f77bcf86cd799439020',
        to_city_id: '507f1f77bcf86cd799439021',
        from_city_name: 'Damascus',
        to_city_name: 'Aleppo',
        delivery_type: 'collection_location',
        handover_method: 'drop_off',
        is_cod: false,
        cod_amount: 0,
        fulfillment_type: 'network',
        // Standing source: origin matches the active account.
        origin_account_id: ACTIVE_ACCOUNT,
        current_account_id: ACTIVE_ACCOUNT,
        route_chain: { hops: [] },
        collection_location_id: null,
        last_event_at: new Date('2026-01-01T02:00:00Z'),
        current_holder: { holder_type: 'account', account_id: ACTIVE_ACCOUNT },
        ...overrides,
    };
}

function setupViewById({ shipment = buildShipment(), routing_refs = null } = {}) {
    shipmentsService.getShipmentViewById.mockResolvedValue({
        shipment,
        packages: [],
        holder_display_name: 'Damascus Warehouse',
        routing_refs: routing_refs ?? {
            collection_location: null,
            partner: null,
            route_chain_accounts: new Map(),
        },
    });
}

function setupByTrackingId({ shipment = buildShipment() } = {}) {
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
    shipmentsService.resolveShipmentNextAction.mockReturnValue(null);
});

describe('GET /shipments/:id/view — context.routing block', () => {
    it('resolves routing.collection_location while preserving raw collection_location_id', async () => {
        setActiveAccountContext();
        setupViewById({
            shipment: buildShipment({ collection_location_id: PICKUP_LOCATION_ID }),
            routing_refs: {
                collection_location: {
                    id: PICKUP_LOCATION_ID,
                    name: 'Damascus Branch',
                    name_ar: 'فرع دمشق',
                    destination_id: '507f1f77bcf86cd799439021',
                },
                partner: null,
                route_chain_accounts: new Map(),
            },
        });

        const response = await request(app).get(`/shipments/${SHIPMENT_ID}/view`);

        expect(response.status).toBe(200);
        const routing = response.body.data.context.routing;
        expect(routing.collection_location_id).toBe(PICKUP_LOCATION_ID);
        expect(routing.collection_location).toEqual({
            id: PICKUP_LOCATION_ID,
            name: 'Damascus Branch',
            name_ar: 'فرع دمشق',
            destination_id: '507f1f77bcf86cd799439021',
        });
    });

    it('resolves routing.partner from the typed partner hop and does NOT expose top-level partner_id', async () => {
        setActiveAccountContext();
        setupViewById({
            shipment: buildShipment({
                route_chain: {
                    hops: [
                        { index: 0, type: 'partner', partner_id: PARTNER_ID, status: 'pending' },
                    ],
                },
            }),
            routing_refs: {
                collection_location: null,
                partner: { id: PARTNER_ID, name: 'Damascus Express' },
                route_chain_accounts: new Map(),
            },
        });

        const response = await request(app).get(`/shipments/${SHIPMENT_ID}/view`);

        expect(response.status).toBe(200);
        const routing = response.body.data.context.routing;
        expect(Object.prototype.hasOwnProperty.call(routing, 'partner_id')).toBe(false);
        expect(routing.partner).toEqual({ id: PARTNER_ID, name: 'Damascus Express' });
        // Typed partner hop on the route_chain carries the raw partner_id.
        expect(routing.route_chain.hops[0]).toEqual({
            index: 0,
            type: 'partner',
            partner_id: PARTNER_ID,
            status: 'pending',
        });
    });

    it('resolves each route_chain hop account while preserving raw account_id and status', async () => {
        setActiveAccountContext();
        setupViewById({
            shipment: buildShipment({
                route_chain: {
                    hops: [
                        { index: 0, type: 'account', account_id: HOP_ACCOUNT_A, status: 'completed' },
                        { index: 1, type: 'account', account_id: HOP_ACCOUNT_B, status: 'pending' },
                    ],
                },
            }),
            routing_refs: {
                collection_location: null,
                partner: null,
                route_chain_accounts: new Map([
                    [HOP_ACCOUNT_A, { id: HOP_ACCOUNT_A, name: 'Origin Logistics' }],
                    [HOP_ACCOUNT_B, { id: HOP_ACCOUNT_B, name: 'Destination Logistics' }],
                ]),
            },
        });

        const response = await request(app).get(`/shipments/${SHIPMENT_ID}/view`);

        expect(response.status).toBe(200);
        const hops = response.body.data.context.routing.route_chain.hops;
        expect(hops).toEqual([
            {
                index: 0,
                type: 'account', account_id: HOP_ACCOUNT_A,
                account: { id: HOP_ACCOUNT_A, name: 'Origin Logistics' },
                status: 'completed',
            },
            {
                index: 1,
                type: 'account', account_id: HOP_ACCOUNT_B,
                account: { id: HOP_ACCOUNT_B, name: 'Destination Logistics' },
                status: 'pending',
            },
        ]);
    });

    it('preserves typed location-hop refs (account_id + location_id) and emits no resolved account block for location hops', async () => {
        const LOCATION_ID = '507f1f77bcf86cd799439040';
        setActiveAccountContext();
        setupViewById({
            shipment: buildShipment({
                route_chain: {
                    hops: [
                        { index: 0, type: 'account', account_id: HOP_ACCOUNT_A, status: 'completed' },
                        { index: 1, type: 'location', account_id: HOP_ACCOUNT_B, location_id: LOCATION_ID, status: 'pending' },
                    ],
                },
            }),
            routing_refs: {
                collection_location: null,
                partner: null,
                route_chain_accounts: new Map([
                    [HOP_ACCOUNT_A, { id: HOP_ACCOUNT_A, name: 'Origin Logistics' }],
                ]),
            },
        });

        const response = await request(app).get(`/shipments/${SHIPMENT_ID}/view`);

        expect(response.status).toBe(200);
        const hops = response.body.data.context.routing.route_chain.hops;
        expect(hops).toEqual([
            {
                index: 0,
                type: 'account', account_id: HOP_ACCOUNT_A,
                account: { id: HOP_ACCOUNT_A, name: 'Origin Logistics' },
                status: 'completed',
            },
            {
                index: 1,
                type: 'location',
                account_id: HOP_ACCOUNT_B,
                location_id: LOCATION_ID,
                status: 'pending',
            },
        ]);
        // Location hop must NOT carry partner_id or the resolved account
        // sub-record (no hydration policy lives in the formatter).
        const locationHop = hops[1];
        expect(Object.prototype.hasOwnProperty.call(locationHop, 'partner_id')).toBe(false);
        expect(Object.prototype.hasOwnProperty.call(locationHop, 'account')).toBe(false);
    });

    it('preserves typed partner-hop ref (partner_id) without account_id or location_id, while top-level partner_id is not exposed', async () => {
        const TYPED_PARTNER_ID = '507f1f77bcf86cd799439071';
        setActiveAccountContext();
        setupViewById({
            shipment: buildShipment({
                route_chain: {
                    hops: [
                        { index: 0, type: 'account', account_id: HOP_ACCOUNT_A, status: 'completed' },
                        { index: 1, type: 'partner', partner_id: TYPED_PARTNER_ID, status: 'pending' },
                    ],
                },
            }),
            routing_refs: {
                collection_location: null,
                partner: null,
                route_chain_accounts: new Map([
                    [HOP_ACCOUNT_A, { id: HOP_ACCOUNT_A, name: 'Origin Logistics' }],
                ]),
            },
        });

        const response = await request(app).get(`/shipments/${SHIPMENT_ID}/view`);

        expect(response.status).toBe(200);
        const routing = response.body.data.context.routing;
        // Top-level partner_id is retired from the routing block; typed
        // partner hops are the only routing truth and carry partner_id
        // on the hop itself.
        expect(Object.prototype.hasOwnProperty.call(routing, 'partner_id')).toBe(false);
        const hops = routing.route_chain.hops;
        expect(hops).toEqual([
            {
                index: 0,
                type: 'account', account_id: HOP_ACCOUNT_A,
                account: { id: HOP_ACCOUNT_A, name: 'Origin Logistics' },
                status: 'completed',
            },
            {
                index: 1,
                type: 'partner',
                partner_id: TYPED_PARTNER_ID,
                status: 'pending',
            },
        ]);
        const partnerHop = hops[1];
        expect(Object.prototype.hasOwnProperty.call(partnerHop, 'account_id')).toBe(false);
        expect(Object.prototype.hasOwnProperty.call(partnerHop, 'location_id')).toBe(false);
        expect(Object.prototype.hasOwnProperty.call(partnerHop, 'account')).toBe(false);
    });

    it('returns null resolved refs when a side document cannot be loaded but keeps raw IDs', async () => {
        setActiveAccountContext();
        setupViewById({
            shipment: buildShipment({
                collection_location_id: PICKUP_LOCATION_ID,
                route_chain: {
                    hops: [
                        { index: 0, type: 'account', account_id: HOP_ACCOUNT_A, status: 'pending' },
                        { index: 1, type: 'partner', partner_id: PARTNER_ID, status: 'pending' },
                    ],
                },
            }),
            routing_refs: {
                collection_location: null,
                partner: null,
                route_chain_accounts: new Map([[HOP_ACCOUNT_A, null]]),
            },
        });

        const response = await request(app).get(`/shipments/${SHIPMENT_ID}/view`);

        expect(response.status).toBe(200);
        const routing = response.body.data.context.routing;
        expect(routing.collection_location_id).toBe(PICKUP_LOCATION_ID);
        expect(routing.collection_location).toBeNull();
        // Top-level partner_id is retired; partner_id stays on the typed hop.
        expect(Object.prototype.hasOwnProperty.call(routing, 'partner_id')).toBe(false);
        expect(routing.partner).toBeNull();
        expect(routing.route_chain.hops[0]).toEqual({
            index: 0,
            type: 'account', account_id: HOP_ACCOUNT_A,
            account: null,
            status: 'pending',
        });
        expect(routing.route_chain.hops[1]).toEqual({
            index: 1,
            type: 'partner',
            partner_id: PARTNER_ID,
            status: 'pending',
        });
    });

    it('returns null routing fields and an empty hops array when the shipment carries no routing data', async () => {
        setActiveAccountContext();
        setupViewById();

        const response = await request(app).get(`/shipments/${SHIPMENT_ID}/view`);

        expect(response.status).toBe(200);
        const routing = response.body.data.context.routing;
        expect(routing).toEqual({
            collection_location_id: null,
            collection_location: null,
            partner: null,
            route_chain: { hops: [] },
        });
        expect(Object.prototype.hasOwnProperty.call(routing, 'partner_id')).toBe(false);
    });

    it('does not emit forbidden display constructs (routing_partner / pickup_party / pickup_party_text)', async () => {
        setActiveAccountContext();
        setupViewById({
            shipment: buildShipment({
                collection_location_id: PICKUP_LOCATION_ID,
                route_chain: {
                    hops: [
                        { index: 0, type: 'account', account_id: HOP_ACCOUNT_A, status: 'pending' },
                        { index: 1, type: 'partner', partner_id: PARTNER_ID, status: 'pending' },
                    ],
                },
            }),
            routing_refs: {
                collection_location: { id: PICKUP_LOCATION_ID, name: 'Branch', name_ar: null, destination_id: null },
                partner: { id: PARTNER_ID, name: 'Local Partner' },
                route_chain_accounts: new Map([[HOP_ACCOUNT_A, { id: HOP_ACCOUNT_A, name: 'Logistics' }]]),
            },
        });

        const response = await request(app).get(`/shipments/${SHIPMENT_ID}/view`);
        const serialized = JSON.stringify(response.body);

        expect(serialized).not.toContain('routing_partner');
        expect(serialized).not.toContain('pickup_party');
    });
});

describe('GET /shipments/:id/view — visibility', () => {
    it('does not include routing for non-standing accounts (404 from the controller)', async () => {
        // No origin/current/route_chain match for the active account → the
        // controller returns 404 with no detail body. The routing block
        // therefore never reaches the wire.
        setActiveAccountContext();
        setupViewById({
            shipment: buildShipment({
                origin_account_id: '507f1f77bcf86cd799439999',
                current_account_id: '507f1f77bcf86cd799439999',
                route_chain: { hops: [{ index: 0, type: 'account', account_id: HOP_ACCOUNT_A, status: 'pending' }] },
                partner_id: PARTNER_ID,
                collection_location_id: PICKUP_LOCATION_ID,
            }),
            routing_refs: {
                collection_location: { id: PICKUP_LOCATION_ID, name: 'Branch', name_ar: null, destination_id: null },
                partner: { id: PARTNER_ID, name: 'Local Partner' },
                route_chain_accounts: new Map([[HOP_ACCOUNT_A, { id: HOP_ACCOUNT_A, name: 'Logistics' }]]),
            },
        });

        const response = await request(app).get(`/shipments/${SHIPMENT_ID}/view`);

        expect(response.status).toBe(404);
        expect(response.body.data).toBeUndefined();
    });
});

describe('regression — list and create surfaces stay lean', () => {
    // Independent module-level mocks for the create handler. We re-require
    // the controller against the same mocked shipmentsService so we can
    // exercise the create response shape without a real DB.
    function buildResHarness() {
        let statusCode = null;
        let body = null;
        return {
            status(code) { statusCode = code; return this; },
            json(payload) { body = payload; return this; },
            get statusCode() { return statusCode; },
            get body() { return body; },
        };
    }

    it('GET /shipments list response does not include the detail-only routing block', async () => {
        shipmentsService.listShipments.mockResolvedValue({
            items: [{
                _id: SHIPMENT_ID,
                tracking_id: '123456789012',
                sender: { name: 'S', phone: '+963900111222' },
                recipient: { name: 'R', phone: '+963900333444' },
                from_city_id: '507f1f77bcf86cd799439020',
                to_city_id: '507f1f77bcf86cd799439021',
                package_count: 1,
                current_status: 'in_transit',
                fulfillment_type: 'network',
                origin_account_id: ACTIVE_ACCOUNT,
                current_account_id: ACTIVE_ACCOUNT,
                route_chain: {
                    hops: [
                        { index: 0, type: 'account', account_id: HOP_ACCOUNT_A, status: 'pending' },
                        { index: 1, type: 'partner', partner_id: PARTNER_ID, status: 'pending' },
                    ],
                },
                collection_location_id: PICKUP_LOCATION_ID,
                current_holder: { holder_type: 'account', account_id: ACTIVE_ACCOUNT },
                created_at: new Date().toISOString(),
            }],
            pagination: { page: 1, limit: 20, total: 1, total_pages: 1 },
        });

        setActiveAccountContext();
        const response = await request(app).get('/shipments').query({});

        expect(response.status).toBe(200);
        const row = response.body.data[0];
        expect(row.routing).toBeUndefined();
        expect(row.collection_location).toBeUndefined();
        expect(row.routing_partner).toBeUndefined();
        expect(row.pickup_party).toBeUndefined();
        // Top-level partner_id is retired from the list response.
        expect(Object.prototype.hasOwnProperty.call(row, 'partner_id')).toBe(false);
        // Recipient-collection field stays.
        expect(row.collection_location_id).toBe(PICKUP_LOCATION_ID);
        // Typed partner hop carries the partner_id inside route_chain.
        expect(row.route_chain.hops).toEqual([
            { index: 0, type: 'account', account_id: HOP_ACCOUNT_A, status: 'pending' },
            { index: 1, type: 'partner', partner_id: PARTNER_ID, status: 'pending' },
        ]);
    });

    it('POST /shipments create response is unchanged (no routing block, no resolved refs)', async () => {
        shipmentsService.createShipment.mockResolvedValue({
            shipment: {
                _id: SHIPMENT_ID,
                tracking_id: '123456789012',
                sender: { name: 'S', phone: '+963900111222' },
                recipient: { name: 'R', phone: '+963900333444' },
                from_city_id: '507f1f77bcf86cd799439020',
                to_city_id: '507f1f77bcf86cd799439021',
                delivery_type: 'collection_location',
                handover_method: 'drop_off',
                collection_location_id: PICKUP_LOCATION_ID,
                package_type_id: '507f1f77bcf86cd799439022',
                package_count: 1,
                is_cod: false,
                cod_amount: 0,
                fulfillment_type: 'network',
                origin_account_id: ACTIVE_ACCOUNT,
                current_account_id: ACTIVE_ACCOUNT,
                route_chain: {
                    hops: [
                        { index: 0, type: 'account', account_id: HOP_ACCOUNT_A, status: 'pending' },
                        { index: 1, type: 'partner', partner_id: PARTNER_ID, status: 'pending' },
                    ],
                },
                current_status: 'created',
                created_by: '507f1f77bcf86cd799439011',
            },
            packages: [{ package_index: 1, package_tracking_id: '123456789012-01' }],
        });

        // Drive the controller directly without re-requiring the route gate.
        const shipmentsController = require('../src/modules/shipments/shipments.controller');
        const req = {
            user: { user_id: '507f1f77bcf86cd799439011' },
            account: { _id: ACTIVE_ACCOUNT, account_type: 'logistics' },
            body: {},
        };
        const res = buildResHarness();
        await shipmentsController.createShipment(req, res, () => {});

        expect(res.statusCode).toBe(201);
        const data = res.body.data;
        expect(data.routing).toBeUndefined();
        expect(data.collection_location).toBeUndefined();
        expect(data.routing_partner).toBeUndefined();
        expect(data.pickup_party).toBeUndefined();
        // Top-level partner_id is retired from the create response.
        expect(Object.prototype.hasOwnProperty.call(data, 'partner_id')).toBe(false);
        // Recipient-collection field stays on the create response.
        expect(data.collection_location_id).toBe(PICKUP_LOCATION_ID);
        // Typed partner hop carries the partner_id inside route_chain.
        expect(data.route_chain.hops).toEqual([
            { index: 0, type: 'account', account_id: HOP_ACCOUNT_A, status: 'pending' },
            { index: 1, type: 'partner', partner_id: PARTNER_ID, status: 'pending' },
        ]);
    });
});

describe('regression — tracking and next_action surface contracts', () => {
    it('GET /shipments/by-tracking/:tracking_id response does not include context.routing', async () => {
        setActiveAccountContext();
        setupByTrackingId({
            shipment: buildShipment({
                collection_location_id: PICKUP_LOCATION_ID,
                partner_id: PARTNER_ID,
                route_chain: { hops: [{ index: 0, type: 'account', account_id: HOP_ACCOUNT_A, status: 'pending' }] },
            }),
        });

        const response = await request(app).get('/shipments/by-tracking/123456789012');

        expect(response.status).toBe(200);
        expect(response.body.data.context).toBeDefined();
        expect(response.body.data.context.routing).toBeUndefined();
    });

    it('GET /shipments/:id/view keeps next_action as top-level backend-derived field', async () => {
        setActiveAccountContext();
        setupViewById();
        const backendAction = {
            key: 'pickup',
            label: 'Confirm Pickup',
            method: 'POST',
            endpoint: `/shipments/${SHIPMENT_ID}/actions/pickup`,
            requires: [],
        };
        shipmentsService.resolveShipmentNextAction.mockReturnValueOnce(backendAction);

        const response = await request(app).get(`/shipments/${SHIPMENT_ID}/view`);

        expect(response.status).toBe(200);
        expect(response.body.data.next_action).toEqual(backendAction);
        expect(response.body.data.context.next_action).toBeUndefined();
    });
});
