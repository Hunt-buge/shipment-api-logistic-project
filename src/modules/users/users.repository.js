const UsersModel = require('./users.model');

async function findByPhoneNumber(phoneNumber) {
  return UsersModel.findOne({ phone_number: phoneNumber });
}

async function createUser(data) {
  return UsersModel.create(data);
}

async function findById(id) {
  return UsersModel.findById(id);
}

async function markPhoneAsVerified(userId) {
  return UsersModel.findByIdAndUpdate(
    userId,
    { is_phone_verified: true },
    { returnDocument: 'after' }
  );
}

async function updateById(id, updates) {
  return UsersModel.findByIdAndUpdate(id, updates, { returnDocument: 'after', runValidators: true });
}

module.exports = {
  findByPhoneNumber,
  createUser,
  findById,
  markPhoneAsVerified,
  updateById,
};