const UserRolesModel = require('./user_roles.model');

async function createUserRole(data) {
  return UserRolesModel.create(data);
}

async function findUserRolesByUserId(userId) {
  return UserRolesModel.find({
    user_id: userId,
    is_active: true,
  }).populate('account_id');
}

async function findUserRole({ user_id, account_id, role }) {
  return UserRolesModel.findOne({
    user_id,
    account_id,
    role,
    is_active: true,
  });
}

module.exports = {
  createUserRole,
  findUserRolesByUserId,
  findUserRole,
};