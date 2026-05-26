// Double-submit CSRF defense for cookie-authenticated browser requests.
//
// The refresh cookie is httpOnly and travels alongside every credentialed
// request to /auth/*. To block cross-site forgery, we also issue a sibling
// non-httpOnly `csrf_token` cookie at login. The browser surface (portal)
// reads that cookie and echoes its value as `X-CSRF-Token` on state-
// changing requests. The cookie and header must match.
//
// Mobile/bearer clients never receive the refresh cookie (they read
// `refresh_token` from the JSON body), so this middleware short-circuits
// when no refresh cookie is present and lets the bearer flow through.

const crypto = require('crypto');
const { messageKeys } = require('../../config/messageKeys');
const { mapReadableMessage } = require('../../utils/responseMessages');
const { resolveLocale } = require('../../utils/locale');
const {
    REFRESH_COOKIE_NAME,
    CSRF_COOKIE_NAME,
} = require('./auth.cookie');

function constantTimeEqual(a, b) {
    const bufA = Buffer.from(a, 'utf8');
    const bufB = Buffer.from(b, 'utf8');
    if (bufA.length !== bufB.length) {
        return false;
    }
    return crypto.timingSafeEqual(bufA, bufB);
}

function csrfMiddleware(req, res, next) {
    const cookies = req.cookies || {};
    const refreshCookie = cookies[REFRESH_COOKIE_NAME];

    if (!refreshCookie) {
        return next();
    }

    const csrfCookie = cookies[CSRF_COOKIE_NAME];
    const csrfHeader = req.headers['x-csrf-token'];

    if (
        typeof csrfCookie !== 'string'
        || csrfCookie.length === 0
        || typeof csrfHeader !== 'string'
        || csrfHeader.length === 0
        || !constantTimeEqual(csrfCookie, csrfHeader)
    ) {
        const locale = resolveLocale(req);
        return res.status(403).json({
            message_key: messageKeys.auth.csrfInvalid,
            message: mapReadableMessage(messageKeys.auth.csrfInvalid, locale),
        });
    }

    return next();
}

module.exports = csrfMiddleware;
