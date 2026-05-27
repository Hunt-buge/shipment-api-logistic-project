const { verifyAccessToken } = require('./auth.accessToken');

// Logout has stricter access-token semantics than `authMiddleware`:
// it also accepts a normally-signed-but-expired access token so a
// user returning from an idle tab can still complete revocation,
// while malformed bearers and bad signatures are always rejected.
// Callers treat the absence of an Authorization header as a third
// state (`missing`) so the bearer-binding flag can decide whether to
// fall back to refresh-only logout or fail.
//
// Algorithm pinning, issuer/audience scoping, and unscoped-token
// acceptance are all owned by `auth.accessToken.verifyAccessToken`.
// `ignoreExpiration: true` is passed through for the logout-after-
// idle path; the rest of the verify contract is enforced regardless.
//
// Return shape:
//   { state: 'missing' }
//   { state: 'invalid' }
//   { state: 'valid',   user_id, session_id|null, expired: false }
//   { state: 'expired', user_id, session_id|null, expired: true }
//
// The caller still binds ownership against the session row before
// revoking on the `expired` path, so a stale bearer for a different
// session cannot be used to revoke a victim's session.

const BEARER_PREFIX = 'Bearer ';

function readBearerToken(req) {
  const header = req && req.headers && req.headers.authorization;
  if (typeof header !== 'string' || header.length === 0) {
    return null;
  }
  if (!header.startsWith(BEARER_PREFIX)) {
    return null;
  }
  const value = header.slice(BEARER_PREFIX.length).trim();
  if (value.length === 0) {
    return null;
  }
  return value;
}

function readClaims(decoded) {
  if (!decoded || typeof decoded !== 'object') {
    return null;
  }
  const userId = decoded.user_id;
  if (typeof userId !== 'string' && typeof userId !== 'number') {
    return null;
  }
  let sessionId = null;
  if (typeof decoded.session_id === 'string' && decoded.session_id.length > 0) {
    sessionId = decoded.session_id;
  }
  return { user_id: String(userId), session_id: sessionId };
}

function verifyLogoutBearer(req) {
  const authHeader = req && req.headers && req.headers.authorization;
  if (authHeader === undefined || authHeader === null || authHeader === '') {
    return { state: 'missing' };
  }

  const token = readBearerToken(req);
  if (token === null) {
    return { state: 'invalid' };
  }

  try {
    const decoded = verifyAccessToken(token);
    const claims = readClaims(decoded);
    if (claims === null) {
      return { state: 'invalid' };
    }
    return {
      state: 'valid',
      user_id: claims.user_id,
      session_id: claims.session_id,
      expired: false,
    };
  } catch (error) {
    if (error && error.name === 'TokenExpiredError') {
      try {
        const decoded = verifyAccessToken(token, { ignoreExpiration: true });
        const claims = readClaims(decoded);
        if (claims === null) {
          return { state: 'invalid' };
        }
        return {
          state: 'expired',
          user_id: claims.user_id,
          session_id: claims.session_id,
          expired: true,
        };
      } catch (_) {
        return { state: 'invalid' };
      }
    }
    return { state: 'invalid' };
  }
}

module.exports = {
  verifyLogoutBearer,
};
