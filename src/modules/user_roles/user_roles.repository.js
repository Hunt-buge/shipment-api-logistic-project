const UserRolesModel = require('./user_roles.model');

// Populate path used wherever a membership is loaded for downstream
// hydration. The shipment-from-city derivation rule lives at:
//   membership.default_location_id (location)
//     -> location.destination_id  (city destination)
// so both layers must be present on the populated object.
const DEFAULT_LOCATION_POPULATE = {
  path: 'default_location_id',
  populate: { path: 'destination_id' },
};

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
    .populate(DEFAULT_LOCATION_POPULATE);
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

// Locate the single non-deleted membership row for a (user_id, account_id)
// pair regardless of role. Used to enforce the one-membership-per-account
// invariant on member-create: a user already holding any non-deleted row in
// the account — active or inactive — occupies the membership slot.
async function findNonDeletedMembership({ user_id, account_id }) {
  return UserRolesModel.findOne({
    user_id,
    account_id,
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

  return UserRolesModel.find(query).populate('user_id').populate(DEFAULT_LOCATION_POPULATE);
}

async function findUserRoleById(userRoleId) {
  return UserRolesModel.findById(userRoleId).populate('user_id');
}

async function updateUserRoleById(userRoleId, updates) {
  return UserRolesModel.findByIdAndUpdate(userRoleId, updates, {
    returnDocument: 'after',
    runValidators: true,
  });
}

// Returns active, non-deleted user_role rows where role === 'admin' for the
// given account, with `user_id` populated. Used by the operator-admin
// partner-link candidate flow to enumerate the admins whose phone numbers
// are valid match anchors for partner linking.
//
// Sorted by `user_id` ascending so duplicate-phone tie-breaking in the
// service layer is reproducible regardless of underlying Mongo storage
// order. The service still applies its own deterministic tie-break for
// safety, but a stable sort here keeps the wire/log surface predictable.
async function findActiveAdminRolesForAccount(accountId) {
  return UserRolesModel.find({
    account_id: accountId,
    role: 'admin',
    is_active: true,
    is_deleted: { $ne: true },
  })
    .sort({ user_id: 1 })
    .populate('user_id');
}

module.exports = {
  createUserRole,
  findUserRolesByUserId,
  findUserRole,
  findNonDeletedMembership,
  findUserRolesByAccountId,
  findUserRoleById,
  updateUserRoleById,
  findActiveAdminRolesForAccount,
};
