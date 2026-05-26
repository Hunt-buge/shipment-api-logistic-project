const crypto = require('crypto');
const { AUTH_CONSTANTS } = require('../../config/constants');
const { isProductionEnvironment } = require('../../config/devBypass');

const REFRESH_COOKIE_NAME = process.env.REFRESH_COOKIE_NAME || 'shanoo_rt';
const CSRF_COOKIE_NAME = process.env.CSRF_COOKIE_NAME || 'shanoo_csrf';

// The refresh cookie is scoped to /auth so the browser only ships it on
// auth endpoints. The CSRF cookie must be readable by portal JS via
// document.cookie from any app route (e.g. /en/dashboard) so the portal
// can echo it as X-CSRF-Token on /auth/refresh and /auth/logout; browsers
// only expose a cookie to document.cookie when its Path is a prefix of
// the current document path, so the CSRF cookie is scoped to /.
const REFRESH_COOKIE_PATH = '/auth';
const CSRF_COOKIE_PATH = '/';
const SAME_SITE = 'lax';
const MAX_AGE_MS = AUTH_CONSTANTS.SESSION_EXPIRY_DAYS * 24 * 60 * 60 * 1000;

// Production always emits Secure cookies. In non-production, COOKIE_SECURE
// is an explicit testing override: set "true" to exercise the Secure path
// (e.g., behind an HTTPS staging proxy) or "false" to keep cookies usable
// over a plain-HTTP local dev origin. Unrecognized non-production values
// fall back to the non-secure dev default rather than silently flipping
// behavior. The override is intentionally ignored in production so a
// misconfigured env var cannot strip the Secure flag from real sessions.
function resolveSecure() {
    if (isProductionEnvironment()) {
        return true;
    }
    const raw = process.env.COOKIE_SECURE;
    if (typeof raw === 'string') {
        const normalized = raw.trim().toLowerCase();
        if (normalized === 'true') {
            return true;
        }
        if (normalized === 'false') {
            return false;
        }
    }
    return false;
}

function resolveDomain() {
    const raw = process.env.COOKIE_DOMAIN;
    if (typeof raw !== 'string' || raw.length === 0) {
        return undefined;
    }
    return raw;
}

function baseOptions(path) {
    const options = {
        sameSite: SAME_SITE,
        path,
        secure: resolveSecure(),
    };
    const domain = resolveDomain();
    if (domain !== undefined) {
        options.domain = domain;
    }
    return options;
}

function buildRefreshCookieOptions() {
    return {
        ...baseOptions(REFRESH_COOKIE_PATH),
        httpOnly: true,
        maxAge: MAX_AGE_MS,
    };
}

function buildCsrfCookieOptions() {
    return {
        ...baseOptions(CSRF_COOKIE_PATH),
        httpOnly: false,
        maxAge: MAX_AGE_MS,
    };
}

function buildRefreshClearCookieOptions() {
    return baseOptions(REFRESH_COOKIE_PATH);
}

function buildCsrfClearCookieOptions() {
    return baseOptions(CSRF_COOKIE_PATH);
}

// Clear options for the CSRF cookie at Path=/auth. A `res.clearCookie`
// only removes a cookie when name + Path + Domain all match the original
// Set-Cookie, so a single clearCookie call covers exactly one cookie
// identity. Returns a list of clear-option objects so the caller can emit
// one Set-Cookie per identity: always the host-only Path=/auth identity,
// and additionally the domain-scoped Path=/auth identity when
// `COOKIE_DOMAIN` is configured. Otherwise an existing cookie under the
// uncovered identity persists in the browser's jar and `cookie-parser`
// can pick it over the fresh Path=/ value on the next request, producing
// a 403 csrf_invalid loop.
function buildAuthPathCsrfClearOptionsList() {
    const list = [{ path: '/auth' }];
    const domain = resolveDomain();
    if (domain !== undefined) {
        list.push({ path: '/auth', domain });
    }
    return list;
}

function generateCsrfToken() {
    return crypto.randomBytes(32).toString('base64url');
}

module.exports = {
    REFRESH_COOKIE_NAME,
    CSRF_COOKIE_NAME,
    REFRESH_COOKIE_PATH,
    CSRF_COOKIE_PATH,
    buildRefreshCookieOptions,
    buildCsrfCookieOptions,
    buildRefreshClearCookieOptions,
    buildCsrfClearCookieOptions,
    buildAuthPathCsrfClearOptionsList,
    generateCsrfToken,
};
