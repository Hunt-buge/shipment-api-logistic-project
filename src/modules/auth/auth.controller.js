const authService = require('./auth.service');
const sessionsService = require('../sessions/sessions.service');
const { messageKeys } = require('../../config/messageKeys');
const { mapReadableMessage } = require('../../utils/responseMessages');
const { resolveLocale } = require('../../utils/locale');
const { RATE_LIMIT_UNAVAILABLE } = require('./rateLimit.service');
const { verifyLogoutBearer } = require('./auth.logoutVerifier');

// Configuration flag for the access-token-bound logout contract.
// `false` (default): refresh-token-only logout is still accepted; any
// supplied Authorization bearer must be valid and own the refresh-token
// session before revoke.
// `true`: missing or invalid bearer fails; only the expired-but-signed
// bearer fallback remains.
function isLogoutAccessBindingRequired() {
    return process.env.LOGOUT_ACCESS_BINDING_REQUIRED === 'true';
}

const TOO_MANY_ATTEMPTS_PREFIX = 'too_many_attempts:';
const RESEND_COOLDOWN_PREFIX = 'resend_cooldown:';

function extractPrefixedSeconds(message, prefix) {
    if (typeof message !== 'string' || !message.startsWith(prefix)) {
        return null;
    }
    const raw = message.slice(prefix.length);
    const seconds = Number(raw);
    if (!Number.isFinite(seconds) || seconds <= 0) {
        return null;
    }
    return Math.ceil(seconds);
}

function extractTooManyAttemptsSeconds(message) {
    return extractPrefixedSeconds(message, TOO_MANY_ATTEMPTS_PREFIX);
}

function extractResendCooldownSeconds(message) {
    return extractPrefixedSeconds(message, RESEND_COOLDOWN_PREFIX);
}

// Shared 429 throttle response. The message_key distinguishes a real
// abuse/rate-limit trip (auth.too_many_attempts) from a normal login
// resend cooldown (auth.resend_cooldown) while keeping the same
// retry_after_seconds + Retry-After shape.
function sendThrottled(req, res, retryAfterSeconds, messageKey) {
    const locale = resolveLocale(req);
    res.set('Retry-After', String(retryAfterSeconds));
    return res.status(429).json({
        message_key: messageKey,
        message: mapReadableMessage(messageKey, locale),
        retry_after_seconds: retryAfterSeconds,
    });
}

function sendTooManyAttempts(req, res, retryAfterSeconds) {
    return sendThrottled(req, res, retryAfterSeconds, messageKeys.auth.tooManyAttempts);
}

function sendResendCooldown(req, res, retryAfterSeconds) {
    return sendThrottled(req, res, retryAfterSeconds, messageKeys.auth.resendCooldown);
}

function sendTemporarilyUnavailable(req, res) {
    const locale = resolveLocale(req);
    return res.status(503).json({
        message_key: messageKeys.auth.temporarilyUnavailable,
        message: mapReadableMessage(messageKeys.auth.temporarilyUnavailable, locale),
    });
}

function hasUsableIp(req) {
    return typeof req.ip === 'string' && req.ip.length > 0;
}

// Every auth-enumeration failure on `/auth/verify-code` collapses into
// one byte-identical 401 response so an attacker cannot distinguish
// unknown phone, wrong OTP, or no-account-access by status code,
// message_key, or body shape. The internal reason is logged server-side
// with the request id for operator debugging; the OTP code and the raw
// phone number are intentionally not included in the log line.
function getCollapsedFailureFloorMs() {
    const fromEnv = Number.parseInt(process.env.AUTH_VERIFY_FAILURE_MIN_MS, 10);
    if (Number.isFinite(fromEnv) && fromEnv >= 0) {
        return fromEnv;
    }
    return 250;
}

async function delayUntilCollapsedFailureFloor(startedAt) {
    const remaining = getCollapsedFailureFloorMs() - (Date.now() - startedAt);
    if (remaining > 0) {
        await new Promise((resolve) => setTimeout(resolve, remaining));
    }
}

async function sendInvalidCredentials(req, res, { reason, startedAt }) {
    console.warn('[auth.verify-code] collapsed_failure', {
        request_id: req.id,
        reason,
    });
    await delayUntilCollapsedFailureFloor(startedAt);
    const locale = resolveLocale(req);
    return res.status(401).json({
        message_key: messageKeys.auth.invalidCredentials,
        message: mapReadableMessage(messageKeys.auth.invalidCredentials, locale),
    });
}
const {
    REFRESH_COOKIE_NAME,
    CSRF_COOKIE_NAME,
    buildRefreshCookieOptions,
    buildCsrfCookieOptions,
    buildRefreshClearCookieOptions,
    buildCsrfClearCookieOptions,
    buildAuthPathCsrfClearOptionsList,
    generateCsrfToken,
} = require('./auth.cookie');

// Explicit client hint sent by mobile so the API knows the caller is the
// bearer flow (no cookie support, needs the refresh token in the JSON
// body). Anything other than the literal "mobile" is treated as a
// browser/cookie-capable client and gets the cookie-only refresh
// transport with the body refresh_token omitted.
const MOBILE_CLIENT_TYPE_HEADER = 'mobile';
function isMobileBearerClient(req) {
    return req.headers && req.headers['x-client-type'] === MOBILE_CLIENT_TYPE_HEADER;
}

const OTP_CODE_EXPOSURE_ENV_VALUES = new Set(['development', 'test']);

function canExposeOtpCode() {
    if (process.env.DEV_RETURN_OTP_CODE !== 'true') {
        return false;
    }

    return OTP_CODE_EXPOSURE_ENV_VALUES.has((process.env.NODE_ENV || '').toLowerCase());
}

// The refresh token arrives in the httpOnly cookie (browser portal) or
// in the JSON body (mobile bearer). For mobile bearer callers
// (`X-Client-Type: mobile`) the body is the authoritative source.
// React Native's HTTP stack stores any Set-Cookie from
// `/auth/verify-code` in its per-host cookie jar and ships it back on
// subsequent /auth/* requests even though the mobile app never reads
// it, so the cookie is not a reliable read of the current mobile
// session token. For browser/cookie callers the cookie is
// authoritative — a stray body value cannot override an active
// cookie session.
function resolveIncomingRefreshToken(req) {
    if (isMobileBearerClient(req)) {
        return req.body && req.body.refresh_token;
    }
    const cookieValue = req.cookies && req.cookies[REFRESH_COOKIE_NAME];
    if (typeof cookieValue === 'string' && cookieValue.length > 0) {
        return cookieValue;
    }
    return req.body && req.body.refresh_token;
}

async function requestCode(req, res) {
    if (!hasUsableIp(req)) {
        // Missing req.ip indicates a trust-proxy / infrastructure
        // misconfiguration. Fail closed before any phone budget is
        // consumed so an attacker cannot abuse the gap to bypass the
        // per-IP cap.
        console.warn('[auth] request-code received without req.ip; failing closed');
        return sendTemporarilyUnavailable(req, res);
    }
    try {
        const { phone_number, channel, purpose } = req.body;

        const { otpRequest, code, resendAfterSeconds } = await authService.requestCode({
            phone_number,
            channel,
            purpose,
            ip: req.ip,
        });

        const data = {
            id: otpRequest._id,
            phone_number: otpRequest.phone_number,
            channel: otpRequest.channel,
            purpose: otpRequest.purpose,
            expires_at: otpRequest.expires_at,
        };

        // The auth service owns the resend cooldown policy and returns the
        // wait value only when one applies (login). The controller maps it
        // into the snake_case response field without re-deciding policy.
        if (typeof resendAfterSeconds === 'number') {
            data.resend_after_seconds = resendAfterSeconds;
        }

        if (canExposeOtpCode()) {
            data.code = code;
        }

        return res.status(201).json({
            message: 'otp_request_created',
            data,
        });
    } catch (error) {
        // A login resend cooldown is a distinct, non-abuse 429 so clients
        // can show "code already sent" copy instead of the abuse-flavored
        // too_many_attempts message. Checked before the abuse branch.
        const resendCooldownAfter = extractResendCooldownSeconds(error.message);
        if (resendCooldownAfter !== null) {
            return sendResendCooldown(req, res, resendCooldownAfter);
        }

        const retryAfter = extractTooManyAttemptsSeconds(error.message);
        if (retryAfter !== null) {
            return sendTooManyAttempts(req, res, retryAfter);
        }

        if (error.message === RATE_LIMIT_UNAVAILABLE) {
            return sendTemporarilyUnavailable(req, res);
        }

        if (error.message === 'otp_delivery_channel_unavailable') {
            return res.status(400).json({
                message: 'otp_delivery_channel_unavailable',
            });
        }

        if (error.message === 'bird_otp_send_failed') {
            return res.status(502).json({
                message: 'otp_delivery_failed',
            });
        }

        if (error.message === 'validation.phone_number_invalid') {
            return res.status(400).json({
                message_key: 'validation.phone_number_invalid',
                message: mapReadableMessage('validation.phone_number_invalid'),
            });
        }

        if (error.message === 'validation.otp_purpose_invalid') {
            return res.status(400).json({
                message_key: 'validation.otp_purpose_invalid',
                message: mapReadableMessage('validation.otp_purpose_invalid'),
            });
        }

        if (error.message === 'validation.channel_invalid') {
            return res.status(400).json({
                message_key: 'validation.channel_invalid',
                message: mapReadableMessage('validation.channel_invalid'),
            });
        }

        console.warn('[auth] unhandled error:', error.message);
        return res.status(500).json({
            message: 'internal_server_error',
        });
    }
}

async function verifyCode(req, res) {
    const startedAt = Date.now();
    if (!hasUsableIp(req)) {
        console.warn('[auth] verify-code received without req.ip; failing closed');
        return sendTemporarilyUnavailable(req, res);
    }
    try {
        const { phone_number, purpose, code } = req.body;

        const { user, session, refreshToken, accessToken } = await authService.verifyCode({
            phone_number,
            purpose,
            code,
            ip: req.ip,
        });

        // Ensure no CSRF cookie at Path=/auth remains in the browser jar.
        // A Path=/auth value would shadow the fresh Path=/ value at
        // `cookie-parser` parse time on the next /auth/refresh and produce
        // a 403 csrf_invalid mismatch. The helper returns one set of
        // clear options per cookie identity (host-only and, when
        // COOKIE_DOMAIN is configured, also domain-scoped) so every
        // possible Path=/auth identity is covered.
        for (const opts of buildAuthPathCsrfClearOptionsList()) {
            res.clearCookie(CSRF_COOKIE_NAME, opts);
        }

        if (isMobileBearerClient(req)) {
            // Mobile bearer callers do not use the refresh or CSRF
            // cookies — the refresh token is delivered in the JSON
            // body. The server does not issue these cookies for
            // mobile callers and clears any value the client cookie
            // store may already hold so subsequent /auth/refresh
            // requests do not resolve against an incidental cookie
            // value.
            res.clearCookie(REFRESH_COOKIE_NAME, buildRefreshClearCookieOptions());
            res.clearCookie(CSRF_COOKIE_NAME, buildCsrfClearCookieOptions());
        } else {
            res.cookie(REFRESH_COOKIE_NAME, refreshToken, buildRefreshCookieOptions());
            res.cookie(CSRF_COOKIE_NAME, generateCsrfToken(), buildCsrfCookieOptions());
        }

        // Body refresh_token is included only for the mobile bearer flow
        // (signaled by `X-Client-Type: mobile`). Browser/cookie clients
        // get the cookie-only refresh transport so the refresh token
        // never appears in a JS-readable response body.
        const tokens = { access_token: accessToken };
        if (isMobileBearerClient(req)) {
            tokens.refresh_token = refreshToken;
        }

        return res.status(200).json({
            message: 'otp_verified',
            data: {
                user: {
                    id: user._id,
                    phone_number: user.phone_number,
                    is_phone_verified: user.is_phone_verified,
                    email: user.email,
                    is_email_verified: user.is_email_verified,
                },
                session: {
                    id: session._id,
                    expires_at: session.expires_at,
                },
                tokens,
            },
        });
    } catch (error) {
        const retryAfter = extractTooManyAttemptsSeconds(error.message);
        if (retryAfter !== null) {
            return sendTooManyAttempts(req, res, retryAfter);
        }

        if (error.message === RATE_LIMIT_UNAVAILABLE) {
            return sendTemporarilyUnavailable(req, res);
        }

        if (error.message === 'validation.phone_number_invalid') {
            return res.status(400).json({
                message_key: 'validation.phone_number_invalid',
                message: mapReadableMessage('validation.phone_number_invalid'),
            });
        }

        // Collapse every auth-enumeration failure mode into the generic
        // 401 auth.invalid_credentials response. Without this, an attacker
        // can distinguish unknown phone, expired/no-live OTP, wrong OTP,
        // and no-account-access by status, key, or body shape and
        // enumerate the registered-phone and access-state sets via a
        // single probe per phone. otp_max_attempts_reached keeps its own
        // response because that path is reached only by a real user who
        // has tried too many wrong codes against their own live OTP —
        // the UX hint "request a new code" is genuinely useful and does
        // not leak account-existence state.
        if (
            error.message === 'user_not_found'
            || error.message === 'invalid_or_expired_otp'
            || error.message === 'invalid_otp_code'
            || error.message === 'no_account_access'
        ) {
            return sendInvalidCredentials(req, res, {
                reason: error.message,
                startedAt,
            });
        }

        if (error.message === 'otp_max_attempts_reached') {
            return res.status(400).json({
                message_key: messageKeys.auth.otpMaxAttemptsReached,
                message: mapReadableMessage(messageKeys.auth.otpMaxAttemptsReached),
            });
        }

        if (error.message === 'validation.channel_invalid') {
            return res.status(400).json({
                message_key: 'validation.channel_invalid',
                message: mapReadableMessage('validation.channel_invalid'),
            });
        }

        // Any unrecognised error from the service is an internal bug;
        // do NOT echo error.message to the client. Mirror the hygiene
        // used in requestCode and refresh.
        console.warn('[auth] unhandled error:', error.message);
        return res.status(500).json({
            message: 'internal_server_error',
        });
    }
}



async function refresh(req, res) {
    try {
        const refreshToken = resolveIncomingRefreshToken(req);
        const context = {
            ip: req.ip,
            user_agent: (req.headers && req.headers['user-agent']) || '',
        };

        const { accessToken, refreshToken: rotatedRefreshToken } =
            await sessionsService.refreshAccessToken(refreshToken, context);

        const data = { access_token: accessToken };

        // When the service returns a rotated refresh token, the wire
        // surface splits by client type. Mobile bearer clients (signaled
        // by `X-Client-Type: mobile`) take the rotated value in the JSON
        // body so the existing bearer flow can persist it. Cookie/browser
        // clients get a fresh httpOnly `Set-Cookie` only — the rotated
        // refresh token must never appear in a JS-readable body for
        // these callers.
        if (typeof rotatedRefreshToken === 'string' && rotatedRefreshToken.length > 0) {
            if (isMobileBearerClient(req)) {
                data.refresh_token = rotatedRefreshToken;
            } else {
                res.cookie(REFRESH_COOKIE_NAME, rotatedRefreshToken, buildRefreshCookieOptions());
            }
        }

        if (isMobileBearerClient(req)) {
            // Mobile bearer callers do not use the refresh cookie.
            // The response carries an explicit clear for the refresh
            // cookie so any value the client cookie store may already
            // hold is removed from the React Native cookie jar.
            res.clearCookie(REFRESH_COOKIE_NAME, buildRefreshClearCookieOptions());
        }

        return res.status(200).json({
            message: 'token_refreshed',
            data,
        });
    } catch (error) {
        if (error.message === 'invalid_refresh_token'
            || error.message === 'successor_decrypt_failed') {
            return res.status(401).json({
                message_key: messageKeys.auth.invalidOrExpiredToken,
                message: mapReadableMessage(messageKeys.auth.invalidOrExpiredToken),
            });
        }

        if (error.message === 'replay_detected') {
            // Confirmed previous-token-beyond-grace replay. The user's
            // sessions have already been revoked at the service layer;
            // the browser jar is emptied here so a victim coming back to
            // the portal is forced through a fresh login.
            res.clearCookie(REFRESH_COOKIE_NAME, buildRefreshClearCookieOptions());
            res.clearCookie(CSRF_COOKIE_NAME, buildCsrfClearCookieOptions());
            for (const opts of buildAuthPathCsrfClearOptionsList()) {
                res.clearCookie(CSRF_COOKIE_NAME, opts);
            }
            return res.status(401).json({
                message_key: messageKeys.auth.invalidOrExpiredToken,
                message: mapReadableMessage(messageKeys.auth.invalidOrExpiredToken),
            });
        }

        console.warn('[auth] unhandled error:', error.message);
        return res.status(500).json({
            message: 'internal_server_error',
        });
    }
}

function clearLogoutCookies(res) {
    res.clearCookie(REFRESH_COOKIE_NAME, buildRefreshClearCookieOptions());
    res.clearCookie(CSRF_COOKIE_NAME, buildCsrfClearCookieOptions());
    // Also clear any CSRF cookie at Path=/auth so the browser jar is
    // fully emptied on logout. One Set-Cookie clear per identity (host-
    // only and, when COOKIE_DOMAIN is configured, also domain-scoped).
    for (const opts of buildAuthPathCsrfClearOptionsList()) {
        res.clearCookie(CSRF_COOKIE_NAME, opts);
    }
}

// One response shape for every authorization failure on /auth/logout.
// The body must not reveal which check failed (missing bearer, bad
// signature, user mismatch, session mismatch) so an attacker cannot
// probe the endpoint to learn whether a refresh token belongs to a
// given user or session. Cookies are NOT cleared here — the client
// retries against the same browser jar; clearing on failure would
// turn a transient network/auth blip into a forced logout that the
// client-side await + retry behavior is meant to prevent.
//
// The body uses the backend-owned `message_key` + localized
// `message` contract from `implementation-laws.md`. One key
// (`auth.unauthorized_logout`) covers every failure branch so the
// non-enumerating shape is preserved.
function sendLogoutUnauthorized(req, res) {
    const locale = resolveLocale(req);
    return res.status(401).json({
        message_key: messageKeys.auth.unauthorizedLogout,
        message: mapReadableMessage(messageKeys.auth.unauthorizedLogout, locale),
    });
}

function ownsSession(session, claims) {
    if (!session || !claims) {
        return false;
    }
    if (String(session.user_id) !== String(claims.user_id)) {
        return false;
    }
    // Session-id binding is exact whenever the bearer carries one.
    // Older access tokens may omit `session_id`; for those, user
    // ownership is the strongest available comparison.
    if (claims.session_id !== null && claims.session_id !== undefined) {
        if (String(session._id) !== String(claims.session_id)) {
            return false;
        }
    }
    return true;
}

async function logout(req, res) {
    const refreshToken = resolveIncomingRefreshToken(req);
    const bearer = verifyLogoutBearer(req);
    const requireBearer = isLogoutAccessBindingRequired();

    if (bearer.state === 'invalid') {
        // A malformed or invalid-signature bearer is a hard fail in
        // both modes. A caller who attached Authorization is asking to
        // be bound; we never silently downgrade to refresh-only.
        return sendLogoutUnauthorized(req, res);
    }

    if (bearer.state === 'missing') {
        if (requireBearer) {
            return sendLogoutUnauthorized(req, res);
        }
        // Refresh-only logout: when LOGOUT_ACCESS_BINDING_REQUIRED is
        // false, callers without a bearer still get their session
        // revoked. Revocation goes through the bound path with no
        // ownership assertion — the existing same-process
        // load-then-revoke-by-_id guarantees we touch the same row
        // we matched.
        try {
            await sessionsService.revokeSessionBound({ refreshToken });
        } catch (error) {
            console.warn('[auth.logout] revoke failed (refresh-only):', error.message);
            return res.status(500).json({
                message: 'internal_server_error',
            });
        }
        clearLogoutCookies(res);
        return res.status(200).json({
            message: 'logged_out',
        });
    }

    // bearer.state === 'valid' or 'expired'. Both bind to the
    // refresh-token session by ownership comparison; the only
    // difference is that the expired path is the documented idle-
    // logout fallback. Logging the expired path lets ops watch the
    // rollout — it is expected during the transition.
    if (bearer.state === 'expired') {
        console.warn(
            `[auth.logout] expired-bearer fallback user_id=${bearer.user_id}`
        );
    }

    let result;
    try {
        result = await sessionsService.revokeSessionBound({
            refreshToken,
            assertOwnership: (session) => ownsSession(session, bearer),
        });
    } catch (error) {
        console.warn('[auth.logout] revoke failed (bound):', error.message);
        return res.status(500).json({
            message: 'internal_server_error',
        });
    }

    if (result.outcome === 'mismatch') {
        return sendLogoutUnauthorized(req, res);
    }

    clearLogoutCookies(res);
    return res.status(200).json({
        message: 'logged_out',
    });
}

async function getMe(req, res) {
    try {
        const { user_id } = req.user;
        const locale = resolveLocale(req);

        const result = await authService.getMe({ user_id, locale });

        return res.status(200).json({
            message: 'me',
            data: result,
        });
    } catch (error) {
        // Identity rejection (user_not_found, globally deactivated user)
        // returns 401 with the dedicated auth.user_not_found key.
        // Clients treat any 401 from /auth/me as a session-clearing
        // signal, so the distinct key is purely diagnostic and does
        // not change client behavior. Unknown errors fail closed with
        // a generic 500 — never echo the raw error message to the
        // client.
        if (error.message === 'user_not_found') {
            const locale = resolveLocale(req);
            return res.status(401).json({
                message_key: messageKeys.auth.userNotFound,
                message: mapReadableMessage(messageKeys.auth.userNotFound, locale),
            });
        }
        console.warn('[auth.me] unhandled error:', error.message);
        return res.status(500).json({
            message: 'internal_server_error',
        });
    }
}

module.exports = {
    requestCode,
    verifyCode,
    refresh,
    logout,
    getMe,
};
