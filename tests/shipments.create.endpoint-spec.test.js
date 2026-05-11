// POST /shipments — endpoint-level Phase 3 contract.
//
// This spec exercises the full route stack (auth + account context + role
// gate + validator + controller -> service mock) for the v3 route_chain era.
// Per-layer behavior is pinned in dedicated suites:
//   - shape/bounds/active-singleton: shipments.route-chain.validation.test.js
//   - service routing semantics:     shipments.create.routing.service.test.js
//   - response shape:                shipments.response-shape.test.js
//
// This file proves end-to-end that:
//   - planned_account_id is rejected at the validator (forbidden field)
//   - customer + network requires explicit route_chain or partner_id
//   - customer + private accepts empty routing
//   - logistics may create with or without route_chain
//   - response surfaces route_chain + partner_id and never planned_account_id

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

const HOP_ACCOUNT_ID = '507f1f77bcf86cd799439101';
const PARTNER_ID = '507f1f77bcf86cd799439201';

function buildApp() {
    const app = express();
    app.use(express.json());
    app.use('/shipments', shipmentsRoutes);
    return app;
}

function buildPayload(overrides = {}) {
    // Customer-create plan Slice 2: customer accounts must not submit
    // `sender` — the backend derives it from the active account origin
    // location resolver. Default to the customer account context (the
    // middleware mock falls back to customer); only include `sender` for
    // logistics-context tests so the validator does not reject it as
    // forbidden. Test bodies that want to assert the customer-rejection
    // path supply `sender` via `overrides`.
    const base = {
        recipient: { name: 'Recipient', phone: '0937654321' },
        from_city_id: '507f1f77bcf86cd799439020',
        to_city_id: '507f1f77bcf86cd799439021',
        delivery_type: 'to_address',
        // `area` is validator-required for to_address delivery_type.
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

// validateRequest emits { message: 'validation_failed', errors: [{message_key,...}] }
// for validator failures and the controller's handleShipmentError emits
// { message_key: '...' } for service rejections. Both shapes are tested
// below — this helper hides the difference.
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
        pickup_location_id: null,
        package_type_id: '507f1f77bcf86cd799439022',
        package_count: 1,
        is_cod: false,
        cod_amount: 0,
        fulfillment_type: 'private',
        origin_account_id: '507f1f77bcf86cd799439012',
        current_account_id: null,
        route_chain: { hops: [] },
        partner_id: null,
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

describe('POST /shipments — planned_account_id is forbidden', () => {
    it('rejects payloads that include planned_account_id with shipment_forbidden_field', async () => {
        const response = await request(app)
            .post('/shipments')
            .send(buildPayload({ planned_account_id: '507f1f77bcf86cd79943900a' }));

        expect(response.status).toBe(400);
        // The validator's forbidden-field guard maps to shipment_forbidden_field.
        expect(firstErrorMessageKey(response.body)).toBe('validation.shipment_forbidden_field');
        expect(shipmentsService.createShipment).not.toHaveBeenCalled();
    });
});

describe('POST /shipments — customer + private (routing optional)', () => {
    it('accepts a private create with neither route_chain nor partner_id', async () => {
        setupCreateMock();
        const response = await request(app).post('/shipments').send(buildPayload());

        expect(response.status).toBe(201);
        expect(shipmentsService.createShipment).toHaveBeenCalledTimes(1);
        const data = response.body.data;
        expect(data.route_chain).toEqual({ hops: [] });
        expect(data.partner_id).toBeNull();
        expect(Object.prototype.hasOwnProperty.call(data, 'planned_account_id')).toBe(false);
    });

    it('accepts an explicit route_chain: null on private create', async () => {
        setupCreateMock();
        const response = await request(app)
            .post('/shipments')
            .send(buildPayload({ route_chain: null }));

        expect(response.status).toBe(201);
    });
});

describe('POST /shipments — customer + network (routing required)', () => {
    it('rejects a network payload with neither route_chain nor partner_id (shipment_routing_required)', async () => {
        shipmentsService.createShipment.mockRejectedValueOnce(new Error('shipment_routing_required'));
        const response = await request(app)
            .post('/shipments')
            .send(buildPayload({ fulfillment_type: 'network', handover_method: 'drop_off' }));

        expect(response.status).toBe(400);
        expect(firstErrorMessageKey(response.body)).toBe('validation.shipment_routing_required');
    });

    it('accepts a network payload with an account-backed route_chain', async () => {
        setupCreateMock({
            fulfillment_type: 'network',
            route_chain: {
                hops: [{ index: 0, account_id: HOP_ACCOUNT_ID, status: 'pending' }],
            },
        });
        const response = await request(app)
            .post('/shipments')
            .send(buildPayload({
                fulfillment_type: 'network',
                handover_method: 'drop_off',
                route_chain: {
                    hops: [{ index: 0, account_id: HOP_ACCOUNT_ID, status: 'pending' }],
                },
            }));

        expect(response.status).toBe(201);
        const data = response.body.data;
        expect(data.route_chain.hops).toEqual([
            { index: 0, account_id: HOP_ACCOUNT_ID, status: 'pending' },
        ]);
        expect(data.partner_id).toBeNull();
        expect(Object.prototype.hasOwnProperty.call(data, 'planned_account_id')).toBe(false);
    });

    it('accepts a network payload with a local partner_id alone', async () => {
        setupCreateMock({
            fulfillment_type: 'network',
            partner_id: PARTNER_ID,
        });
        const response = await request(app)
            .post('/shipments')
            .send(buildPayload({
                fulfillment_type: 'network',
                handover_method: 'drop_off',
                partner_id: PARTNER_ID,
            }));

        expect(response.status).toBe(201);
        const data = response.body.data;
        expect(data.partner_id).toBe(PARTNER_ID);
        expect(data.route_chain).toEqual({ hops: [] });
        expect(Object.prototype.hasOwnProperty.call(data, 'planned_account_id')).toBe(false);
    });

    it('accepts a network payload with both partner_id and route_chain (shape-level allowed; service validates linked_account_id match)', async () => {
        setupCreateMock({
            fulfillment_type: 'network',
            partner_id: PARTNER_ID,
            route_chain: {
                hops: [{ index: 0, account_id: HOP_ACCOUNT_ID, status: 'pending' }],
            },
        });
        const response = await request(app)
            .post('/shipments')
            .send(buildPayload({
                fulfillment_type: 'network',
                handover_method: 'drop_off',
                partner_id: PARTNER_ID,
                route_chain: {
                    hops: [{ index: 0, account_id: HOP_ACCOUNT_ID, status: 'pending' }],
                },
            }));

        expect(response.status).toBe(201);
    });

    it('maps shipment_partner_route_chain_conflict from the service to a 400', async () => {
        shipmentsService.createShipment.mockRejectedValueOnce(new Error('shipment_partner_route_chain_conflict'));
        const response = await request(app)
            .post('/shipments')
            .send(buildPayload({
                fulfillment_type: 'network',
                handover_method: 'drop_off',
                partner_id: PARTNER_ID,
                route_chain: {
                    hops: [{ index: 0, account_id: HOP_ACCOUNT_ID, status: 'pending' }],
                },
            }));

        expect(response.status).toBe(400);
        expect(firstErrorMessageKey(response.body)).toBe('validation.shipment_partner_route_chain_conflict');
    });

    it('maps shipment_pickup_location_local_partner_forbidden from the service to a 400', async () => {
        shipmentsService.createShipment.mockRejectedValueOnce(new Error('shipment_pickup_location_local_partner_forbidden'));
        const response = await request(app)
            .post('/shipments')
            .send(buildPayload({
                fulfillment_type: 'network',
                handover_method: 'drop_off',
                delivery_type: 'pickup_location',
                area: undefined,
                partner_id: PARTNER_ID,
                pickup_location_id: '507f1f77bcf86cd799439601',
            }));

        expect(response.status).toBe(400);
        expect(firstErrorMessageKey(response.body))
            .toBe('validation.shipment_pickup_location_local_partner_forbidden');
    });
});

// Customer network handover_method is required at the wire layer:
// the validator rejects an omitted value with
// `validation.shipment_handover_method_invalid` BEFORE the controller
// reaches the service, so `shipmentsService.createShipment` never runs.
describe('POST /shipments — customer + network handover_method validator', () => {
    it('rejects a customer + network payload that omits handover_method even when routing is valid', async () => {
        const response = await request(app)
            .post('/shipments')
            .send(buildPayload({
                fulfillment_type: 'network',
                // handover_method intentionally omitted
                partner_id: PARTNER_ID,
            }));

        expect(response.status).toBe(400);
        expect(firstErrorMessageKey(response.body)).toBe(
            'validation.shipment_handover_method_invalid',
        );
        // Wire-layer guard: the service must not be reached.
        expect(shipmentsService.createShipment).not.toHaveBeenCalled();
    });

    it('rejects a customer + network payload whose handover_method is an unsupported enum value', async () => {
        const response = await request(app)
            .post('/shipments')
            .send(buildPayload({
                fulfillment_type: 'network',
                handover_method: 'teleport',
                partner_id: PARTNER_ID,
            }));

        expect(response.status).toBe(400);
        expect(firstErrorMessageKey(response.body)).toBe(
            'validation.shipment_handover_method_invalid',
        );
        expect(shipmentsService.createShipment).not.toHaveBeenCalled();
    });
});

describe('POST /shipments — logistics admin context', () => {
    it('accepts a logistics create with no route_chain and no partner_id (logistics handles itself)', async () => {
        mockLogisticsContext = true;
        setupCreateMock({
            origin_account_id: '507f1f77bcf86cd799439055',
            fulfillment_type: 'network',
            route_chain: { hops: [] },
            partner_id: null,
        });
        const response = await request(app)
            .post('/shipments')
            .send(buildPayload({
                fulfillment_type: 'network',
                handover_method: undefined,
                origin_account_id: '507f1f77bcf86cd799439055',
            }));

        expect(response.status).toBe(201);
        expect(response.body.data.route_chain).toEqual({ hops: [] });
        expect(response.body.data.partner_id).toBeNull();
    });

    it('accepts a logistics create with an account-backed route_chain', async () => {
        mockLogisticsContext = true;
        const hops = [{ index: 0, account_id: HOP_ACCOUNT_ID, status: 'active' }];
        setupCreateMock({
            origin_account_id: '507f1f77bcf86cd799439055',
            fulfillment_type: 'network',
            route_chain: { hops },
        });
        const response = await request(app)
            .post('/shipments')
            .send(buildPayload({
                fulfillment_type: 'network',
                handover_method: undefined,
                origin_account_id: '507f1f77bcf86cd799439055',
                route_chain: { hops },
            }));

        expect(response.status).toBe(201);
        expect(response.body.data.route_chain.hops).toEqual(hops);
    });
});

describe('POST /shipments — service-side route_chain hop / partner errors map cleanly', () => {
    const errorCases = [
        ['shipment_route_chain_hop_account_not_found', 'validation.shipment_route_chain_hop_account_not_found'],
        ['shipment_route_chain_hop_account_inactive', 'validation.shipment_route_chain_hop_account_inactive'],
        ['shipment_route_chain_hop_account_not_logistics', 'validation.shipment_route_chain_hop_account_not_logistics'],
        ['shipment_routing_partner_not_found', 'validation.shipment_routing_partner_not_found'],
        ['shipment_routing_partner_inactive', 'validation.shipment_routing_partner_inactive'],
        ['shipment_coverage_ship_from_not_allowed', 'validation.shipment_coverage_ship_from_not_allowed'],
        ['shipment_coverage_deliver_to_not_allowed', 'validation.shipment_coverage_deliver_to_not_allowed'],
    ];
    it.each(errorCases)('maps service error %s to %s with 400', async (serviceError, wireKey) => {
        shipmentsService.createShipment.mockRejectedValueOnce(new Error(serviceError));
        const response = await request(app)
            .post('/shipments')
            .send(buildPayload({
                fulfillment_type: 'network',
                handover_method: 'drop_off',
                route_chain: { hops: [{ index: 0, account_id: HOP_ACCOUNT_ID, status: 'pending' }] },
            }));

        expect(response.status).toBe(400);
        expect(firstErrorMessageKey(response.body)).toBe(wireKey);
    });
});

describe('POST /shipments — response shape never leaks planned_account_id', () => {
    it('payload-shape sanity: serialized response has no planned_account_id anywhere', async () => {
        setupCreateMock();
        const response = await request(app).post('/shipments').send(buildPayload());

        expect(response.status).toBe(201);
        expect(JSON.stringify(response.body)).not.toMatch(/planned_account_id/);
    });
});

// Slice 2 of the Default Location plan: shipment-create derives or
// matches `from_city_id` against the active member's default location.
// At the endpoint level we pin three things:
//   1. The validator now allows `from_city_id` to be omitted (service
//      mock decides what happens next).
//   2. Empty string `from_city_id: ""` is still rejected by the
//      validator (no `checkFalsy`), surfacing the existing
//      `validation.from_city_id_invalid` key.
//   3. Each service-level location-named error round-trips to its
//      expected wire `message_key` through `mapCreateErrors`.
describe('POST /shipments — Slice 2 from_city_id contract', () => {
    it('validator allows from_city_id to be omitted (backend derives in the service layer)', async () => {
        setupCreateMock();
        const payload = buildPayload();
        delete payload.from_city_id;

        const response = await request(app).post('/shipments').send(payload);

        expect(response.status).toBe(201);
        expect(shipmentsService.createShipment).toHaveBeenCalledTimes(1);
    });

    it('validator rejects from_city_id: "" with validation.from_city_id_invalid (no checkFalsy)', async () => {
        const response = await request(app)
            .post('/shipments')
            .send(buildPayload({ from_city_id: '' }));

        expect(response.status).toBe(400);
        expect(firstErrorMessageKey(response.body)).toBe('validation.from_city_id_invalid');
        expect(shipmentsService.createShipment).not.toHaveBeenCalled();
    });

    const errorCases = [
        ['member_default_location_required', 'validation.member_default_location_required'],
        ['member_default_location_invalid_or_inactive', 'validation.member_default_location_invalid_or_inactive'],
        ['member_default_location_account_mismatch', 'validation.member_default_location_account_mismatch'],
        ['member_default_location_destination_invalid', 'validation.member_default_location_destination_invalid'],
        ['shipment_from_city_id_required', 'validation.shipment_from_city_id_required'],
        ['shipment_from_city_id_member_default_location_mismatch', 'validation.shipment_from_city_id_member_default_location_mismatch'],
        ['from_city_id_invalid', 'validation.from_city_id_invalid'],
    ];
    it.each(errorCases)('maps service error %s to %s with 400', async (serviceError, wireKey) => {
        shipmentsService.createShipment.mockRejectedValueOnce(new Error(serviceError));
        const response = await request(app).post('/shipments').send(buildPayload());

        expect(response.status).toBe(400);
        expect(firstErrorMessageKey(response.body)).toBe(wireKey);
    });

    // Regression: shipment-create endpoint must not produce the retired
    // ship-from-city wire keys. If the service throws those names —
    // it should not, since Slice 2 stopped using them — the controller
    // must NOT map them to a wire key, falling through to the generic
    // shipment_operation_failed instead of a stable wire-facing alias.
    const retiredCases = [
        'shipment_member_default_ship_from_city_required',
        'shipment_member_default_ship_from_city_invalid_or_inactive',
        'shipment_from_city_context_mismatch',
    ];
    it.each(retiredCases)('does not map retired error %s to its old wire key', async (serviceError) => {
        shipmentsService.createShipment.mockRejectedValueOnce(new Error(serviceError));
        const response = await request(app).post('/shipments').send(buildPayload());

        expect(response.status).toBe(400);
        expect(firstErrorMessageKey(response.body)).not.toMatch(/shipment_member_default_ship_from_city|shipment_from_city_context_mismatch/);
        // Falls through to the generic operation-failed bucket because
        // mapCreateErrors no longer recognizes these names.
        expect(firstErrorMessageKey(response.body)).toBe('validation.shipment_operation_failed');
    });
});

// Customer-create plan Slice 2: account-type-aware sender validation.
//   * customer accounts MUST NOT submit `sender`. Supplied sender is
//     rejected at the validator with shipment_sender_forbidden_for_account_origin.
//   * logistics accounts still require `sender` (existing contract).
//   * each new service-level Slice 2 error round-trips to its wire key
//     via mapCreateErrors.
describe('POST /shipments — Slice 2 sender contract', () => {
    it('customer create without sender passes validation through to the service', async () => {
        setupCreateMock();
        const payload = buildPayload();
        // Default mock context is customer; buildPayload() omits sender
        // for customer context. Sanity-check the helper.
        expect(payload.sender).toBeUndefined();

        const response = await request(app).post('/shipments').send(payload);

        expect(response.status).toBe(201);
        expect(shipmentsService.createShipment).toHaveBeenCalledTimes(1);
    });

    it('customer create with sender is rejected by the validator with shipment_sender_forbidden_for_account_origin', async () => {
        const response = await request(app)
            .post('/shipments')
            .send(buildPayload({ sender: { name: 'Spoofed', phone: '0931234567' } }));

        expect(response.status).toBe(400);
        expect(firstErrorMessageKey(response.body)).toBe('validation.shipment_sender_forbidden_for_account_origin');
        expect(shipmentsService.createShipment).not.toHaveBeenCalled();
    });

    it('customer create with `sender: null` is rejected by the validator (review fix P2)', async () => {
        // Property presence — even with `null` value — counts as a
        // supplied sender. The validator must reject it the same way it
        // rejects a sender object, because `null` carries the same
        // spoof-attempt semantic as a fabricated person snapshot.
        const response = await request(app)
            .post('/shipments')
            .send(buildPayload({ sender: null }));

        expect(response.status).toBe(400);
        expect(firstErrorMessageKey(response.body)).toBe('validation.shipment_sender_forbidden_for_account_origin');
        expect(shipmentsService.createShipment).not.toHaveBeenCalled();
    });

    it('logistics create without sender still fails with the existing sender_required validator', async () => {
        mockLogisticsContext = true;
        const payload = buildPayload({ origin_account_id: '507f1f77bcf86cd799439055', fulfillment_type: 'network', handover_method: undefined });
        delete payload.sender;

        const response = await request(app).post('/shipments').send(payload);

        expect(response.status).toBe(400);
        expect(firstErrorMessageKey(response.body)).toBe('validation.sender_required');
        expect(shipmentsService.createShipment).not.toHaveBeenCalled();
    });

    const sliceErrorCases = [
        ['shipment_origin_location_required', 'validation.shipment_origin_location_required'],
        ['shipment_origin_location_ambiguous', 'validation.shipment_origin_location_ambiguous'],
        ['shipment_origin_location_destination_invalid', 'validation.shipment_origin_location_destination_invalid'],
        ['shipment_origin_location_phone_required', 'validation.shipment_origin_location_phone_required'],
        ['shipment_from_city_id_origin_location_mismatch', 'validation.shipment_from_city_id_origin_location_mismatch'],
        ['shipment_sender_forbidden_for_account_origin', 'validation.shipment_sender_forbidden_for_account_origin'],
        // Slice 6 P1 fix — customer current_account_id forbidden contract.
        // The route validator accepts the field shape (optional MongoId,
        // shared with the logistics admin path), so the rejection lives
        // in the service and is round-tripped by `mapCreateErrors`.
        ['shipment_current_account_id_forbidden_for_account_origin', 'validation.shipment_current_account_id_forbidden_for_account_origin'],
    ];
    it.each(sliceErrorCases)('maps service error %s to %s with 400', async (serviceError, wireKey) => {
        shipmentsService.createShipment.mockRejectedValueOnce(new Error(serviceError));
        const response = await request(app).post('/shipments').send(buildPayload());

        expect(response.status).toBe(400);
        expect(firstErrorMessageKey(response.body)).toBe(wireKey);
    });
});

// Slice 6 P1 fix — when a customer payload carries the forbidden
// `current_account_id`, the request reaches the service (validator
// accepts the optional MongoId), the service rejects with the new
// service-level error, and the controller surfaces the wire key.
// Unlike sender-forbidden (validator-level), this rejection is service-
// owned so the test asserts that the request gets through validation
// but `shipmentsService.createShipment` IS reached and throws.
describe('POST /shipments — Slice 6 customer current_account_id contract', () => {
    it('a customer payload that supplies current_account_id is rejected end-to-end with the new wire key', async () => {
        shipmentsService.createShipment.mockRejectedValueOnce(
            new Error('shipment_current_account_id_forbidden_for_account_origin'),
        );

        const response = await request(app)
            .post('/shipments')
            .send(buildPayload({ current_account_id: '507f1f77bcf86cd799439077' }));

        expect(response.status).toBe(400);
        expect(firstErrorMessageKey(response.body)).toBe(
            'validation.shipment_current_account_id_forbidden_for_account_origin',
        );
        // Service is reached because the validator owns the optional
        // MongoId shape only — the customer-vs-logistics rule is the
        // service's responsibility (mirrors how the from-city / origin-
        // account guards are enforced).
        expect(shipmentsService.createShipment).toHaveBeenCalledTimes(1);
    });
});
