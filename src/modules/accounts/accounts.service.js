const accountsRepository = require('./accounts.repository');
const usersService = require('../users/users.service');
const userRolesService = require('../user_roles/user_roles.service');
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

async function addUserToAccount({ account_id, phone_number, role }) {
  const normalizedPhoneNumber = normalizePhoneNumber(phone_number);

  if (!isValidPhoneNumber(normalizedPhoneNumber)) {
    throw new Error('invalid_phone_number');
  }

  const user = await usersService.findOrCreateUserByPhoneNumber({
    phone_number: normalizedPhoneNumber,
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

module.exports = {
  createAccount,
  getAccountById,
  listAccounts,
  getAccountDetails,
  updateAccount,
  addUserToAccount,
};