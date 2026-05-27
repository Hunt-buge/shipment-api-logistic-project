const authService = require('./auth.service');
const sessionsService = require('../sessions/sessions.service');
const { messageKeys } = require('../../config/messageKeys');
const { mapReadableMessage } = require('../../utils/responseMessages');
const { resolveLocale } = require('../../utils/locale');
const { RATE_LIMIT_UNAVAILABLE } = require('./rateLimit.service');

const TOO_MANY_ATTEMPTS_PREFIX = 'too_many_attempts:';

function extractTooManyAttemptsSeconds(message) {
    if (typeof message !== 'string' || !message.startsWith(TOO_MANY_ATTEMPTS_PREFIX)) {
        return null;
    }
    const raw = message.slice(TOO_MANY_ATTEMPTS_PREFIX.length);
    const seconds = Number(raw);
    if (!Number.isFinite(seconds) || seconds <= 0) {
        return null;
    }
    return Math.ceil(seconds);
}

function sendTooManyAttempts(req, res, retryAfterSeconds) {
    const locale = resolveLocale(req);
    res.set('Retry-After', String(retryAfterSeconds));
    return res.status(429).json({
        message_key: messageKeys.auth.tooManyAttempts,
        message: mapReadableMessage(messageKeys.auth.tooManyAttempts, locale),
        retry_after_seconds: retryAfterSeconds,
    });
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

// Constant-shape response for the unknown-phone branch in verify. Mirror
// of the wrong-OTP response so an attacker cannot probe `/auth/verify-code`
// to learn whether a phone has an account (SHA-50 P0-3).
function sendInvalidOtpCode(req, res) {
    const locale = resolveLocale(req);
    return res.status(400).json({
        message_key: messageKeys.auth.invalidOtpCode,
        message: mapReadableMessage(messageKeys.auth.invalidOtpCode, locale),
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

        const { otpRequest, code } = await authService.requestCode({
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

        if (canExposeOtpCode()) {
            data.code = code;
        }

        return res.status(201).json({
            message: 'otp_request_created',
            data,
        });
    } catch (error) {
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

        // Collapse the unknown-phone and expired/no-active-OTP branches
        // into the same 400 + auth.invalid_otp_code response as a wrong
        // code. Without this, an attacker can distinguish "registered
        // user / wrong code" from "unregistered phone" or "no live OTP"
        // by status and key, enabling account/state enumeration via a
        // single probe per phone. otp_max_attempts_reached keeps its
        // own response because that path is reached only by a real
        // user who has tried too many wrong codes against their own
        // live OTP — the UX hint "request a new code" is genuinely
        // useful and does not leak account-existence state.
        if (error.message === 'user_not_found' || error.message === 'invalid_or_expired_otp') {
            return sendInvalidOtpCode(req, res);
        }

        if (error.message === 'otp_max_attempts_reached') {
            return res.status(400).json({
                message_key: messageKeys.auth.otpMaxAttemptsReached,
                message: mapReadableMessage(messageKeys.auth.otpMaxAttemptsReached),
            });
        }

        if (error.message === 'invalid_otp_code') {
            return sendInvalidOtpCode(req, res);
        }

        if (error.message === 'validation.channel_invalid') {
            return res.status(400).json({
                message_key: 'validation.channel_invalid',
                message: mapReadableMessage('validation.channel_invalid'),
            });
        }

        if (error.message === 'no_account_access') {
            return res.status(403).json({
                message_key: messageKeys.auth.noAccountAccess,
                message: mapReadableMessage(messageKeys.auth.noAccountAccess),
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

async function logout(req, res) {
    const refreshToken = resolveIncomingRefreshToken(req);

    // Client cookies are always cleared so the user is logged out locally
    // regardless of whether server-side revocation succeeded. Server-side
    // revocation failure (DB blip, etc.) is surfaced as a 500 so the
    // client and monitoring both see that the refresh token may still be
    // live server-side. A stolen refresh token must not outlive a clicked
    // Logout silently.
    let revokeError = null;
    try {
        await sessionsService.revokeSession(refreshToken);
    } catch (error) {
        revokeError = error;
        console.warn('[auth.logout] revoke failed; clearing client cookies anyway:', error.message);
    }

    res.clearCookie(REFRESH_COOKIE_NAME, buildRefreshClearCookieOptions());
    res.clearCookie(CSRF_COOKIE_NAME, buildCsrfClearCookieOptions());
    // Also clear any CSRF cookie at Path=/auth so the browser jar is
    // fully emptied on logout. One Set-Cookie clear per identity (host-
    // only and, when COOKIE_DOMAIN is configured, also domain-scoped).
    for (const opts of buildAuthPathCsrfClearOptionsList()) {
        res.clearCookie(CSRF_COOKIE_NAME, opts);
    }

    if (revokeError !== null) {
        return res.status(500).json({
            message: 'internal_server_error',
        });
    }

    return res.status(200).json({
        message: 'logged_out',
    });
}

async function getMe(req, res) {
    try {
        const { user_id } = req.user;

        const result = await authService.getMe({ user_id });

        return res.status(200).json({
            message: 'me',
            data: result,
        });
    } catch (error) {
        return res.status(400).json({
            message: error.message,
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
