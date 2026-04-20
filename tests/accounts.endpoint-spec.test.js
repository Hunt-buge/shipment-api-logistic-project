const express = require('express');
const request = require('supertest');

jest.mock('../src/middleware/auth.middleware', () => (req, res, next) => {
    req.user = { user_id: 'test-user-id' };
    next();
});

jest.mock('../src/middleware/requireOperatorAdmin', () => (req, res, next) => next());

jest.mock('../src/middleware/requireAccountContext', () => (req, res, next) => {
    req.account = {
        _id: '69e3fe91f104639da44ca2af',
        name: 'Operator Account',
        account_type: 'operator',
        account_profile: 'business',
        is_active: true,
    };
    next();
});

jest.mock('../src/middleware/requireAccountRoles', () => () => (req, res, next) => next());

jest.mock('../src/modules/accounts/accounts.service', () => ({
    listAccounts: jest.fn(),
    getAccountDetails: jest.fn(),
    createAccount: jest.fn(),
    updateAccount: jest.fn(),
    addUserToAccount: jest.fn(),
}));

const accountsService = require('../src/modules/accounts/accounts.service');
const accountsRoutes = require('../src/modules/accounts/accounts.routes');

function buildApp() {
    const app = express();
    app.use(express.json());
    app.use('/accounts', accountsRoutes);
    return app;
}

describe('Accounts endpoint requirements (spec suite)', () => {
    let app;

    beforeEach(() => {
        app = buildApp();
        jest.clearAllMocks();

        accountsService.listAccounts.mockResolvedValue([]);
        accountsService.getAccountDetails.mockResolvedValue({
            _id: '69e3fe91f104639da44ca2af',
            name: 'Test Account',
            account_type: 'customer',
            account_profile: 'business',
            is_active: true,
            members_count: 2,
            created_at: new Date('2026-01-01T00:00:00.000Z'),
            updated_at: new Date('2026-01-01T00:00:00.000Z'),
        });

        accountsService.createAccount.mockResolvedValue({
            _id: '69e3fe91f104639da44ca2af',
            name: 'Test Customer Business',
            account_type: 'customer',
            account_profile: 'business',
            is_active: true,
        });

        accountsService.updateAccount.mockResolvedValue({
            _id: '69e3fe91f104639da44ca2af',
            name: 'Updated Name',
            account_type: 'customer',
            account_profile: 'individual',
            is_active: false,
            members_count: 2,
            created_at: new Date('2026-01-01T00:00:00.000Z'),
            updated_at: new Date('2026-01-02T00:00:00.000Z'),
        });

        accountsService.addUserToAccount.mockResolvedValue({
            user: {
                _id: '69e50ac60f0fe9a7a51c6967',
                phone_number: '+963900005601',
                is_phone_verified: true,
            },
            user_role: {
                _id: '69e50ac60f0fe9a7a51c6968',
                user_id: '69e50ac60f0fe9a7a51c6967',
                account_id: '69e3fe91f104639da44ca2af',
                role: 'admin',
                is_active: true,
            },
        });
    });

    it('GET /accounts returns accounts list contract', async () => {
        accountsService.listAccounts.mockResolvedValue([
            {
                _id: '69e3fe91f104639da44ca2af',
                name: 'Customer A',
                account_type: 'customer',
                account_profile: 'business',
                is_active: true,
                members_count: 1,
            },
        ]);

        const response = await request(app).get('/accounts?account_type=customer');

        expect(response.status).toBe(200);
        expect(response.body.message_key).toBe('success.accounts_fetched');
        expect(response.body.data.accounts).toHaveLength(1);
        expect(response.body.data.accounts[0]).toMatchObject({
            id: '69e3fe91f104639da44ca2af',
            name: 'Customer A',
            account_type: 'customer',
        });
    });

    it('POST /accounts rejects invalid account type', async () => {
        const response = await request(app)
            .post('/accounts')
            .send({
                name: 'Bad Account',
                account_type: 'wrong',
                account_profile: 'business',
            });

        expect(response.status).toBe(400);
        expect(response.body.message).toBe('validation_failed');
        expect(response.body.errors.some((err) => err.message_key === 'validation.account_type_invalid')).toBe(true);
    });

    it('POST /accounts rejects invalid profile for logistics account', async () => {
        const response = await request(app)
            .post('/accounts')
            .send({
                name: 'Bad Logistics',
                account_type: 'logistics',
                account_profile: 'individual',
            });

        expect(response.status).toBe(400);
        expect(response.body.message).toBe('validation_failed');
        expect(
            response.body.errors.some(
                (err) => err.message_key === 'validation.account_profile_not_allowed_for_account_type'
            )
        ).toBe(true);
    });

    it('POST /accounts creates account and returns success contract', async () => {
        const response = await request(app)
            .post('/accounts')
            .send({
                name: 'Test Customer Business',
                account_type: 'customer',
                account_profile: 'business',
            });

        expect(response.status).toBe(201);
        expect(response.body.message_key).toBe('success.account_created');
        expect(response.body.data).toMatchObject({
            id: '69e3fe91f104639da44ca2af',
            name: 'Test Customer Business',
            account_type: 'customer',
            account_profile: 'business',
        });
    });

    it('GET /accounts/:accountId rejects invalid id', async () => {
        const response = await request(app).get('/accounts/not-an-id');

        expect(response.status).toBe(400);
        expect(response.body.message).toBe('validation_failed');
        expect(response.body.errors.some((err) => err.message_key === 'validation.account_id_invalid')).toBe(true);
    });

    it('GET /accounts/:accountId returns account details contract', async () => {
        const response = await request(app).get('/accounts/69e3fe91f104639da44ca2af');

        expect(response.status).toBe(200);
        expect(response.body.message_key).toBe('success.account_fetched');
        expect(response.body.data.account).toMatchObject({
            id: '69e3fe91f104639da44ca2af',
            name: 'Test Account',
            account_type: 'customer',
        });
    });

    it('PATCH /accounts/:accountId rejects invalid is_active type', async () => {
        const response = await request(app)
            .patch('/accounts/69e3fe91f104639da44ca2af')
            .send({ is_active: 'not-a-boolean' });

        expect(response.status).toBe(400);
        expect(response.body.message).toBe('validation_failed');
        expect(response.body.errors.some((err) => err.message_key === 'validation.is_active_invalid')).toBe(true);
    });

    it('PATCH /accounts/:accountId returns updated account contract', async () => {
        const response = await request(app)
            .patch('/accounts/69e3fe91f104639da44ca2af')
            .send({
                name: 'Updated Name',
                account_profile: 'individual',
                is_active: false,
            });

        expect(response.status).toBe(200);
        expect(response.body.message_key).toBe('success.account_updated');
        expect(response.body.data.account).toMatchObject({
            id: '69e3fe91f104639da44ca2af',
            name: 'Updated Name',
            account_profile: 'individual',
            is_active: false,
        });
    });

    it('GET /accounts/context/current returns context contract', async () => {
        const response = await request(app).get('/accounts/context/current');

        expect(response.status).toBe(200);
        expect(response.body.message_key).toBe('success.account_context_loaded');
        expect(response.body.data.account).toMatchObject({
            id: '69e3fe91f104639da44ca2af',
            account_type: 'operator',
            account_profile: 'business',
        });
    });

    it('POST /accounts/users rejects invalid role', async () => {
        const response = await request(app)
            .post('/accounts/users')
            .send({
                phone_number: '+963900005601',
                role: 'wrong',
            });

        expect(response.status).toBe(400);
        expect(response.body.message).toBe('validation_failed');
        expect(response.body.errors.some((err) => err.message_key === 'validation.role_invalid')).toBe(true);
    });

    it('POST /accounts/users returns success contract', async () => {
        const response = await request(app)
            .post('/accounts/users')
            .send({
                phone_number: '+963900005601',
                role: 'admin',
            });

        expect(response.status).toBe(201);
        expect(response.body.message_key).toBe('success.user_added_to_account');
        expect(response.body.data.user).toMatchObject({
            id: '69e50ac60f0fe9a7a51c6967',
            phone_number: '+963900005601',
        });
        expect(response.body.data.user_role).toMatchObject({
            role: 'admin',
            account_id: '69e3fe91f104639da44ca2af',
        });
    });
});
