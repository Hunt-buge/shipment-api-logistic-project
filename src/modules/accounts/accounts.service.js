const accountsRepository = require('./accounts.repository');
const usersService = require('../users/users.service');
const userRolesService = require('../user_roles/user_roles.service');
const locationsRepository = require('../locations/locations.repository');
const destinationsRepository = require('../destinations/destinations.repository');
const { normalizePhoneNumber, isValidPhoneNumber } = require('../../utils/phone');
const { isDuplicateKeyError } = require('../../utils/mongoErrors');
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

  const normalizedSearch =
    typeof search === 'string' && search.trim().length > 0 ? search.trim() : undefined;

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

  const account = await accountsRepository.findByIdWithMembersCount(
    new mongoose.Types.ObjectId(id),
  );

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

// Membership default location validator. Verifies, in this order:
//   1. location exists
//   2. location belongs to the membership account
//   3. location is active
//   4. location.destination_id exists
//   5. destination is active and type === 'city'
//
// undefined and null are treated as "leave it unset" / "clear it"; only a
// defined non-null id triggers any DB lookup. The `account_id` argument is
// the membership's owning account — passed in by add/edit member callers
// since the user_roles row binds the location to that account, not to the
// session active account.
async function validateMemberDefaultLocation(default_location_id, { account_id } = {}) {
  if (default_location_id === undefined || default_location_id === null) {
    return;
  }

  const location = await locationsRepository.findById(default_location_id);

  if (!location) {
    throw new Error('member_default_location_invalid_or_inactive');
  }

  if (account_id && String(location.account_id) !== String(account_id)) {
    throw new Error('member_default_location_account_mismatch');
  }

  if (location.is_active !== true) {
    throw new Error('member_default_location_invalid_or_inactive');
  }

  if (!location.destination_id) {
    throw new Error('member_default_location_destination_invalid');
  }

  const destination = await destinationsRepository.findById(location.destination_id);

  if (!destination || destination.type !== 'city' || destination.is_active !== true) {
    throw new Error('member_default_location_destination_invalid');
  }
}

// Logistics-account members operate from a default location, which
// shipment-operating members depend on. We enforce the requirement
// at the account level (not the role level) — any logistics
// membership write must carry default_location_id. Customer/operator
// memberships remain exempt.
function isLogisticsAccount(account) {
  return account && String(account.account_type) === 'logistics';
}

async function addUserToAccount({
  account_id,
  phone_number,
  first_name,
  last_name,
  email,
  role,
  default_location_id,
}) {
  const account = await accountsRepository.findById(account_id);

  if (!account) {
    throw new Error('account_not_found');
  }

  const normalizedPhoneNumber = normalizePhoneNumber(phone_number);

  if (!isValidPhoneNumber(normalizedPhoneNumber)) {
    throw new Error('invalid_phone_number');
  }

  // Logistics members must carry a default location at create time. A
  // null/undefined value rejects with member_default_location_required;
  // a present value still goes through the same shape/ownership/city
  // validator.
  if (isLogisticsAccount(account)) {
    if (default_location_id === undefined || default_location_id === null) {
      throw new Error('member_default_location_required');
    }
  }

  await validateMemberDefaultLocation(default_location_id, { account_id });

  const user = await usersService.findOrCreateUserByPhoneNumber({
    phone_number: normalizedPhoneNumber,
    first_name,
    last_name,
    email,
  });

  // One non-deleted membership per (user, account). Any existing row —
  // including a row with a different role or an inactive-but-non-deleted
  // row — occupies the slot and blocks a second create. Use
  // editAccountMember to change the role of an existing membership.
  const existingMembership = await userRolesService.findNonDeletedMembership({
    user_id: user._id,
    account_id,
  });

  if (existingMembership) {
    throw new Error('user_already_member_of_account');
  }

  const userRoleInput = {
    user_id: user._id,
    account_id,
    role,
  };
  // Forward the field when the caller supplied something — including an
  // explicit null from a customer-account create that wants the role to
  // start with no default location. Omitting on `undefined` keeps the
  // existing service contract for callers that never knew about the
  // field.
  if (default_location_id !== undefined) {
    userRoleInput.default_location_id = default_location_id;
  }

  // The pre-check above is not atomic with the insert. A concurrent
  // create or a stale environment index can still surface a Mongo
  // duplicate-key error from the membership collection — translate it
  // to the same domain conflict the pre-check raises so callers see
  // one stable contract and no raw E11000 ever reaches the controller.
  let userRole;
  try {
    userRole = await userRolesService.createUserRole(userRoleInput);
  } catch (error) {
    if (isDuplicateKeyError(error)) {
      throw new Error('user_already_member_of_account');
    }
    throw error;
  }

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
  const isCurrentActiveAdmin =
    memberRole.role === 'admin' && memberRole.is_active && !memberRole.is_deleted;
  const willRemainActiveAdmin = nextRole === 'admin' && nextIsActive && !nextIsDeleted;

  if (!isCurrentActiveAdmin || willRemainActiveAdmin) {
    return;
  }

  const members = await userRolesService.getMembersByAccountId(account_id, {
    includeInactive: true,
  });
  const otherActiveAdmins = members.filter(
    (candidate) =>
      String(candidate._id) !== String(memberRole._id) &&
      candidate.role === 'admin' &&
      candidate.is_active &&
      !candidate.is_deleted,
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
  default_location_id,
  is_active,
}) {
  if (
    !mongoose.Types.ObjectId.isValid(account_id) ||
    !mongoose.Types.ObjectId.isValid(user_role_id)
  ) {
    throw new Error('invalid_id');
  }

  const memberRole = await userRolesService.getUserRoleById(user_role_id);
  if (
    !memberRole ||
    String(memberRole.account_id) !== String(account_id) ||
    memberRole.is_deleted
  ) {
    throw new Error('member_not_found');
  }

  // The last-active-admin guard runs against the effective post-edit
  // state: when the caller supplies is_active, that value wins;
  // otherwise the membership's current value carries through. Role +
  // status changes that each pass on their own can still orphan the
  // account when combined, so both intents must flow into the guard.
  const effectiveIsActive = is_active === undefined ? memberRole.is_active : is_active;

  await ensureAccountRetainsActiveAdmin({
    account_id,
    memberRole,
    nextRole: role,
    nextIsActive: effectiveIsActive,
  });

  const account = await accountsRepository.findById(account_id);

  if (!account) {
    throw new Error('account_not_found');
  }

  // Logistics members keep the default-location requirement on edit. The
  // check runs against the *effective post-edit state*: if the caller
  // did not include default_location_id in the PATCH body, the resulting
  // value is the existing membership value. This blocks the case where
  // a logistics membership currently has no default location and a
  // PATCH that omits the field leaves the gap in place. An explicit
  // null in the body also rejects, for the same reason.
  if (isLogisticsAccount(account)) {
    const previousLocationId = memberRole.default_location_id || null;
    const effectiveLocationId =
      default_location_id === undefined ? previousLocationId : default_location_id;

    if (!effectiveLocationId) {
      throw new Error('member_default_location_required');
    }
  }

  await validateMemberDefaultLocation(default_location_id, { account_id });

  const userId = memberRole.user_id?._id || memberRole.user_id;

  const memberRoleUpdates = {
    role,
  };

  if (default_location_id !== undefined) {
    memberRoleUpdates.default_location_id = default_location_id;
  }

  if (is_active !== undefined) {
    memberRoleUpdates.is_active = is_active;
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
  if (
    !mongoose.Types.ObjectId.isValid(account_id) ||
    !mongoose.Types.ObjectId.isValid(user_role_id)
  ) {
    throw new Error('invalid_id');
  }

  const memberRole = await userRolesService.getUserRoleById(user_role_id);
  if (
    !memberRole ||
    String(memberRole.account_id) !== String(account_id) ||
    memberRole.is_deleted
  ) {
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
  if (
    !mongoose.Types.ObjectId.isValid(account_id) ||
    !mongoose.Types.ObjectId.isValid(user_role_id)
  ) {
    throw new Error('invalid_id');
  }

  const memberRole = await userRolesService.getUserRoleById(user_role_id);
  if (
    !memberRole ||
    String(memberRole.account_id) !== String(account_id) ||
    memberRole.is_deleted
  ) {
    throw new Error('member_not_found');
  }

  return userRolesService.updateMemberById(user_role_id, { is_active: true });
}

async function removeAccountMember({ account_id, user_role_id }) {
  if (
    !mongoose.Types.ObjectId.isValid(account_id) ||
    !mongoose.Types.ObjectId.isValid(user_role_id)
  ) {
    throw new Error('invalid_id');
  }

  const memberRole = await userRolesService.getUserRoleById(user_role_id);
  if (
    !memberRole ||
    String(memberRole.account_id) !== String(account_id) ||
    memberRole.is_deleted
  ) {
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
  validateMemberDefaultLocation,
};
