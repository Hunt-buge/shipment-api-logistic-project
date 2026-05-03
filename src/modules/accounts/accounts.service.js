const accountsRepository = require('./accounts.repository');
const usersService = require('../users/users.service');
const userRolesService = require('../user_roles/user_roles.service');
const destinationsRepository = require('../destinations/destinations.repository');
const { normalizePhoneNumber, isValidPhoneNumber } = require('../../utils/phone');
const mongoose = require('mongoose');

async function createAccount({ name, account_type }) {
  return accountsRepository.createAccount({
    name,
    account_type,
  });
}

async function getAccountById(id) {
  return accountsRepository.findById(id);
}

async function getOperatorAccount() {
  return accountsRepository.findOperatorAccount();
}

async function listAccounts({ account_type, search, is_active }) {
  const normalizedType = ['operator', 'logistics', 'customer'].includes(account_type)
    ? account_type
    : undefined;

  const normalizedSearch = typeof search === 'string' && search.trim().length > 0
    ? search.trim()
    : undefined;

  let normalizedActive;
  if (is_active === 'true') {
    normalizedActive = true;
  } else if (is_active === 'false') {
    normalizedActive = false;
  }

  return accountsRepository.listAccounts({
    account_type: normalizedType,
    search: normalizedSearch,
    is_active: normalizedActive,
  });
}

async function getAccountDetails(id) {
  if (!mongoose.Types.ObjectId.isValid(id)) {
    throw new Error('invalid_account_id');
  }

  const account = await accountsRepository.findByIdWithMembersCount(new mongoose.Types.ObjectId(id));

  if (!account) {
    throw new Error('account_not_found');
  }

  return account;
}

async function updateAccount(id, payload) {
  if (!mongoose.Types.ObjectId.isValid(id)) {
    throw new Error('invalid_account_id');
  }

  const existing = await accountsRepository.findById(id);
  if (!existing) {
    throw new Error('account_not_found');
  }

  const updates = {};

  if (typeof payload.name === 'string' && payload.name.trim().length > 0) {
    updates.name = payload.name.trim();
  }

  if (typeof payload.is_active === 'boolean') {
    updates.is_active = payload.is_active;
  }

  if (Object.keys(updates).length === 0) {
    return existing;
  }

  return accountsRepository.updateById(id, updates);
}

// Member-role default ship-from city is a destination id constrained to
// active city-type destinations. Used by both add-member (logistics-account
// creates) and edit-member (logistics-account edits). undefined and null
// are treated as "leave it unset" / "clear it"; only a defined non-null id
// hits the destinations repository.
async function validateMemberDefaultShipFromCity(default_ship_from_city_id) {
  if (default_ship_from_city_id === undefined || default_ship_from_city_id === null) {
    return;
  }
  const city = await destinationsRepository.findById(default_ship_from_city_id);
  if (!city || city.type !== 'city' || !city.is_active) {
    throw new Error('shipment_member_default_ship_from_city_invalid_or_inactive');
  }
}

async function addUserToAccount({
  account_id,
  phone_number,
  first_name,
  last_name,
  email,
  role,
  default_ship_from_city_id,
}) {
  const account = await accountsRepository.findById(account_id);

  if (!account) {
    throw new Error('account_not_found');
  }

  const normalizedPhoneNumber = normalizePhoneNumber(phone_number);

  if (!isValidPhoneNumber(normalizedPhoneNumber)) {
    throw new Error('invalid_phone_number');
  }

  // Same destination-shape rule as edit. If validation passes we plumb
  // the field straight through to createUserRole below; the user_roles
  // schema already accepts it.
  await validateMemberDefaultShipFromCity(default_ship_from_city_id);

  const user = await usersService.findOrCreateUserByPhoneNumber({
    phone_number: normalizedPhoneNumber,
    first_name,
    last_name,
    email,
  });

  const existing = await userRolesService.getUserRolesByUserId(user._id);

  const alreadyHasRole = existing.some(
    (ur) =>
      String(ur.account_id._id) === String(account_id) &&
      ur.role === role
  );

  if (alreadyHasRole) {
    throw new Error('user_already_has_role_in_account');
  }

  const userRoleInput = {
    user_id: user._id,
    account_id,
    role,
  };
  // Only forward the field when the caller actually supplied something —
  // including an explicit `null` from a logistics-account create that
  // wants the role to start with no default city. Omitting on
  // `undefined` keeps the existing service contract for callers that
  // never knew about the field.
  if (default_ship_from_city_id !== undefined) {
    userRoleInput.default_ship_from_city_id = default_ship_from_city_id;
  }
  const userRole = await userRolesService.createUserRole(userRoleInput);

  return {
    user,
    user_role: userRole,
  };
}

async function getAccountMembers(accountId, { includeInactive = true } = {}) {
  if (!mongoose.Types.ObjectId.isValid(accountId)) {
    throw new Error('invalid_account_id');
  }
  return userRolesService.getMembersByAccountId(accountId, { includeInactive });
}

async function ensureAccountRetainsActiveAdmin({
  account_id,
  memberRole,
  nextRole = memberRole.role,
  nextIsActive = memberRole.is_active,
  nextIsDeleted = memberRole.is_deleted,
}) {
  const isCurrentActiveAdmin = memberRole.role === 'admin' && memberRole.is_active && !memberRole.is_deleted;
  const willRemainActiveAdmin = nextRole === 'admin' && nextIsActive && !nextIsDeleted;

  if (!isCurrentActiveAdmin || willRemainActiveAdmin) {
    return;
  }

  const members = await userRolesService.getMembersByAccountId(account_id, { includeInactive: true });
  const otherActiveAdmins = members.filter(
    (candidate) =>
      String(candidate._id) !== String(memberRole._id) &&
      candidate.role === 'admin' &&
      candidate.is_active &&
      !candidate.is_deleted
  );

  if (otherActiveAdmins.length === 0) {
    throw new Error('last_active_admin_required');
  }
}

async function editAccountMember({
  account_id,
  user_role_id,
  first_name,
  last_name,
  phone_number,
  email,
  role,
  default_ship_from_city_id,
}) {
  if (!mongoose.Types.ObjectId.isValid(account_id) || !mongoose.Types.ObjectId.isValid(user_role_id)) {
    throw new Error('invalid_id');
  }

  const memberRole = await userRolesService.getUserRoleById(user_role_id);
  if (!memberRole || String(memberRole.account_id) !== String(account_id) || memberRole.is_deleted) {
    throw new Error('member_not_found');
  }

  await ensureAccountRetainsActiveAdmin({
    account_id,
    memberRole,
    nextRole: role,
  });

  await validateMemberDefaultShipFromCity(default_ship_from_city_id);

  const userId = memberRole.user_id?._id || memberRole.user_id;

  const memberRoleUpdates = {
    role,
  };

  if (default_ship_from_city_id !== undefined) {
    memberRoleUpdates.default_ship_from_city_id = default_ship_from_city_id;
  }

  const userRole = await userRolesService.updateMemberById(user_role_id, memberRoleUpdates);
  if (!userRole) {
    throw new Error('member_not_found');
  }

  // Update user fields if provided
  const userUpdates = {};
  if (first_name) userUpdates.first_name = first_name;
  if (last_name) userUpdates.last_name = last_name;
  if (typeof phone_number === 'string' && phone_number.trim().length > 0) {
    const normalizedPhoneNumber = normalizePhoneNumber(phone_number);

    if (!isValidPhoneNumber(normalizedPhoneNumber)) {
      throw new Error('invalid_phone_number');
    }

    const existingUser = await usersService.getUserByPhoneNumber(normalizedPhoneNumber);
    if (existingUser && String(existingUser._id) !== String(userId)) {
      throw new Error('phone_number_already_in_use');
    }

    const currentUser = await usersService.getUserById(userId);
    if (!currentUser || currentUser.phone_number !== normalizedPhoneNumber) {
      userUpdates.phone_number = normalizedPhoneNumber;
      userUpdates.is_phone_verified = false;
    }
  }
  if (email !== undefined) userUpdates.email = email;
  if (Object.keys(userUpdates).length > 0) {
    await usersService.updateUserById(userId, userUpdates);
  }

  return userRole;
}

async function inactivateAccountMember({ account_id, user_role_id }) {
  if (!mongoose.Types.ObjectId.isValid(account_id) || !mongoose.Types.ObjectId.isValid(user_role_id)) {
    throw new Error('invalid_id');
  }

  const memberRole = await userRolesService.getUserRoleById(user_role_id);
  if (!memberRole || String(memberRole.account_id) !== String(account_id) || memberRole.is_deleted) {
    throw new Error('member_not_found');
  }

  await ensureAccountRetainsActiveAdmin({
    account_id,
    memberRole,
    nextIsActive: false,
  });

  return userRolesService.updateMemberById(user_role_id, { is_active: false });
}

async function activateAccountMember({ account_id, user_role_id }) {
  if (!mongoose.Types.ObjectId.isValid(account_id) || !mongoose.Types.ObjectId.isValid(user_role_id)) {
    throw new Error('invalid_id');
  }

  const memberRole = await userRolesService.getUserRoleById(user_role_id);
  if (!memberRole || String(memberRole.account_id) !== String(account_id) || memberRole.is_deleted) {
    throw new Error('member_not_found');
  }

  return userRolesService.updateMemberById(user_role_id, { is_active: true });
}

async function removeAccountMember({ account_id, user_role_id }) {
  if (!mongoose.Types.ObjectId.isValid(account_id) || !mongoose.Types.ObjectId.isValid(user_role_id)) {
    throw new Error('invalid_id');
  }

  const memberRole = await userRolesService.getUserRoleById(user_role_id);
  if (!memberRole || String(memberRole.account_id) !== String(account_id) || memberRole.is_deleted) {
    throw new Error('member_not_found');
  }

  await ensureAccountRetainsActiveAdmin({
    account_id,
    memberRole,
    nextIsActive: false,
    nextIsDeleted: true,
  });

  return userRolesService.updateMemberById(user_role_id, {
    is_active: false,
    is_deleted: true,
  });
}

module.exports = {
  createAccount,
  getAccountById,
  getOperatorAccount,
  listAccounts,
  getAccountDetails,
  updateAccount,
  addUserToAccount,
  getAccountMembers,
  editAccountMember,
  inactivateAccountMember,
  activateAccountMember,
  removeAccountMember,
};