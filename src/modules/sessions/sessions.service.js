const crypto = require('crypto');
const mongoose = require('mongoose');
const sessionsRepository = require('./sessions.repository');
const usersRepository = require('../users/users.repository');
const { generateAccessToken } = require('../../utils/jwt');
const { encryptSuccessor, decryptSuccessor } = require('../../config/refreshTokenCrypto');
const { isDuplicateKeyError } = require('../../utils/mongoErrors');
const { safeLogValue } = require('../../utils/safeLog');
const { AUTH_CONSTANTS } = require('../../config/constants');

const DEFAULT_GRACE_MS = 30000;
const MAX_ROTATION_ATTEMPTS = 2;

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

function isRotationEnabled() {
  return process.env.REFRESH_TOKEN_ROTATION_ENABLED === 'true';
}

// Refresh-time `users.is_active` gate. A deactivated user must lose
// access at the next refresh; per-request middleware is intentionally
// avoided so the only extra read on the refresh hot path is one
// indexed lookup by `_id`. Missing user and inactive user collapse
// into the existing `invalid_refresh_token` domain error so the wire
// surface (401 invalid-or-expired-token) is unchanged.
async function assertSessionUserActive(user_id) {
  const user = await usersRepository.findById(user_id);
  if (!user || user.is_active !== true) {
    throw new Error('invalid_refresh_token');
  }
}

function getGraceMs() {
  const raw = parseInt(process.env.REFRESH_TOKEN_GRACE_MS, 10);
  if (Number.isFinite(raw) && raw > 0) {
    return raw;
  }
  return DEFAULT_GRACE_MS;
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

// Non-rotating refresh path: returns a fresh access token, the caller's
// refresh token is unchanged. Preserved verbatim for the
// `REFRESH_TOKEN_ROTATION_ENABLED=false` deploy.
async function refreshAccessTokenWithoutRotation(refreshToken) {
  const refresh_token_hash = hashRefreshToken(refreshToken);
  const session = await sessionsRepository.findByRefreshTokenHash(refresh_token_hash);
  const now = new Date();

  if (!isSessionLive(session, now)) {
    throw new Error('invalid_refresh_token');
  }

  await assertSessionUserActive(session.user_id);

  await sessionsRepository.touchLastUsedById(session._id, now);

  const accessToken = generateAccessToken({
    user_id: session.user_id,
    session_id: session._id,
  });

  return { accessToken };
}

// Rotation path. The session row carries at most one previous refresh
// token hash, so replay detection compares against the immediately
// preceding rotation only. A refresh token older than one rotation
// matches no row and is rejected as `invalid_refresh_token` — it is
// not classified as a replay because we cannot distinguish "older than
// one step" from "never issued by this server".
async function refreshAccessTokenWithRotation(refreshToken, context) {
  const incomingHash = hashRefreshToken(refreshToken);

  for (let attempt = 0; attempt < MAX_ROTATION_ATTEMPTS; attempt += 1) {
    const session = await sessionsRepository.findByRefreshTokenHashOrPrevious(incomingHash);
    const now = new Date();

    if (!isSessionLive(session, now)) {
      throw new Error('invalid_refresh_token');
    }

    if (session.refresh_token_hash === incomingHash) {
      await assertSessionUserActive(session.user_id);

      const newRefreshToken = generateRefreshToken();
      const newHash = hashRefreshToken(newRefreshToken);
      const encryptedSuccessor = encryptSuccessor(newRefreshToken);

      const rotated = await sessionsRepository.rotateRefreshTokenAtomic({
        session_id: session._id,
        expected_current_hash: incomingHash,
        new_hash: newHash,
        encrypted_successor: encryptedSuccessor,
        rotated_at: now,
        rotation_enabled_at: session.rotation_enabled_at || now,
      });

      if (rotated === null) {
        // Another concurrent refresh won the compare-and-swap. The next
        // lookup will match `previous_refresh_token_hash` and return the
        // same successor through the in-grace branch.
        continue;
      }

      await sessionsRepository.touchLastUsedById(session._id, now);
      const accessToken = generateAccessToken({
        user_id: session.user_id,
        session_id: session._id,
      });
      return { accessToken, refreshToken: newRefreshToken };
    }

    if (session.previous_refresh_token_hash === incomingHash) {
      const rotatedAt =
        session.rotated_at instanceof Date
          ? session.rotated_at
          : session.rotated_at
            ? new Date(session.rotated_at)
            : null;

      if (rotatedAt === null) {
        // A previous_refresh_token_hash set without a rotated_at
        // timestamp is a corrupted row; reject the request rather than
        // misclassify the situation as a replay.
        throw new Error('invalid_refresh_token');
      }

      const deltaMs = now.getTime() - rotatedAt.getTime();
      if (deltaMs <= getGraceMs()) {
        await assertSessionUserActive(session.user_id);

        let successorRefreshToken;
        try {
          successorRefreshToken = decryptSuccessor(session.successor_token_encrypted);
        } catch (_) {
          throw new Error('successor_decrypt_failed');
        }
        const accessToken = generateAccessToken({
          user_id: session.user_id,
          session_id: session._id,
        });
        return { accessToken, refreshToken: successorRefreshToken };
      }

      await sessionsRepository.markAllUserSessionsRevoked(session.user_id, now);
      // Caller-controlled values (ip via X-Forwarded-For when trust
      // proxy is on, user_agent) flow through safeLogValue so an
      // embedded CRLF cannot forge new log lines that would pollute
      // the exact log a responder is greping after a security event.
      console.warn(
        `[auth.refresh] replay-detected session_id=${session._id} ` +
          `user_id=${session.user_id} ip=${safeLogValue(context.ip || '')} ` +
          `user_agent=${safeLogValue(context.user_agent || '')} delta_ms=${deltaMs}`,
      );
      throw new Error('replay_detected');
    }

    throw new Error('invalid_refresh_token');
  }

  throw new Error('invalid_refresh_token');
}

async function refreshAccessToken(refreshToken, context = {}) {
  if (typeof refreshToken !== 'string' || refreshToken.length === 0) {
    throw new Error('invalid_refresh_token');
  }
  if (!isRotationEnabled()) {
    return refreshAccessTokenWithoutRotation(refreshToken);
  }
  return refreshAccessTokenWithRotation(refreshToken, context);
}

// Bound-logout path. Loads the live session by refresh-token hash,
// lets the caller assert bearer ownership against it, and then revokes
// that exact session row by `_id`. The owner check stays in the
// controller (it knows the bearer claims) while the service guarantees
// that the row it revokes is the same row it loaded — `markRevokedById`
// filters by `revoked_at: null` so an already-revoked row stays
// untouched.
//
// Returns `{ outcome }`:
//   { outcome: 'no_session' }              — unknown refresh token; idempotent success
//   { outcome: 'revoked', session }        — session was live and was revoked
//   { outcome: 'mismatch', session }       — bearer ownership check failed
async function revokeSessionBound({ refreshToken, assertOwnership }) {
  if (typeof refreshToken !== 'string' || refreshToken.length === 0) {
    return { outcome: 'no_session' };
  }

  const refresh_token_hash = hashRefreshToken(refreshToken);
  const session = await sessionsRepository.findByRefreshTokenHash(refresh_token_hash);
  if (!session) {
    return { outcome: 'no_session' };
  }
  if (session.revoked_at) {
    return { outcome: 'no_session' };
  }

  if (typeof assertOwnership === 'function') {
    const ok = assertOwnership(session);
    if (!ok) {
      return { outcome: 'mismatch', session };
    }
  }

  await sessionsRepository.markRevokedById(session._id, new Date());
  return { outcome: 'revoked', session };
}

// Revokes every live session for a single user_id by stamping
// `revoked_at` on rows that still have `revoked_at: null`. Idempotent:
// already-revoked rows are not touched. Intended for deactivation
// workflows — the caller is responsible for the policy decision
// (e.g. `users.is_active = false`) before invoking this. The
// refresh-time `assertSessionUserActive` gate enforces the same
// invariant defensively if a deactivation handler ever drifts out of
// sync with this revoke step.
async function revokeAllSessionsForUser(user_id) {
  // ObjectId shape check, not just null/empty, so a malformed string
  // cannot reach the repository and surface as a Mongoose CastError.
  // `mongoose.isValidObjectId` returns false for null/undefined/empty
  // as well, so the previous defensive null check is subsumed.
  if (!mongoose.isValidObjectId(user_id)) {
    throw new Error('invalid_user_id');
  }
  const now = new Date();
  const result = await sessionsRepository.markAllUserSessionsRevoked(user_id, now);
  return {
    revokedCount: (result && (result.modifiedCount || result.nModified)) || 0,
    revokedAt: now,
  };
}

module.exports = {
  createSession,
  hashRefreshToken,
  refreshAccessToken,
  revokeSessionBound,
  revokeAllSessionsForUser,
};
