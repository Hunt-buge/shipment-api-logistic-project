// Double-submit CSRF defense for cookie-authenticated browser requests.
//
// The refresh cookie is httpOnly and travels alongside every credentialed
// request to /auth/*. To block cross-site forgery, we also issue a sibling
// non-httpOnly `csrf_token` cookie at login. The browser surface (portal)
// reads that cookie and echoes its value as `X-CSRF-Token` on state-
// changing requests. The cookie and header must match.
//
// Mobile bearer callers identify with the `X-Client-Type: mobile` header
// and read the refresh token from the JSON body. The CSRF check is
// skipped for these callers because their refresh path is body-owned;
// a refresh or CSRF cookie that the client cookie store happens to
// hold is incidental to React Native's per-host cookie persistence and
// is not part of the mobile contract. The skip is safe because:
//   - third-party origins cannot supply the `X-Client-Type` header at
//     all — a non-simple header triggers a CORS preflight, which the
//     server rejects for any origin outside `CORS_ALLOWED_ORIGINS`;
//   - an allowlisted origin powerful enough to forge the header
//     already has same-origin access to the user's cookies (the CSRF
//     cookie is `Path=/`, JS-readable from any document on the same
//     origin), so the protection the header check would otherwise
//     offer is moot in that threat model.

const crypto = require('crypto');
const { messageKeys } = require('../../config/messageKeys');
const { mapReadableMessage } = require('../../utils/responseMessages');
const { resolveLocale } = require('../../utils/locale');
const { safeLogValue } = require('../../utils/safeLog');
const {
    REFRESH_COOKIE_NAME,
    CSRF_COOKIE_NAME,
} = require('./auth.cookie');

const MOBILE_CLIENT_TYPE_HEADER = 'mobile';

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

    if (req.headers && req.headers['x-client-type'] === MOBILE_CLIENT_TYPE_HEADER) {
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
        // Single-line structured warn so a future "couldn't verify
        // session" report can be diagnosed by greping server logs for
        // `[auth.csrf] rejected`. No token bytes, no hash bytes, no
        // cookie or header values — only the presence flags and the
        // caller-identifying metadata. Caller-controlled strings flow
        // through safeLogValue so an embedded CRLF cannot forge new
        // log lines.
        const headers = req.headers || {};
        console.warn(
            '[auth.csrf] rejected:'
            + ` route=${safeLogValue(req.method)} ${safeLogValue(req.originalUrl || req.url || '')}`
            + ` has_refresh_cookie=true`
            + ` has_csrf_cookie=${typeof csrfCookie === 'string' && csrfCookie.length > 0}`
            + ` has_csrf_header=${typeof csrfHeader === 'string' && csrfHeader.length > 0}`
            + ` x_client_type=${safeLogValue(headers['x-client-type'] || '')}`
            + ` ip=${safeLogValue(req.ip || '')}`
            + ` user_agent=${safeLogValue(headers['user-agent'] || '')}`
        );
        const locale = resolveLocale(req);
        return res.status(403).json({
            message_key: messageKeys.auth.csrfInvalid,
            message: mapReadableMessage(messageKeys.auth.csrfInvalid, locale),
        });
    }

    return next();
}

module.exports = csrfMiddleware;
