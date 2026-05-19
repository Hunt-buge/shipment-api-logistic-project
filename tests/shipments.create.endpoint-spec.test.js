// POST /shipments — endpoint-level contract for the typed-account
// service-route cut. The validator forbids direct `route_chain` and
// `partner_id`; routing comes from `service_route_id`. Per-layer
// behavior is pinned in dedicated suites:
//   - validator route-chain/partner_id rejection: shipments.route-chain.validation.test.js
//   - service routing semantics:                  shipments.create.routing.service.test.js

const express = require('express');
const request = require('supertest');

let mockLogisticsContext = false;

jest.mock('../src/middleware/auth.middleware', () => (req, res, next) => {
    req.user = { user_id: '507f1f77bcf86cd799439011' };
    next();
});

jest.mock('../src/middleware/requireAccountContext', () => (req, res, next) => {
    if (mockLogisticsContext) {
        req.account = {
            _id: '507f1f77bcf86cd799439055',
            account_type: 'logistics',
            is_active: true,
        };
        req.activeMembership = { _id: '507f1f77bcf86cd799439013', role: 'admin' };
        req.userRoles = [{ account_id: { _id: '507f1f77bcf86cd799439055' }, role: 'admin' }];
    } else {
        req.account = {
            _id: '507f1f77bcf86cd799439012',
            account_type: 'customer',
            is_active: true,
        };
        req.activeMembership = { _id: '507f1f77bcf86cd799439013', role: 'admin' };
        req.userRoles = [{ account_id: { _id: '507f1f77bcf86cd799439012' }, role: 'admin' }];
    }
    next();
});

jest.mock('../src/middleware/requireAccountRoles', () => () => (req, res, next) => next());

jest.mock('../src/modules/shipments/shipments.service', () => ({
    createShipment: jest.fn(),
    generateLabels: jest.fn(),
    getShipmentById: jest.fn(),
    getShipmentByTrackingId: jest.fn(),
    listShipments: jest.fn(),
}));

const shipmentsRoutes = require('../src/modules/shipments/shipments.routes');
const shipmentsService = require('../src/modules/shipments/shipments.service');

const SERVICE_ROUTE_ID = '507f1f77bcf86cd799439700';
const TARGET_ACCOUNT_B = '507f1f77bcf86cd799439101';

function buildApp() {
    const app = express();
    app.use(express.json());
    app.use('/shipments', shipmentsRoutes);
    return app;
}

function buildPayload(overrides = {}) {
    const base = {
        recipient: { name: 'Recipient', phone: '0937654321' },
        from_city_id: '507f1f77bcf86cd799439020',
        to_city_id: '507f1f77bcf86cd799439021',
        delivery_type: 'to_address',
        area: 'Mezzeh',
        package_type_id: '507f1f77bcf86cd799439022',
        package_count: 1,
        is_cod: false,
        cod_amount: 0,
        fulfillment_type: 'private',
    };
    if (mockLogisticsContext) {
        base.sender = { name: 'Sender', phone: '0931234567' };
    }
    return { ...base, ...overrides };
}

function firstErrorMessageKey(body) {
    if (body && typeof body === 'object') {
        if (Array.isArray(body.errors) && body.errors.length > 0) return body.errors[0].message_key;
        if (typeof body.message_key === 'string') return body.message_key;
    }
    return null;
}

function buildShipmentResponseFixture(overrides = {}) {
    return {
        _id: '507f1f77bcf86cd799439030',
        tracking_id: '123456789012',
        sender: { name: 'Sender', phone: '+963931234567' },
        recipient: { name: 'Recipient', phone: '+963937654321' },
        from_city_id: '507f1f77bcf86cd799439020',
        to_city_id: '507f1f77bcf86cd799439021',
        delivery_type: 'to_address',
        handover_method: null,
        collection_location_id: null,
        collection_partner_id: null,
        package_type_id: '507f1f77bcf86cd799439022',
        package_count: 1,
        is_cod: false,
        cod_amount: 0,
        fulfillment_type: 'private',
        origin_account_id: '507f1f77bcf86cd799439012',
        current_account_id: null,
        route_chain: { hops: [] },
        current_status: 'created',
        current_holder: { holder_type: 'account', account_id: '507f1f77bcf86cd799439012' },
        active_assignment: null,
        status_reason_code: null,
        last_event_at: null,
        created_by: '507f1f77bcf86cd799439011',
        ...overrides,
    };
}

function setupCreateMock(shipmentOverrides = {}) {
    shipmentsService.createShipment.mockResolvedValue({
        shipment: buildShipmentResponseFixture(shipmentOverrides),
        packages: [{ package_index: 1, package_tracking_id: '123456789012-01' }],
    });
}

const app = buildApp();

beforeEach(() => {
    mockLogisticsContext = false;
    jest.clearAllMocks();
});

describe('POST /shipments — forbidden top-level routing inputs', () => {
    it('rejects payloads that include planned_account_id with shipment_forbidden_field', async () => {
        const response = await request(app)
            .post('/shipments')
            .send(buildPayload({ planned_account_id: '507f1f77bcf86cd79943900a' }));
        expect(response.status).toBe(400);
        expect(firstErrorMessageKey(response.body)).toBe('validation.shipment_forbidden_field');
        expect(shipmentsService.createShipment).not.toHaveBeenCalled();
    });

    it('rejects direct top-level route_chain with shipment_forbidden_field', async () => {
        const response = await request(app)
            .post('/shipments')
            .send(buildPayload({
                fulfillment_type: 'network',
                route_chain: { hops: [{ index: 0, type: 'account', account_id: TARGET_ACCOUNT_B, status: 'pending' }] },
            }));
        expect(response.status).toBe(400);
        expect(firstErrorMessageKey(response.body)).toBe('validation.shipment_forbidden_field');
        expect(shipmentsService.createShipment).not.toHaveBeenCalled();
    });

    it('rejects direct top-level partner_id with shipment_forbidden_field', async () => {
        const response = await request(app)
            .post('/shipments')
            .send(buildPayload({
                fulfillment_type: 'network',
                partner_id: '507f1f77bcf86cd799439201',
            }));
        expect(response.status).toBe(400);
        expect(firstErrorMessageKey(response.body)).toBe('validation.shipment_forbidden_field');
        expect(shipmentsService.createShipment).not.toHaveBeenCalled();
    });

    it('rejects the retired top-level pickup_location_id field with shipment_forbidden_field', async () => {
        // The recipient-collection field is `collection_location_id`. A
        // stale client payload that still sends `pickup_location_id` must
        // surface a hard reject rather than silently dropping the value.
        const response = await request(app)
            .post('/shipments')
            .send(buildPayload({
                pickup_location_id: '507f1f77bcf86cd799439301',
            }));
        expect(response.status).toBe(400);
        expect(firstErrorMessageKey(response.body)).toBe('validation.shipment_forbidden_field');
        expect(shipmentsService.createShipment).not.toHaveBeenCalled();
    });
});

describe('POST /shipments — customer + private (routing optional)', () => {
    it('accepts a private create with no routing fields', async () => {
        setupCreateMock();
        const response = await request(app).post('/shipments').send(buildPayload());
        expect(response.status).toBe(201);
        expect(shipmentsService.createShipment).toHaveBeenCalledTimes(1);
        const data = response.body.data;
        expect(data.route_chain).toEqual({ hops: [] });
        // Top-level partner_id is retired from the response shape.
        expect(Object.prototype.hasOwnProperty.call(data, 'partner_id')).toBe(false);
    });

    it('accepts a private create that supplies collection_location_id and passes it through to the service', async () => {
        const COLLECTION_LOCATION_ID = '507f1f77bcf86cd799439402';
        setupCreateMock({
            delivery_type: 'collection_location',
            collection_location_id: COLLECTION_LOCATION_ID,
        });
        const response = await request(app).post('/shipments').send(buildPayload({
            delivery_type: 'collection_location',
            collection_location_id: COLLECTION_LOCATION_ID,
        }));
        expect(response.status).toBe(201);
        expect(shipmentsService.createShipment).toHaveBeenCalledTimes(1);
        const passedPayload = shipmentsService.createShipment.mock.calls[0][0];
        expect(passedPayload.collection_location_id).toBe(COLLECTION_LOCATION_ID);
        expect(passedPayload.delivery_type).toBe('collection_location');
        // Old top-level field is not forwarded.
        expect(Object.prototype.hasOwnProperty.call(passedPayload, 'pickup_location_id')).toBe(false);
        const data = response.body.data;
        expect(data.collection_location_id).toBe(COLLECTION_LOCATION_ID);
        expect(data.delivery_type).toBe('collection_location');
        expect(Object.prototype.hasOwnProperty.call(data, 'pickup_location_id')).toBe(false);
    });

    it('exposes collection_partner_id in the response for a partner collection shipment', async () => {
        const COLLECTION_PARTNER_ID = '507f1f77bcf86cd799439403';
        setupCreateMock({
            delivery_type: 'collection_location',
            collection_location_id: null,
            collection_partner_id: COLLECTION_PARTNER_ID,
        });
        const response = await request(app).post('/shipments').send(buildPayload({
            delivery_type: 'collection_location',
        }));
        expect(response.status).toBe(201);
        const data = response.body.data;
        // The approved nullable field is observable in the same response
        // contract as its sibling collection_location_id.
        expect(data.collection_partner_id).toBe(COLLECTION_PARTNER_ID);
        expect(data.collection_location_id).toBeNull();
    });

    it('does not silently drop collection_partner_id: it is present as null when unset', async () => {
        setupCreateMock();
        const response = await request(app).post('/shipments').send(buildPayload());
        expect(response.status).toBe(201);
        const data = response.body.data;
        expect(Object.prototype.hasOwnProperty.call(data, 'collection_partner_id')).toBe(true);
        expect(data.collection_partner_id).toBeNull();
        // Existing sibling behavior is unchanged.
        expect(Object.prototype.hasOwnProperty.call(data, 'collection_location_id')).toBe(true);
        expect(data.collection_location_id).toBeNull();
    });
});

describe('POST /shipments — customer + network (service_route_id required)', () => {
    it('accepts a network payload with a valid service_route_id and handover_method', async () => {
        setupCreateMock({
            fulfillment_type: 'network',
            handover_method: 'drop_off',
            route_chain: {
                hops: [
                    { index: 0, type: 'account', account_id: '507f1f77bcf86cd799439012', status: 'pending' },
                    { index: 1, type: 'account', account_id: TARGET_ACCOUNT_B, status: 'pending' },
                ],
            },
        });
        const response = await request(app)
            .post('/shipments')
            .send(buildPayload({
                fulfillment_type: 'network',
                handover_method: 'drop_off',
                service_route_id: SERVICE_ROUTE_ID,
            }));
        expect(response.status).toBe(201);
        const passedPayload = shipmentsService.createShipment.mock.calls[0][0];
        expect(passedPayload.service_route_id).toBe(SERVICE_ROUTE_ID);
    });

    it('maps shipment_service_route_required from the service to a 400', async () => {
        shipmentsService.createShipment.mockRejectedValueOnce(new Error('shipment_service_route_required'));
        const response = await request(app)
            .post('/shipments')
            .send(buildPayload({ fulfillment_type: 'network', handover_method: 'drop_off' }));
        expect(response.status).toBe(400);
        expect(response.body.message_key).toBe('validation.shipment_service_route_required');
    });

    it('maps shipment_service_route_not_found from the service to a 400', async () => {
        shipmentsService.createShipment.mockRejectedValueOnce(new Error('shipment_service_route_not_found'));
        const response = await request(app)
            .post('/shipments')
            .send(buildPayload({
                fulfillment_type: 'network',
                handover_method: 'drop_off',
                service_route_id: SERVICE_ROUTE_ID,
            }));
        expect(response.status).toBe(400);
        expect(response.body.message_key).toBe('validation.shipment_service_route_not_found');
    });

    it('maps shipment_service_route_unsupported_template from the service to a 400', async () => {
        shipmentsService.createShipment.mockRejectedValueOnce(new Error('shipment_service_route_unsupported_template'));
        const response = await request(app)
            .post('/shipments')
            .send(buildPayload({
                fulfillment_type: 'network',
                handover_method: 'drop_off',
                service_route_id: SERVICE_ROUTE_ID,
            }));
        expect(response.status).toBe(400);
        expect(response.body.message_key).toBe('validation.shipment_service_route_unsupported_template');
    });

    it('maps shipment_service_route_cross_account from the service to a 400', async () => {
        mockLogisticsContext = true;
        shipmentsService.createShipment.mockRejectedValueOnce(new Error('shipment_service_route_cross_account'));
        const response = await request(app)
            .post('/shipments')
            .send(buildPayload({
                fulfillment_type: 'network',
                handover_method: 'drop_off',
                service_route_id: SERVICE_ROUTE_ID,
            }));
        expect(response.status).toBe(400);
        expect(response.body.message_key).toBe('validation.shipment_service_route_cross_account');
    });
});

describe('POST /shipments — logistics context', () => {
    it('accepts a logistics create with no service_route_id (self-handling)', async () => {
        mockLogisticsContext = true;
        setupCreateMock({
            origin_account_id: '507f1f77bcf86cd799439055',
            current_account_id: '507f1f77bcf86cd799439055',
            fulfillment_type: 'network',
            handover_method: null,
            route_chain: { hops: [] },
        });
        const response = await request(app)
            .post('/shipments')
            .send(buildPayload({ fulfillment_type: 'network' }));
        expect(response.status).toBe(201);
    });

    it('accepts a logistics create with a service_route_id', async () => {
        mockLogisticsContext = true;
        setupCreateMock({
            origin_account_id: '507f1f77bcf86cd799439055',
            current_account_id: '507f1f77bcf86cd799439055',
            fulfillment_type: 'network',
            handover_method: null,
            route_chain: {
                hops: [{ index: 0, type: 'account', account_id: TARGET_ACCOUNT_B, status: 'pending' }],
            },
        });
        const response = await request(app)
            .post('/shipments')
            .send(buildPayload({
                fulfillment_type: 'network',
                service_route_id: SERVICE_ROUTE_ID,
            }));
        expect(response.status).toBe(201);
        const passedPayload = shipmentsService.createShipment.mock.calls[0][0];
        expect(passedPayload.service_route_id).toBe(SERVICE_ROUTE_ID);
    });
});
