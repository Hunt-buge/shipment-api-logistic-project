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
    findNonDeletedMembership: jest.fn(),
    getMembersByAccountId: jest.fn(),
    getUserRoleById: jest.fn(),
    updateMemberRole: jest.fn(),
    updateMemberById: jest.fn(),
}));

jest.mock('../src/modules/locations/locations.repository', () => ({
    findById: jest.fn(),
}));

jest.mock('../src/modules/destinations/destinations.repository', () => ({
    findById: jest.fn(),
}));

const accountsService = require('../src/modules/accounts/accounts.service');
const userRolesService = require('../src/modules/user_roles/user_roles.service');
const locationsRepository = require('../src/modules/locations/locations.repository');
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
        const accountsRepository = require('../src/modules/accounts/accounts.repository');
        accountsRepository.findById.mockResolvedValue({
            _id: accountId,
            account_type: 'operator',
        });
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

    it('persists default_location_id when editing a member on a logistics account', async () => {
        const accountsRepository = require('../src/modules/accounts/accounts.repository');
        const logisticsAccountId = '69e3fe91f104639da44ca2bf';
        const locationId = '69e3fe91f104639da44ca501';
        const cityId = '69e3fe91f104639da44ca301';

        accountsRepository.findById.mockResolvedValue({
            _id: logisticsAccountId,
            account_type: 'logistics',
        });

        userRolesService.getUserRoleById.mockResolvedValue({
            _id: userRoleId,
            account_id: logisticsAccountId,
            user_id: { _id: userId },
            role: 'operations',
            is_active: true,
            is_deleted: false,
            default_location_id: null,
        });

        locationsRepository.findById.mockResolvedValue({
            _id: locationId,
            account_id: logisticsAccountId,
            is_active: true,
            destination_id: cityId,
        });

        destinationsRepository.findById.mockResolvedValue({
            _id: cityId,
            type: 'city',
            is_active: true,
        });

        userRolesService.updateMemberById.mockResolvedValue({
            _id: userRoleId,
        });

        await accountsService.editAccountMember({
            account_id: logisticsAccountId,
            user_role_id: userRoleId,
            role: 'operations',
            default_location_id: locationId,
        });

        expect(userRolesService.updateMemberById).toHaveBeenCalledWith(userRoleId, {
            role: 'operations',
            default_location_id: locationId,
        });
    });

    it('rejects logistics edit when existing membership has no default location and PATCH omits default_location_id', async () => {
        const accountsRepository = require('../src/modules/accounts/accounts.repository');
        const logisticsAccountId = '69e3fe91f104639da44ca2bf';

        accountsRepository.findById.mockResolvedValue({
            _id: logisticsAccountId,
            account_type: 'logistics',
        });

        // The existing user_role row has no default_location_id (legacy
        // record or membership that pre-dates the requirement). The
        // effective post-edit state therefore stays null, which the
        // logistics requirement must reject.
        userRolesService.getUserRoleById.mockResolvedValue({
            _id: userRoleId,
            account_id: logisticsAccountId,
            user_id: { _id: userId },
            role: 'operations',
            is_active: true,
            is_deleted: false,
            default_location_id: null,
        });

        await expect(
            accountsService.editAccountMember({
                account_id: logisticsAccountId,
                user_role_id: userRoleId,
                role: 'operations',
                // default_location_id intentionally omitted
            })
        ).rejects.toThrow(/member_default_location_required/);

        expect(locationsRepository.findById).not.toHaveBeenCalled();
        expect(userRolesService.updateMemberById).not.toHaveBeenCalled();
    });

    it('rejects logistics edit when PATCH explicitly clears default_location_id with null', async () => {
        const accountsRepository = require('../src/modules/accounts/accounts.repository');
        const logisticsAccountId = '69e3fe91f104639da44ca2bf';
        const existingLocationId = '69e3fe91f104639da44ca501';

        accountsRepository.findById.mockResolvedValue({
            _id: logisticsAccountId,
            account_type: 'logistics',
        });

        userRolesService.getUserRoleById.mockResolvedValue({
            _id: userRoleId,
            account_id: logisticsAccountId,
            user_id: { _id: userId },
            role: 'operations',
            is_active: true,
            is_deleted: false,
            default_location_id: existingLocationId,
        });

        await expect(
            accountsService.editAccountMember({
                account_id: logisticsAccountId,
                user_role_id: userRoleId,
                role: 'operations',
                default_location_id: null,
            })
        ).rejects.toThrow(/member_default_location_required/);

        expect(userRolesService.updateMemberById).not.toHaveBeenCalled();
    });

    it('allows logistics edit that omits default_location_id when the membership already has one (no-op for the field)', async () => {
        const accountsRepository = require('../src/modules/accounts/accounts.repository');
        const logisticsAccountId = '69e3fe91f104639da44ca2bf';
        const existingLocationId = '69e3fe91f104639da44ca501';

        accountsRepository.findById.mockResolvedValue({
            _id: logisticsAccountId,
            account_type: 'logistics',
        });

        userRolesService.getUserRoleById.mockResolvedValue({
            _id: userRoleId,
            account_id: logisticsAccountId,
            user_id: { _id: userId },
            role: 'operations',
            is_active: true,
            is_deleted: false,
            default_location_id: existingLocationId,
        });

        userRolesService.updateMemberById.mockResolvedValue({ _id: userRoleId });

        await accountsService.editAccountMember({
            account_id: logisticsAccountId,
            user_role_id: userRoleId,
            role: 'driver',
            // default_location_id intentionally omitted; membership stays as-is
        });

        // Field omitted from update — only role plumbed through.
        expect(userRolesService.updateMemberById).toHaveBeenCalledWith(userRoleId, {
            role: 'driver',
        });
        // No re-validation when the caller did not touch the field.
        expect(locationsRepository.findById).not.toHaveBeenCalled();
    });

    // is_active is part of the unified member edit contract. The same
    // service method that updates role/name/phone/default location also
    // updates active state when the caller supplies it. The last-active-
    // admin guard must run against the combined final state — role and
    // active-status changes can each pass independently but together
    // orphan the account.
    it('persists is_active=false when supplied in the unified PATCH', async () => {
        const accountsRepository = require('../src/modules/accounts/accounts.repository');
        accountsRepository.findById.mockResolvedValue({
            _id: accountId,
            account_type: 'operator',
        });
        userRolesService.getUserRoleById.mockResolvedValue({
            _id: userRoleId,
            account_id: accountId,
            user_id: { _id: userId },
            role: 'operations',
            is_active: true,
            is_deleted: false,
        });
        userRolesService.updateMemberById.mockResolvedValue({ _id: userRoleId });

        await accountsService.editAccountMember({
            account_id: accountId,
            user_role_id: userRoleId,
            role: 'operations',
            is_active: false,
        });

        expect(userRolesService.updateMemberById).toHaveBeenCalledWith(userRoleId, {
            role: 'operations',
            is_active: false,
        });
    });

    it('persists is_active=true to reactivate a previously inactive member via unified PATCH', async () => {
        const accountsRepository = require('../src/modules/accounts/accounts.repository');
        accountsRepository.findById.mockResolvedValue({
            _id: accountId,
            account_type: 'operator',
        });
        userRolesService.getUserRoleById.mockResolvedValue({
            _id: userRoleId,
            account_id: accountId,
            user_id: { _id: userId },
            role: 'operations',
            is_active: false,
            is_deleted: false,
        });
        userRolesService.updateMemberById.mockResolvedValue({ _id: userRoleId });

        await accountsService.editAccountMember({
            account_id: accountId,
            user_role_id: userRoleId,
            role: 'operations',
            is_active: true,
        });

        expect(userRolesService.updateMemberById).toHaveBeenCalledWith(userRoleId, {
            role: 'operations',
            is_active: true,
        });
    });

    it('omits is_active from the update when the caller does not supply it', async () => {
        const accountsRepository = require('../src/modules/accounts/accounts.repository');
        accountsRepository.findById.mockResolvedValue({
            _id: accountId,
            account_type: 'operator',
        });
        userRolesService.getUserRoleById.mockResolvedValue({
            _id: userRoleId,
            account_id: accountId,
            user_id: { _id: userId },
            role: 'operations',
            is_active: true,
            is_deleted: false,
        });
        userRolesService.updateMemberById.mockResolvedValue({ _id: userRoleId });

        await accountsService.editAccountMember({
            account_id: accountId,
            user_role_id: userRoleId,
            role: 'operations',
        });

        expect(userRolesService.updateMemberById).toHaveBeenCalledWith(userRoleId, {
            role: 'operations',
        });
    });

    it('blocks inactivating the last active admin via unified PATCH (is_active=false)', async () => {
        const accountsRepository = require('../src/modules/accounts/accounts.repository');
        accountsRepository.findById.mockResolvedValue({
            _id: accountId,
            account_type: 'operator',
        });
        userRolesService.getUserRoleById.mockResolvedValue({
            _id: userRoleId,
            account_id: accountId,
            user_id: { _id: userId },
            role: 'admin',
            is_active: true,
            is_deleted: false,
        });
        userRolesService.getMembersByAccountId.mockResolvedValue([
            { _id: userRoleId, role: 'admin', is_active: true, is_deleted: false },
        ]);

        await expect(
            accountsService.editAccountMember({
                account_id: accountId,
                user_role_id: userRoleId,
                role: 'admin',
                is_active: false,
            })
        ).rejects.toThrow('last_active_admin_required');

        expect(userRolesService.updateMemberById).not.toHaveBeenCalled();
    });

    it('blocks a combined role+is_active edit that would leave no active admin', async () => {
        // The guard must look at the *effective* post-edit state. Here the
        // caller keeps role=admin but flips is_active to false — neither
        // alone would orphan the account, but combined they do.
        const accountsRepository = require('../src/modules/accounts/accounts.repository');
        accountsRepository.findById.mockResolvedValue({
            _id: accountId,
            account_type: 'operator',
        });
        userRolesService.getUserRoleById.mockResolvedValue({
            _id: userRoleId,
            account_id: accountId,
            user_id: { _id: userId },
            role: 'admin',
            is_active: true,
            is_deleted: false,
        });
        userRolesService.getMembersByAccountId.mockResolvedValue([
            { _id: userRoleId, role: 'admin', is_active: true, is_deleted: false },
            { _id: 'other', role: 'operations', is_active: true, is_deleted: false },
        ]);

        await expect(
            accountsService.editAccountMember({
                account_id: accountId,
                user_role_id: userRoleId,
                role: 'admin',
                is_active: false,
            })
        ).rejects.toThrow('last_active_admin_required');
    });

    it('allows reactivating an inactive admin via unified PATCH when other admins remain', async () => {
        const accountsRepository = require('../src/modules/accounts/accounts.repository');
        accountsRepository.findById.mockResolvedValue({
            _id: accountId,
            account_type: 'operator',
        });
        userRolesService.getUserRoleById.mockResolvedValue({
            _id: userRoleId,
            account_id: accountId,
            user_id: { _id: userId },
            role: 'admin',
            is_active: false,
            is_deleted: false,
        });
        userRolesService.updateMemberById.mockResolvedValue({ _id: userRoleId });

        await accountsService.editAccountMember({
            account_id: accountId,
            user_role_id: userRoleId,
            role: 'admin',
            is_active: true,
        });

        expect(userRolesService.updateMemberById).toHaveBeenCalledWith(userRoleId, {
            role: 'admin',
            is_active: true,
        });
    });
});

describe('Accounts service operator role assignment', () => {
    const accountsRepository = require('../src/modules/accounts/accounts.repository');
    const usersService = require('../src/modules/users/users.service');
    const operatorAccountId = '69e3fe91f104639da44ca2af';
    const newUserId = '69e50ac60f0fe9a7a51c6970';

    beforeEach(() => {
        jest.clearAllMocks();
        accountsRepository.findById.mockResolvedValue({
            _id: operatorAccountId,
            account_type: 'operator',
        });
        usersService.findOrCreateUserByPhoneNumber.mockResolvedValue({ _id: newUserId });
        userRolesService.findNonDeletedMembership.mockResolvedValue(null);
        userRolesService.createUserRole.mockImplementation(async (input) => ({
            _id: '69e50ac60f0fe9a7a51c6971',
            ...input,
        }));
    });

    it.each(['admin', 'operations', 'driver'])(
        'allows operator admin to add member with role %s to operator account',
        async (role) => {
            const result = await accountsService.addUserToAccount({
                account_id: operatorAccountId,
                phone_number: '+963900005601',
                first_name: 'Ahmad',
                last_name: 'Ali',
                role,
            });

            expect(userRolesService.createUserRole).toHaveBeenCalledWith({
                user_id: newUserId,
                account_id: operatorAccountId,
                role,
            });
            expect(result.user_role.role).toBe(role);
        }
    );

    it('allows editing an operator member to operations when other admins remain', async () => {
        const userRoleId = '69e50ac60f0fe9a7a51c6968';
        userRolesService.getUserRoleById.mockResolvedValue({
            _id: userRoleId,
            account_id: operatorAccountId,
            user_id: { _id: newUserId },
            role: 'admin',
            is_active: true,
            is_deleted: false,
        });
        userRolesService.getMembersByAccountId.mockResolvedValue([
            { _id: userRoleId, role: 'admin', is_active: true, is_deleted: false },
            { _id: 'other', role: 'admin', is_active: true, is_deleted: false },
        ]);
        userRolesService.updateMemberById.mockResolvedValue({ _id: userRoleId, role: 'operations' });

        const result = await accountsService.editAccountMember({
            account_id: operatorAccountId,
            user_role_id: userRoleId,
            role: 'operations',
        });

        expect(userRolesService.updateMemberById).toHaveBeenCalledWith(userRoleId, { role: 'operations' });
        expect(result.role).toBe('operations');
    });

    it('allows editing an operator member to driver when other admins remain', async () => {
        const userRoleId = '69e50ac60f0fe9a7a51c6968';
        userRolesService.getUserRoleById.mockResolvedValue({
            _id: userRoleId,
            account_id: operatorAccountId,
            user_id: { _id: newUserId },
            role: 'operations',
            is_active: true,
            is_deleted: false,
        });
        userRolesService.updateMemberById.mockResolvedValue({ _id: userRoleId, role: 'driver' });

        const result = await accountsService.editAccountMember({
            account_id: operatorAccountId,
            user_role_id: userRoleId,
            role: 'driver',
        });

        expect(userRolesService.updateMemberById).toHaveBeenCalledWith(userRoleId, { role: 'driver' });
        expect(result.role).toBe('driver');
    });
});

describe('Accounts service member create — default_location_id (logistics account)', () => {
    const accountsRepository = require('../src/modules/accounts/accounts.repository');
    const usersService = require('../src/modules/users/users.service');
    const logisticsAccountId = '69e3fe91f104639da44ca2bf';
    const otherAccountId = '69e3fe91f104639da44ca2c0';
    const locationId = '69e3fe91f104639da44ca501';
    const cityId = '69e3fe91f104639da44ca301';
    const newUserId = '69e50ac60f0fe9a7a51c6970';

    beforeEach(() => {
        jest.clearAllMocks();
        accountsRepository.findById.mockResolvedValue({
            _id: logisticsAccountId,
            account_type: 'logistics',
        });
        usersService.findOrCreateUserByPhoneNumber.mockResolvedValue({ _id: newUserId });
        userRolesService.findNonDeletedMembership.mockResolvedValue(null);
        userRolesService.createUserRole.mockImplementation(async (input) => ({
            _id: '69e50ac60f0fe9a7a51c6971',
            ...input,
        }));
    });

    function mockValidLocation() {
        locationsRepository.findById.mockResolvedValue({
            _id: locationId,
            account_id: logisticsAccountId,
            is_active: true,
            destination_id: cityId,
        });
        destinationsRepository.findById.mockResolvedValue({
            _id: cityId,
            type: 'city',
            is_active: true,
        });
    }

    it('forwards default_location_id to createUserRole when a valid active account-owned location with active city destination is supplied', async () => {
        mockValidLocation();

        const result = await accountsService.addUserToAccount({
            account_id: logisticsAccountId,
            phone_number: '+963900005611',
            first_name: 'Layla',
            last_name: 'Khalil',
            role: 'driver',
            default_location_id: locationId,
        });

        expect(locationsRepository.findById).toHaveBeenCalledWith(locationId);
        expect(destinationsRepository.findById).toHaveBeenCalledWith(cityId);
        expect(userRolesService.createUserRole).toHaveBeenCalledWith({
            user_id: newUserId,
            account_id: logisticsAccountId,
            role: 'driver',
            default_location_id: locationId,
        });
        expect(result.user_role.default_location_id).toBe(locationId);
    });

    it('rejects logistics member create without default_location_id (undefined)', async () => {
        await expect(
            accountsService.addUserToAccount({
                account_id: logisticsAccountId,
                phone_number: '+963900005612',
                first_name: 'Omar',
                last_name: 'Hassan',
                role: 'admin',
            })
        ).rejects.toThrow(/member_default_location_required/);

        expect(locationsRepository.findById).not.toHaveBeenCalled();
        expect(userRolesService.createUserRole).not.toHaveBeenCalled();
    });

    it('rejects logistics member create with default_location_id explicitly null', async () => {
        await expect(
            accountsService.addUserToAccount({
                account_id: logisticsAccountId,
                phone_number: '+963900005613',
                first_name: 'Yara',
                last_name: 'Saleh',
                role: 'operations',
                default_location_id: null,
            })
        ).rejects.toThrow(/member_default_location_required/);

        expect(locationsRepository.findById).not.toHaveBeenCalled();
        expect(userRolesService.createUserRole).not.toHaveBeenCalled();
    });

    it('rejects when the supplied location id does not exist', async () => {
        locationsRepository.findById.mockResolvedValue(null);

        await expect(
            accountsService.addUserToAccount({
                account_id: logisticsAccountId,
                phone_number: '+963900005614',
                first_name: 'Test',
                last_name: 'User',
                role: 'driver',
                default_location_id: locationId,
            })
        ).rejects.toThrow(/member_default_location_invalid_or_inactive/);

        expect(userRolesService.createUserRole).not.toHaveBeenCalled();
    });

    it('rejects when the supplied location belongs to a different account', async () => {
        locationsRepository.findById.mockResolvedValue({
            _id: locationId,
            account_id: otherAccountId,
            is_active: true,
            destination_id: cityId,
        });

        await expect(
            accountsService.addUserToAccount({
                account_id: logisticsAccountId,
                phone_number: '+963900005615',
                first_name: 'Test',
                last_name: 'User',
                role: 'driver',
                default_location_id: locationId,
            })
        ).rejects.toThrow(/member_default_location_account_mismatch/);

        expect(userRolesService.createUserRole).not.toHaveBeenCalled();
    });

    it('rejects when the supplied location is inactive', async () => {
        locationsRepository.findById.mockResolvedValue({
            _id: locationId,
            account_id: logisticsAccountId,
            is_active: false,
            destination_id: cityId,
        });

        await expect(
            accountsService.addUserToAccount({
                account_id: logisticsAccountId,
                phone_number: '+963900005616',
                first_name: 'Test',
                last_name: 'User',
                role: 'driver',
                default_location_id: locationId,
            })
        ).rejects.toThrow(/member_default_location_invalid_or_inactive/);

        expect(userRolesService.createUserRole).not.toHaveBeenCalled();
    });

    it('rejects when the location has no destination_id', async () => {
        locationsRepository.findById.mockResolvedValue({
            _id: locationId,
            account_id: logisticsAccountId,
            is_active: true,
            destination_id: null,
        });

        await expect(
            accountsService.addUserToAccount({
                account_id: logisticsAccountId,
                phone_number: '+963900005617',
                first_name: 'Test',
                last_name: 'User',
                role: 'driver',
                default_location_id: locationId,
            })
        ).rejects.toThrow(/member_default_location_destination_invalid/);

        expect(userRolesService.createUserRole).not.toHaveBeenCalled();
    });

    it('rejects when the destination is missing', async () => {
        locationsRepository.findById.mockResolvedValue({
            _id: locationId,
            account_id: logisticsAccountId,
            is_active: true,
            destination_id: cityId,
        });
        destinationsRepository.findById.mockResolvedValue(null);

        await expect(
            accountsService.addUserToAccount({
                account_id: logisticsAccountId,
                phone_number: '+963900005618',
                first_name: 'Test',
                last_name: 'User',
                role: 'driver',
                default_location_id: locationId,
            })
        ).rejects.toThrow(/member_default_location_destination_invalid/);
    });

    it('rejects when the destination is inactive', async () => {
        locationsRepository.findById.mockResolvedValue({
            _id: locationId,
            account_id: logisticsAccountId,
            is_active: true,
            destination_id: cityId,
        });
        destinationsRepository.findById.mockResolvedValue({
            _id: cityId,
            type: 'city',
            is_active: false,
        });

        await expect(
            accountsService.addUserToAccount({
                account_id: logisticsAccountId,
                phone_number: '+963900005619',
                first_name: 'Test',
                last_name: 'User',
                role: 'driver',
                default_location_id: locationId,
            })
        ).rejects.toThrow(/member_default_location_destination_invalid/);
    });

    it('rejects when the destination is not city-type', async () => {
        locationsRepository.findById.mockResolvedValue({
            _id: locationId,
            account_id: logisticsAccountId,
            is_active: true,
            destination_id: cityId,
        });
        destinationsRepository.findById.mockResolvedValue({
            _id: cityId,
            type: 'governorate',
            is_active: true,
        });

        await expect(
            accountsService.addUserToAccount({
                account_id: logisticsAccountId,
                phone_number: '+963900005620',
                first_name: 'Test',
                last_name: 'User',
                role: 'driver',
                default_location_id: locationId,
            })
        ).rejects.toThrow(/member_default_location_destination_invalid/);
    });
});

describe('Accounts service member create — default_location_id (customer account exemption)', () => {
    const accountsRepository = require('../src/modules/accounts/accounts.repository');
    const usersService = require('../src/modules/users/users.service');
    const customerAccountId = '69e3fe91f104639da44ca2c1';
    const newUserId = '69e50ac60f0fe9a7a51c6970';

    beforeEach(() => {
        jest.clearAllMocks();
        accountsRepository.findById.mockResolvedValue({
            _id: customerAccountId,
            account_type: 'customer',
        });
        usersService.findOrCreateUserByPhoneNumber.mockResolvedValue({ _id: newUserId });
        userRolesService.findNonDeletedMembership.mockResolvedValue(null);
        userRolesService.createUserRole.mockImplementation(async (input) => ({
            _id: '69e50ac60f0fe9a7a51c6971',
            ...input,
        }));
    });

    it('omits default_location_id when caller does not supply it', async () => {
        const result = await accountsService.addUserToAccount({
            account_id: customerAccountId,
            phone_number: '+963900005701',
            first_name: 'Customer',
            last_name: 'User',
            role: 'admin',
        });

        // Customer account: no default-location requirement, no destination
        // lookup, and the field is not plumbed forward to createUserRole.
        expect(locationsRepository.findById).not.toHaveBeenCalled();
        expect(destinationsRepository.findById).not.toHaveBeenCalled();
        expect(userRolesService.createUserRole).toHaveBeenCalledWith({
            user_id: newUserId,
            account_id: customerAccountId,
            role: 'admin',
        });
        expect(result.user_role).not.toHaveProperty('default_location_id');
    });

    it('passes an explicit null through to createUserRole on a customer account', async () => {
        await accountsService.addUserToAccount({
            account_id: customerAccountId,
            phone_number: '+963900005702',
            first_name: 'Customer',
            last_name: 'User',
            role: 'operations',
            default_location_id: null,
        });

        expect(locationsRepository.findById).not.toHaveBeenCalled();
        expect(userRolesService.createUserRole).toHaveBeenCalledWith({
            user_id: newUserId,
            account_id: customerAccountId,
            role: 'operations',
            default_location_id: null,
        });
    });
});

describe('Accounts service member create — default_location_id (operator account exemption)', () => {
    const accountsRepository = require('../src/modules/accounts/accounts.repository');
    const usersService = require('../src/modules/users/users.service');
    const operatorAccountId = '69e3fe91f104639da44ca2c2';
    const newUserId = '69e50ac60f0fe9a7a51c6970';

    beforeEach(() => {
        jest.clearAllMocks();
        accountsRepository.findById.mockResolvedValue({
            _id: operatorAccountId,
            account_type: 'operator',
        });
        usersService.findOrCreateUserByPhoneNumber.mockResolvedValue({ _id: newUserId });
        userRolesService.findNonDeletedMembership.mockResolvedValue(null);
        userRolesService.createUserRole.mockImplementation(async (input) => ({
            _id: '69e50ac60f0fe9a7a51c6971',
            ...input,
        }));
    });

    it('allows operator member create without default_location_id (operator accounts are exempt)', async () => {
        const result = await accountsService.addUserToAccount({
            account_id: operatorAccountId,
            phone_number: '+963900005801',
            first_name: 'Operator',
            last_name: 'Admin',
            role: 'admin',
        });

        expect(locationsRepository.findById).not.toHaveBeenCalled();
        expect(destinationsRepository.findById).not.toHaveBeenCalled();
        expect(userRolesService.createUserRole).toHaveBeenCalledWith({
            user_id: newUserId,
            account_id: operatorAccountId,
            role: 'admin',
        });
        expect(result.user_role).not.toHaveProperty('default_location_id');
    });

    it('allows operator member create with explicit null default_location_id', async () => {
        await accountsService.addUserToAccount({
            account_id: operatorAccountId,
            phone_number: '+963900005802',
            first_name: 'Operator',
            last_name: 'Ops',
            role: 'operations',
            default_location_id: null,
        });

        expect(locationsRepository.findById).not.toHaveBeenCalled();
        expect(userRolesService.createUserRole).toHaveBeenCalledWith({
            user_id: newUserId,
            account_id: operatorAccountId,
            role: 'operations',
            default_location_id: null,
        });
    });
});

describe('Accounts service member create — one-membership-per-account invariant', () => {
    const accountsRepository = require('../src/modules/accounts/accounts.repository');
    const usersService = require('../src/modules/users/users.service');
    const accountId = '69e3fe91f104639da44ca2af';
    const existingUserId = '69e50ac60f0fe9a7a51c6967';
    const existingMembershipId = '69e50ac60f0fe9a7a51c6900';

    beforeEach(() => {
        jest.clearAllMocks();
        accountsRepository.findById.mockResolvedValue({
            _id: accountId,
            account_type: 'operator',
        });
        usersService.findOrCreateUserByPhoneNumber.mockResolvedValue({ _id: existingUserId });
        userRolesService.createUserRole.mockImplementation(async (input) => ({
            _id: '69e50ac60f0fe9a7a51c6971',
            ...input,
        }));
    });

    it('rejects when a non-deleted membership with a different role already exists', async () => {
        userRolesService.findNonDeletedMembership.mockResolvedValue({
            _id: existingMembershipId,
            user_id: existingUserId,
            account_id: accountId,
            role: 'admin',
            is_active: true,
            is_deleted: false,
        });

        await expect(
            accountsService.addUserToAccount({
                account_id: accountId,
                phone_number: '+963900005601',
                first_name: 'Ahmad',
                last_name: 'Ali',
                role: 'operations',
            })
        ).rejects.toThrow('user_already_member_of_account');

        expect(userRolesService.findNonDeletedMembership).toHaveBeenCalledWith({
            user_id: existingUserId,
            account_id: accountId,
        });
        expect(userRolesService.createUserRole).not.toHaveBeenCalled();
    });

    it('rejects when a non-deleted membership with the same role already exists', async () => {
        userRolesService.findNonDeletedMembership.mockResolvedValue({
            _id: existingMembershipId,
            user_id: existingUserId,
            account_id: accountId,
            role: 'admin',
            is_active: true,
            is_deleted: false,
        });

        await expect(
            accountsService.addUserToAccount({
                account_id: accountId,
                phone_number: '+963900005602',
                first_name: 'Ahmad',
                last_name: 'Ali',
                role: 'admin',
            })
        ).rejects.toThrow('user_already_member_of_account');

        expect(userRolesService.createUserRole).not.toHaveBeenCalled();
    });

    it('rejects when an inactive but non-deleted membership already occupies the slot', async () => {
        userRolesService.findNonDeletedMembership.mockResolvedValue({
            _id: existingMembershipId,
            user_id: existingUserId,
            account_id: accountId,
            role: 'driver',
            is_active: false,
            is_deleted: false,
        });

        await expect(
            accountsService.addUserToAccount({
                account_id: accountId,
                phone_number: '+963900005603',
                first_name: 'Ahmad',
                last_name: 'Ali',
                role: 'admin',
            })
        ).rejects.toThrow('user_already_member_of_account');

        expect(userRolesService.createUserRole).not.toHaveBeenCalled();
    });

    it('allows create when only deleted membership rows exist (repository helper returns null)', async () => {
        userRolesService.findNonDeletedMembership.mockResolvedValue(null);

        const result = await accountsService.addUserToAccount({
            account_id: accountId,
            phone_number: '+963900005604',
            first_name: 'Ahmad',
            last_name: 'Ali',
            role: 'admin',
        });

        expect(userRolesService.findNonDeletedMembership).toHaveBeenCalledWith({
            user_id: existingUserId,
            account_id: accountId,
        });
        expect(userRolesService.createUserRole).toHaveBeenCalledWith({
            user_id: existingUserId,
            account_id: accountId,
            role: 'admin',
        });
        expect(result.user_role.role).toBe('admin');
    });

    it('uses the singleton-membership helper, not a per-role scan', async () => {
        userRolesService.findNonDeletedMembership.mockResolvedValue(null);

        await accountsService.addUserToAccount({
            account_id: accountId,
            phone_number: '+963900005605',
            first_name: 'Ahmad',
            last_name: 'Ali',
            role: 'operations',
        });

        expect(userRolesService.findNonDeletedMembership).toHaveBeenCalledTimes(1);
        expect(userRolesService.findNonDeletedMembership).toHaveBeenCalledWith({
            user_id: existingUserId,
            account_id: accountId,
        });
        // A per-role scan must not be invoked by addUserToAccount.
        expect(userRolesService.getUserRolesByUserId).toBeUndefined();
    });

    // The pre-check is not atomic with the insert. Two concurrent creates can
    // both see `findNonDeletedMembership → null` and race to `createUserRole`,
    // and a stale environment may still carry an older unique index that
    // collides for a soft-deleted row. In both cases Mongo throws a
    // duplicate-key error (code 11000) from the insert — the service must
    // translate it to `user_already_member_of_account` so raw E11000 text
    // never escapes to the controller.
    it('translates a Mongo duplicate-key error from createUserRole to user_already_member_of_account', async () => {
        userRolesService.findNonDeletedMembership.mockResolvedValue(null);

        const duplicateKeyError = Object.assign(
            new Error(
                'E11000 duplicate key error collection: shanoo_dev.user_roles index: uniq_user_roles_user_account_non_deleted dup key: { user_id: ObjectId(\'69e50ac60f0fe9a7a51c6967\'), account_id: ObjectId(\'69e3fe91f104639da44ca2af\') }'
            ),
            { code: 11000, name: 'MongoServerError', keyPattern: { user_id: 1, account_id: 1 } }
        );
        userRolesService.createUserRole.mockRejectedValueOnce(duplicateKeyError);

        await expect(
            accountsService.addUserToAccount({
                account_id: accountId,
                phone_number: '+963900005606',
                first_name: 'Ahmad',
                last_name: 'Ali',
                role: 'admin',
            })
        ).rejects.toThrow('user_already_member_of_account');

        expect(userRolesService.findNonDeletedMembership).toHaveBeenCalledWith({
            user_id: existingUserId,
            account_id: accountId,
        });
        expect(userRolesService.createUserRole).toHaveBeenCalledTimes(1);
    });

    it('translates a legacy duplicate-key shape (message-only, no code) to user_already_member_of_account', async () => {
        userRolesService.findNonDeletedMembership.mockResolvedValue(null);

        const legacyDuplicate = new Error(
            'MongoServerError: E11000 duplicate key error collection: shanoo_dev.user_roles index: user_id_1_account_id_1_role_1 dup key: { user_id: ObjectId(\'69e50ac60f0fe9a7a51c6967\'), account_id: ObjectId(\'69e3fe91f104639da44ca2af\'), role: "admin" }'
        );
        userRolesService.createUserRole.mockRejectedValueOnce(legacyDuplicate);

        await expect(
            accountsService.addUserToAccount({
                account_id: accountId,
                phone_number: '+963900005607',
                first_name: 'Ahmad',
                last_name: 'Ali',
                role: 'admin',
            })
        ).rejects.toThrow('user_already_member_of_account');

        expect(userRolesService.createUserRole).toHaveBeenCalledTimes(1);
    });

    it('does not translate non-duplicate-key createUserRole failures', async () => {
        userRolesService.findNonDeletedMembership.mockResolvedValue(null);

        const unrelated = new Error('database_unavailable');
        userRolesService.createUserRole.mockRejectedValueOnce(unrelated);

        await expect(
            accountsService.addUserToAccount({
                account_id: accountId,
                phone_number: '+963900005608',
                first_name: 'Ahmad',
                last_name: 'Ali',
                role: 'admin',
            })
        ).rejects.toThrow('database_unavailable');
    });
});
