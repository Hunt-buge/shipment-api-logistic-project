// SHA-66 — context.current_holder is enriched with a structured `entity`
// block and an `acquired_at` ISO timestamp. This file pins both the
// service-read entity loader (per holder kind) and the controller-side
// serialization wired into GET /shipments/:id/view.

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
const ACQUIRED_AT = '2026-04-01T10:30:00.000Z';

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
        package_type_id: '507f1f77bcf86cd799439022',
        current_status: 'in_transit',
        sender: { name: 'Layla', phone: '+963900111222', company_name: 'Acme', contact_id: '507f1f77bcf86cd799439310' },
        recipient: { name: 'Omar', phone: '+963900333444', contact_id: '507f1f77bcf86cd799439311' },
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
        collection_location_id: null,
        last_event_at: new Date('2026-04-01T11:00:00Z'),
        current_holder: null,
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

function setupViewById({ shipment, currentHolderEntity = null, routingRefs = emptyRoutingRefs() } = {}) {
    shipmentsService.getShipmentViewById.mockResolvedValue({
        shipment,
        packages: [],
        holder_display_name: undefined,
        routing_refs: routingRefs,
        current_holder_entity: currentHolderEntity,
    });
}

const app = buildApp();

beforeEach(() => {
    mockAccountContext = null;
    jest.clearAllMocks();
    shipmentsService.resolveShipmentNextAction.mockReturnValue(null);
});

describe('GET /shipments/:id/view — context.current_holder.entity (SHA-66 enrichment)', () => {
    it('driver holder emits entity.kind=driver with id, full name, phone, and an ISO acquired_at', async () => {
        setActiveAccountContext();
        const driverUserId = '507f1f77bcf86cd799439D01';
        setupViewById({
            shipment: buildShipment({
                current_holder: {
                    holder_type: 'driver',
                    user_id: driverUserId,
                    acquired_at: new Date(ACQUIRED_AT),
                },
            }),
            currentHolderEntity: {
                kind: 'driver',
                id: driverUserId,
                name: 'Layla Driver',
                phone: '+963944000111',
                parent_account: null,
            },
        });

        const response = await request(app).get(`/shipments/${SHIPMENT_ID}/view`);

        expect(response.status).toBe(200);
        const holder = response.body.data.context.current_holder;
        expect(holder.entity).toEqual({
            kind: 'driver',
            id: driverUserId,
            name: 'Layla Driver',
            phone: '+963944000111',
            parent_account: null,
        });
        expect(holder.acquired_at).toBe(ACQUIRED_AT);
    });

    it('location holder emits entity.kind=location with parent_account and no phone', async () => {
        setActiveAccountContext();
        const locationId = '507f1f77bcf86cd799439L01';
        const parentAccountId = '507f1f77bcf86cd799439A01';
        setupViewById({
            shipment: buildShipment({
                current_holder: {
                    holder_type: 'location',
                    account_id: parentAccountId,
                    location_id: locationId,
                    acquired_at: new Date(ACQUIRED_AT),
                },
            }),
            currentHolderEntity: {
                kind: 'location',
                id: locationId,
                name: 'Damascus Branch',
                name_ar: 'فرع دمشق',
                phone: null,
                parent_account: { id: parentAccountId, name: 'Origin Logistics' },
            },
        });

        const response = await request(app).get(`/shipments/${SHIPMENT_ID}/view`);

        expect(response.status).toBe(200);
        const holder = response.body.data.context.current_holder;
        expect(holder.entity).toEqual({
            kind: 'location',
            id: locationId,
            name: 'Damascus Branch',
            phone: null,
            parent_account: { id: parentAccountId, name: 'Origin Logistics' },
        });
    });

    it('location holder in Arabic locale selects the Arabic location name', async () => {
        setActiveAccountContext();
        const locationId = '507f1f77bcf86cd799439L01';
        setupViewById({
            shipment: buildShipment({
                current_holder: {
                    holder_type: 'location',
                    account_id: '507f1f77bcf86cd799439A01',
                    location_id: locationId,
                    acquired_at: new Date(ACQUIRED_AT),
                },
            }),
            currentHolderEntity: {
                kind: 'location',
                id: locationId,
                name: 'Damascus Branch',
                name_ar: 'فرع دمشق',
                phone: null,
                parent_account: { id: '507f1f77bcf86cd799439A01', name: 'Origin Logistics' },
            },
        });

        const response = await request(app)
            .get(`/shipments/${SHIPMENT_ID}/view`)
            .set('Accept-Language', 'ar');

        expect(response.status).toBe(200);
        expect(response.body.data.context.current_holder.entity.name).toBe('فرع دمشق');
    });

    it('account holder emits entity.kind=account with id and name and no phone', async () => {
        setActiveAccountContext();
        setupViewById({
            shipment: buildShipment({
                current_holder: {
                    holder_type: 'account',
                    account_id: ACTIVE_ACCOUNT,
                    acquired_at: new Date(ACQUIRED_AT),
                },
            }),
            currentHolderEntity: {
                kind: 'account',
                id: ACTIVE_ACCOUNT,
                name: 'Origin Logistics',
                phone: null,
                parent_account: null,
            },
        });

        const response = await request(app).get(`/shipments/${SHIPMENT_ID}/view`);

        expect(response.status).toBe(200);
        expect(response.body.data.context.current_holder.entity).toEqual({
            kind: 'account',
            id: ACTIVE_ACCOUNT,
            name: 'Origin Logistics',
            phone: null,
            parent_account: null,
        });
    });

    it('sender holder uses the shipment snapshot for id (contact_id) and phone', async () => {
        setActiveAccountContext();
        setupViewById({
            shipment: buildShipment({
                current_holder: {
                    holder_type: 'sender',
                    acquired_at: new Date(ACQUIRED_AT),
                },
            }),
            currentHolderEntity: {
                kind: 'sender',
                id: '507f1f77bcf86cd799439310',
                name: 'Acme',
                phone: '+963900111222',
                parent_account: null,
            },
        });

        const response = await request(app).get(`/shipments/${SHIPMENT_ID}/view`);

        expect(response.status).toBe(200);
        const entity = response.body.data.context.current_holder.entity;
        expect(entity).toEqual({
            kind: 'sender',
            id: '507f1f77bcf86cd799439310',
            name: 'Acme',
            phone: '+963900111222',
            parent_account: null,
        });
    });

    it('emits entity:null when the holder kind is known but the entity ref could not be resolved', async () => {
        setActiveAccountContext();
        setupViewById({
            shipment: buildShipment({
                current_holder: {
                    holder_type: 'driver',
                    user_id: '507f1f77bcf86cd799439D02',
                    acquired_at: new Date(ACQUIRED_AT),
                },
            }),
            currentHolderEntity: null,
        });

        const response = await request(app).get(`/shipments/${SHIPMENT_ID}/view`);

        expect(response.status).toBe(200);
        const holder = response.body.data.context.current_holder;
        expect(holder).toBeDefined();
        expect(holder.entity).toBeNull();
        expect(holder.acquired_at).toBe(ACQUIRED_AT);
    });

    it('public tracking view (formatShipmentView) is unaffected — no entity / acquired_at fields on the lean holder block', async () => {
        setActiveAccountContext();
        shipmentsService.getShipmentByTrackingId.mockResolvedValue({
            shipment: buildShipment({
                origin_account_id: ACTIVE_ACCOUNT,
                current_account_id: ACTIVE_ACCOUNT,
                current_holder: {
                    holder_type: 'account',
                    account_id: ACTIVE_ACCOUNT,
                    acquired_at: new Date(ACQUIRED_AT),
                },
            }),
            packages: [],
            holder_display_name: 'Origin Logistics',
        });

        const response = await request(app).get('/shipments/by-tracking/123456789012');

        expect(response.status).toBe(200);
        const holder = response.body.data.context.current_holder;
        expect(holder).toBeDefined();
        expect(holder.entity).toBeUndefined();
        expect(holder.acquired_at).toBeUndefined();
    });
});
