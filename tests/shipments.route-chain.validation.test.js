// Validation contract tests for the route_chain + partner_id Phase 1 cut.
// Focuses on the request validators, not the schema-level invariants
// (covered in shipments.model.v3-contract.test.js).

const express = require('express');
const request = require('supertest');
const { validationResult } = require('express-validator');

const { createShipmentValidation } = require('../src/modules/shipments/shipments.validation');
const { SHIPMENT_ROUTE_CHAIN_MAX_HOPS } = require('../src/modules/shipments/shipment_lifecycle.constants');

const ACTIVE_ACCOUNT_ID = '507f1f77bcf86cd7994390aa';

function buildApp() {
    const app = express();
    app.use(express.json());
    app.post(
        '/shipments',
        (req, _res, next) => {
            // Mimic the auth/account-context middleware so the create
            // validator's req.account references resolve.
            req.account = { _id: ACTIVE_ACCOUNT_ID, account_type: 'logistics', is_active: true };
            next();
        },
        ...createShipmentValidation,
        (req, res) => {
            const errors = validationResult(req);
            if (!errors.isEmpty()) {
                return res.status(400).json({ errors: errors.array() });
            }
            return res.status(200).json({ ok: true });
        }
    );
    return app;
}

function basePayload(overrides = {}) {
    return {
        sender: { name: 'Sender', phone: '+963900000001' },
        recipient: { name: 'Recipient', phone: '+963900000002' },
        from_city_id: '507f1f77bcf86cd799439001',
        to_city_id: '507f1f77bcf86cd799439002',
        delivery_type: 'to_address',
        area: 'Mezzeh',
        package_type_id: '507f1f77bcf86cd799439003',
        package_count: 1,
        is_cod: false,
        fulfillment_type: 'private',
        origin_account_id: ACTIVE_ACCOUNT_ID,
        ...overrides,
    };
}

function firstErrorKey(res) {
    return res.body && res.body.errors && res.body.errors.length > 0 ? res.body.errors[0].msg : null;
}

describe('createShipmentValidation — route_chain', () => {
    let app;
    beforeAll(() => {
        app = buildApp();
    });

    it('accepts a payload with no route_chain and no partner_id', async () => {
        const res = await request(app).post('/shipments').send(basePayload());
        expect(res.status).toBe(200);
    });

    it('accepts a payload with route_chain.hops = [] and partner_id = null', async () => {
        const res = await request(app)
            .post('/shipments')
            .send(basePayload({ route_chain: { hops: [] }, partner_id: null }));
        expect(res.status).toBe(200);
    });

    it('accepts an explicit route_chain: null (no account-backed routing)', async () => {
        const res = await request(app)
            .post('/shipments')
            .send(basePayload({ route_chain: null }));
        expect(res.status).toBe(200);
    });

    it('accepts a single active hop within bounds', async () => {
        const res = await request(app)
            .post('/shipments')
            .send(basePayload({
                route_chain: {
                    hops: [{ index: 0, account_id: '507f1f77bcf86cd79943900a', status: 'active' }],
                },
            }));
        expect(res.status).toBe(200);
    });

    it('accepts a chain with one active and one pending hop', async () => {
        const res = await request(app)
            .post('/shipments')
            .send(basePayload({
                route_chain: {
                    hops: [
                        { index: 0, account_id: '507f1f77bcf86cd79943900a', status: 'active' },
                        { index: 1, account_id: '507f1f77bcf86cd79943900b', status: 'pending' },
                    ],
                },
            }));
        expect(res.status).toBe(200);
    });

    it('rejects more hops than SHIPMENT_ROUTE_CHAIN_MAX_HOPS', async () => {
        const hops = [];
        for (let i = 0; i <= SHIPMENT_ROUTE_CHAIN_MAX_HOPS; i += 1) {
            hops.push({ index: i, account_id: '507f1f77bcf86cd79943900a', status: 'pending' });
        }
        const res = await request(app).post('/shipments').send(basePayload({ route_chain: { hops } }));
        expect(res.status).toBe(400);
        expect(firstErrorKey(res)).toBe('validation.shipment_route_chain_too_many_hops');
    });

    it('rejects an invalid hop status', async () => {
        const res = await request(app)
            .post('/shipments')
            .send(basePayload({
                route_chain: {
                    hops: [{ index: 0, account_id: '507f1f77bcf86cd79943900a', status: 'bogus' }],
                },
            }));
        expect(res.status).toBe(400);
        expect(firstErrorKey(res)).toBe('validation.shipment_route_chain_status_invalid');
    });

    it('rejects multiple active hops', async () => {
        const res = await request(app)
            .post('/shipments')
            .send(basePayload({
                route_chain: {
                    hops: [
                        { index: 0, account_id: '507f1f77bcf86cd79943900a', status: 'active' },
                        { index: 1, account_id: '507f1f77bcf86cd79943900b', status: 'active' },
                    ],
                },
            }));
        expect(res.status).toBe(400);
        expect(firstErrorKey(res)).toBe('validation.shipment_route_chain_active_singleton_violation');
    });

    it('rejects a hop with an invalid account_id', async () => {
        const res = await request(app)
            .post('/shipments')
            .send(basePayload({
                route_chain: {
                    hops: [{ index: 0, account_id: 'not-a-mongo-id', status: 'active' }],
                },
            }));
        expect(res.status).toBe(400);
        expect(firstErrorKey(res)).toBe('validation.shipment_route_chain_hop_account_invalid');
    });

    it('rejects duplicate hop indexes', async () => {
        const res = await request(app)
            .post('/shipments')
            .send(basePayload({
                route_chain: {
                    hops: [
                        { index: 0, account_id: '507f1f77bcf86cd79943900a', status: 'active' },
                        { index: 0, account_id: '507f1f77bcf86cd79943900b', status: 'pending' },
                    ],
                },
            }));
        expect(res.status).toBe(400);
        expect(firstErrorKey(res)).toBe('validation.shipment_route_chain_hop_index_invalid');
    });

    it('rejects a hop with a negative index', async () => {
        const res = await request(app)
            .post('/shipments')
            .send(basePayload({
                route_chain: {
                    hops: [{ index: -1, account_id: '507f1f77bcf86cd79943900a', status: 'active' }],
                },
            }));
        expect(res.status).toBe(400);
        expect(firstErrorKey(res)).toBe('validation.shipment_route_chain_hop_index_invalid');
    });

    it('rejects an unknown route_chain field', async () => {
        const res = await request(app)
            .post('/shipments')
            .send(basePayload({ route_chain: { hops: [], max_hops: 10 } }));
        expect(res.status).toBe(400);
        expect(firstErrorKey(res)).toBe('validation.shipment_route_chain_invalid');
    });

    it('rejects an unknown hop field', async () => {
        const res = await request(app)
            .post('/shipments')
            .send(basePayload({
                route_chain: {
                    hops: [{ index: 0, account_id: '507f1f77bcf86cd79943900a', status: 'active', extra: 'nope' }],
                },
            }));
        expect(res.status).toBe(400);
        expect(firstErrorKey(res)).toBe('validation.shipment_route_chain_invalid');
    });

    it('rejects route_chain: {} (missing hops)', async () => {
        const res = await request(app)
            .post('/shipments')
            .send(basePayload({ route_chain: {} }));
        expect(res.status).toBe(400);
        expect(firstErrorKey(res)).toBe('validation.shipment_route_chain_invalid');
    });

    it('rejects route_chain: { hops: null }', async () => {
        const res = await request(app)
            .post('/shipments')
            .send(basePayload({ route_chain: { hops: null } }));
        expect(res.status).toBe(400);
        expect(firstErrorKey(res)).toBe('validation.shipment_route_chain_invalid');
    });

    it('rejects route_chain: { hops: <non-array> }', async () => {
        const res = await request(app)
            .post('/shipments')
            .send(basePayload({ route_chain: { hops: 'not-an-array' } }));
        expect(res.status).toBe(400);
        expect(firstErrorKey(res)).toBe('validation.shipment_route_chain_invalid');
    });

    it('rejects out-of-order hop indexes (e.g. [{index:1},{index:0}])', async () => {
        const res = await request(app)
            .post('/shipments')
            .send(basePayload({
                route_chain: {
                    hops: [
                        { index: 1, account_id: '507f1f77bcf86cd79943900a', status: 'active' },
                        { index: 0, account_id: '507f1f77bcf86cd79943900b', status: 'pending' },
                    ],
                },
            }));
        expect(res.status).toBe(400);
        expect(firstErrorKey(res)).toBe('validation.shipment_route_chain_hop_index_invalid');
    });

    it('rejects gapped hop indexes (e.g. [{index:0},{index:2}])', async () => {
        const res = await request(app)
            .post('/shipments')
            .send(basePayload({
                route_chain: {
                    hops: [
                        { index: 0, account_id: '507f1f77bcf86cd79943900a', status: 'active' },
                        { index: 2, account_id: '507f1f77bcf86cd79943900b', status: 'pending' },
                    ],
                },
            }));
        expect(res.status).toBe(400);
        expect(firstErrorKey(res)).toBe('validation.shipment_route_chain_hop_index_invalid');
    });

    it('rejects a chain that does not start at index 0 (e.g. [{index:1}])', async () => {
        const res = await request(app)
            .post('/shipments')
            .send(basePayload({
                route_chain: {
                    hops: [{ index: 1, account_id: '507f1f77bcf86cd79943900a', status: 'active' }],
                },
            }));
        expect(res.status).toBe(400);
        expect(firstErrorKey(res)).toBe('validation.shipment_route_chain_hop_index_invalid');
    });
});

describe('createShipmentValidation — partner_id', () => {
    let app;
    beforeAll(() => {
        app = buildApp();
    });

    it('accepts a valid partner_id alone (local/off-platform routing)', async () => {
        const res = await request(app)
            .post('/shipments')
            .send(basePayload({ partner_id: '507f1f77bcf86cd79943900c' }));
        expect(res.status).toBe(200);
    });

    it('accepts partner_id alongside a route_chain (coexistence at shape level)', async () => {
        // Shape-level allow; service layer validates the linked-account/
        // traceability rule.
        const res = await request(app)
            .post('/shipments')
            .send(basePayload({
                partner_id: '507f1f77bcf86cd79943900c',
                route_chain: {
                    hops: [{ index: 0, account_id: '507f1f77bcf86cd79943900a', status: 'active' }],
                },
            }));
        expect(res.status).toBe(200);
    });

    it('accepts partner_id = null', async () => {
        const res = await request(app)
            .post('/shipments')
            .send(basePayload({ partner_id: null }));
        expect(res.status).toBe(200);
    });

    it('rejects an invalid partner_id', async () => {
        const res = await request(app)
            .post('/shipments')
            .send(basePayload({ partner_id: 'not-a-mongo-id' }));
        expect(res.status).toBe(400);
        expect(firstErrorKey(res)).toBe('validation.shipment_routing_partner_invalid');
    });
});

describe('createShipmentValidation — planned_account_id is forbidden', () => {
    let app;
    beforeAll(() => {
        app = buildApp();
    });

    it('rejects a payload that includes planned_account_id', async () => {
        const res = await request(app)
            .post('/shipments')
            .send(basePayload({ planned_account_id: '507f1f77bcf86cd79943900a' }));
        expect(res.status).toBe(400);
        expect(firstErrorKey(res)).toBe('validation.shipment_forbidden_field');
    });
});

describe('createShipmentValidation — pickup_location_id is concrete-and-optional', () => {
    let app;
    beforeAll(() => {
        app = buildApp();
    });

    it('accepts pickup_location delivery without pickup_location_id (local-partner pickup is allowed)', async () => {
        const res = await request(app)
            .post('/shipments')
            .send(basePayload({ delivery_type: 'pickup_location' }));
        expect(res.status).toBe(200);
    });

    it('accepts pickup_location_id = null', async () => {
        const res = await request(app)
            .post('/shipments')
            .send(basePayload({ delivery_type: 'pickup_location', pickup_location_id: null }));
        expect(res.status).toBe(200);
    });

    it('rejects a malformed pickup_location_id', async () => {
        const res = await request(app)
            .post('/shipments')
            .send(basePayload({ delivery_type: 'pickup_location', pickup_location_id: 'nope' }));
        expect(res.status).toBe(400);
        expect(firstErrorKey(res)).toBe('validation.location_id_invalid');
    });
});
