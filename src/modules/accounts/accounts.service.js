const accountsRepository = require('./accounts.repository');
const usersService = require('../users/users.service');
const userRolesService = require('../user_roles/user_roles.service');
const destinationsRepository = require('../destinations/destinations.repository');
const { normalizePhoneNumber, isValidPhoneNumber } = require('../../utils/phone');
const mongoose = require('mongoose');

async function createAccount({ name, account_type, account_profile }) {
  return accountsRepository.createAccount({
    name,
    account_type,
    account_profile,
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

  if (typeof payload.account_profile === 'string') {
    const nextProfile = payload.account_profile;

    if (!['business', 'individual'].includes(nextProfile)) {
      throw new Error('invalid_account_profile');
    }

    if ((existing.account_type === 'operator' || existing.account_type === 'logistics') && nextProfile !== 'business') {
      throw new Error('validation.account_profile_not_allowed_for_account_type');
    }

    updates.account_profile = nextProfile;
  }

  if (Object.keys(updates).length === 0) {
    return existing;
  }

  return accountsRepository.updateById(id, updates);
}

async function addUserToAccount({ account_id, phone_number, first_name, last_name, email, role }) {
  const account = await accountsRepository.findById(account_id);

  if (!account) {
    throw new Error('account_not_found');
  }

  // Operator account membership is restricted to admin until non-admin operator roles are defined.
  if (account.account_type === 'operator' && role !== 'admin') {
    throw new Error('validation.role_invalid');
  }

  const normalizedPhoneNumber = normalizePhoneNumber(phone_number);

  if (!isValidPhoneNumber(normalizedPhoneNumber)) {
    throw new Error('invalid_phone_number');
  }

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

  const userRole = await userRolesService.createUserRole({
    user_id: user._id,
    account_id,
    role,
  });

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

  if (default_ship_from_city_id !== undefined && default_ship_from_city_id !== null) {
    const city = await destinationsRepository.findById(default_ship_from_city_id);

    if (!city || city.type !== 'city' || !city.is_active) {
      throw new Error('shipment_member_default_ship_from_city_invalid_or_inactive');
    }
  }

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