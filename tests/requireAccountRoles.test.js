jest.mock('../src/modules/user_roles/user_roles.service', () => ({
    getUserRolesByUserId: jest.fn(),
}));

const requireAccountRoles = require('../src/middleware/requireAccountRoles');
const userRolesService = require('../src/modules/user_roles/user_roles.service');

function createResponse() {
    return {
        status: jest.fn().mockReturnThis(),
        json: jest.fn(),
    };
}

const ACCOUNT_ID = 'account-1';
const OTHER_ACCOUNT_ID = 'account-other';

describe('requireAccountRoles middleware', () => {
    beforeEach(() => {
        jest.clearAllMocks();
    });

    describe('with req.activeMembership attached by requireAccountContext', () => {
        it('allows the request when activeMembership.role is in the allowed list', async () => {
            const middleware = requireAccountRoles(['admin']);
            const req = {
                user: { user_id: 'user-1' },
                account: { _id: ACCOUNT_ID },
                activeMembership: { _id: 'm-1', account_id: { _id: ACCOUNT_ID }, role: 'admin' },
            };
            const res = createResponse();
            const next = jest.fn();

            await middleware(req, res, next);

            expect(next).toHaveBeenCalledTimes(1);
            expect(res.status).not.toHaveBeenCalled();
            expect(userRolesService.getUserRolesByUserId).not.toHaveBeenCalled();
        });

        it('denies the request with 403 when activeMembership.role is not in the allowed list', async () => {
            const middleware = requireAccountRoles(['admin']);
            const req = {
                user: { user_id: 'user-1' },
                account: { _id: ACCOUNT_ID },
                activeMembership: { _id: 'm-1', account_id: { _id: ACCOUNT_ID }, role: 'driver' },
            };
            const res = createResponse();
            const next = jest.fn();

            await middleware(req, res, next);

            expect(res.status).toHaveBeenCalledWith(403);
            expect(res.json).toHaveBeenCalledWith(expect.objectContaining({
                message_key: 'auth.forbidden',
            }));
            expect(next).not.toHaveBeenCalled();
        });

        it('uses activeMembership.role as the authority even when req.userRoles contains another same-account role', async () => {
            // Dirty-data scenario: the singular membership picked by
            // requireAccountContext is driver, but the raw role list still
            // carries an admin row for the same account. The gate must
            // honour the singular membership and deny — no role union.
            const middleware = requireAccountRoles(['admin']);
            const req = {
                user: { user_id: 'user-1' },
                account: { _id: ACCOUNT_ID },
                activeMembership: { _id: 'm-driver', account_id: { _id: ACCOUNT_ID }, role: 'driver' },
                userRoles: [
                    { _id: 'm-driver', account_id: { _id: ACCOUNT_ID }, role: 'driver' },
                    { _id: 'm-admin-dup', account_id: { _id: ACCOUNT_ID }, role: 'admin' },
                ],
            };
            const res = createResponse();
            const next = jest.fn();

            await middleware(req, res, next);

            expect(res.status).toHaveBeenCalledWith(403);
            expect(next).not.toHaveBeenCalled();
        });
    });

    describe('fallback path (req.activeMembership absent)', () => {
        it('reuses req.userRoles and allows when the singular matching row has an allowed role', async () => {
            const middleware = requireAccountRoles(['admin']);
            const req = {
                user: { user_id: 'user-1' },
                account: { _id: ACCOUNT_ID },
                userRoles: [
                    { account_id: { _id: ACCOUNT_ID }, role: 'admin' },
                ],
            };
            const res = createResponse();
            const next = jest.fn();

            await middleware(req, res, next);

            expect(userRolesService.getUserRolesByUserId).not.toHaveBeenCalled();
            expect(next).toHaveBeenCalled();
        });

        it('reuses req.userRoles and allows when the singular matching row uses a raw account_id value', async () => {
            const middleware = requireAccountRoles(['admin']);
            const req = {
                user: { user_id: 'user-1' },
                account: { _id: ACCOUNT_ID },
                userRoles: [
                    { account_id: ACCOUNT_ID, role: 'admin' },
                ],
            };
            const res = createResponse();
            const next = jest.fn();

            await middleware(req, res, next);

            expect(userRolesService.getUserRolesByUserId).not.toHaveBeenCalled();
            expect(next).toHaveBeenCalledTimes(1);
            expect(res.status).not.toHaveBeenCalled();
            expect(res.json).not.toHaveBeenCalled();
        });

        it('falls back to the service lookup when req.userRoles is absent', async () => {
            userRolesService.getUserRolesByUserId.mockResolvedValue([
                { account_id: { _id: ACCOUNT_ID }, role: 'admin' },
            ]);

            const middleware = requireAccountRoles(['admin']);
            const req = {
                user: { user_id: 'user-1' },
                account: { _id: ACCOUNT_ID },
            };
            const res = createResponse();
            const next = jest.fn();

            await middleware(req, res, next);

            expect(userRolesService.getUserRolesByUserId).toHaveBeenCalledWith('user-1');
            expect(next).toHaveBeenCalled();
        });

        it('fails closed with 403 when fallback finds more than one matching same-account membership', async () => {
            const middleware = requireAccountRoles(['admin']);
            const req = {
                user: { user_id: 'user-1' },
                account: { _id: ACCOUNT_ID },
                userRoles: [
                    { account_id: { _id: ACCOUNT_ID }, role: 'admin' },
                    { account_id: { _id: ACCOUNT_ID }, role: 'driver' },
                ],
            };
            const res = createResponse();
            const next = jest.fn();

            await middleware(req, res, next);

            expect(res.status).toHaveBeenCalledWith(403);
            expect(next).not.toHaveBeenCalled();
        });

        it('denies a user whose only role is for a different account', async () => {
            const middleware = requireAccountRoles(['admin']);
            const req = {
                user: { user_id: 'user-1' },
                account: { _id: ACCOUNT_ID },
                userRoles: [
                    { account_id: { _id: OTHER_ACCOUNT_ID }, role: 'admin' },
                ],
            };
            const res = createResponse();
            const next = jest.fn();

            await middleware(req, res, next);

            expect(res.status).toHaveBeenCalledWith(403);
            expect(next).not.toHaveBeenCalled();
        });
    });
});
