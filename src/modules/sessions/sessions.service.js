const crypto = require('crypto');
const sessionsRepository = require('./sessions.repository');
const { generateAccessToken } = require('../../utils/jwt');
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

async function createSession({ user_id, login_method }) {
  const refreshToken = generateRefreshToken();
  const refresh_token_hash = hashRefreshToken(refreshToken);
  const expires_at = getSessionExpiryDate();

  const session = await sessionsRepository.createSession({
    user_id,
    refresh_token_hash,
    login_method,
    expires_at,
  });

  return {
    session,
    refreshToken,
  };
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
