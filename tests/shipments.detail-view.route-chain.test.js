// SHA-66 — top-level normalized route_chain[] on GET /shipments/:id/view.
// Each hop carries the typed entity ref (account / location / partner)
// resolved server-side, including city + parent_account where the
// underlying data carries them. Existing context.routing block stays.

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
const HOP_ACCOUNT_A = '507f1f77bcf86cd799439801';
const HOP_ACCOUNT_B = '507f1f77bcf86cd799439802';
const HOP_LOCATION_A = '507f1f77bcf86cd7994390L1';
const HOP_PARTNER_A = '507f1f77bcf86cd799439701';
const CITY_DAMASCUS = '507f1f77bcf86cd799439C01';
const CITY_ALEPPO = '507f1f77bcf86cd799439C02';
const RECEIVED_AT = '2026-04-02T08:30:00.000Z';

function setActiveAccountContext() {
    mockAccountContext = {
        account: {
            _id: ACTIVE_ACCOUNT,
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
        sender: { name: 'S', phone: '+963900111222' },
        recipient: { name: 'R', phone: '+963900333444' },
        from_city_id: CITY_DAMASCUS,
        to_city_id: CITY_ALEPPO,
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
        collection_location_id: null,
        last_event_at: new Date('2026-04-02T09:00:00Z'),
        current_holder: { holder_type: 'account', account_id: ACTIVE_ACCOUNT },
        ...overrides,
    };
}

function emptyRoutingRefs(overrides = {}) {
    return {
        collection_location: null,
        partner: null,
        route_chain_accounts: new Map(),
        route_chain_locations: new Map(),
        route_chain_partners: new Map(),
        route_chain_cities: new Map(),
        package_type: null,
        ...overrides,
    };
}

function setupViewById({ shipment, routingRefs }) {
    shipmentsService.getShipmentViewById.mockResolvedValue({
        shipment,
        packages: [],
        holder_display_name: undefined,
        routing_refs: routingRefs,
        current_holder_entity: null,
    });
}

const app = buildApp();

beforeEach(() => {
    mockAccountContext = null;
    jest.clearAllMocks();
    shipmentsService.resolveShipmentNextAction.mockReturnValue(null);
});

describe('GET /shipments/:id/view — top-level route_chain[] (SHA-66 enrichment)', () => {
    it('emits top-level route_chain[] alongside the existing context.routing block (additive, not a replacement)', async () => {
        setActiveAccountContext();
        setupViewById({
            shipment: buildShipment({
                route_chain: {
                    hops: [
                        { index: 0, type: 'account', account_id: HOP_ACCOUNT_A, status: 'pending' },
                    ],
                },
            }),
            routingRefs: emptyRoutingRefs({
                route_chain_accounts: new Map([
                    [HOP_ACCOUNT_A, { id: HOP_ACCOUNT_A, name: 'Origin Logistics' }],
                ]),
            }),
        });

        const response = await request(app).get(`/shipments/${SHIPMENT_ID}/view`);

        expect(response.status).toBe(200);
        expect(Array.isArray(response.body.data.route_chain)).toBe(true);
        // context.routing.route_chain.hops still emitted (audit non-goal).
        expect(response.body.data.context.routing.route_chain.hops).toEqual([
            expect.objectContaining({ index: 0, type: 'account', account_id: HOP_ACCOUNT_A }),
        ]);
    });

    it('account hop resolves entity.name and emits city:null (accounts have no base destination today)', async () => {
        setActiveAccountContext();
        setupViewById({
            shipment: buildShipment({
                route_chain: {
                    hops: [
                        { index: 0, type: 'account', account_id: HOP_ACCOUNT_A, status: 'completed', received_at: new Date(RECEIVED_AT) },
                    ],
                },
            }),
            routingRefs: emptyRoutingRefs({
                route_chain_accounts: new Map([
                    [HOP_ACCOUNT_A, { id: HOP_ACCOUNT_A, name: 'Origin Logistics' }],
                ]),
            }),
        });

        const response = await request(app).get(`/shipments/${SHIPMENT_ID}/view`);

        expect(response.status).toBe(200);
        expect(response.body.data.route_chain).toEqual([
            {
                index: 0,
                type: 'account',
                status: 'completed',
                received_at: RECEIVED_AT,
                entity: {
                    id: HOP_ACCOUNT_A,
                    name: 'Origin Logistics',
                    kind: 'account',
                    city: null,
                    parent_account: null,
                },
            },
        ]);
    });

    it('location hop resolves entity.name, parent_account, and city (via location.destination_id)', async () => {
        setActiveAccountContext();
        setupViewById({
            shipment: buildShipment({
                route_chain: {
                    hops: [
                        { index: 0, type: 'location', account_id: HOP_ACCOUNT_B, location_id: HOP_LOCATION_A, status: 'pending', received_at: null },
                    ],
                },
            }),
            routingRefs: emptyRoutingRefs({
                route_chain_accounts: new Map([
                    [HOP_ACCOUNT_B, { id: HOP_ACCOUNT_B, name: 'Destination Logistics' }],
                ]),
                route_chain_locations: new Map([
                    [HOP_LOCATION_A, {
                        id: HOP_LOCATION_A,
                        name: 'Aleppo Branch',
                        name_ar: 'فرع حلب',
                        destination_id: CITY_ALEPPO,
                        account_id: HOP_ACCOUNT_B,
                    }],
                ]),
                route_chain_cities: new Map([
                    [CITY_ALEPPO, { id: CITY_ALEPPO, name: 'Aleppo', name_ar: 'حلب' }],
                ]),
            }),
        });

        const response = await request(app).get(`/shipments/${SHIPMENT_ID}/view`);

        expect(response.status).toBe(200);
        expect(response.body.data.route_chain).toEqual([
            {
                index: 0,
                type: 'location',
                status: 'pending',
                received_at: null,
                entity: {
                    id: HOP_LOCATION_A,
                    name: 'Aleppo Branch',
                    kind: 'location',
                    city: { id: CITY_ALEPPO, name: 'Aleppo' },
                    parent_account: { id: HOP_ACCOUNT_B, name: 'Destination Logistics' },
                },
            },
        ]);
    });

    it('partner hop resolves entity.name and city (partner schema does carry city_id)', async () => {
        setActiveAccountContext();
        setupViewById({
            shipment: buildShipment({
                route_chain: {
                    hops: [
                        { index: 0, type: 'partner', partner_id: HOP_PARTNER_A, status: 'pending', received_at: null },
                    ],
                },
            }),
            routingRefs: emptyRoutingRefs({
                route_chain_partners: new Map([
                    [HOP_PARTNER_A, { id: HOP_PARTNER_A, name: 'Damascus Express', city_id: CITY_DAMASCUS }],
                ]),
                route_chain_cities: new Map([
                    [CITY_DAMASCUS, { id: CITY_DAMASCUS, name: 'Damascus', name_ar: 'دمشق' }],
                ]),
            }),
        });

        const response = await request(app).get(`/shipments/${SHIPMENT_ID}/view`);

        expect(response.status).toBe(200);
        expect(response.body.data.route_chain).toEqual([
            {
                index: 0,
                type: 'partner',
                status: 'pending',
                received_at: null,
                entity: {
                    id: HOP_PARTNER_A,
                    name: 'Damascus Express',
                    kind: 'partner',
                    city: { id: CITY_DAMASCUS, name: 'Damascus' },
                    parent_account: null,
                },
            },
        ]);
    });

    it('partner hop with no resolvable city emits city:null while keeping the partner identity', async () => {
        setActiveAccountContext();
        setupViewById({
            shipment: buildShipment({
                route_chain: {
                    hops: [
                        { index: 0, type: 'partner', partner_id: HOP_PARTNER_A, status: 'pending', received_at: null },
                    ],
                },
            }),
            routingRefs: emptyRoutingRefs({
                // Partner doc resolved with no city_id (off-platform partner
                // without a city assignment): the formatter must not guess.
                route_chain_partners: new Map([
                    [HOP_PARTNER_A, { id: HOP_PARTNER_A, name: 'Generic Carrier', city_id: null }],
                ]),
                route_chain_cities: new Map(),
            }),
        });

        const response = await request(app).get(`/shipments/${SHIPMENT_ID}/view`);

        expect(response.status).toBe(200);
        expect(response.body.data.route_chain[0].entity).toEqual({
            id: HOP_PARTNER_A,
            name: 'Generic Carrier',
            kind: 'partner',
            city: null,
            parent_account: null,
        });
    });

    it('hop with an unresolved ref keeps the hop and emits entity:null', async () => {
        setActiveAccountContext();
        setupViewById({
            shipment: buildShipment({
                route_chain: {
                    hops: [
                        { index: 0, type: 'account', account_id: HOP_ACCOUNT_A, status: 'pending', received_at: null },
                        { index: 1, type: 'location', account_id: HOP_ACCOUNT_B, location_id: HOP_LOCATION_A, status: 'pending', received_at: null },
                        { index: 2, type: 'partner', partner_id: HOP_PARTNER_A, status: 'pending', received_at: null },
                    ],
                },
            }),
            routingRefs: emptyRoutingRefs({
                // Account map carries nulls for missing refs, mirroring the
                // service-read contract — the formatter still emits hop with
                // entity:null rather than throwing.
                route_chain_accounts: new Map([
                    [HOP_ACCOUNT_A, null],
                    [HOP_ACCOUNT_B, null],
                ]),
                route_chain_locations: new Map([[HOP_LOCATION_A, null]]),
                route_chain_partners: new Map([[HOP_PARTNER_A, null]]),
            }),
        });

        const response = await request(app).get(`/shipments/${SHIPMENT_ID}/view`);

        expect(response.status).toBe(200);
        expect(response.body.data.route_chain).toEqual([
            { index: 0, type: 'account', status: 'pending', received_at: null, entity: null },
            { index: 1, type: 'location', status: 'pending', received_at: null, entity: null },
            { index: 2, type: 'partner', status: 'pending', received_at: null, entity: null },
        ]);
    });

    it('serializes received_at as an ISO string when the hop has been received', async () => {
        setActiveAccountContext();
        setupViewById({
            shipment: buildShipment({
                route_chain: {
                    hops: [
                        { index: 0, type: 'account', account_id: HOP_ACCOUNT_A, status: 'completed', received_at: new Date(RECEIVED_AT) },
                    ],
                },
            }),
            routingRefs: emptyRoutingRefs({
                route_chain_accounts: new Map([
                    [HOP_ACCOUNT_A, { id: HOP_ACCOUNT_A, name: 'Origin Logistics' }],
                ]),
            }),
        });

        const response = await request(app).get(`/shipments/${SHIPMENT_ID}/view`);

        expect(response.status).toBe(200);
        expect(response.body.data.route_chain[0].received_at).toBe(RECEIVED_AT);
    });

    it('emits an empty top-level route_chain[] when the shipment has no hops', async () => {
        setActiveAccountContext();
        setupViewById({
            shipment: buildShipment(),
            routingRefs: emptyRoutingRefs(),
        });

        const response = await request(app).get(`/shipments/${SHIPMENT_ID}/view`);

        expect(response.status).toBe(200);
        expect(response.body.data.route_chain).toEqual([]);
    });

    it('public tracking view does not include the top-level route_chain (detail-only field)', async () => {
        setActiveAccountContext();
        shipmentsService.getShipmentByTrackingId.mockResolvedValue({
            shipment: buildShipment({
                route_chain: {
                    hops: [
                        { index: 0, type: 'account', account_id: HOP_ACCOUNT_A, status: 'pending' },
                    ],
                },
            }),
            packages: [],
        });

        const response = await request(app).get('/shipments/by-tracking/123456789012');

        expect(response.status).toBe(200);
        expect(response.body.data.route_chain).toBeUndefined();
    });
});
