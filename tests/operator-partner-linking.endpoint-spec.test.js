// Operator-admin partner-account linking endpoint contract.
//
// Locks in:
//   - GET /operator/accounts/:accountId/partner-link-candidates
//   - PATCH /operator/partners/:partnerId/link-account
//
// Both routes are guarded by authMiddleware + requireOperatorAdmin and
// intentionally bypass the active-account context. The service layer is
// mocked so this file exercises only the route plumbing, validators,
// authorization, and response shaping.

const express = require('express');
const request = require('supertest');

const ACTIVE_USER_ID = '507f1f77bcf86cd799439001';
const TARGET_ACCOUNT_ID = '507f1f77bcf86cd799439010';
const PARTNER_ID = '507f1f77bcf86cd799439020';
const LINKED_ACCOUNT_ID = '507f1f77bcf86cd799439030';

let mockOperatorAdmin;

jest.mock('../src/middleware/auth.middleware', () => (req, res, next) => {
    req.user = { user_id: ACTIVE_USER_ID };
    next();
});

jest.mock('../src/middleware/requireOperatorAdmin', () => (req, res, next) => {
    if (!mockOperatorAdmin) {
        return res.status(403).json({ message_key: 'auth.forbidden' });
    }
    next();
});

jest.mock('../src/modules/partners/partners.service', () => ({
    findPartnerLinkCandidates: jest.fn(),
    setPartnerLinkedAccount: jest.fn(),
}));

const partnersService = require('../src/modules/partners/partners.service');
const operatorPartnerRoutes = require('../src/modules/partners/operator_partner.routes');

function buildApp() {
    const app = express();
    app.use(express.json());
    app.use('/operator', operatorPartnerRoutes);
    return app;
}

function buildPartner(overrides = {}) {
    return {
        _id: PARTNER_ID,
        account_id: '507f1f77bcf86cd799439aa1',
        name: 'Acme',
        phone_number: '+963991234567',
        city_id: null,
        linked_account_id: null,
        is_active: true,
        is_deleted: false,
        created_by: ACTIVE_USER_ID,
        ...overrides,
    };
}

beforeEach(() => {
    jest.clearAllMocks();
    mockOperatorAdmin = true;
    partnersService.findPartnerLinkCandidates.mockResolvedValue([]);
    partnersService.setPartnerLinkedAccount.mockResolvedValue(buildPartner());
});

describe('GET /operator/accounts/:accountId/partner-link-candidates', () => {
    it('requires operator admin (403 when requireOperatorAdmin denies)', async () => {
        mockOperatorAdmin = false;
        const app = buildApp();
        const res = await request(app).get(`/operator/accounts/${TARGET_ACCOUNT_ID}/partner-link-candidates`);
        expect(res.status).toBe(403);
        expect(partnersService.findPartnerLinkCandidates).not.toHaveBeenCalled();
    });

    it('rejects a non-MongoId :accountId at the validator (400)', async () => {
        const app = buildApp();
        const res = await request(app).get('/operator/accounts/not-a-mongo-id/partner-link-candidates');
        expect(res.status).toBe(400);
        expect(partnersService.findPartnerLinkCandidates).not.toHaveBeenCalled();
    });

    it('forwards the accountId to the service and returns formatted candidates', async () => {
        const matchedUser = {
            _id: '507f1f77bcf86cd799439aa9',
            phone_number: '+963991234567',
            first_name: 'Layla',
            last_name: 'Khalil',
        };
        partnersService.findPartnerLinkCandidates.mockResolvedValue([
            {
                partner: buildPartner({ name: 'Acme' }),
                matchedUser,
            },
        ]);
        const app = buildApp();
        const res = await request(app).get(`/operator/accounts/${TARGET_ACCOUNT_ID}/partner-link-candidates`);

        expect(partnersService.findPartnerLinkCandidates).toHaveBeenCalledWith({ accountId: TARGET_ACCOUNT_ID });
        expect(res.status).toBe(200);
        expect(res.body.message_key).toBe('success.partner_link_candidates_fetched');
        expect(Array.isArray(res.body.data)).toBe(true);
        expect(res.body.data[0]).toMatchObject({
            partner: { id: PARTNER_ID, name: 'Acme', phone_number: '+963991234567' },
            matched_user: {
                id: '507f1f77bcf86cd799439aa9',
                phone_number: '+963991234567',
                first_name: 'Layla',
                last_name: 'Khalil',
            },
        });
    });

    it('returns 404 when the target account is not found', async () => {
        partnersService.findPartnerLinkCandidates.mockRejectedValue(
            new Error('partner_link_target_account_not_found')
        );
        const app = buildApp();
        const res = await request(app).get(`/operator/accounts/${TARGET_ACCOUNT_ID}/partner-link-candidates`);
        expect(res.status).toBe(404);
        expect(res.body.message_key).toBe('validation.partner_link_target_account_not_found');
    });

    it('returns 400 when the target account is inactive', async () => {
        partnersService.findPartnerLinkCandidates.mockRejectedValue(
            new Error('partner_link_target_account_inactive')
        );
        const app = buildApp();
        const res = await request(app).get(`/operator/accounts/${TARGET_ACCOUNT_ID}/partner-link-candidates`);
        expect(res.status).toBe(400);
        expect(res.body.message_key).toBe('validation.partner_link_target_account_inactive');
    });

    it('returns 400 when the target account is not logistics', async () => {
        partnersService.findPartnerLinkCandidates.mockRejectedValue(
            new Error('partner_link_target_account_not_logistics')
        );
        const app = buildApp();
        const res = await request(app).get(`/operator/accounts/${TARGET_ACCOUNT_ID}/partner-link-candidates`);
        expect(res.status).toBe(400);
        expect(res.body.message_key).toBe('validation.partner_link_target_account_not_logistics');
    });
});

describe('PATCH /operator/partners/:partnerId/link-account', () => {
    it('requires operator admin', async () => {
        mockOperatorAdmin = false;
        const app = buildApp();
        const res = await request(app)
            .patch(`/operator/partners/${PARTNER_ID}/link-account`)
            .send({ linked_account_id: LINKED_ACCOUNT_ID });
        expect(res.status).toBe(403);
        expect(partnersService.setPartnerLinkedAccount).not.toHaveBeenCalled();
    });

    it('rejects a non-MongoId :partnerId at the validator', async () => {
        const app = buildApp();
        const res = await request(app)
            .patch('/operator/partners/not-a-mongo-id/link-account')
            .send({ linked_account_id: LINKED_ACCOUNT_ID });
        expect(res.status).toBe(400);
        expect(partnersService.setPartnerLinkedAccount).not.toHaveBeenCalled();
    });

    it('rejects an unsupported payload field', async () => {
        const app = buildApp();
        const res = await request(app)
            .patch(`/operator/partners/${PARTNER_ID}/link-account`)
            .send({ linked_account_id: LINKED_ACCOUNT_ID, name: 'nope' });
        expect(res.status).toBe(400);
        expect(partnersService.setPartnerLinkedAccount).not.toHaveBeenCalled();
    });

    it('rejects a missing linked_account_id field', async () => {
        const app = buildApp();
        const res = await request(app)
            .patch(`/operator/partners/${PARTNER_ID}/link-account`)
            .send({});
        expect(res.status).toBe(400);
        expect(partnersService.setPartnerLinkedAccount).not.toHaveBeenCalled();
    });

    it('rejects a malformed linked_account_id (non-mongo, non-null)', async () => {
        const app = buildApp();
        const res = await request(app)
            .patch(`/operator/partners/${PARTNER_ID}/link-account`)
            .send({ linked_account_id: 'not-a-mongo-id' });
        expect(res.status).toBe(400);
        expect(partnersService.setPartnerLinkedAccount).not.toHaveBeenCalled();
    });

    it('sets linked_account_id to a valid account id', async () => {
        partnersService.setPartnerLinkedAccount.mockResolvedValue(
            buildPartner({ linked_account_id: LINKED_ACCOUNT_ID })
        );
        const app = buildApp();
        const res = await request(app)
            .patch(`/operator/partners/${PARTNER_ID}/link-account`)
            .send({ linked_account_id: LINKED_ACCOUNT_ID });

        expect(partnersService.setPartnerLinkedAccount).toHaveBeenCalledWith({
            partnerId: PARTNER_ID,
            linkedAccountId: LINKED_ACCOUNT_ID,
        });
        expect(res.status).toBe(200);
        expect(res.body.message_key).toBe('success.partner_account_linked');
        expect(res.body.data.linked_account_id).toBe(LINKED_ACCOUNT_ID);
    });

    it('clears linked_account_id with null', async () => {
        partnersService.setPartnerLinkedAccount.mockResolvedValue(
            buildPartner({ linked_account_id: null })
        );
        const app = buildApp();
        const res = await request(app)
            .patch(`/operator/partners/${PARTNER_ID}/link-account`)
            .send({ linked_account_id: null });

        expect(partnersService.setPartnerLinkedAccount).toHaveBeenCalledWith({
            partnerId: PARTNER_ID,
            linkedAccountId: null,
        });
        expect(res.status).toBe(200);
        expect(res.body.data.linked_account_id).toBeNull();
    });

    it('returns 404 when the partner is not found', async () => {
        partnersService.setPartnerLinkedAccount.mockRejectedValue(new Error('partner_not_found'));
        const app = buildApp();
        const res = await request(app)
            .patch(`/operator/partners/${PARTNER_ID}/link-account`)
            .send({ linked_account_id: LINKED_ACCOUNT_ID });
        expect(res.status).toBe(404);
    });

    it('returns 400 when the linked account does not exist', async () => {
        partnersService.setPartnerLinkedAccount.mockRejectedValue(
            new Error('partner_linked_account_invalid')
        );
        const app = buildApp();
        const res = await request(app)
            .patch(`/operator/partners/${PARTNER_ID}/link-account`)
            .send({ linked_account_id: LINKED_ACCOUNT_ID });
        expect(res.status).toBe(400);
        expect(res.body.message_key).toBe('validation.partner_linked_account_invalid');
    });

    it('returns 400 when the linked account is inactive', async () => {
        partnersService.setPartnerLinkedAccount.mockRejectedValue(
            new Error('partner_linked_account_inactive')
        );
        const app = buildApp();
        const res = await request(app)
            .patch(`/operator/partners/${PARTNER_ID}/link-account`)
            .send({ linked_account_id: LINKED_ACCOUNT_ID });
        expect(res.status).toBe(400);
        expect(res.body.message_key).toBe('validation.partner_linked_account_inactive');
    });

    it('returns 400 when the linked account is not a logistics account', async () => {
        partnersService.setPartnerLinkedAccount.mockRejectedValue(
            new Error('partner_linked_account_not_logistics')
        );
        const app = buildApp();
        const res = await request(app)
            .patch(`/operator/partners/${PARTNER_ID}/link-account`)
            .send({ linked_account_id: LINKED_ACCOUNT_ID });
        expect(res.status).toBe(400);
        expect(res.body.message_key).toBe('validation.partner_linked_account_not_logistics');
    });

    it('returns 400 with partner_relink_forbidden when the partner is already linked to a different non-null account', async () => {
        partnersService.setPartnerLinkedAccount.mockRejectedValue(
            new Error('partner_relink_forbidden')
        );
        const app = buildApp();
        const res = await request(app)
            .patch(`/operator/partners/${PARTNER_ID}/link-account`)
            .send({ linked_account_id: LINKED_ACCOUNT_ID });
        expect(res.status).toBe(400);
        expect(res.body.message_key).toBe('validation.partner_relink_forbidden');
    });

    it('returns 400 with partner_link_service_route_conversion_conflict when a service-route template would become invalid after conversion', async () => {
        partnersService.setPartnerLinkedAccount.mockRejectedValue(
            new Error('partner_link_service_route_conversion_conflict')
        );
        const app = buildApp();
        const res = await request(app)
            .patch(`/operator/partners/${PARTNER_ID}/link-account`)
            .send({ linked_account_id: LINKED_ACCOUNT_ID });
        expect(res.status).toBe(400);
        expect(res.body.message_key).toBe('validation.partner_link_service_route_conversion_conflict');
    });
});
