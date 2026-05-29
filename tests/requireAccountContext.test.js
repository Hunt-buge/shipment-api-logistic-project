jest.mock('../src/modules/accounts/accounts.service', () => ({
    getAccountById: jest.fn(),
}));

jest.mock('../src/modules/user_roles/user_roles.service', () => ({
    getUserRolesByUserId: jest.fn(),
}));

const requireAccountContext = require('../src/middleware/requireAccountContext');
const accountsService = require('../src/modules/accounts/accounts.service');
const userRolesService = require('../src/modules/user_roles/user_roles.service');

function createResponse() {
    return {
        status: jest.fn().mockReturnThis(),
        json: jest.fn().mockReturnThis(),
    };
}

const USER_ID = 'user-1';
const ACCOUNT_ID = '6650f0a1c8b9d4e2f3a1b2c3';
const OTHER_ACCOUNT_ID = '6650f0a1c8b9d4e2f3a1b2c4';

function buildReq({ accountId = ACCOUNT_ID, user_id = USER_ID } = {}) {
    return {
        headers: accountId === undefined ? {} : { 'x-account-id': accountId },
        user: { user_id },
    };
}

function activeAccount(overrides = {}) {
    return {
        _id: ACCOUNT_ID,
        name: 'Acme',
        account_type: 'operator',
        is_active: true,
        ...overrides,
    };
}

describe('requireAccountContext middleware', () => {
    beforeEach(() => {
        jest.clearAllMocks();
    });

    it('returns 400 account_context.missing_account_id when x-account-id is absent', async () => {
        const req = { headers: {}, user: { user_id: USER_ID } };
        const res = createResponse();
        const next = jest.fn();

        await requireAccountContext(req, res, next);

        expect(res.status).toHaveBeenCalledWith(400);
        expect(res.json).toHaveBeenCalledWith(expect.objectContaining({
            message_key: 'account_context.missing_account_id',
        }));
        expect(next).not.toHaveBeenCalled();
        expect(accountsService.getAccountById).not.toHaveBeenCalled();
    });

    it('returns 400 validation.account_id_invalid when x-account-id is not a 24-hex ObjectId and never reaches the service layer (SHA-60)', async () => {
        const req = {
            headers: { 'x-account-id': 'not-a-valid-id' },
            user: { user_id: USER_ID },
        };
        const res = createResponse();
        const next = jest.fn();

        await requireAccountContext(req, res, next);

        expect(res.status).toHaveBeenCalledWith(400);
        expect(res.json).toHaveBeenCalledWith({
            message_key: 'validation.account_id_invalid',
            message: 'Invalid account ID',
        });
        expect(next).not.toHaveBeenCalled();
        expect(accountsService.getAccountById).not.toHaveBeenCalled();
        expect(userRolesService.getUserRolesByUserId).not.toHaveBeenCalled();
    });

    it('returns 404 account_context.account_not_found when the account does not exist', async () => {
        accountsService.getAccountById.mockResolvedValue(null);
        userRolesService.getUserRolesByUserId.mockResolvedValue([]);

        const req = buildReq();
        const res = createResponse();
        const next = jest.fn();

        await requireAccountContext(req, res, next);

        expect(res.status).toHaveBeenCalledWith(404);
        expect(res.json).toHaveBeenCalledWith(expect.objectContaining({
            message_key: 'account_context.account_not_found',
        }));
        expect(next).not.toHaveBeenCalled();
    });

    it('returns 404 account_context.account_not_found when the account is inactive', async () => {
        accountsService.getAccountById.mockResolvedValue(activeAccount({ is_active: false }));
        userRolesService.getUserRolesByUserId.mockResolvedValue([
            { account_id: { _id: ACCOUNT_ID }, role: 'admin' },
        ]);

        const req = buildReq();
        const res = createResponse();
        const next = jest.fn();

        await requireAccountContext(req, res, next);

        expect(res.status).toHaveBeenCalledWith(404);
        expect(res.json).toHaveBeenCalledWith(expect.objectContaining({
            message_key: 'account_context.account_not_found',
        }));
        expect(next).not.toHaveBeenCalled();
    });

    it('returns 403 account_context.forbidden_account when the user has no membership for the selected account', async () => {
        accountsService.getAccountById.mockResolvedValue(activeAccount());
        userRolesService.getUserRolesByUserId.mockResolvedValue([
            { account_id: { _id: OTHER_ACCOUNT_ID }, role: 'admin' },
        ]);

        const req = buildReq();
        const res = createResponse();
        const next = jest.fn();

        await requireAccountContext(req, res, next);

        expect(res.status).toHaveBeenCalledWith(403);
        expect(res.json).toHaveBeenCalledWith(expect.objectContaining({
            message_key: 'account_context.forbidden_account',
        }));
        expect(next).not.toHaveBeenCalled();
    });

    it('attaches account, activeMembership, and userRoles when exactly one matching membership exists', async () => {
        const account = activeAccount();
        const membership = {
            _id: 'membership-1',
            account_id: { _id: ACCOUNT_ID },
            role: 'admin',
            is_active: true,
        };
        accountsService.getAccountById.mockResolvedValue(account);
        userRolesService.getUserRolesByUserId.mockResolvedValue([
            membership,
            { _id: 'membership-other', account_id: { _id: OTHER_ACCOUNT_ID }, role: 'driver', is_active: true },
        ]);

        const req = buildReq();
        const res = createResponse();
        const next = jest.fn();

        await requireAccountContext(req, res, next);

        expect(req.account).toBe(account);
        expect(req.activeMembership).toBe(membership);
        expect(Array.isArray(req.userRoles)).toBe(true);
        expect(req.userRoles).toHaveLength(2);
        expect(next).toHaveBeenCalledTimes(1);
        expect(res.status).not.toHaveBeenCalled();
    });

    it('matches the membership when account_id is a populated subdocument', async () => {
        accountsService.getAccountById.mockResolvedValue(activeAccount());
        userRolesService.getUserRolesByUserId.mockResolvedValue([
            { _id: 'membership-populated', account_id: { _id: ACCOUNT_ID, name: 'Acme' }, role: 'operations' },
        ]);

        const req = buildReq();
        const res = createResponse();
        const next = jest.fn();

        await requireAccountContext(req, res, next);

        expect(next).toHaveBeenCalledTimes(1);
        expect(req.activeMembership.role).toBe('operations');
    });

    it('matches the membership when account_id is a raw ObjectId-shaped value', async () => {
        accountsService.getAccountById.mockResolvedValue(activeAccount());
        userRolesService.getUserRolesByUserId.mockResolvedValue([
            { _id: 'membership-raw', account_id: ACCOUNT_ID, role: 'driver' },
        ]);

        const req = buildReq();
        const res = createResponse();
        const next = jest.fn();

        await requireAccountContext(req, res, next);

        expect(next).toHaveBeenCalledTimes(1);
        expect(req.activeMembership.role).toBe('driver');
    });

    it('fails closed with 403 account_context.forbidden_account when duplicate same-account memberships are present', async () => {
        accountsService.getAccountById.mockResolvedValue(activeAccount());
        userRolesService.getUserRolesByUserId.mockResolvedValue([
            { _id: 'membership-dup-1', account_id: { _id: ACCOUNT_ID }, role: 'admin' },
            { _id: 'membership-dup-2', account_id: { _id: ACCOUNT_ID }, role: 'driver' },
        ]);

        const req = buildReq();
        const res = createResponse();
        const next = jest.fn();

        await requireAccountContext(req, res, next);

        expect(res.status).toHaveBeenCalledWith(403);
        expect(res.json).toHaveBeenCalledWith(expect.objectContaining({
            message_key: 'account_context.forbidden_account',
        }));
        expect(next).not.toHaveBeenCalled();
        expect(req.activeMembership).toBeUndefined();
    });
});
