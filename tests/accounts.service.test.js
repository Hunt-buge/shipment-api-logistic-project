jest.mock('../src/modules/accounts/accounts.repository', () => ({
    createAccount: jest.fn(),
    findById: jest.fn(),
    listAccounts: jest.fn(),
    findByIdWithMembersCount: jest.fn(),
    updateById: jest.fn(),
}));

jest.mock('../src/modules/users/users.service', () => ({
    findOrCreateUserByPhoneNumber: jest.fn(),
    getUserById: jest.fn(),
    getUserByPhoneNumber: jest.fn(),
    updateUserById: jest.fn(),
}));

jest.mock('../src/modules/user_roles/user_roles.service', () => ({
    createUserRole: jest.fn(),
    getUserRolesByUserId: jest.fn(),
    getMembersByAccountId: jest.fn(),
    getUserRoleById: jest.fn(),
    updateMemberRole: jest.fn(),
    updateMemberById: jest.fn(),
}));

jest.mock('../src/modules/destinations/destinations.repository', () => ({
    findById: jest.fn(),
}));

const accountsService = require('../src/modules/accounts/accounts.service');
const userRolesService = require('../src/modules/user_roles/user_roles.service');
const destinationsRepository = require('../src/modules/destinations/destinations.repository');

describe('Accounts service admin guard', () => {
    const accountId = '69e3fe91f104639da44ca2af';
    const userRoleId = '69e50ac60f0fe9a7a51c6968';
    const userId = '69e50ac60f0fe9a7a51c6967';

    beforeEach(() => {
        jest.clearAllMocks();
    });

    it('blocks inactivating the last active admin', async () => {
        userRolesService.getUserRoleById.mockResolvedValue({
            _id: userRoleId,
            account_id: accountId,
            user_id: userId,
            role: 'admin',
            is_active: true,
            is_deleted: false,
        });
        userRolesService.getMembersByAccountId.mockResolvedValue([
            {
                _id: userRoleId,
                account_id: accountId,
                user_id: userId,
                role: 'admin',
                is_active: true,
                is_deleted: false,
            },
        ]);

        await expect(
            accountsService.inactivateAccountMember({ account_id: accountId, user_role_id: userRoleId })
        ).rejects.toThrow('last_active_admin_required');

        expect(userRolesService.updateMemberById).not.toHaveBeenCalled();
    });

    it('blocks removing the last active admin', async () => {
        userRolesService.getUserRoleById.mockResolvedValue({
            _id: userRoleId,
            account_id: accountId,
            user_id: userId,
            role: 'admin',
            is_active: true,
            is_deleted: false,
        });
        userRolesService.getMembersByAccountId.mockResolvedValue([
            {
                _id: userRoleId,
                account_id: accountId,
                user_id: userId,
                role: 'admin',
                is_active: true,
                is_deleted: false,
            },
        ]);

        await expect(
            accountsService.removeAccountMember({ account_id: accountId, user_role_id: userRoleId })
        ).rejects.toThrow('last_active_admin_required');

        expect(userRolesService.updateMemberById).not.toHaveBeenCalled();
    });

    it('blocks changing the last active admin role away from admin', async () => {
        userRolesService.getUserRoleById.mockResolvedValue({
            _id: userRoleId,
            account_id: accountId,
            user_id: { _id: userId },
            role: 'admin',
            is_active: true,
            is_deleted: false,
        });
        userRolesService.getMembersByAccountId.mockResolvedValue([
            {
                _id: userRoleId,
                account_id: accountId,
                user_id: userId,
                role: 'admin',
                is_active: true,
                is_deleted: false,
            },
        ]);

        await expect(
            accountsService.editAccountMember({
                account_id: accountId,
                user_role_id: userRoleId,
                first_name: 'Ahmad',
                last_name: 'Ali',
                role: 'operations',
            })
        ).rejects.toThrow('last_active_admin_required');

        expect(userRolesService.updateMemberRole).not.toHaveBeenCalled();
    });

    it('persists default_ship_from_city_id when editing a member', async () => {
        userRolesService.getUserRoleById.mockResolvedValue({
            _id: userRoleId,
            account_id: accountId,
            user_id: { _id: userId },
            role: 'operations',
            is_active: true,
            is_deleted: false,
        });

        destinationsRepository.findById.mockResolvedValue({
            _id: '69e3fe91f104639da44ca301',
            type: 'city',
            is_active: true,
        });

        userRolesService.updateMemberById.mockResolvedValue({
            _id: userRoleId,
        });

        await accountsService.editAccountMember({
            account_id: accountId,
            user_role_id: userRoleId,
            role: 'operations',
            default_ship_from_city_id: '69e3fe91f104639da44ca301',
        });

        expect(userRolesService.updateMemberById).toHaveBeenCalledWith(userRoleId, {
            role: 'operations',
            default_ship_from_city_id: '69e3fe91f104639da44ca301',
        });
    });
});