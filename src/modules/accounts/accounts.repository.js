const AccountsModel = require('./accounts.model');

async function createAccount(data) {
  return AccountsModel.create(data);
}

async function findById(id) {
  return AccountsModel.findById(id);
}

module.exports = {
  createAccount,
  findById,
};