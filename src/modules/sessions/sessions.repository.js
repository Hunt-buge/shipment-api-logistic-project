const SessionsModel = require('./sessions.model');

async function createSession(data) {
  return SessionsModel.create(data);
}

async function findByRefreshTokenHash(refresh_token_hash) {
  return SessionsModel.findOne({ refresh_token_hash });
}

// Lookup path used by the rotation flow. Matches either the current
// `refresh_token_hash` (live token) or the immediately-previous
// `previous_refresh_token_hash` (rotated token still inside its grace
// window). The caller compares the matched field on the returned
// document to decide which branch of the rotation state machine to
// enter.
async function findByRefreshTokenHashOrPrevious(refresh_token_hash) {
  return SessionsModel.findOne({
    $or: [
      { refresh_token_hash },
      { previous_refresh_token_hash: refresh_token_hash },
    ],
  });
}

// Atomic compare-and-swap rotation. The match clause includes the
// expected current hash so two concurrent refreshes against the same
// live token resolve into exactly one mint; the loser sees `null` and
// retries the lookup, which now matches the previous hash and goes
// through the in-grace successor path.
async function rotateRefreshTokenAtomic({
  session_id,
  expected_current_hash,
  new_hash,
  encrypted_successor,
  rotated_at,
  rotation_enabled_at,
}) {
  const update = {
    $set: {
      refresh_token_hash: new_hash,
      previous_refresh_token_hash: expected_current_hash,
      successor_token_encrypted: encrypted_successor,
      rotated_at,
    },
  };
  if (rotation_enabled_at instanceof Date) {
    update.$set.rotation_enabled_at = rotation_enabled_at;
  }
  return SessionsModel.findOneAndUpdate(
    {
      _id: session_id,
      refresh_token_hash: expected_current_hash,
      revoked_at: null,
    },
    update,
    { new: true }
  );
}

async function markRevokedByRefreshTokenHash(refresh_token_hash, revoked_at) {
  return SessionsModel.updateOne(
    { refresh_token_hash, revoked_at: null },
    { $set: { revoked_at } }
  );
}

async function markAllUserSessionsRevoked(user_id, revoked_at) {
  return SessionsModel.updateMany(
    { user_id, revoked_at: null },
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
  findByRefreshTokenHashOrPrevious,
  rotateRefreshTokenAtomic,
  markRevokedByRefreshTokenHash,
  markAllUserSessionsRevoked,
  touchLastUsedById,
};
