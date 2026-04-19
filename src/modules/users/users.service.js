const usersRepository = require('./users.repository');

async function findOrCreateUserByPhoneNumber({ phone_number }) {
  let user = await usersRepository.findByPhoneNumber(phone_number);

  if (user) {
    return user;
  }

  user = await usersRepository.createUser({
    phone_number,
    is_phone_verified: false,
  });

  return user;
}
async function getUserById(id) {
  return usersRepository.findById(id);
}

async function markPhoneAsVerified(userId) {
  return usersRepository.markPhoneAsVerified(userId);
}

module.exports = {
  findOrCreateUserByPhoneNumber,
  getUserById,
  markPhoneAsVerified,
};