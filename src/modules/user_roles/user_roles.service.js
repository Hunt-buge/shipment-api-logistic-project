const userRolesRepository = require('./user_roles.repository');

async function createUserRole({ user_id, account_id, role, default_ship_from_city_id }) {
    const payload = { user_id, account_id, role };
    if (default_ship_from_city_id !== undefined) {
        payload.default_ship_from_city_id = default_ship_from_city_id;
    }
    return userRolesRepository.createUserRole(payload);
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


async function getMembersByAccountId(accountId, options = {}) {
    return userRolesRepository.findUserRolesByAccountId(accountId, options);
}

async function updateMemberRole(userRoleId, role) {
    return userRolesRepository.updateUserRoleById(userRoleId, { role });
}

async function getUserRoleById(userRoleId) {
    return userRolesRepository.findUserRoleById(userRoleId);
}

async function updateMemberById(userRoleId, updates) {
    return userRolesRepository.updateUserRoleById(userRoleId, updates);
}

module.exports = {
    createUserRole,
    getUserRolesByUserId,
    getUserAccountsWithRoles,
    getMembersByAccountId,
    updateMemberRole,
    getUserRoleById,
    updateMemberById,
};
