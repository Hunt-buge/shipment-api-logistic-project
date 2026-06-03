const express = require('express');
const request = require('supertest');

jest.mock('../src/middleware/auth.middleware', () => (req, res, next) => {
    req.user = { user_id: '507f1f77bcf86cd799439999' };
    next();
});

// Availability endpoint depends on requireAccountContext + requireAccountRoles.
jest.mock('../src/middleware/requireAccountContext', () => (req, res, next) => {
    req.account = { _id: '507f1f77bcf86cd799439001' };
    req.userRoles = [];
    next();
});
jest.mock('../src/middleware/requireAccountRoles', () => () => (req, res, next) => next());

jest.mock('../src/modules/service_routes/service_routes.service', () => ({
    createRoute: jest.fn(),
    listRoutesForAccount: jest.fn(),
    listRoutesForDisplay: jest.fn(),
    getRouteById: jest.fn(),
    updateRoute: jest.fn(),
    deactivateRoute: jest.fn(),
    listAvailability: jest.fn(),
}));

const serviceRoutesService = require('../src/modules/service_routes/service_routes.service');
const serviceRoutesRoutes = require('../src/modules/service_routes/service_routes.routes');

function buildApp() {
    const app = express();
    app.use(express.json());
    app.use('/service-routes', serviceRoutesRoutes);
    return app;
}

const ROUTE_ID = '507f1f77bcf86cd799430020';
const OWNER_LOCATION = '507f1f77bcf86cd799430002';
const TARGET_ACCOUNT = '507f1f77bcf86cd799430005';
const TO_CITY = '507f1f77bcf86cd799430004';
const FROM_CITY = '507f1f77bcf86cd799430003';
const OWNER_ACCOUNT = '507f1f77bcf86cd799430001';

const MOCK_ROUTE = {
    _id: ROUTE_ID,
    origin_location_id: OWNER_LOCATION,
    destination_city_id: TO_CITY,
    hops: [{ index: 0, type: 'account', account_id: TARGET_ACCOUNT }],
    is_active: true,
    created_by: '507f1f77bcf86cd799439999',
    created_at: new Date('2026-05-12T00:00:00Z'),
    updated_at: new Date('2026-05-12T00:00:00Z'),
};

describe('Service routes endpoint requirements (spec suite)', () => {
    let app;

    beforeEach(() => {
        app = buildApp();
        jest.clearAllMocks();
        serviceRoutesService.createRoute.mockResolvedValue(MOCK_ROUTE);
        serviceRoutesService.listRoutesForAccount.mockResolvedValue([MOCK_ROUTE]);
        serviceRoutesService.listRoutesForDisplay.mockResolvedValue([
            {
                route: MOCK_ROUTE,
                display: {
                    origin: { id: OWNER_LOCATION, label: 'Origin', city: { id: FROM_CITY, label: 'Damascus' } },
                    destination: { id: TO_CITY, label: 'Aleppo' },
                    handler_type: { key: 'partner', label: 'Shipping Partner' },
                    handler: {
                        id: '507f1f77bcf86cd799430077',
                        label: 'Linked Partner',
                        official: { key: 'official', label: 'Official Partner' },
                        branch: null,
                    },
                    is_active: { key: 'active', label: 'Active' },
                },
            },
        ]);
        serviceRoutesService.getRouteById.mockResolvedValue(MOCK_ROUTE);
        serviceRoutesService.updateRoute.mockResolvedValue({ ...MOCK_ROUTE, is_active: false });
        serviceRoutesService.deactivateRoute.mockResolvedValue({ ...MOCK_ROUTE, is_active: false });
        serviceRoutesService.listAvailability.mockResolvedValue([
            {
                id: ROUTE_ID,
                owner_account: { id: OWNER_ACCOUNT, name: 'Owner Co' },
                delivery_partner: {
                    type: 'account',
                    name: 'Target Co',
                    account: { id: TARGET_ACCOUNT, name: 'Target Co' },
                },
                origin_location: {
                    id: OWNER_LOCATION,
                    name: 'Origin',
                    name_ar: null,
                    destination_id: FROM_CITY,
                },
                destination_city: { id: TO_CITY, name: 'Aleppo', name_ar: null },
                hops: [
                    {
                        index: 0,
                        type: 'account',
                        account: { id: TARGET_ACCOUNT, name: 'Target Co' },
                    },
                ],
            },
        ]);
    });

    describe('POST /service-routes', () => {
        const validPayload = {
            origin_location_id: OWNER_LOCATION,
            destination_city_id: TO_CITY,
            hops: [{ index: 0, type: 'account', account_id: TARGET_ACCOUNT }],
        };

        it('REQ: returns 201 with the created service-route on success', async () => {
            const res = await request(app).post('/service-routes').send(validPayload);
            expect(res.status).toBe(201);
            expect(res.body.message_key).toBe('success.service_route_created');
            expect(res.body.data.id).toBe(ROUTE_ID);
            expect(res.body.data.hops).toEqual([
                { index: 0, type: 'account', account_id: TARGET_ACCOUNT, location_id: null, partner_id: null },
            ]);
            const passed = serviceRoutesService.createRoute.mock.calls[0];
            expect(passed[0]).toMatchObject(validPayload);
            expect(passed[1]).toEqual({ user_id: '507f1f77bcf86cd799439999' });
        });

        it('REQ: rejects when origin_location_id is missing', async () => {
            const res = await request(app)
                .post('/service-routes')
                .send({ ...validPayload, origin_location_id: undefined });
            expect(res.status).toBe(400);
        });

        it('REQ: rejects when hops is empty', async () => {
            const res = await request(app)
                .post('/service-routes')
                .send({ ...validPayload, hops: [] });
            expect(res.status).toBe(400);
        });

        it('REQ: maps the location-destination mismatch error to 400 + message key', async () => {
            serviceRoutesService.createRoute.mockRejectedValueOnce(
                new Error('service_route_template_hop_location_destination_mismatch')
            );
            const res = await request(app).post('/service-routes').send(validPayload);
            expect(res.status).toBe(400);
            expect(res.body.message_key).toBe(
                'validation.service_route_template_hop_location_destination_mismatch'
            );
            expect(typeof res.body.message).toBe('string');
            expect(res.body.message.length).toBeGreaterThan(0);
        });

        it('REQ: maps the terminal-account zero-branches error to 400 + message key', async () => {
            serviceRoutesService.createRoute.mockRejectedValueOnce(
                new Error('service_route_template_hop_account_zero_branches_in_destination')
            );
            const res = await request(app).post('/service-routes').send(validPayload);
            expect(res.status).toBe(400);
            expect(res.body.message_key).toBe(
                'validation.service_route_template_hop_account_zero_branches_in_destination'
            );
            expect(typeof res.body.message).toBe('string');
            expect(res.body.message.length).toBeGreaterThan(0);
        });

        it('REQ: maps the terminal-account multiple-branches error to 400 + message key', async () => {
            serviceRoutesService.createRoute.mockRejectedValueOnce(
                new Error('service_route_template_hop_account_requires_exact_branch')
            );
            const res = await request(app).post('/service-routes').send(validPayload);
            expect(res.status).toBe(400);
            expect(res.body.message_key).toBe(
                'validation.service_route_template_hop_account_requires_exact_branch'
            );
            expect(typeof res.body.message).toBe('string');
            expect(res.body.message.length).toBeGreaterThan(0);
        });

        it('REQ: maps a duplicate-active conflict to 409 + message key', async () => {
            serviceRoutesService.createRoute.mockRejectedValueOnce(
                new Error('service_route_duplicate_active')
            );
            const res = await request(app).post('/service-routes').send(validPayload);
            expect(res.status).toBe(409);
            expect(res.body.message_key).toBe('validation.service_route_duplicate_active');
            expect(typeof res.body.message).toBe('string');
            expect(res.body.message.length).toBeGreaterThan(0);
        });

        it('REQ: maps a duplicate-inactive conflict to 409 + message key + existing route id', async () => {
            const EXISTING = '507f1f77bcf86cd7994300ee';
            const error = new Error('service_route_duplicate_inactive');
            error.existing_route_id = EXISTING;
            serviceRoutesService.createRoute.mockRejectedValueOnce(error);
            const res = await request(app).post('/service-routes').send(validPayload);
            expect(res.status).toBe(409);
            expect(res.body.message_key).toBe('validation.service_route_duplicate_inactive');
            expect(res.body.data).toEqual({ existing_route_id: EXISTING });
            expect(typeof res.body.message).toBe('string');
            expect(res.body.message.length).toBeGreaterThan(0);
        });

        // The duplicate-key race translation lives in the service write
        // boundary, not the controller. From the endpoint's perspective the
        // service throws the same typed string for a preflight conflict and
        // for a race-lost write — both surface as `service_route_duplicate_active`.
        // This endpoint pin only asserts that the response body never
        // carries Mongo internals for any duplicate-active path.
        it('REQ: a duplicate-active response carries no raw Mongo text', async () => {
            serviceRoutesService.createRoute.mockRejectedValueOnce(
                new Error('service_route_duplicate_active')
            );
            const res = await request(app).post('/service-routes').send(validPayload);
            expect(res.status).toBe(409);
            expect(res.body.message_key).toBe('validation.service_route_duplicate_active');
            const bodyText = JSON.stringify(res.body);
            for (const forbidden of [
                'E11000',
                'duplicate key',
                'ObjectId(',
                'service_routes',
                'route_signature_',
                'index:',
            ]) {
                expect(bodyText).not.toContain(forbidden);
            }
        });

        it('REQ: a duplicate-inactive response carries no raw Mongo text', async () => {
            const EXISTING = '507f1f77bcf86cd7994300ef';
            const error = new Error('service_route_duplicate_inactive');
            error.existing_route_id = EXISTING;
            serviceRoutesService.createRoute.mockRejectedValueOnce(error);
            const res = await request(app).post('/service-routes').send(validPayload);
            expect(res.status).toBe(409);
            expect(res.body.message_key).toBe('validation.service_route_duplicate_inactive');
            const bodyText = JSON.stringify(res.body);
            for (const forbidden of [
                'E11000',
                'duplicate key',
                'ObjectId(',
                'service_routes',
                'route_signature_',
                'index:',
            ]) {
                expect(bodyText).not.toContain(forbidden);
            }
        });
    });

    describe('GET /service-routes', () => {
        it('REQ: returns 200 with display-hydrated rows that preserve raw fields and add a display block', async () => {
            const res = await request(app)
                .get('/service-routes')
                .set('Accept-Language', 'en')
                .query({ account_id: OWNER_ACCOUNT });
            expect(res.status).toBe(200);
            expect(res.body.message_key).toBe('success.service_routes_fetched');
            expect(res.body.data).toHaveLength(1);
            const row = res.body.data[0];
            // Raw fields preserved (additive, non-breaking).
            expect(row.id).toBe(ROUTE_ID);
            expect(row.origin_location_id).toBe(OWNER_LOCATION);
            expect(row.destination_city_id).toBe(TO_CITY);
            expect(row.is_active).toBe(true);
            expect(row.hops).toEqual([{ index: 0, type: 'account', account_id: TARGET_ACCOUNT, location_id: null, partner_id: null }]);
            // Display block emitted verbatim from the read model.
            expect(row.display.handler_type).toEqual({ key: 'partner', label: 'Shipping Partner' });
            expect(row.display.is_active).toEqual({ key: 'active', label: 'Active' });
            expect(serviceRoutesService.listRoutesForDisplay).toHaveBeenCalledWith(
                { account_id: OWNER_ACCOUNT, locale: 'en' },
                { user_id: '507f1f77bcf86cd799439999' }
            );
        });

        it('REQ: resolves the request locale from Accept-Language and passes it to the read model', async () => {
            await request(app)
                .get('/service-routes')
                .set('Accept-Language', 'ar')
                .query({ account_id: OWNER_ACCOUNT });
            expect(serviceRoutesService.listRoutesForDisplay).toHaveBeenCalledWith(
                { account_id: OWNER_ACCOUNT, locale: 'ar' },
                { user_id: '507f1f77bcf86cd799439999' }
            );
        });

        it('REQ: rejects without account_id', async () => {
            const res = await request(app).get('/service-routes');
            expect(res.status).toBe(400);
        });
    });

    describe('PATCH /service-routes/:id (terminal-account branch resolution mapping)', () => {
        it('REQ: maps the terminal-account zero-branches error to 400 + message key', async () => {
            serviceRoutesService.updateRoute.mockRejectedValueOnce(
                new Error('service_route_template_hop_account_zero_branches_in_destination')
            );
            const res = await request(app)
                .patch(`/service-routes/${ROUTE_ID}`)
                .send({ hops: [{ index: 0, type: 'account', account_id: TARGET_ACCOUNT }] });
            expect(res.status).toBe(400);
            expect(res.body.message_key).toBe(
                'validation.service_route_template_hop_account_zero_branches_in_destination'
            );
        });

        it('REQ: maps the terminal-account multiple-branches error to 400 + message key', async () => {
            serviceRoutesService.updateRoute.mockRejectedValueOnce(
                new Error('service_route_template_hop_account_requires_exact_branch')
            );
            const res = await request(app)
                .patch(`/service-routes/${ROUTE_ID}`)
                .send({ hops: [{ index: 0, type: 'account', account_id: TARGET_ACCOUNT }] });
            expect(res.status).toBe(400);
            expect(res.body.message_key).toBe(
                'validation.service_route_template_hop_account_requires_exact_branch'
            );
        });
    });

    describe('PATCH /service-routes/:id', () => {
        it('REQ: updates is_active', async () => {
            const res = await request(app)
                .patch(`/service-routes/${ROUTE_ID}`)
                .send({ is_active: false });
            expect(res.status).toBe(200);
            expect(res.body.message_key).toBe('success.service_route_updated');
            const passed = serviceRoutesService.updateRoute.mock.calls[0][0];
            expect(passed).toEqual({ id: ROUTE_ID, update: { is_active: false } });
        });

        it('REQ: rejects unsupported fields', async () => {
            const res = await request(app)
                .patch(`/service-routes/${ROUTE_ID}`)
                .send({ origin_location_id: '507f1f77bcf86cd799430077' });
            expect(res.status).toBe(400);
        });
    });

    describe('PATCH /service-routes/:id/deactivate', () => {
        it('REQ: deactivates the route', async () => {
            const res = await request(app).patch(`/service-routes/${ROUTE_ID}/deactivate`);
            expect(res.status).toBe(200);
            expect(res.body.message_key).toBe('success.service_route_deactivated');
            expect(serviceRoutesService.deactivateRoute).toHaveBeenCalledWith(
                { id: ROUTE_ID },
                { user_id: '507f1f77bcf86cd799439999' }
            );
        });
    });

    describe('GET /service-routes/availability', () => {
        it('REQ: returns availability for the (from_city, to_city) pair', async () => {
            const res = await request(app)
                .get('/service-routes/availability')
                .query({ from_city_id: FROM_CITY, to_city_id: TO_CITY });
            expect(res.status).toBe(200);
            expect(res.body.message_key).toBe('success.service_route_availability_fetched');
            expect(res.body.data).toHaveLength(1);
            expect(res.body.data[0].hops[0].type).toBe('account');
            // delivery_partner — the Deliver-Through identity — must
            // survive controller serialization end-to-end so Portal
            // can render the downstream carrier instead of the route
            // owner.
            expect(res.body.data[0].delivery_partner).toEqual({
                type: 'account',
                name: 'Target Co',
                account: { id: TARGET_ACCOUNT, name: 'Target Co' },
            });
            expect(serviceRoutesService.listAvailability).toHaveBeenCalledWith({
                from_city_id: FROM_CITY,
                to_city_id: TO_CITY,
            });
        });

        it('REQ: rejects when from_city_id is missing', async () => {
            const res = await request(app)
                .get('/service-routes/availability')
                .query({ to_city_id: TO_CITY });
            expect(res.status).toBe(400);
        });

        it('REQ: rejects when to_city_id is missing', async () => {
            const res = await request(app)
                .get('/service-routes/availability')
                .query({ from_city_id: FROM_CITY });
            expect(res.status).toBe(400);
        });

        it('REQ: forwards origin_location_id to the service when provided', async () => {
            const res = await request(app)
                .get('/service-routes/availability')
                .query({
                    from_city_id: FROM_CITY,
                    to_city_id: TO_CITY,
                    origin_location_id: OWNER_LOCATION,
                });
            expect(res.status).toBe(200);
            expect(serviceRoutesService.listAvailability).toHaveBeenCalledWith({
                from_city_id: FROM_CITY,
                to_city_id: TO_CITY,
                origin_location_id: OWNER_LOCATION,
            });
        });

        it('REQ: rejects when origin_location_id is not a valid Mongo id', async () => {
            const res = await request(app)
                .get('/service-routes/availability')
                .query({
                    from_city_id: FROM_CITY,
                    to_city_id: TO_CITY,
                    origin_location_id: 'not-a-mongo-id',
                });
            expect(res.status).toBe(400);
        });
    });
});
