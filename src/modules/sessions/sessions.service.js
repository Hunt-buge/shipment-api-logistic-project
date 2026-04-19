const crypto = require('crypto');
const sessionsRepository = require('./sessions.repository');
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

module.exports = {
  createSession,
  hashRefreshToken,
};