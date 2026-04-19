const SessionsModel = require('./sessions.model');

async function createSession(data) {
  return SessionsModel.create(data);
}

module.exports = {
  createSession,
};