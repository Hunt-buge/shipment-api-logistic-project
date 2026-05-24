const express = require('express');
const request = require('supertest');

let mockAccountContextStatus = 'ok';
let mockRoleStatus = 'ok';
let mockAccount = {
    _id: '507f1f77bcf86cd799439088',
    account_type: 'operator',
    is_active: true,
};

jest.mock('../src/middleware/auth.middleware', () => (req, res, next) => {
    req.user = { user_id: '507f1f77bcf86cd799439011' };
    next();
});

jest.mock('../src/middleware/requireAccountContext', () => (req, res, next) => {
    if (mockAccountContextStatus === 'missing') {
        return res.status(400).json({
            message_key: 'account_context.missing_account_id',
            message: 'Missing account context',
        });
    }

    req.account = mockAccount;
    req.activeMembership = {
        _id: '507f1f77bcf86cd799439012',
        account_id: { _id: mockAccount._id },
        role: 'admin',
    };
    req.userRoles = [req.activeMembership];
    next();
});

jest.mock('../src/middleware/requireAccountRoles', () => () => (req, res, next) => {
    if (mockRoleStatus === 'forbidden') {
        return res.status(403).json({
            message_key: 'auth.forbidden',
            message: 'You do not have permission to perform this action',
        });
    }

    next();
});

jest.mock('../src/modules/operator_settings/operator_settings.service', () => ({
    getActiveSettingsForOperator: jest.fn(),
    upsertOperatorSettings: jest.fn(),
}));

const operatorSettingsRoutes = require('../src/modules/operator_settings/operator_settings.routes');
const operatorSettingsService = require('../src/modules/operator_settings/operator_settings.service');

const OPERATOR_ACCOUNT_ID = '507f1f77bcf86cd799439088';
const LOGISTICS_ACCOUNT_ID = '507f1f77bcf86cd799439099';

function buildApp() {
    const app = express();
    app.use(express.json());
    app.use('/operator-settings', operatorSettingsRoutes);
    return app;
}

describe('operator settings endpoints', () => {
    let app;

    beforeEach(() => {
        app = buildApp();
        jest.clearAllMocks();
        mockAccountContextStatus = 'ok';
        mockRoleStatus = 'ok';
        mockAccount = {
            _id: OPERATOR_ACCOUNT_ID,
            account_type: 'operator',
                    is_active: true,
        };

        operatorSettingsService.getActiveSettingsForOperator.mockResolvedValue({
            _id: '507f1f77bcf86cd799439030',
            operator_account_id: OPERATOR_ACCOUNT_ID,
            preferred_logistics_partner_account_id: LOGISTICS_ACCOUNT_ID,
            is_active: true,
            created_at: new Date('2026-01-01T00:00:00.000Z'),
            updated_at: new Date('2026-01-02T00:00:00.000Z'),
        });

        operatorSettingsService.upsertOperatorSettings.mockResolvedValue({
            _id: '507f1f77bcf86cd799439031',
            operator_account_id: OPERATOR_ACCOUNT_ID,
            preferred_logistics_partner_account_id: LOGISTICS_ACCOUNT_ID,
            is_active: true,
            created_at: new Date('2026-01-01T00:00:00.000Z'),
            updated_at: new Date('2026-01-02T00:00:00.000Z'),
        });
    });

    it('GET /operator-settings/current returns active settings for active operator account context', async () => {
        const response = await request(app).get('/operator-settings/current');

        expect(response.status).toBe(200);
        expect(response.body.message_key).toBe('success.operator_settings_fetched');
        expect(response.body.data).toMatchObject({
            id: '507f1f77bcf86cd799439030',
            operator_account_id: OPERATOR_ACCOUNT_ID,
            preferred_logistics_partner_account_id: LOGISTICS_ACCOUNT_ID,
            is_active: true,
        });
        expect(operatorSettingsService.getActiveSettingsForOperator).toHaveBeenCalledWith(OPERATOR_ACCOUNT_ID);
    });

    it('PATCH /operator-settings/current upserts preferred logistics partner for active operator account context', async () => {
        const response = await request(app)
            .patch('/operator-settings/current')
            .send({ preferred_logistics_partner_account_id: LOGISTICS_ACCOUNT_ID });

        expect(response.status).toBe(200);
        expect(response.body.message_key).toBe('success.operator_settings_updated');
        expect(response.body.data).toMatchObject({
            operator_account_id: OPERATOR_ACCOUNT_ID,
            preferred_logistics_partner_account_id: LOGISTICS_ACCOUNT_ID,
            is_active: true,
        });
        expect(operatorSettingsService.upsertOperatorSettings).toHaveBeenCalledWith({
            operator_account_id: OPERATOR_ACCOUNT_ID,
            preferred_logistics_partner_account_id: LOGISTICS_ACCOUNT_ID,
        });
    });

    it('PATCH validates preferred_logistics_partner_account_id shape', async () => {
        const response = await request(app)
            .patch('/operator-settings/current')
            .send({ preferred_logistics_partner_account_id: 'not-an-id' });

        expect(response.status).toBe(400);
        expect(response.body.message).toBe('validation_failed');
        expect(
            response.body.errors.some(
                (err) => err.message_key === 'validation.operator_settings_preferred_logistics_partner_invalid'
            )
        ).toBe(true);
        expect(operatorSettingsService.upsertOperatorSettings).not.toHaveBeenCalled();
    });

    it('maps missing settings to a stable validation key', async () => {
        operatorSettingsService.getActiveSettingsForOperator.mockRejectedValueOnce(
            new Error('operator_settings_not_configured')
        );

        const response = await request(app).get('/operator-settings/current');

        expect(response.status).toBe(400);
        expect(response.body.message_key).toBe('validation.operator_settings_not_configured');
    });

    it('maps invalid operator account context to a stable validation key', async () => {
        operatorSettingsService.getActiveSettingsForOperator.mockRejectedValueOnce(
            new Error('operator_settings_operator_account_invalid')
        );

        const response = await request(app).get('/operator-settings/current');

        expect(response.status).toBe(400);
        expect(response.body.message_key).toBe('validation.operator_settings_operator_account_invalid');
    });

    it('maps invalid preferred logistics partner to a stable validation key', async () => {
        operatorSettingsService.upsertOperatorSettings.mockRejectedValueOnce(
            new Error('operator_settings_preferred_logistics_partner_invalid')
        );

        const response = await request(app)
            .patch('/operator-settings/current')
            .send({ preferred_logistics_partner_account_id: LOGISTICS_ACCOUNT_ID });

        expect(response.status).toBe(400);
        expect(response.body.message_key).toBe('validation.operator_settings_preferred_logistics_partner_invalid');
    });

    // A concurrent-upsert race that the service cannot converge surfaces
    // as the typed `operator_settings_concurrent_upsert` domain error.
    // The endpoint must map it to its own stable key — never the
    // account-invalid key, which the older generic fallback used to
    // emit for this case — and the response body must not carry raw
    // Mongo text.
    it('maps operator_settings_concurrent_upsert to its own stable validation key with no Mongo internals', async () => {
        operatorSettingsService.upsertOperatorSettings.mockRejectedValueOnce(
            new Error('operator_settings_concurrent_upsert')
        );

        const response = await request(app)
            .patch('/operator-settings/current')
            .send({ preferred_logistics_partner_account_id: LOGISTICS_ACCOUNT_ID });

        expect(response.status).toBe(400);
        expect(response.body.message_key).toBe('validation.operator_settings_concurrent_upsert');
        expect(response.body.message_key).not.toBe('validation.operator_settings_operator_account_invalid');
        expect(typeof response.body.message).toBe('string');
        expect(response.body.message.length).toBeGreaterThan(0);

        const bodyText = JSON.stringify(response.body);
        for (const forbidden of ['E11000', 'duplicate key', 'ObjectId(', 'operator_settings_index', 'operator_account_id_1_is_active_1']) {
            expect(bodyText).not.toContain(forbidden);
        }
    });

    it('requires account context before reading settings', async () => {
        mockAccountContextStatus = 'missing';

        const response = await request(app).get('/operator-settings/current');

        expect(response.status).toBe(400);
        expect(response.body.message_key).toBe('account_context.missing_account_id');
        expect(operatorSettingsService.getActiveSettingsForOperator).not.toHaveBeenCalled();
    });

    it('requires active account admin role before updating settings', async () => {
        mockRoleStatus = 'forbidden';

        const response = await request(app)
            .patch('/operator-settings/current')
            .send({ preferred_logistics_partner_account_id: LOGISTICS_ACCOUNT_ID });

        expect(response.status).toBe(403);
        expect(response.body.message_key).toBe('auth.forbidden');
        expect(operatorSettingsService.upsertOperatorSettings).not.toHaveBeenCalled();
    });
});
