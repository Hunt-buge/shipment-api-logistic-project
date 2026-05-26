const express = require('express');
const cookieParser = require('cookie-parser');
const request = require('supertest');

jest.mock('../src/modules/auth/auth.service', () => ({
    requestCode: jest.fn(),
    verifyCode: jest.fn(),
    getMe: jest.fn(),
}));

jest.mock('../src/modules/sessions/sessions.service', () => ({
    refreshAccessToken: jest.fn(),
    revokeSession: jest.fn(),
}));

jest.mock('../src/middleware/auth.middleware', () => (req, res, next) => {
    req.user = { user_id: 'test-user-id' };
    next();
});

const authService = require('../src/modules/auth/auth.service');
const sessionsService = require('../src/modules/sessions/sessions.service');
const authRoutes = require('../src/modules/auth/auth.routes');
const {
    REFRESH_COOKIE_NAME,
    CSRF_COOKIE_NAME,
} = require('../src/modules/auth/auth.cookie');

function buildApp() {
    const app = express();
    app.use(cookieParser());
    app.use(express.json());
    app.use('/auth', authRoutes);
    return app;
}

const MOCK_VERIFY_RESPONSE = {
    user: {
        _id: 'user-id-123',
        phone_number: '+963991234567',
        is_phone_verified: true,
        email: null,
        is_email_verified: false,
    },
    session: {
        _id: 'session-id-123',
        expires_at: new Date('2026-01-08T00:00:00.000Z'),
    },
    refreshToken: 'mock-refresh-token',
    accessToken: 'mock-access-token',
};

// Parse a Set-Cookie header for the named cookie. Multiple Set-Cookie
// entries can carry the same name (e.g., a stale-clear at one Path plus
// a fresh set at another Path during the CSRF-cookie path migration);
// by default we skip the empty-value clear entries so callers see the
// actual fresh value. Pass `opts.includeClears` to return any match, or
// `opts.path` to filter to a specific Path.
function parseSetCookieHeader(setCookieHeader, cookieName, opts = {}) {
    const headers = Array.isArray(setCookieHeader) ? setCookieHeader : [setCookieHeader];
    let matches = headers.filter((h) => h && h.startsWith(`${cookieName}=`));
    if (opts.path !== undefined) {
        matches = matches.filter((h) => new RegExp(`(^|;\\s*)Path=${opts.path}(;|$)`, 'i').test(h));
    }
    if (!opts.includeClears) {
        const fresh = matches.filter((h) => {
            const value = h.split(';')[0].split('=')[1];
            return value && value.length > 0;
        });
        if (fresh.length > 0) matches = fresh;
    }
    const target = matches[matches.length - 1] || null;
    if (!target) {
        return null;
    }
    const parts = target.split(';').map((p) => p.trim());
    const [, value] = parts[0].split('=');
    const attrs = {};
    for (const part of parts.slice(1)) {
        const eq = part.indexOf('=');
        if (eq === -1) {
            attrs[part.toLowerCase()] = true;
        } else {
            attrs[part.slice(0, eq).toLowerCase()] = part.slice(eq + 1);
        }
    }
    return { value, attrs };
}

describe('Auth cookie + CSRF endpoint requirements (spec suite)', () => {
    let app;
    const previousNodeEnv = process.env.NODE_ENV;

    beforeEach(() => {
        app = buildApp();
        jest.clearAllMocks();
        process.env.NODE_ENV = 'test';
        authService.verifyCode.mockResolvedValue(MOCK_VERIFY_RESPONSE);
        sessionsService.refreshAccessToken.mockResolvedValue({ accessToken: 'fresh-access-token' });
        sessionsService.revokeSession.mockResolvedValue(undefined);
    });

    afterAll(() => {
        if (previousNodeEnv === undefined) {
            delete process.env.NODE_ENV;
        } else {
            process.env.NODE_ENV = previousNodeEnv;
        }
    });

    // ─── verify-code Set-Cookie behavior ─────────────────────────────────

    describe('POST /auth/verify-code sets cookies', () => {
        it('REQ: sets the refresh cookie with httpOnly, SameSite=Lax, Path=/auth, and a maxAge', async () => {
            const res = await request(app)
                .post('/auth/verify-code')
                .send({ phone_number: '+963991234567', purpose: 'login', code: '1234' });

            expect(res.status).toBe(200);
            const cookie = parseSetCookieHeader(res.headers['set-cookie'], REFRESH_COOKIE_NAME);
            expect(cookie).not.toBeNull();
            expect(cookie.value).toBe('mock-refresh-token');
            expect(cookie.attrs.httponly).toBe(true);
            expect(String(cookie.attrs.samesite).toLowerCase()).toBe('lax');
            expect(cookie.attrs.path).toBe('/auth');
            expect(cookie.attrs['max-age']).toBeDefined();
        });

        it('REQ: sets the csrf cookie scoped to Path=/ so portal app routes can read it via document.cookie', async () => {
            const res = await request(app)
                .post('/auth/verify-code')
                .send({ phone_number: '+963991234567', purpose: 'login', code: '1234' });

            expect(res.status).toBe(200);
            const cookie = parseSetCookieHeader(res.headers['set-cookie'], CSRF_COOKIE_NAME);
            expect(cookie).not.toBeNull();
            expect(typeof cookie.value).toBe('string');
            expect(cookie.value.length).toBeGreaterThanOrEqual(40);
            expect(cookie.attrs.httponly).toBeUndefined();
            expect(String(cookie.attrs.samesite).toLowerCase()).toBe('lax');
            expect(cookie.attrs.path).toBe('/');
        });

        it('REQ: refresh cookie stays Path=/auth while csrf cookie is Path=/ (paths must differ)', async () => {
            const res = await request(app)
                .post('/auth/verify-code')
                .send({ phone_number: '+963991234567', purpose: 'login', code: '1234' });

            expect(res.status).toBe(200);
            const refreshCookie = parseSetCookieHeader(res.headers['set-cookie'], REFRESH_COOKIE_NAME);
            const csrfCookie = parseSetCookieHeader(res.headers['set-cookie'], CSRF_COOKIE_NAME);
            expect(refreshCookie.attrs.path).toBe('/auth');
            expect(csrfCookie.attrs.path).toBe('/');
        });

        it('REQ: also issues a stale-clear Set-Cookie for the pre-refactor csrf cookie at Path=/auth so returning users are migrated', async () => {
            const res = await request(app)
                .post('/auth/verify-code')
                .send({ phone_number: '+963991234567', purpose: 'login', code: '1234' });

            expect(res.status).toBe(200);
            const setCookies = res.headers['set-cookie'] || [];
            const csrfClearAtAuth = parseSetCookieHeader(setCookies, CSRF_COOKIE_NAME, {
                includeClears: true,
                path: '/auth',
            });
            expect(csrfClearAtAuth).not.toBeNull();
            expect(csrfClearAtAuth.value).toBe('');
            expect(csrfClearAtAuth.attrs.path).toBe('/auth');
        });

        it('REQ: continues to return the body token contract for mobile (data.tokens.refresh_token + access_token)', async () => {
            const res = await request(app)
                .post('/auth/verify-code')
                .send({ phone_number: '+963991234567', purpose: 'login', code: '1234' });

            expect(res.status).toBe(200);
            expect(res.body.data.tokens).toMatchObject({
                access_token: 'mock-access-token',
                refresh_token: 'mock-refresh-token',
            });
        });

        it('REQ: marks the refresh cookie Secure when running in production', async () => {
            process.env.NODE_ENV = 'production';

            const res = await request(app)
                .post('/auth/verify-code')
                .send({ phone_number: '+963991234567', purpose: 'login', code: '1234' });

            expect(res.status).toBe(200);
            const cookie = parseSetCookieHeader(res.headers['set-cookie'], REFRESH_COOKIE_NAME);
            expect(cookie.attrs.secure).toBe(true);
            const csrfCookie = parseSetCookieHeader(res.headers['set-cookie'], CSRF_COOKIE_NAME);
            expect(csrfCookie.attrs.secure).toBe(true);
        });
    });

    // ─── refresh via cookie + CSRF ───────────────────────────────────────

    describe('POST /auth/refresh — cookie + CSRF transport', () => {
        function csrfHeaderAndCookies(refreshValue = 'cookie-refresh-token', csrfValue = 'csrf-token-value') {
            return {
                cookies: [
                    `${REFRESH_COOKIE_NAME}=${refreshValue}`,
                    `${CSRF_COOKIE_NAME}=${csrfValue}`,
                ],
                csrfHeader: csrfValue,
            };
        }

        it('REQ: returns 200 with a new access token using the refresh cookie + matching CSRF header (no body)', async () => {
            const { cookies, csrfHeader } = csrfHeaderAndCookies();

            const res = await request(app)
                .post('/auth/refresh')
                .set('Cookie', cookies)
                .set('X-CSRF-Token', csrfHeader)
                .send({});

            expect(res.status).toBe(200);
            expect(res.body).toEqual({
                message: 'token_refreshed',
                data: { access_token: 'fresh-access-token' },
            });
            expect(sessionsService.refreshAccessToken).toHaveBeenCalledWith('cookie-refresh-token');
        });

        it('REQ: does not Set-Cookie a new refresh token on refresh (refresh tokens are not rotated)', async () => {
            const { cookies, csrfHeader } = csrfHeaderAndCookies();

            const res = await request(app)
                .post('/auth/refresh')
                .set('Cookie', cookies)
                .set('X-CSRF-Token', csrfHeader)
                .send({});

            expect(res.status).toBe(200);
            const setCookies = res.headers['set-cookie'] || [];
            const issuedRefresh = setCookies.find((c) => c.startsWith(`${REFRESH_COOKIE_NAME}=`));
            expect(issuedRefresh).toBeUndefined();
        });

        it('REQ: rejects with 403 when the refresh cookie is present but X-CSRF-Token is missing', async () => {
            const { cookies } = csrfHeaderAndCookies();

            const res = await request(app)
                .post('/auth/refresh')
                .set('Cookie', cookies)
                .send({});

            expect(res.status).toBe(403);
            expect(res.body.message_key).toBe('auth.csrf_invalid');
            expect(sessionsService.refreshAccessToken).not.toHaveBeenCalled();
        });

        it('REQ: rejects with 403 when X-CSRF-Token does not match the csrf cookie', async () => {
            const { cookies } = csrfHeaderAndCookies();

            const res = await request(app)
                .post('/auth/refresh')
                .set('Cookie', cookies)
                .set('X-CSRF-Token', 'wrong-value')
                .send({});

            expect(res.status).toBe(403);
            expect(sessionsService.refreshAccessToken).not.toHaveBeenCalled();
        });
    });

    describe('POST /auth/refresh — body transport still works for mobile bearer flow', () => {
        it('REQ: returns 200 using only a body refresh_token (no cookies, no CSRF header)', async () => {
            const res = await request(app)
                .post('/auth/refresh')
                .send({ refresh_token: 'mobile-refresh-token' });

            expect(res.status).toBe(200);
            expect(sessionsService.refreshAccessToken).toHaveBeenCalledWith('mobile-refresh-token');
        });

        it('REQ: prefers the cookie refresh token over the body when both are present', async () => {
            const { cookies, csrfHeader } = (function () {
                return {
                    cookies: [
                        `${REFRESH_COOKIE_NAME}=cookie-refresh-token`,
                        `${CSRF_COOKIE_NAME}=csrf-value`,
                    ],
                    csrfHeader: 'csrf-value',
                };
            })();

            const res = await request(app)
                .post('/auth/refresh')
                .set('Cookie', cookies)
                .set('X-CSRF-Token', csrfHeader)
                .send({ refresh_token: 'body-refresh-token' });

            expect(res.status).toBe(200);
            expect(sessionsService.refreshAccessToken).toHaveBeenCalledWith('cookie-refresh-token');
        });
    });

    describe('POST /auth/refresh — validation', () => {
        it('REQ: rejects with 400 validation_failed when neither cookie nor body refresh_token is present', async () => {
            const res = await request(app).post('/auth/refresh').send({});

            expect(res.status).toBe(400);
            expect(res.body).toMatchObject({
                message: 'validation_failed',
                errors: [
                    { field: 'refresh_token', message_key: 'validation.refresh_token_required' },
                ],
            });
            expect(sessionsService.refreshAccessToken).not.toHaveBeenCalled();
        });
    });

    // ─── logout cookie clearing ──────────────────────────────────────────

    describe('POST /auth/logout — cookie clearing', () => {
        function authedCookies() {
            return {
                cookies: [
                    `${REFRESH_COOKIE_NAME}=cookie-refresh-token`,
                    `${CSRF_COOKIE_NAME}=csrf-token-value`,
                ],
                csrfHeader: 'csrf-token-value',
            };
        }

        it('REQ: revokes the cookie session and clears each cookie on its issued path (refresh=/auth, csrf=/)', async () => {
            const { cookies, csrfHeader } = authedCookies();

            const res = await request(app)
                .post('/auth/logout')
                .set('Cookie', cookies)
                .set('X-CSRF-Token', csrfHeader)
                .send({});

            expect(res.status).toBe(200);
            expect(res.body).toEqual({ message: 'logged_out' });
            expect(sessionsService.revokeSession).toHaveBeenCalledWith('cookie-refresh-token');

            const setCookies = res.headers['set-cookie'] || [];
            const clearedRefresh = setCookies.find((c) => c.startsWith(`${REFRESH_COOKIE_NAME}=`));
            const clearedCsrf = setCookies.find((c) => c.startsWith(`${CSRF_COOKIE_NAME}=`));
            expect(clearedRefresh).toBeDefined();
            expect(clearedCsrf).toBeDefined();
            expect(clearedRefresh).toMatch(/Expires=Thu, 01 Jan 1970|Max-Age=0/);
            expect(clearedCsrf).toMatch(/Expires=Thu, 01 Jan 1970|Max-Age=0/);
            // Each clear must use the same path the cookie was set with,
            // otherwise the browser will not remove it.
            const refreshClear = parseSetCookieHeader(setCookies, REFRESH_COOKIE_NAME, { includeClears: true });
            const csrfClearAtRoot = parseSetCookieHeader(setCookies, CSRF_COOKIE_NAME, { includeClears: true, path: '/' });
            expect(refreshClear.attrs.path).toBe('/auth');
            expect(csrfClearAtRoot).not.toBeNull();
            expect(csrfClearAtRoot.attrs.path).toBe('/');
            // Migration cleanup: the logout must also clear any stale
            // shanoo_csrf cookie left over from the pre-refactor Path=/auth
            // scope so a returning user is fully cleaned up.
            const csrfClearAtAuth = parseSetCookieHeader(setCookies, CSRF_COOKIE_NAME, { includeClears: true, path: '/auth' });
            expect(csrfClearAtAuth).not.toBeNull();
            expect(csrfClearAtAuth.attrs.path).toBe('/auth');
        });

        it('REQ: still clears both cookies when revokeSession throws, but responds 500 so the failure surfaces to client + monitoring', async () => {
            const { cookies, csrfHeader } = authedCookies();
            sessionsService.revokeSession.mockRejectedValue(new Error('boom'));

            const res = await request(app)
                .post('/auth/logout')
                .set('Cookie', cookies)
                .set('X-CSRF-Token', csrfHeader)
                .send({});

            expect(res.status).toBe(500);
            expect(res.body.message).toBe('internal_server_error');
            const setCookies = res.headers['set-cookie'] || [];
            const clearedRefresh = setCookies.find((c) => c.startsWith(`${REFRESH_COOKIE_NAME}=`));
            const clearedCsrf = setCookies.find((c) => c.startsWith(`${CSRF_COOKIE_NAME}=`));
            expect(clearedRefresh).toBeDefined();
            expect(clearedCsrf).toBeDefined();
            expect(clearedRefresh).toMatch(/Expires=Thu, 01 Jan 1970|Max-Age=0/);
            expect(clearedCsrf).toMatch(/Expires=Thu, 01 Jan 1970|Max-Age=0/);
        });

        it('REQ: rejects with 403 when refresh cookie present but no CSRF header', async () => {
            const { cookies } = authedCookies();

            const res = await request(app)
                .post('/auth/logout')
                .set('Cookie', cookies)
                .send({});

            expect(res.status).toBe(403);
            expect(sessionsService.revokeSession).not.toHaveBeenCalled();
        });

        it('REQ: body-based logout (mobile) still works without cookies or CSRF header', async () => {
            const res = await request(app)
                .post('/auth/logout')
                .send({ refresh_token: 'mobile-refresh-token' });

            expect(res.status).toBe(200);
            expect(sessionsService.revokeSession).toHaveBeenCalledWith('mobile-refresh-token');
        });
    });
});
