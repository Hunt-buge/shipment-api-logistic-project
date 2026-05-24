const crypto = require('crypto');
const sessionsRepository = require('./sessions.repository');
const { generateAccessToken } = require('../../utils/jwt');
const { isDuplicateKeyError } = require('../../utils/mongoErrors');
const { AUTH_CONSTANTS } = require('../../config/constants');

function generateRefreshToken() {
  return crypto.randomBytes(32).toString('hex');
}

function hashRefreshToken(token) {
  return crypto.createHash('sha256').update(token).digest('hex');
}

function getSessionExpiryDate() {
  const expiresAt = new Date();
  expiresAt.setDate(expiresAt.getDate() + AUTH_CONSTANTS.SESSION_EXPIRY_DAYS);
  return expiresAt;
}

function isSessionLive(session, now) {
  if (!session) {
    return false;
  }
  if (session.revoked_at) {
    return false;
  }
  if (session.expires_at && session.expires_at.getTime() <= now.getTime()) {
    return false;
  }
  return true;
}

// One create attempt. A successful attempt resolves to the raw refresh
// token alongside the persisted session row. The caller must propagate
// the duplicate-key signal so the outer `createSession` can decide
// between retry and a typed conflict throw.
async function attemptCreateSession({ user_id, login_method, expires_at }) {
  const refreshToken = generateRefreshToken();
  const refresh_token_hash = hashRefreshToken(refreshToken);

  const session = await sessionsRepository.createSession({
    user_id,
    refresh_token_hash,
    login_method,
    expires_at,
  });

  return { session, refreshToken };
}

async function createSession({ user_id, login_method }) {
  const expires_at = getSessionExpiryDate();

  // The refresh token is freshly generated from `crypto.randomBytes`
  // and hashed with SHA-256. Practical collision on the unique
  // `refresh_token_hash` index is statistically negligible, but the
  // unique-index constraint can still surface a `code: 11000` error
  // (e.g. degraded random source, manual reuse via a stale path).
  // Each retry generates a fully independent token, so a single retry
  // is sufficient to converge. A persistent collision throws a typed
  // domain error so raw Mongo text never escapes this module.
  try {
    return await attemptCreateSession({ user_id, login_method, expires_at });
  } catch (error) {
    if (!isDuplicateKeyError(error)) {
      throw error;
    }
  }

  try {
    return await attemptCreateSession({ user_id, login_method, expires_at });
  } catch (error) {
    if (isDuplicateKeyError(error)) {
      throw new Error('session_token_collision');
    }
    throw error;
  }
}

async function refreshAccessToken(refreshToken) {
  const refresh_token_hash = hashRefreshToken(refreshToken);
  const session = await sessionsRepository.findByRefreshTokenHash(refresh_token_hash);
  const now = new Date();

  if (!isSessionLive(session, now)) {
    throw new Error('invalid_refresh_token');
  }

  await sessionsRepository.touchLastUsedById(session._id, now);

  const accessToken = generateAccessToken({ user_id: session.user_id });

  return { accessToken };
}

async function revokeSession(refreshToken) {
  const refresh_token_hash = hashRefreshToken(refreshToken);
  await sessionsRepository.markRevokedByRefreshTokenHash(refresh_token_hash, new Date());
}

module.exports = {
  createSession,
  hashRefreshToken,
  refreshAccessToken,
  revokeSession,
};
