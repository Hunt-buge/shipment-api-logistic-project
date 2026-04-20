const express = require('express');
const request = require('supertest');

jest.mock('../src/middleware/auth.middleware', () => (req, res, next) => {
    req.user = { user_id: 'test-user-id' };
    next();
});

jest.mock('../src/middleware/requireOperatorAdmin', () => (req, res, next) => next());

jest.mock('../src/modules/routes/routes.service', () => ({
    createRoute: jest.fn(),
    listRoutes: jest.fn(),
    getRouteById: jest.fn(),
    updateRoute: jest.fn(),
    deactivateRoute: jest.fn(),
}));

const routesService = require('../src/modules/routes/routes.service');
const routesRoutes = require('../src/modules/routes/routes.routes');

function buildApp() {
    const app = express();
    app.use(express.json());
    app.use('/routes', routesRoutes);
    return app;
}

const VALID_ID = '507f1f77bcf86cd799439011';
const DEST_A_ID = '507f1f77bcf86cd799439012';
const DEST_B_ID = '507f1f77bcf86cd799439013';
const NEW_DEST_ID = '507f1f77bcf86cd799439014';

const MOCK_ROUTE = {
    _id: VALID_ID,
    destination_a_id: DEST_A_ID,
    destination_b_id: DEST_B_ID,
    is_active: true,
};

describe('Routes endpoint requirements (spec suite)', () => {
    let app;

    beforeEach(() => {
        app = buildApp();
        jest.clearAllMocks();
        routesService.createRoute.mockResolvedValue(MOCK_ROUTE);
        routesService.listRoutes.mockResolvedValue([MOCK_ROUTE]);
        routesService.getRouteById.mockResolvedValue(MOCK_ROUTE);
        routesService.updateRoute.mockResolvedValue({ ...MOCK_ROUTE, destination_a_id: NEW_DEST_ID });
        routesService.deactivateRoute.mockResolvedValue(undefined);
    });

    // ─── POST /routes ─────────────────────────────────────────────────────

    describe('POST /routes', () => {
        it('REQ: returns 201 with route data on success', async () => {
            const res = await request(app)
                .post('/routes')
                .send({ destination_a_id: DEST_A_ID, destination_b_id: DEST_B_ID });

            expect(res.status).toBe(201);
            expect(res.body.message_key).toBe('success.route_created');
            expect(res.body.data).toMatchObject({
                destination_a_id: DEST_A_ID,
                destination_b_id: DEST_B_ID,
                is_active: true,
            });
        });

        it('REQ: returns 400 with message_key when same destination on both sides', async () => {
            routesService.createRoute.mockRejectedValue(new Error('same_destination_not_allowed'));

            const res = await request(app)
                .post('/routes')
                .send({ destination_a_id: DEST_A_ID, destination_b_id: DEST_A_ID });

            expect(res.status).toBe(400);
            expect(res.body.message_key).toBe('validation.same_destination_not_allowed');
        });

        it('REQ: returns 400 with message_key when a destination does not exist', async () => {
            routesService.createRoute.mockRejectedValue(new Error('destination_not_found'));

            const res = await request(app)
                .post('/routes')
                .send({ destination_a_id: DEST_A_ID, destination_b_id: DEST_B_ID });

            expect(res.status).toBe(400);
            expect(res.body.message_key).toBe('validation.destination_not_found');
        });

        it('REQ: returns 400 with message_key when route already exists (A↔B duplicate)', async () => {
            routesService.createRoute.mockRejectedValue(new Error('route_already_exists'));

            const res = await request(app)
                .post('/routes')
                .send({ destination_a_id: DEST_A_ID, destination_b_id: DEST_B_ID });

            expect(res.status).toBe(400);
            expect(res.body.message_key).toBe('validation.route_already_exists');
        });
    });

    // ─── GET /routes ──────────────────────────────────────────────────────

    describe('GET /routes', () => {
        it('REQ: returns 200 with array of routes', async () => {
            const res = await request(app).get('/routes');

            expect(res.status).toBe(200);
            expect(res.body.message_key).toBe('success.routes_fetched');
            expect(Array.isArray(res.body.data)).toBe(true);
            expect(res.body.data[0]).toMatchObject({ destination_a_id: DEST_A_ID });
        });
    });

    // ─── GET /routes/:id ──────────────────────────────────────────────────

    describe('GET /routes/:id', () => {
        it('REQ: returns 200 with route data for valid id', async () => {
            const res = await request(app).get(`/routes/${VALID_ID}`);

            expect(res.status).toBe(200);
            expect(res.body.message_key).toBe('success.route_fetched');
            expect(res.body.data).toMatchObject({ destination_a_id: DEST_A_ID });
        });

        it('REQ: returns 404 when route not found', async () => {
            routesService.getRouteById.mockResolvedValue(null);

            const res = await request(app).get(`/routes/507f1f77bcf86cd799439099`);

            expect(res.status).toBe(404);
            expect(res.body.message).toBe('route_not_found');
        });
    });

    // ─── PATCH /routes/:id ────────────────────────────────────────────────

    describe('PATCH /routes/:id', () => {
        it('REQ: returns 200 with updated route on success', async () => {
            const res = await request(app)
                .patch(`/routes/${VALID_ID}`)
                .send({ destination_a_id: NEW_DEST_ID });

            expect(res.status).toBe(200);
            expect(res.body.message_key).toBe('success.route_updated');
            expect(res.body.data.destination_a_id).toBe(NEW_DEST_ID);
        });

        it('REQ: returns 400 with message_key when same destination on update', async () => {
            routesService.updateRoute.mockRejectedValue(new Error('same_destination_not_allowed'));

            const res = await request(app)
                .patch(`/routes/${VALID_ID}`)
                .send({ destination_a_id: DEST_A_ID, destination_b_id: DEST_A_ID });

            expect(res.status).toBe(400);
            expect(res.body.message_key).toBe('validation.same_destination_not_allowed');
        });
    });

    // ─── PATCH /routes/:id/deactivate ─────────────────────────────────────

    describe('PATCH /routes/:id/deactivate', () => {
        it('REQ: returns 200 with deactivated message_key', async () => {
            const res = await request(app).patch(`/routes/${VALID_ID}/deactivate`);

            expect(res.status).toBe(200);
            expect(res.body.message_key).toBe('success.route_deactivated');
        });
    });
});
