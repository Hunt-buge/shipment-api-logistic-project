const jwt = require('jsonwebtoken');
const { AUTH_CONSTANTS } = require('../config/constants');

// Access tokens carry `user_id` and, when the caller has a known
// session row, `session_id`. The session claim is omitted when the
// caller does not have a session id to bind (e.g. paths predating
// SHA-51), and consumers must treat it as optional during the
// transition window. New mint sites — login, refresh (non-rotating),
// refresh (rotating success), refresh (rotating in-grace) — always
// pass the persisted session `_id`.
function generateAccessToken({ user_id, session_id }) {
  const secret = process.env.JWT_ACCESS_SECRET;

  if (!secret) {
    throw new Error('JWT_ACCESS_SECRET is not defined');
  }

  const payload = { user_id };
  if (session_id !== undefined && session_id !== null && session_id !== '') {
    payload.session_id = String(session_id);
  }

  return jwt.sign(
    payload,
    secret,
    { expiresIn: AUTH_CONSTANTS.ACCESS_TOKEN_EXPIRY }
  );
}

module.exports = {
  generateAccessToken,
};
