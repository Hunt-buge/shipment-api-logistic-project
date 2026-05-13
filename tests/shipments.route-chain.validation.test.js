// Validation contract: direct client-supplied `route_chain` and
// top-level `partner_id` are no longer accepted on shipment create.
// Network routing is selected via `service_route_id` and compiled
// server-side into typed `route_chain.hops[]`.

const express = require('express');
const request = require('supertest');
const { validationResult } = require('express-validator');

const { createShipmentValidation } = require('../src/modules/shipments/shipments.validation');

const ACTIVE_ACCOUNT_ID = '507f1f77bcf86cd7994390aa';

function buildApp() {
    const app = express();
    app.use(express.json());
    app.post(
        '/shipments',
        (req, _res, next) => {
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

describe('createShipmentValidation — forbidden routing inputs', () => {
    let app;
    beforeEach(() => {
        app = buildApp();
    });

    it('rejects a payload that includes top-level route_chain (forbidden field)', async () => {
        const res = await request(app)
            .post('/shipments')
            .send(basePayload({ route_chain: { hops: [] } }));
        expect(res.status).toBe(400);
        const firstError = res.body.errors && res.body.errors[0];
        expect(firstError && firstError.msg).toBe('validation.shipment_forbidden_field');
    });

    it('rejects a payload that includes top-level partner_id (forbidden field)', async () => {
        const res = await request(app)
            .post('/shipments')
            .send(basePayload({ partner_id: '507f1f77bcf86cd799439010' }));
        expect(res.status).toBe(400);
        const firstError = res.body.errors && res.body.errors[0];
        expect(firstError && firstError.msg).toBe('validation.shipment_forbidden_field');
    });

    it('accepts a payload that omits route_chain and partner_id', async () => {
        const res = await request(app).post('/shipments').send(basePayload());
        expect(res.status).toBe(200);
    });
});

describe('createShipmentValidation — service_route_id', () => {
    let app;
    beforeEach(() => {
        app = buildApp();
    });

    it('accepts an optional service_route_id when it is a valid ObjectId', async () => {
        const res = await request(app)
            .post('/shipments')
            .send(basePayload({
                fulfillment_type: 'network',
                service_route_id: '507f1f77bcf86cd799439020',
            }));
        expect(res.status).toBe(200);
    });

    it('rejects a service_route_id that is not an ObjectId', async () => {
        const res = await request(app)
            .post('/shipments')
            .send(basePayload({
                fulfillment_type: 'network',
                service_route_id: 'not-an-id',
            }));
        expect(res.status).toBe(400);
        const firstError = res.body.errors && res.body.errors[0];
        expect(firstError && firstError.msg).toBe('validation.shipment_service_route_id_invalid');
    });
});
