const jwt = require('jsonwebtoken');
const { buildSignOptions, readSigningSecret } = require('../modules/auth/auth.accessToken');

// Access tokens carry `user_id` and an optional `session_id`. The
// session claim is omitted when the caller does not pass one, so
// consumers must treat it as optional. Signing options (algorithm,
// issuer, audience, expiresIn) come from `auth.accessToken.buildSignOptions`
// so the mint and verify sites share one source of truth.
function generateAccessToken({ user_id, session_id }) {
  const payload = { user_id };
  if (session_id !== undefined && session_id !== null && session_id !== '') {
    payload.session_id = String(session_id);
  }

  return jwt.sign(payload, readSigningSecret(), buildSignOptions());
}

module.exports = {
  generateAccessToken,
};
