const usersService = require('../users/users.service');
const accountsService = require('../accounts/accounts.service');
const userRolesService = require('../user_roles/user_roles.service');

async function onboardAccountUser({
    phone_number,
    account_name,
    account_type,
    account_profile,
    role,
}) {
    const user = await usersService.findOrCreateUserByPhoneNumber({
        phone_number,
    });

    const account = await accountsService.createAccount({
        name: account_name,
        account_type,
        account_profile,
    });

    const userRole = await userRolesService.createUserRole({
        user_id: user._id,
        account_id: account._id,
        role,
    });

    return {
        user,
        account,
        user_role: userRole,
    };
}

module.exports = {
    onboardAccountUser,
};