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
    revokeSessionBound: jest.fn(),
}));

// SHA-51: the controller consults a logout-specific bearer verifier
// before deciding the revoke path. The full suite mocks it so each
// describe block can dial it to the bearer state under test. Default
// state is `missing` so the legacy describe blocks (no Authorization)
// keep the transition-mode refresh-only success behavior.
jest.mock('../src/modules/auth/auth.logoutVerifier', () => ({
    verifyLogoutBearer: jest.fn(() => ({ state: 'missing' })),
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
        sessionsService.revokeSessionBound.mockResolvedValue({ outcome: 'revoked' });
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

        // Codex review #2: mobile bearer callers carry no refresh or
        // CSRF cookie — the refresh token is delivered in the JSON
        // body. Issuing Set-Cookie here would put a value in React
        // Native's per-host cookie jar that later resolves against
        // /auth/refresh and silently shadows the legitimate body
        // value once rotation is enabled. Verify-code for mobile
        // must therefore emit no fresh refresh or CSRF cookie value
        // and must additionally clear any stale value that a pre-fix
        // install may still be holding.
        it('REQ: verify-code with X-Client-Type=mobile emits NO fresh refresh or CSRF cookie value', async () => {
            const res = await request(app)
                .post('/auth/verify-code')
                .set('X-Client-Type', 'mobile')
                .send({ phone_number: '+963991234567', purpose: 'login', code: '1234' });

            expect(res.status).toBe(200);
            // Filter directly: a "fresh" Set-Cookie for these names
            // has a non-empty value (everything before the first `;`).
            const setCookies = res.headers['set-cookie'] || [];
            const freshRefresh = setCookies.filter((h) => {
                if (!h.startsWith(`${REFRESH_COOKIE_NAME}=`)) return false;
                const v = h.split(';')[0].split('=')[1];
                return typeof v === 'string' && v.length > 0;
            });
            const freshCsrf = setCookies.filter((h) => {
                if (!h.startsWith(`${CSRF_COOKIE_NAME}=`)) return false;
                const v = h.split(';')[0].split('=')[1];
                return typeof v === 'string' && v.length > 0;
            });
            expect(freshRefresh).toEqual([]);
            expect(freshCsrf).toEqual([]);
        });

        it('REQ: verify-code with X-Client-Type=mobile clears any stale refresh and CSRF cookies a pre-fix install may still hold', async () => {
            const res = await request(app)
                .post('/auth/verify-code')
                .set('X-Client-Type', 'mobile')
                .send({ phone_number: '+963991234567', purpose: 'login', code: '1234' });

            expect(res.status).toBe(200);
            const refreshClear = parseSetCookieHeader(
                res.headers['set-cookie'],
                REFRESH_COOKIE_NAME,
                { includeClears: true }
            );
            const csrfClearAtRoot = parseSetCookieHeader(
                res.headers['set-cookie'],
                CSRF_COOKIE_NAME,
                { includeClears: true, path: '/' }
            );
            expect(refreshClear).not.toBeNull();
            expect(refreshClear.value).toBe('');
            expect(refreshClear.attrs.path).toBe('/auth');
            expect(csrfClearAtRoot).not.toBeNull();
            expect(csrfClearAtRoot.value).toBe('');
            expect(csrfClearAtRoot.attrs.path).toBe('/');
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
            expect(sessionsService.refreshAccessToken).toHaveBeenCalledWith('cookie-refresh-token', expect.any(Object));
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
            expect(sessionsService.refreshAccessToken).toHaveBeenCalledWith('mobile-refresh-token', expect.any(Object));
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
            expect(sessionsService.refreshAccessToken).toHaveBeenCalledWith('cookie-refresh-token', expect.any(Object));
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
            expect(sessionsService.refreshAccessToken).toHaveBeenCalledWith('cookie-refresh-token', expect.any(Object));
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
            expect(sessionsService.revokeSessionBound).toHaveBeenCalledTimes(1);
            expect(sessionsService.revokeSessionBound.mock.calls[0][0].refreshToken).toBe('cookie-refresh-token');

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

        it('REQ: SHA-51 — does NOT clear cookies on 500 so the SHA-51 client-side await + retry can resend the same refresh token', async () => {
            const { cookies, csrfHeader } = authedCookies();
            sessionsService.revokeSessionBound.mockRejectedValue(new Error('boom'));

            const res = await request(app)
                .post('/auth/logout')
                .set('Cookie', cookies)
                .set('X-CSRF-Token', csrfHeader)
                .send({});

            expect(res.status).toBe(500);
            expect(res.body.message).toBe('internal_server_error');
            const setCookies = res.headers['set-cookie'] || [];
            // No Set-Cookie clears for either name. Clearing the
            // refresh cookie on a retryable server failure would turn
            // a transient blip into a forced logout and prevent the
            // portal/mobile retry from succeeding.
            const refreshHeaders = setCookies.filter((c) => c.startsWith(`${REFRESH_COOKIE_NAME}=`));
            const csrfHeaders = setCookies.filter((c) => c.startsWith(`${CSRF_COOKIE_NAME}=`));
            expect(refreshHeaders).toHaveLength(0);
            expect(csrfHeaders).toHaveLength(0);
        });

        it('REQ: 500 logout body does not leak the underlying error message (no driver text in response)', async () => {
            const { cookies, csrfHeader } = authedCookies();
            const DRIVER_TEXT = 'E11000 duplicate key error collection: sessions index: refresh_token_hash';
            sessionsService.revokeSessionBound.mockRejectedValue(new Error(DRIVER_TEXT));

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
            expect(sessionsService.revokeSessionBound).not.toHaveBeenCalled();
        });

        it('REQ: body-based logout (mobile) still works without cookies or CSRF header', async () => {
            const res = await request(app)
                .post('/auth/logout')
                .send({ refresh_token: 'mobile-refresh-token' });

            expect(res.status).toBe(200);
            expect(sessionsService.revokeSessionBound).toHaveBeenCalledTimes(1);
            expect(sessionsService.revokeSessionBound.mock.calls[0][0].refreshToken).toBe('mobile-refresh-token');
        });
    });

    // ─── refresh-token rotation wire surface ─────────────────────────────

    describe('POST /auth/refresh — rotation wire surface', () => {
        function authedCookies(refreshValue = 'cookie-refresh-token', csrfValue = 'csrf-token-value') {
            return {
                cookies: [
                    `${REFRESH_COOKIE_NAME}=${refreshValue}`,
                    `${CSRF_COOKIE_NAME}=${csrfValue}`,
                ],
                csrfHeader: csrfValue,
            };
        }

        it('REQ: when rotation returns a new refresh token to a browser client, issues it as a fresh Set-Cookie and never in the body', async () => {
            sessionsService.refreshAccessToken.mockResolvedValue({
                accessToken: 'fresh-access-token',
                refreshToken: 'rotated-refresh-token',
            });
            const { cookies, csrfHeader } = authedCookies();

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
            expect(JSON.stringify(res.body)).not.toContain('rotated-refresh-token');

            const cookie = parseSetCookieHeader(res.headers['set-cookie'], REFRESH_COOKIE_NAME);
            expect(cookie).not.toBeNull();
            expect(cookie.value).toBe('rotated-refresh-token');
            expect(cookie.attrs.httponly).toBe(true);
            expect(cookie.attrs.path).toBe('/auth');
            expect(String(cookie.attrs.samesite).toLowerCase()).toBe('lax');
        });

        it('REQ: rotation to a mobile bearer client returns the rotated token in the JSON body and emits no fresh refresh cookie', async () => {
            sessionsService.refreshAccessToken.mockResolvedValue({
                accessToken: 'fresh-access-token',
                refreshToken: 'rotated-refresh-token',
            });

            const res = await request(app)
                .post('/auth/refresh')
                .set('X-Client-Type', 'mobile')
                .send({ refresh_token: 'old-mobile-refresh-token' });

            expect(res.status).toBe(200);
            expect(res.body).toEqual({
                message: 'token_refreshed',
                data: {
                    access_token: 'fresh-access-token',
                    refresh_token: 'rotated-refresh-token',
                },
            });
            // No fresh refresh-cookie VALUE is emitted to the mobile
            // caller. A Set-Cookie line with an empty value (the
            // transitional clear) is acceptable; a non-empty value is
            // not.
            const setCookies = res.headers['set-cookie'] || [];
            const freshRefresh = setCookies.filter((h) => {
                if (!h.startsWith(`${REFRESH_COOKIE_NAME}=`)) return false;
                const v = h.split(';')[0].split('=')[1];
                return typeof v === 'string' && v.length > 0;
            });
            expect(freshRefresh).toEqual([]);
        });

        // Codex review #1: when a mobile bearer caller sends BOTH a
        // stale refresh cookie (still in the React Native per-host
        // cookie jar from a pre-fix install) and a current body
        // refresh_token, the controller must resolve the body — not the
        // stale cookie. Resolving the cookie would silently feed the
        // pre-rotation token to the service and trigger
        // replay-revoke-all once the rotation grace window elapsed.
        it('REQ: mobile caller with BOTH a stale cookie and a current body token resolves the body, not the cookie', async () => {
            sessionsService.refreshAccessToken.mockResolvedValue({
                accessToken: 'fresh-access-token',
                refreshToken: 'rotated-refresh-token',
            });

            const res = await request(app)
                .post('/auth/refresh')
                .set('Cookie', [`${REFRESH_COOKIE_NAME}=stale-cookie-token`])
                .set('X-Client-Type', 'mobile')
                .send({ refresh_token: 'current-body-token' });

            expect(res.status).toBe(200);
            // Service must have been called with the BODY value, not
            // the cookie value.
            expect(sessionsService.refreshAccessToken).toHaveBeenCalledWith(
                'current-body-token',
                expect.any(Object)
            );
            expect(sessionsService.refreshAccessToken).not.toHaveBeenCalledWith(
                'stale-cookie-token',
                expect.any(Object)
            );
        });

        // Codex review #2: the refresh response for a mobile bearer
        // caller must emit a clear for the refresh cookie at Path=/auth
        // so any stale value in a React Native per-host cookie jar
        // (pre-fix install) converges to empty on the first post-fix
        // refresh. Subsequent refreshes then carry no cookie and the
        // CSRF middleware short-circuits naturally.
        it('REQ: refresh response for X-Client-Type=mobile emits a Path=/auth clear for the refresh cookie', async () => {
            sessionsService.refreshAccessToken.mockResolvedValue({
                accessToken: 'fresh-access-token',
                refreshToken: 'rotated-refresh-token',
            });

            const res = await request(app)
                .post('/auth/refresh')
                .set('X-Client-Type', 'mobile')
                .send({ refresh_token: 'current-body-token' });

            expect(res.status).toBe(200);
            const refreshClear = parseSetCookieHeader(
                res.headers['set-cookie'],
                REFRESH_COOKIE_NAME,
                { includeClears: true }
            );
            expect(refreshClear).not.toBeNull();
            expect(refreshClear.value).toBe('');
            expect(refreshClear.attrs.path).toBe('/auth');
        });

        it('REQ: rotation off (service returns only accessToken) — refresh response stays flat with no Set-Cookie on the refresh cookie', async () => {
            sessionsService.refreshAccessToken.mockResolvedValue({ accessToken: 'fresh-access-token' });
            const { cookies, csrfHeader } = authedCookies();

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
            const setCookies = res.headers['set-cookie'] || [];
            const newRefreshCookie = setCookies.find((c) => c.startsWith(`${REFRESH_COOKIE_NAME}=`));
            expect(newRefreshCookie).toBeUndefined();
        });

        it('REQ: beyond-grace replay through the cookie returns 401 and clears the refresh + CSRF cookies on every issued path', async () => {
            sessionsService.refreshAccessToken.mockRejectedValue(new Error('replay_detected'));
            const { cookies, csrfHeader } = authedCookies();

            const res = await request(app)
                .post('/auth/refresh')
                .set('Cookie', cookies)
                .set('X-CSRF-Token', csrfHeader)
                .send({});

            expect(res.status).toBe(401);
            expect(res.body.message_key).toBe('auth.invalid_or_expired_token');

            const setCookies = res.headers['set-cookie'] || [];
            const refreshClear = parseSetCookieHeader(setCookies, REFRESH_COOKIE_NAME, { includeClears: true });
            const csrfClearAtRoot = parseSetCookieHeader(setCookies, CSRF_COOKIE_NAME, { includeClears: true, path: '/' });
            expect(refreshClear).not.toBeNull();
            expect(refreshClear.attrs.path).toBe('/auth');
            expect(csrfClearAtRoot).not.toBeNull();
            expect(csrfClearAtRoot.attrs.path).toBe('/');
            // Also clears any CSRF cookie at Path=/auth so the browser jar
            // cannot retain a stale value that would shadow a fresh login.
            const csrfPathAuthClears = setCookies.filter((h) =>
                h.startsWith(`${CSRF_COOKIE_NAME}=;`) && /(^|;\s*)Path=\/auth(;|$)/i.test(h)
            );
            expect(csrfPathAuthClears.length).toBeGreaterThanOrEqual(1);
        });

        it('REQ: decryption failure on the encrypted successor returns 401 invalid_or_expired_token without the replay-class cookie clears', async () => {
            sessionsService.refreshAccessToken.mockRejectedValue(new Error('successor_decrypt_failed'));
            const { cookies, csrfHeader } = authedCookies();

            const res = await request(app)
                .post('/auth/refresh')
                .set('Cookie', cookies)
                .set('X-CSRF-Token', csrfHeader)
                .send({});

            expect(res.status).toBe(401);
            expect(res.body.message_key).toBe('auth.invalid_or_expired_token');
        });

        // Codex review #4: validation allows the body refresh_token to
        // be missing when the cookie is present (cookie is
        // authoritative for browser callers). For a mobile bearer
        // caller with no body the controller resolves to `undefined`,
        // which used to reach `hashRefreshToken(undefined)` and throw
        // a TypeError that mapped to a 500. The service-level guard
        // now produces `invalid_refresh_token` and the caller sees
        // 401, never 500.
        it('REQ: mobile caller with a stale cookie but no body refresh_token returns 401, not 500', async () => {
            // Mock the service to mimic the real input guard so the
            // endpoint contract is exercised end-to-end: undefined
            // input throws the typed `invalid_refresh_token` (the
            // service-level guard is unit-tested separately).
            sessionsService.refreshAccessToken.mockImplementation(async (token) => {
                if (typeof token !== 'string' || token.length === 0) {
                    throw new Error('invalid_refresh_token');
                }
                return { accessToken: 'fresh-access-token' };
            });

            const res = await request(app)
                .post('/auth/refresh')
                .set('Cookie', [`${REFRESH_COOKIE_NAME}=stale-cookie-token`])
                .set('X-Client-Type', 'mobile')
                .send({});

            expect(res.status).toBe(401);
            expect(res.body.message_key).toBe('auth.invalid_or_expired_token');
            // Service was reached with `undefined`, proving the
            // controller did NOT silently fall back to the stale
            // cookie value.
            expect(sessionsService.refreshAccessToken).toHaveBeenCalledWith(undefined, expect.any(Object));
        });

        it('REQ: mobile logout with no refresh token returns 200 logged_out (no-op revoke), not 500', async () => {
            sessionsService.revokeSessionBound.mockResolvedValue({ outcome: 'no_session' });

            const res = await request(app)
                .post('/auth/logout')
                .set('Cookie', [`${REFRESH_COOKIE_NAME}=stale-cookie-token`])
                .set('X-Client-Type', 'mobile')
                .send({});

            expect(res.status).toBe(200);
            expect(res.body).toEqual({ message: 'logged_out' });
            // Mobile bearer client never consults the cookie jar for
            // logout. The service is reached with `undefined` so the
            // controller did NOT silently fall back to the stale cookie.
            expect(sessionsService.revokeSessionBound).toHaveBeenCalledTimes(1);
            expect(sessionsService.revokeSessionBound.mock.calls[0][0].refreshToken).toBeUndefined();
        });
    });
});

// SHA-51 logout access-token binding contract. These tests prove the
// controller's bearer/refresh interaction across both rollout modes
// against the mocked verifier and bound-revoke service.
const { verifyLogoutBearer } = require('../src/modules/auth/auth.logoutVerifier');

describe('SHA-51 /auth/logout — access-token binding', () => {
    let app;
    const previousFlag = process.env.LOGOUT_ACCESS_BINDING_REQUIRED;

    beforeEach(() => {
        app = buildApp();
        jest.clearAllMocks();
        delete process.env.LOGOUT_ACCESS_BINDING_REQUIRED;
        sessionsService.revokeSessionBound.mockResolvedValue({ outcome: 'revoked' });
        verifyLogoutBearer.mockReturnValue({ state: 'missing' });
    });

    afterAll(() => {
        if (previousFlag === undefined) {
            delete process.env.LOGOUT_ACCESS_BINDING_REQUIRED;
        } else {
            process.env.LOGOUT_ACCESS_BINDING_REQUIRED = previousFlag;
        }
    });

    function postLogoutMobile(body) {
        return request(app)
            .post('/auth/logout')
            .set('X-Client-Type', 'mobile')
            .send(body);
    }

    function expectNoSetCookieClears(res) {
        const setCookies = res.headers['set-cookie'] || [];
        const refreshHeaders = setCookies.filter((c) => c.startsWith(`${REFRESH_COOKIE_NAME}=`));
        const csrfHeaders = setCookies.filter((c) => c.startsWith(`${CSRF_COOKIE_NAME}=`));
        expect(refreshHeaders).toHaveLength(0);
        expect(csrfHeaders).toHaveLength(0);
    }

    describe('transition mode (default — LOGOUT_ACCESS_BINDING_REQUIRED unset/false)', () => {
        it('REQ: refresh-only logout (no Authorization) revokes through the bound flow without an ownership assertion', async () => {
            verifyLogoutBearer.mockReturnValue({ state: 'missing' });

            const res = await postLogoutMobile({ refresh_token: 'rt-1' });

            expect(res.status).toBe(200);
            expect(res.body).toEqual({ message: 'logged_out' });
            expect(sessionsService.revokeSessionBound).toHaveBeenCalledTimes(1);
            const arg = sessionsService.revokeSessionBound.mock.calls[0][0];
            expect(arg.refreshToken).toBe('rt-1');
            expect(arg.assertOwnership).toBeUndefined();
        });

        it('REQ: valid bearer binds ownership against the loaded session — success returns 200 logged_out', async () => {
            verifyLogoutBearer.mockReturnValue({
                state: 'valid', user_id: 'u-1', session_id: 's-1', expired: false,
            });
            sessionsService.revokeSessionBound.mockImplementation(async ({ assertOwnership }) => {
                const ok = assertOwnership({ _id: 's-1', user_id: 'u-1' });
                expect(ok).toBe(true);
                return { outcome: 'revoked' };
            });

            const res = await postLogoutMobile({ refresh_token: 'rt-2' });

            expect(res.status).toBe(200);
            expect(res.body).toEqual({ message: 'logged_out' });
        });

        it('REQ: valid bearer with user_id mismatch on the loaded session returns 401 unauthorized_logout, no cookie clears', async () => {
            verifyLogoutBearer.mockReturnValue({
                state: 'valid', user_id: 'attacker', session_id: 's-1', expired: false,
            });
            sessionsService.revokeSessionBound.mockImplementation(async ({ assertOwnership }) => {
                const ok = assertOwnership({ _id: 's-1', user_id: 'victim' });
                expect(ok).toBe(false);
                return { outcome: 'mismatch', session: { _id: 's-1', user_id: 'victim' } };
            });

            const res = await postLogoutMobile({ refresh_token: 'rt-3' });

            expect(res.status).toBe(401);
            expect(res.body).toEqual({
                message_key: 'auth.unauthorized_logout',
                message: 'We could not end your session. Please sign in again, then try again.',
            });
            expectNoSetCookieClears(res);
        });

        it('REQ: valid bearer with session_id mismatch on the loaded session returns 401 unauthorized_logout', async () => {
            verifyLogoutBearer.mockReturnValue({
                state: 'valid', user_id: 'u-1', session_id: 's-other', expired: false,
            });
            sessionsService.revokeSessionBound.mockImplementation(async ({ assertOwnership }) => {
                const ok = assertOwnership({ _id: 's-1', user_id: 'u-1' });
                expect(ok).toBe(false);
                return { outcome: 'mismatch' };
            });

            const res = await postLogoutMobile({ refresh_token: 'rt-4' });

            expect(res.status).toBe(401);
            expect(res.body).toEqual({
                message_key: 'auth.unauthorized_logout',
                message: 'We could not end your session. Please sign in again, then try again.',
            });
        });

        it('REQ: legacy bearer without session_id falls back to user-only ownership and revokes on match', async () => {
            verifyLogoutBearer.mockReturnValue({
                state: 'valid', user_id: 'u-1', session_id: null, expired: false,
            });
            sessionsService.revokeSessionBound.mockImplementation(async ({ assertOwnership }) => {
                const ok = assertOwnership({ _id: 's-1', user_id: 'u-1' });
                expect(ok).toBe(true);
                return { outcome: 'revoked' };
            });

            const res = await postLogoutMobile({ refresh_token: 'rt-5' });

            expect(res.status).toBe(200);
        });

        it('REQ: invalid-signature bearer fails closed (401 unauthorized_logout) — no silent fall-back to refresh-only', async () => {
            verifyLogoutBearer.mockReturnValue({ state: 'invalid' });

            const res = await postLogoutMobile({ refresh_token: 'rt-6' });

            expect(res.status).toBe(401);
            expect(res.body).toEqual({
                message_key: 'auth.unauthorized_logout',
                message: 'We could not end your session. Please sign in again, then try again.',
            });
            // No revocation attempt — the controller never reached the service.
            expect(sessionsService.revokeSessionBound).not.toHaveBeenCalled();
            expectNoSetCookieClears(res);
        });

        it('REQ: expired-but-signed bearer takes the documented idle-logout fallback and revokes on ownership match', async () => {
            verifyLogoutBearer.mockReturnValue({
                state: 'expired', user_id: 'u-1', session_id: 's-1', expired: true,
            });
            sessionsService.revokeSessionBound.mockImplementation(async ({ assertOwnership }) => {
                const ok = assertOwnership({ _id: 's-1', user_id: 'u-1' });
                expect(ok).toBe(true);
                return { outcome: 'revoked' };
            });
            const warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => {});

            const res = await postLogoutMobile({ refresh_token: 'rt-7' });

            expect(res.status).toBe(200);
            // Ops needs an observability handle on the expired-bearer
            // path so the rollout can be watched.
            expect(warnSpy).toHaveBeenCalled();
            warnSpy.mockRestore();
        });
    });

    describe('required mode (LOGOUT_ACCESS_BINDING_REQUIRED=true)', () => {
        beforeEach(() => {
            process.env.LOGOUT_ACCESS_BINDING_REQUIRED = 'true';
        });

        it('REQ: missing bearer fails 401 unauthorized_logout and never reaches the revoke service', async () => {
            verifyLogoutBearer.mockReturnValue({ state: 'missing' });

            const res = await postLogoutMobile({ refresh_token: 'rt-8' });

            expect(res.status).toBe(401);
            expect(res.body).toEqual({
                message_key: 'auth.unauthorized_logout',
                message: 'We could not end your session. Please sign in again, then try again.',
            });
            expect(sessionsService.revokeSessionBound).not.toHaveBeenCalled();
            expectNoSetCookieClears(res);
        });

        it('REQ: invalid bearer fails 401 unauthorized_logout', async () => {
            verifyLogoutBearer.mockReturnValue({ state: 'invalid' });

            const res = await postLogoutMobile({ refresh_token: 'rt-9' });

            expect(res.status).toBe(401);
            expect(res.body).toEqual({
                message_key: 'auth.unauthorized_logout',
                message: 'We could not end your session. Please sign in again, then try again.',
            });
            expect(sessionsService.revokeSessionBound).not.toHaveBeenCalled();
        });

        it('REQ: expired-but-signed bearer remains accepted (documented fallback) when ownership matches', async () => {
            verifyLogoutBearer.mockReturnValue({
                state: 'expired', user_id: 'u-1', session_id: 's-1', expired: true,
            });
            sessionsService.revokeSessionBound.mockImplementation(async ({ assertOwnership }) => {
                const ok = assertOwnership({ _id: 's-1', user_id: 'u-1' });
                expect(ok).toBe(true);
                return { outcome: 'revoked' };
            });
            const warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => {});

            const res = await postLogoutMobile({ refresh_token: 'rt-10' });

            expect(res.status).toBe(200);
            warnSpy.mockRestore();
        });

        it('REQ: valid bearer with user mismatch returns 401 unauthorized_logout (same shape as missing/invalid bearer)', async () => {
            verifyLogoutBearer.mockReturnValue({
                state: 'valid', user_id: 'attacker', session_id: 's-1', expired: false,
            });
            sessionsService.revokeSessionBound.mockResolvedValue({ outcome: 'mismatch' });

            const res = await postLogoutMobile({ refresh_token: 'rt-11' });

            expect(res.status).toBe(401);
            // Same response body across every failure branch so an
            // attacker cannot probe which check failed.
            expect(res.body).toEqual({
                message_key: 'auth.unauthorized_logout',
                message: 'We could not end your session. Please sign in again, then try again.',
            });
        });
    });

    // Translation Ownership Laws: the unauthorized-logout response is
    // backend-owned, so the readable `message` must come from the
    // server-side dictionary keyed by the request locale. Clients
    // must never re-render `message_key` locally.
    describe('locale resolution on the unauthorized response', () => {
        it('REQ: Arabic Accept-Language resolves the localized message through the backend dictionary', async () => {
            verifyLogoutBearer.mockReturnValue({ state: 'invalid' });

            const res = await request(app)
                .post('/auth/logout')
                .set('X-Client-Type', 'mobile')
                .set('Accept-Language', 'ar')
                .send({ refresh_token: 'rt-locale-ar' });

            expect(res.status).toBe(401);
            expect(res.body).toEqual({
                message_key: 'auth.unauthorized_logout',
                message: 'تعذّر تسجيل الخروج. يرجى تسجيل الدخول مرة أخرى ثم المحاولة مجدداً.',
            });
        });

        it('REQ: unsupported Accept-Language falls back to the English dictionary entry', async () => {
            verifyLogoutBearer.mockReturnValue({ state: 'invalid' });

            const res = await request(app)
                .post('/auth/logout')
                .set('X-Client-Type', 'mobile')
                .set('Accept-Language', 'fr-FR')
                .send({ refresh_token: 'rt-locale-fr' });

            expect(res.status).toBe(401);
            expect(res.body).toEqual({
                message_key: 'auth.unauthorized_logout',
                message: 'We could not end your session. Please sign in again, then try again.',
            });
        });
    });
});
