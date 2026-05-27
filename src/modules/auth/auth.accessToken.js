const jwt = require('jsonwebtoken');
const { AUTH_CONSTANTS } = require('../../config/constants');

// Owning source for access-token signing and verification policy:
// algorithm pinning, issuer/audience scoping, and the explicit
// unscoped-token acceptance switch. The protected-route middleware
// and the logout bearer verifier both consume this module so the
// contract stays in one place.

const ACCESS_TOKEN_ALGORITHM = 'HS256';

function readSigningSecret() {
  const secret = process.env.JWT_ACCESS_SECRET;
  if (typeof secret !== 'string' || secret.length === 0) {
    throw new Error('JWT_ACCESS_SECRET is not defined');
  }
  return secret;
}

function readIssuer() {
  const issuer = process.env.JWT_ISSUER;
  if (typeof issuer !== 'string' || issuer.length === 0) {
    throw new Error('JWT_ISSUER is not defined');
  }
  return issuer;
}

function readAudience() {
  const audience = process.env.JWT_AUDIENCE;
  if (typeof audience !== 'string' || audience.length === 0) {
    throw new Error('JWT_AUDIENCE is not defined');
  }
  return audience;
}

function isUnscopedTokenAcceptanceEnabled() {
  return process.env.JWT_ACCEPT_UNSCOPED_ACCESS_TOKENS === 'true';
}

function buildSignOptions() {
  return {
    algorithm: ACCESS_TOKEN_ALGORITHM,
    issuer: readIssuer(),
    audience: readAudience(),
    expiresIn: AUTH_CONSTANTS.ACCESS_TOKEN_EXPIRY,
  };
}

function buildStrictVerifyOptions() {
  return {
    algorithms: [ACCESS_TOKEN_ALGORITHM],
    issuer: readIssuer(),
    audience: readAudience(),
  };
}

// Verify options for the unscoped-token acceptance path. The
// algorithm pin is preserved; issuer/audience are intentionally
// dropped so an unscoped token can match. Caller extras are spread
// first and the algorithm pin is re-applied last so the pin always
// wins (e.g. a caller passing `algorithms: ['none']` cannot defeat
// it).
function buildUnscopedFallbackVerifyOptions(extra) {
  return {
    ...(extra || {}),
    algorithms: [ACCESS_TOKEN_ALGORITHM],
  };
}

// Returns true when the decoded payload literally carries NEITHER an
// `iss` own-property NOR an `aud` own-property. Presence is the only
// signal — a present value of `''`, `null`, or `undefined` still
// counts as a claim being there, and the strict-verify failure must
// stand. A token with exactly one of the two present is also treated
// as scoped; there is no split-claim leniency.
function isFullyUnscopedPayload(decoded) {
  if (!decoded || typeof decoded !== 'object') {
    return false;
  }
  const hasIss = Object.prototype.hasOwnProperty.call(decoded, 'iss');
  const hasAud = Object.prototype.hasOwnProperty.call(decoded, 'aud');
  return !hasIss && !hasAud;
}

// Verify an access token end-to-end.
//
//   1. Strict verify first (HS256 + issuer + audience).
//   2. On success, return the decoded payload.
//   3. On failure, only fall back when ALL of these hold:
//      - JWT_ACCEPT_UNSCOPED_ACCESS_TOKENS is explicitly 'true';
//      - the raw payload literally carries no `iss` and no `aud`;
//      - the fallback re-verify still pins algorithms: ['HS256'].
//   4. Wrong-iss, wrong-aud, partial-claim, present-but-empty/null
//      claims, and non-HS256 always reject.
//
// `extraVerifyOptions` lets callers pass narrow per-call options such
// as `{ ignoreExpiration: true }` for the logout-after-idle path.
// Algorithm/issuer/audience pinning is enforced regardless of what
// the caller passes — the strict options are spread last so they win
// on key collision.
function verifyAccessToken(token, extraVerifyOptions) {
  const secret = readSigningSecret();
  const strictOptions = {
    ...(extraVerifyOptions || {}),
    ...buildStrictVerifyOptions(),
  };

  try {
    return jwt.verify(token, secret, strictOptions);
  } catch (strictError) {
    if (!isUnscopedTokenAcceptanceEnabled()) {
      throw strictError;
    }

    // `jwt.decode` does not verify signature; it is only consulted to
    // decide whether the token claims to be unscoped at all. The
    // fallback `jwt.verify` below still validates the signature.
    let rawPayload;
    try {
      rawPayload = jwt.decode(token);
    } catch (_) {
      throw strictError;
    }

    if (!isFullyUnscopedPayload(rawPayload)) {
      // Any present `iss` or `aud` (including empty string or null)
      // keeps the strict failure, as do fully-scoped tokens that
      // failed strict verify for wrong value, bad signature, or
      // expiration.
      throw strictError;
    }

    return jwt.verify(token, secret, buildUnscopedFallbackVerifyOptions(extraVerifyOptions));
  }
}

module.exports = {
  ACCESS_TOKEN_ALGORITHM,
  buildSignOptions,
  buildStrictVerifyOptions,
  isFullyUnscopedPayload,
  isUnscopedTokenAcceptanceEnabled,
  readSigningSecret,
  readIssuer,
  readAudience,
  verifyAccessToken,
};
