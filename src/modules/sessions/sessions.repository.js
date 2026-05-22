const SessionsModel = require('./sessions.model');

async function createSession(data) {
  return SessionsModel.create(data);
}

async function findByRefreshTokenHash(refresh_token_hash) {
  return SessionsModel.findOne({ refresh_token_hash });
}

async function markRevokedByRefreshTokenHash(refresh_token_hash, revoked_at) {
  return SessionsModel.updateOne(
    { refresh_token_hash, revoked_at: null },
    { $set: { revoked_at } }
  );
}

async function touchLastUsedById(session_id, last_used_at) {
  return SessionsModel.updateOne(
    { _id: session_id },
    { $set: { last_used_at } }
  );
}

module.exports = {
  createSession,
  findByRefreshTokenHash,
  markRevokedByRefreshTokenHash,
  touchLastUsedById,
};
