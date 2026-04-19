const accountsRepository = require('./accounts.repository');
const { normalizePhoneNumber, isValidPhoneNumber } = require('../../utils/phone');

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

const usersService = require('../users/users.service');
const userRolesService = require('../user_roles/user_roles.service');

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
  addUserToAccount,
};