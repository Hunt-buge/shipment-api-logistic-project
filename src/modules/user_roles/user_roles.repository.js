const UserRolesModel = require('./user_roles.model');

async function createUserRole(data) {
  return UserRolesModel.create(data);
}

async function findUserRolesByUserId(userId) {
  return UserRolesModel.find({
    user_id: userId,
    is_active: true,
    is_deleted: { $ne: true },
  })
    .populate('account_id')
    .populate('default_ship_from_city_id');
}

async function findUserRole({ user_id, account_id, role }) {
  return UserRolesModel.findOne({
    user_id,
    account_id,
    role,
    is_active: true,
    is_deleted: { $ne: true },
  });
}

async function findUserRolesByAccountId(accountId, { includeInactive = true } = {}) {
  const query = {
    account_id: accountId,
    is_deleted: { $ne: true },
  };

  if (!includeInactive) {
    query.is_active = true;
  }

  return UserRolesModel.find(query)
    .populate('user_id')
    .populate('default_ship_from_city_id');
}

async function findUserRoleById(userRoleId) {
  return UserRolesModel.findById(userRoleId).populate('user_id');
}

async function updateUserRoleById(userRoleId, updates) {
  return UserRolesModel.findByIdAndUpdate(userRoleId, updates, { returnDocument: 'after', runValidators: true });
}

module.exports = {
  createUserRole,
  findUserRolesByUserId,
  findUserRole,
  findUserRolesByAccountId,
  findUserRoleById,
  updateUserRoleById,
};