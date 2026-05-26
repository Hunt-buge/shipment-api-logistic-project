const { isProductionEnvironment } = require('./devBypass');

// Parses the CORS_ALLOWED_ORIGINS env var into an explicit allowlist. The
// allowlist is the single source of truth for which browser origins may
// call this API with credentials (cookies, Authorization headers). A
// wildcard origin is never permitted because that combination would
// allow any site to use the user's cookies.
function parseCorsAllowlist(raw) {
    if (typeof raw !== 'string' || raw.length === 0) {
        return [];
    }
    return raw
        .split(',')
        .map((segment) => segment.trim())
        .filter((segment) => segment.length > 0);
}

// Called once at server startup. Production must always carry an explicit
// allowlist; an empty allowlist in production is treated as a
// misconfiguration and the server refuses to start.
function assertCorsAllowlistConfigured() {
    if (!isProductionEnvironment()) {
        return;
    }
    const allowlist = parseCorsAllowlist(process.env.CORS_ALLOWED_ORIGINS);
    if (allowlist.length === 0) {
        throw new Error(
            '[SECURITY] CORS_ALLOWED_ORIGINS is empty but NODE_ENV is production. '
            + 'Set an explicit origin allowlist before starting the server.'
        );
    }
}

// Returns the `origin` function expected by the `cors` package. Requests
// with no Origin header (same-origin, curl, server-to-server) pass; any
// request with an Origin header must match the allowlist exactly in
// production. Non-production with an empty allowlist falls back to
// allowing any browser origin so a missing dev `.env` does not block the
// portal; a one-time boot warning makes the relaxation visible.
//
// A disallowed origin returns `callback(null, false)` rather than an
// Error so the request completes without the `Access-Control-Allow-Origin`
// header. The browser then surfaces a proper CORS error in DevTools and
// monitoring does not see a 5xx spike for client misconfiguration.
let nonProductionEmptyAllowlistWarned = false;
function buildCorsOriginFn() {
    const allowlist = parseCorsAllowlist(process.env.CORS_ALLOWED_ORIGINS);
    const nonProductionEmptyAllowlist = !isProductionEnvironment() && allowlist.length === 0;
    if (nonProductionEmptyAllowlist && !nonProductionEmptyAllowlistWarned) {
        nonProductionEmptyAllowlistWarned = true;
        // eslint-disable-next-line no-console
        console.warn(
            '[cors] CORS_ALLOWED_ORIGINS is empty in non-production. '
            + 'Falling back to allow-all for browser origins so the dev portal can connect. '
            + 'Set CORS_ALLOWED_ORIGINS to the portal origin (e.g. http://localhost:3001) to lock this down.'
        );
    }
    return function corsOrigin(origin, callback) {
        if (!origin) {
            return callback(null, true);
        }
        if (nonProductionEmptyAllowlist) {
            return callback(null, true);
        }
        if (allowlist.includes(origin)) {
            return callback(null, true);
        }
        return callback(null, false);
    };
}

module.exports = {
    parseCorsAllowlist,
    assertCorsAllowlistConfigured,
    buildCorsOriginFn,
};
