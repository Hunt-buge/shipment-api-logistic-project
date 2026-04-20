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

describe('requireAccountRoles middleware', () => {
    beforeEach(() => {
        jest.clearAllMocks();
    });

    it('reuses req.userRoles when present', async () => {
        const middleware = requireAccountRoles(['admin']);
        const req = {
            user: { user_id: 'user-1' },
            account: { _id: 'account-1' },
            userRoles: [
                {
                    account_id: { _id: 'account-1' },
                    role: 'admin',
                },
            ],
        };
        const res = createResponse();
        const next = jest.fn();

        await middleware(req, res, next);

        expect(userRolesService.getUserRolesByUserId).not.toHaveBeenCalled();
        expect(next).toHaveBeenCalled();
    });

    it('falls back to service lookup when req.userRoles is absent', async () => {
        userRolesService.getUserRolesByUserId.mockResolvedValue([
            {
                account_id: { _id: 'account-1' },
                role: 'admin',
            },
        ]);

        const middleware = requireAccountRoles(['admin']);
        const req = {
            user: { user_id: 'user-1' },
            account: { _id: 'account-1' },
        };
        const res = createResponse();
        const next = jest.fn();

        await middleware(req, res, next);

        expect(userRolesService.getUserRolesByUserId).toHaveBeenCalledWith('user-1');
        expect(next).toHaveBeenCalled();
    });
});