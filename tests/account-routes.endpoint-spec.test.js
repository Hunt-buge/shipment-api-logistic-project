const express = require('express');
const request = require('supertest');

jest.mock('../src/middleware/auth.middleware', () => (req, res, next) => {
    req.user = { user_id: 'test-user-id' };
    next();
});

jest.mock('../src/middleware/requireOperatorAdmin', () => (req, res, next) => next());

jest.mock('../src/modules/account_routes/account_routes.service', () => ({
    createAccountRoute: jest.fn(),
    listAccountRoutes: jest.fn(),
    deactivateAccountRoute: jest.fn(),
}));

const accountRoutesService = require('../src/modules/account_routes/account_routes.service');
const accountRoutesRoutes = require('../src/modules/account_routes/account_routes.routes');

function buildApp() {
    const app = express();
    app.use(express.json());
    app.use('/account-routes', accountRoutesRoutes);
    return app;
}

const VALID_ID = '507f1f77bcf86cd799439011';
const ACCOUNT_ID = '507f1f77bcf86cd799439012';
const ROUTE_ID = '507f1f77bcf86cd799439013';

const MOCK_ACCOUNT_ROUTE = {
    _id: VALID_ID,
    account_id: ACCOUNT_ID,
    route_id: ROUTE_ID,
    is_active: true,
};

describe('Account Routes endpoint requirements (spec suite)', () => {
    let app;

    beforeEach(() => {
        app = buildApp();
        jest.clearAllMocks();
        accountRoutesService.createAccountRoute.mockResolvedValue(MOCK_ACCOUNT_ROUTE);
        accountRoutesService.listAccountRoutes.mockResolvedValue([MOCK_ACCOUNT_ROUTE]);
        accountRoutesService.deactivateAccountRoute.mockResolvedValue(undefined);
    });

    // ─── POST /account-routes ─────────────────────────────────────────────

    describe('POST /account-routes', () => {
        const validPayload = {
            account_id: ACCOUNT_ID,
            route_id: ROUTE_ID,
        };

        it('REQ: returns 201 with account route data on success', async () => {
            const res = await request(app)
                .post('/account-routes')
                .send(validPayload);

            expect(res.status).toBe(201);
            expect(res.body.message_key).toBe('success.account_route_created');
            expect(res.body.data).toMatchObject({
                account_id: ACCOUNT_ID,
                route_id: ROUTE_ID,
                is_active: true,
            });
        });

        it('REQ: returns 400 with message_key when account not found', async () => {
            accountRoutesService.createAccountRoute.mockRejectedValue(new Error('account_not_found'));

            const res = await request(app).post('/account-routes').send(validPayload);

            expect(res.status).toBe(400);
            expect(res.body.message_key).toBe('validation.account_not_found');
        });

        it('REQ: returns 400 with message_key when account is not logistics type', async () => {
            accountRoutesService.createAccountRoute.mockRejectedValue(new Error('account_not_logistics'));

            const res = await request(app).post('/account-routes').send(validPayload);

            expect(res.status).toBe(400);
            expect(res.body.message_key).toBe('validation.account_not_logistics');
        });

        it('REQ: returns 400 with message_key when route not found', async () => {
            accountRoutesService.createAccountRoute.mockRejectedValue(new Error('route_not_found'));

            const res = await request(app).post('/account-routes').send(validPayload);

            expect(res.status).toBe(400);
            expect(res.body.message_key).toBe('validation.route_id_invalid');
        });

        it('REQ: returns 400 with message_key when account route already exists', async () => {
            accountRoutesService.createAccountRoute.mockRejectedValue(new Error('account_route_already_exists'));

            const res = await request(app).post('/account-routes').send(validPayload);

            expect(res.status).toBe(400);
            expect(res.body.message_key).toBe('validation.account_route_already_exists');
        });
    });

    // ─── GET /account-routes ──────────────────────────────────────────────

    describe('GET /account-routes', () => {
        it('REQ: returns 200 with array of account routes', async () => {
            const res = await request(app).get('/account-routes');

            expect(res.status).toBe(200);
            expect(res.body.message_key).toBe('success.account_routes_fetched');
            expect(Array.isArray(res.body.data)).toBe(true);
            expect(res.body.data[0]).toMatchObject({ account_id: ACCOUNT_ID });
        });

        it('REQ: forwards account_id and route_id query filters to service', async () => {
            await request(app).get(`/account-routes?account_id=${ACCOUNT_ID}&route_id=${ROUTE_ID}`);

            expect(accountRoutesService.listAccountRoutes).toHaveBeenCalledWith({
                account_id: ACCOUNT_ID,
                route_id: ROUTE_ID,
            });
        });
    });

    // ─── PATCH /account-routes/:id/deactivate ─────────────────────────────

    describe('PATCH /account-routes/:id/deactivate', () => {
        it('REQ: returns 200 with deactivated message_key', async () => {
            const res = await request(app).patch(`/account-routes/${VALID_ID}/deactivate`);

            expect(res.status).toBe(200);
            expect(res.body.message_key).toBe('success.account_route_deactivated');
        });
    });
});
