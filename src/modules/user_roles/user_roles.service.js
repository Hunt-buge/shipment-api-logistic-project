const userRolesRepository = require('./user_roles.repository');

async function createUserRole({ user_id, account_id, role }) {
    return userRolesRepository.createUserRole({
        user_id,
        account_id,
        role,
    });
}

async function getUserRolesByUserId(userId) {
    return userRolesRepository.findUserRolesByUserId(userId);


}

async function getUserAccountsWithRoles(userId) {
    const userRoles = await userRolesRepository.findUserRolesByUserId(userId);

    const accounts = userRoles.map((ur) => ({
        account: ur.account_id,
        role: ur.role,
    }));

    return accounts;
}


module.exports = {
  createUserRole,
  getUserRolesByUserId,
  getUserAccountsWithRoles,
};
