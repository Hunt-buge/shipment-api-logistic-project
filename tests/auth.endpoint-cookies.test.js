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

        it('REQ: emits exactly one host-only Set-Cookie clear for shanoo_csrf at Path=/auth when COOKIE_DOMAIN is unset', async () => {
            const res = await request(app)
                .post('/auth/verify-code')
                .send({ phone_number: '+963991234567', purpose: 'login', code: '1234' });

            expect(res.status).toBe(200);
            const setCookies = res.headers['set-cookie'] || [];
            const csrfPathAuthClears = setCookies.filter((h) =>
                h.startsWith(`${CSRF_COOKIE_NAME}=;`) && /(^|;\s*)Path=\/auth(;|$)/i.test(h)
            );
            expect(csrfPathAuthClears).toHaveLength(1);
            expect(csrfPathAuthClears[0]).not.toMatch(/Domain=/i);
        });

        it('REQ: emits BOTH a host-only AND a domain-scoped Set-Cookie clear for shanoo_csrf at Path=/auth when COOKIE_DOMAIN is configured', async () => {
            const previousDomain = process.env.COOKIE_DOMAIN;
            process.env.COOKIE_DOMAIN = '.shanoo.com';
            try {
                const res = await request(app)
                    .post('/auth/verify-code')
                    .send({ phone_number: '+963991234567', purpose: 'login', code: '1234' });

                expect(res.status).toBe(200);
                const setCookies = res.headers['set-cookie'] || [];
                const csrfPathAuthClears = setCookies.filter((h) =>
                    h.startsWith(`${CSRF_COOKIE_NAME}=;`) && /(^|;\s*)Path=\/auth(;|$)/i.test(h)
                );
                expect(csrfPathAuthClears).toHaveLength(2);
                const hostOnlyClear = csrfPathAuthClears.find((h) => !/Domain=/i.test(h));
                const domainScopedClear = csrfPathAuthClears.find((h) => /(^|;\s*)Domain=\.shanoo\.com(;|$)/i.test(h));
                expect(hostOnlyClear).toBeDefined();
                expect(domainScopedClear).toBeDefined();
            } finally {
                if (previousDomain === undefined) {
                    delete process.env.COOKIE_DOMAIN;
                } else {
                    process.env.COOKIE_DOMAIN = previousDomain;
                }
            }
        });

        it('REQ: returns body refresh_token only when the caller declares X-Client-Type=mobile', async () => {
            const res = await request(app)
                .post('/auth/verify-code')
                .set('X-Client-Type', 'mobile')
                .send({ phone_number: '+963991234567', purpose: 'login', code: '1234' });

            expect(res.status).toBe(200);
            expect(res.body.data.tokens).toEqual({
                access_token: 'mock-access-token',
                refresh_token: 'mock-refresh-token',
            });
        });

        it('REQ: omits body refresh_token when no X-Client-Type header is sent (browser/cookie clients)', async () => {
            const res = await request(app)
                .post('/auth/verify-code')
                .send({ phone_number: '+963991234567', purpose: 'login', code: '1234' });

            expect(res.status).toBe(200);
            expect(res.body.data.tokens).toEqual({ access_token: 'mock-access-token' });
            // Defense-in-depth: the refresh token value must not appear
            // anywhere in the JSON body. The cookie carries it.
            expect(JSON.stringify(res.body)).not.toContain('mock-refresh-token');
        });

        it('REQ: omits body refresh_token when X-Client-Type is anything other than the literal "mobile"', async () => {
            for (const value of ['MOBILE', 'browser', 'web', 'mobile-app', '']) {
                const res = await request(app)
                    .post('/auth/verify-code')
                    .set('X-Client-Type', value)
                    .send({ phone_number: '+963991234567', purpose: 'login', code: '1234' });

                expect(res.status).toBe(200);
                expect(res.body.data.tokens.refresh_token).toBeUndefined();
            }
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

        it('REQ: cookie is authoritative — a healthy cookie session with an empty-string body refresh_token must NOT be rejected', async () => {
            const cookies = [
                `${REFRESH_COOKIE_NAME}=cookie-refresh-token`,
                `${CSRF_COOKIE_NAME}=csrf-value`,
            ];

            const res = await request(app)
                .post('/auth/refresh')
                .set('Cookie', cookies)
                .set('X-CSRF-Token', 'csrf-value')
                .send({ refresh_token: '' });

            expect(res.status).toBe(200);
            expect(sessionsService.refreshAccessToken).toHaveBeenCalledWith('cookie-refresh-token');
        });

        it('REQ: cookie is authoritative — a healthy cookie session with a null body refresh_token must NOT be rejected', async () => {
            const cookies = [
                `${REFRESH_COOKIE_NAME}=cookie-refresh-token`,
                `${CSRF_COOKIE_NAME}=csrf-value`,
            ];

            const res = await request(app)
                .post('/auth/refresh')
                .set('Cookie', cookies)
                .set('X-CSRF-Token', 'csrf-value')
                .send({ refresh_token: null });

            expect(res.status).toBe(200);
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
            // Logout must also clear any CSRF cookie at Path=/auth.
            // Without COOKIE_DOMAIN, only the host-only identity needs
            // clearing — exactly one Set-Cookie at Path=/auth.
            const csrfPathAuthClears = setCookies.filter((h) =>
                h.startsWith(`${CSRF_COOKIE_NAME}=;`) && /(^|;\s*)Path=\/auth(;|$)/i.test(h)
            );
            expect(csrfPathAuthClears).toHaveLength(1);
            expect(csrfPathAuthClears[0]).not.toMatch(/Domain=/i);
        });

        it('REQ: logout emits BOTH host-only and domain-scoped Set-Cookie clears for shanoo_csrf at Path=/auth when COOKIE_DOMAIN is configured', async () => {
            const { cookies, csrfHeader } = authedCookies();
            const previousDomain = process.env.COOKIE_DOMAIN;
            process.env.COOKIE_DOMAIN = '.shanoo.com';
            try {
                const res = await request(app)
                    .post('/auth/logout')
                    .set('Cookie', cookies)
                    .set('X-CSRF-Token', csrfHeader)
                    .send({});

                expect(res.status).toBe(200);
                const setCookies = res.headers['set-cookie'] || [];
                const csrfPathAuthClears = setCookies.filter((h) =>
                    h.startsWith(`${CSRF_COOKIE_NAME}=;`) && /(^|;\s*)Path=\/auth(;|$)/i.test(h)
                );
                expect(csrfPathAuthClears).toHaveLength(2);
                const hostOnly = csrfPathAuthClears.find((h) => !/Domain=/i.test(h));
                const domainScoped = csrfPathAuthClears.find((h) => /(^|;\s*)Domain=\.shanoo\.com(;|$)/i.test(h));
                expect(hostOnly).toBeDefined();
                expect(domainScoped).toBeDefined();
            } finally {
                if (previousDomain === undefined) {
                    delete process.env.COOKIE_DOMAIN;
                } else {
                    process.env.COOKIE_DOMAIN = previousDomain;
                }
            }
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

        it('REQ: 500 logout body does not leak the underlying error message (no driver text in response)', async () => {
            const { cookies, csrfHeader } = authedCookies();
            const DRIVER_TEXT = 'E11000 duplicate key error collection: sessions index: refresh_token_hash';
            sessionsService.revokeSession.mockRejectedValue(new Error(DRIVER_TEXT));

            const res = await request(app)
                .post('/auth/logout')
                .set('Cookie', cookies)
                .set('X-CSRF-Token', csrfHeader)
                .send({});

            expect(res.status).toBe(500);
            expect(res.body).toEqual({ message: 'internal_server_error' });
            expect(JSON.stringify(res.body)).not.toContain(DRIVER_TEXT);
            expect(JSON.stringify(res.body)).not.toContain('E11000');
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
