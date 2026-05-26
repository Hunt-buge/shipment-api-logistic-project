const authService = require('./auth.service');
const sessionsService = require('../sessions/sessions.service');
const { messageKeys } = require('../../config/messageKeys');
const { mapReadableMessage } = require('../../utils/responseMessages');
const {
    REFRESH_COOKIE_NAME,
    CSRF_COOKIE_NAME,
    buildRefreshCookieOptions,
    buildCsrfCookieOptions,
    buildRefreshClearCookieOptions,
    buildCsrfClearCookieOptions,
    generateCsrfToken,
} = require('./auth.cookie');

const OTP_CODE_EXPOSURE_ENV_VALUES = new Set(['development', 'test']);

function canExposeOtpCode() {
    if (process.env.DEV_RETURN_OTP_CODE !== 'true') {
        return false;
    }

    return OTP_CODE_EXPOSURE_ENV_VALUES.has((process.env.NODE_ENV || '').toLowerCase());
}

// The refresh token may arrive in the httpOnly cookie (browser portal) or
// in the JSON body (mobile bearer). The cookie wins when both are present
// so a stale body value cannot override an active cookie session.
function resolveIncomingRefreshToken(req) {
    const cookieValue = req.cookies && req.cookies[REFRESH_COOKIE_NAME];
    if (typeof cookieValue === 'string' && cookieValue.length > 0) {
        return cookieValue;
    }
    return req.body && req.body.refresh_token;
}

async function requestCode(req, res) {
    try {
        const { phone_number, channel, purpose } = req.body;

        const { otpRequest, code } = await authService.requestCode({
            phone_number,
            channel,
            purpose,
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

        return res.status(500).json({
            message: 'internal_server_error',
            error: error.message,
        });
    }
}

async function verifyCode(req, res) {
    try {
        const { phone_number, purpose, code } = req.body;

        const { user, session, refreshToken, accessToken } = await authService.verifyCode({
            phone_number,
            purpose,
            code,
        });

        // One-time migration: an earlier build issued the CSRF cookie with
        // Path=/auth before it was widened to Path=/ so portal JS could
        // read it from any app route. Browsers keep BOTH copies (path is
        // part of the cookie identity), and `cookie-parser` would pick
        // the more-specific Path=/auth value when /auth/refresh is hit —
        // mismatching the Path=/ value JS attaches as X-CSRF-Token and
        // breaking every refresh with 403 csrf_invalid. Explicitly clear
        // the stale Path=/auth copy on every fresh login so a returning
        // user is healed by their next OTP. Safe no-op when no stale
        // cookie exists.
        res.clearCookie(CSRF_COOKIE_NAME, { path: '/auth' });
        res.cookie(REFRESH_COOKIE_NAME, refreshToken, buildRefreshCookieOptions());
        res.cookie(CSRF_COOKIE_NAME, generateCsrfToken(), buildCsrfCookieOptions());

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
                tokens: {
                    access_token: accessToken,
                    refresh_token: refreshToken,
                },
            },
        });
    } catch (error) {
        if (error.message === 'otp_max_attempts_reached') {
            return res.status(400).json({
                message_key: messageKeys.auth.otpMaxAttemptsReached,
                message: mapReadableMessage(messageKeys.auth.otpMaxAttemptsReached),
            });
        }

        if (error.message === 'invalid_otp_code') {
            return res.status(400).json({
                message_key: messageKeys.auth.invalidOtpCode,
                message: mapReadableMessage(messageKeys.auth.invalidOtpCode),
            });
        }

        if (error.message === 'validation.channel_invalid') {
            return res.status(400).json({
                message_key: 'validation.channel_invalid',
                message: mapReadableMessage('validation.channel_invalid'),
            });
        }

        if (error.message === 'user_not_found') {
            return res.status(403).json({
                message_key: messageKeys.auth.userNotFound,
                message: mapReadableMessage(messageKeys.auth.userNotFound),
            });
        }

        if (error.message === 'no_account_access') {
            return res.status(403).json({
                message_key: messageKeys.auth.noAccountAccess,
                message: mapReadableMessage(messageKeys.auth.noAccountAccess),
            });
        }

        return res.status(400).json({
            message: error.message,
        });
    }
}



async function refresh(req, res) {
    try {
        const refreshToken = resolveIncomingRefreshToken(req);

        const { accessToken } = await sessionsService.refreshAccessToken(refreshToken);

        return res.status(200).json({
            message: 'token_refreshed',
            data: {
                access_token: accessToken,
            },
        });
    } catch (error) {
        if (error.message === 'invalid_refresh_token') {
            return res.status(401).json({
                message_key: messageKeys.auth.invalidOrExpiredToken,
                message: mapReadableMessage(messageKeys.auth.invalidOrExpiredToken),
            });
        }

        return res.status(500).json({
            message: 'internal_server_error',
            error: error.message,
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
    // Also clear any stale CSRF cookie left over from the pre-refactor
    // Path=/auth scope so a logging-out user gets fully cleaned up.
    res.clearCookie(CSRF_COOKIE_NAME, { path: '/auth' });

    if (revokeError !== null) {
        return res.status(500).json({
            message: 'internal_server_error',
            error: revokeError.message,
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
