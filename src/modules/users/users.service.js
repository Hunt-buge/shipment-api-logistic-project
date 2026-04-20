const usersRepository = require('./users.repository');

async function findOrCreateUserByPhoneNumber({ phone_number, first_name, last_name, email }) {
  let user = await usersRepository.findByPhoneNumber(phone_number);

  if (user) {
    const updates = {};
    if (first_name && !user.first_name) updates.first_name = first_name;
    if (last_name && !user.last_name) updates.last_name = last_name;
    if (email && !user.email) updates.email = email;
    if (Object.keys(updates).length > 0) {
      user = await usersRepository.updateById(user._id, updates);
    }
    return user;
  }

  user = await usersRepository.createUser({
    phone_number,
    is_phone_verified: false,
    first_name,
    last_name,
    email,
  });

  return user;
}
async function getUserById(id) {
  return usersRepository.findById(id);
}

async function markPhoneAsVerified(userId) {
  return usersRepository.markPhoneAsVerified(userId);
}

async function getUserByPhoneNumber(phone_number) {
  const { normalizePhoneNumber } = require('../../utils/phone');
  const normalised = normalizePhoneNumber(phone_number) || phone_number;
  return usersRepository.findByPhoneNumber(normalised);
}

async function updateUserById(userId, updates) {
  return usersRepository.updateById(userId, updates);
}

module.exports = {
  findOrCreateUserByPhoneNumber,
  getUserById,
  markPhoneAsVerified,
  getUserByPhoneNumber,
  updateUserById,
};