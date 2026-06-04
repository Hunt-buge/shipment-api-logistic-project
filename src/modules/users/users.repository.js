const UsersModel = require('./users.model');

async function findByPhoneNumber(phoneNumber, options = {}) {
  // Optional `options.session` allows callers running inside a transaction
  // (e.g. shipment create) to read users on the same session and avoid
  // cross-transaction inconsistency when computing linked_user_id.
  return UsersModel.findOne({ phone_number: phoneNumber }).session(options.session || null);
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
    { returnDocument: 'after' },
  );
}

async function updateById(id, updates) {
  return UsersModel.findByIdAndUpdate(id, updates, {
    returnDocument: 'after',
    runValidators: true,
  });
}

module.exports = {
  findByPhoneNumber,
  createUser,
  findById,
  markPhoneAsVerified,
  updateById,
};
