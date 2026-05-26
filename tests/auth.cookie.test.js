const { AUTH_CONSTANTS } = require('../src/config/constants');

describe('auth.cookie helper', () => {
    const originalEnv = process.env;

    beforeEach(() => {
        jest.resetModules();
        process.env = { ...originalEnv };
        delete process.env.REFRESH_COOKIE_NAME;
        delete process.env.CSRF_COOKIE_NAME;
        delete process.env.COOKIE_DOMAIN;
        delete process.env.COOKIE_SECURE;
        process.env.NODE_ENV = 'test';
    });

    afterAll(() => {
        process.env = originalEnv;
    });

    function loadModule() {
        return require('../src/modules/auth/auth.cookie');
    }

    describe('cookie name constants', () => {
        it('defaults REFRESH_COOKIE_NAME to "shanoo_rt" when env var is unset', () => {
            const { REFRESH_COOKIE_NAME } = loadModule();
            expect(REFRESH_COOKIE_NAME).toBe('shanoo_rt');
        });

        it('defaults CSRF_COOKIE_NAME to "shanoo_csrf" when env var is unset', () => {
            const { CSRF_COOKIE_NAME } = loadModule();
            expect(CSRF_COOKIE_NAME).toBe('shanoo_csrf');
        });

        it('honors REFRESH_COOKIE_NAME env override', () => {
            process.env.REFRESH_COOKIE_NAME = 'custom_rt';
            const { REFRESH_COOKIE_NAME } = loadModule();
            expect(REFRESH_COOKIE_NAME).toBe('custom_rt');
        });

        it('honors CSRF_COOKIE_NAME env override', () => {
            process.env.CSRF_COOKIE_NAME = 'custom_csrf';
            const { CSRF_COOKIE_NAME } = loadModule();
            expect(CSRF_COOKIE_NAME).toBe('custom_csrf');
        });
    });

    describe('buildRefreshCookieOptions', () => {
        it('returns httpOnly, sameSite=lax, path=/auth, and maxAge matching SESSION_EXPIRY_DAYS', () => {
            const { buildRefreshCookieOptions } = loadModule();
            const options = buildRefreshCookieOptions();
            expect(options.httpOnly).toBe(true);
            expect(options.sameSite).toBe('lax');
            expect(options.path).toBe('/auth');
            expect(options.maxAge).toBe(AUTH_CONSTANTS.SESSION_EXPIRY_DAYS * 24 * 60 * 60 * 1000);
        });

        it('sets secure=false in non-production environment when COOKIE_SECURE is unset', () => {
            process.env.NODE_ENV = 'test';
            const { buildRefreshCookieOptions } = loadModule();
            expect(buildRefreshCookieOptions().secure).toBe(false);
        });

        it('sets secure=true when NODE_ENV is production', () => {
            process.env.NODE_ENV = 'production';
            const { buildRefreshCookieOptions } = loadModule();
            expect(buildRefreshCookieOptions().secure).toBe(true);
        });

        it('sets secure=true when NODE_ENV is prod', () => {
            process.env.NODE_ENV = 'prod';
            const { buildRefreshCookieOptions } = loadModule();
            expect(buildRefreshCookieOptions().secure).toBe(true);
        });

        // COOKIE_SECURE override semantics:
        // - production: always secure=true; the env var cannot weaken production.
        // - non-production: explicit "true"/"false" honored; anything else uses the
        //   production-derived default (false outside production).
        it('production resolves secure=true even when COOKIE_SECURE=false', () => {
            process.env.NODE_ENV = 'production';
            process.env.COOKIE_SECURE = 'false';
            const { buildRefreshCookieOptions } = loadModule();
            expect(buildRefreshCookieOptions().secure).toBe(true);
        });

        it('NODE_ENV=prod also ignores COOKIE_SECURE=false', () => {
            process.env.NODE_ENV = 'prod';
            process.env.COOKIE_SECURE = 'false';
            const { buildRefreshCookieOptions } = loadModule();
            expect(buildRefreshCookieOptions().secure).toBe(true);
        });

        it('non-production honors COOKIE_SECURE=true (explicit override for staging-like testing)', () => {
            process.env.NODE_ENV = 'development';
            process.env.COOKIE_SECURE = 'true';
            const { buildRefreshCookieOptions } = loadModule();
            expect(buildRefreshCookieOptions().secure).toBe(true);
        });

        it('non-production honors COOKIE_SECURE=false (matches the default)', () => {
            process.env.NODE_ENV = 'development';
            process.env.COOKIE_SECURE = 'false';
            const { buildRefreshCookieOptions } = loadModule();
            expect(buildRefreshCookieOptions().secure).toBe(false);
        });

        it('non-production ignores malformed COOKIE_SECURE values (no hidden truthiness)', () => {
            process.env.NODE_ENV = 'development';
            process.env.COOKIE_SECURE = 'yes';
            const { buildRefreshCookieOptions } = loadModule();
            // Falls back to the env-based default (non-prod → false).
            expect(buildRefreshCookieOptions().secure).toBe(false);
        });

        it('non-production ignores empty COOKIE_SECURE values', () => {
            process.env.NODE_ENV = 'test';
            process.env.COOKIE_SECURE = '';
            const { buildRefreshCookieOptions } = loadModule();
            expect(buildRefreshCookieOptions().secure).toBe(false);
        });

        it('omits the domain key when COOKIE_DOMAIN is unset', () => {
            const { buildRefreshCookieOptions } = loadModule();
            expect(buildRefreshCookieOptions()).not.toHaveProperty('domain');
        });

        it('sets domain when COOKIE_DOMAIN is set', () => {
            process.env.COOKIE_DOMAIN = '.shanoo.com';
            const { buildRefreshCookieOptions } = loadModule();
            expect(buildRefreshCookieOptions().domain).toBe('.shanoo.com');
        });

        it('omits the domain key when COOKIE_DOMAIN is set to empty string', () => {
            process.env.COOKIE_DOMAIN = '';
            const { buildRefreshCookieOptions } = loadModule();
            expect(buildRefreshCookieOptions()).not.toHaveProperty('domain');
        });
    });

    describe('buildCsrfCookieOptions', () => {
        it('is readable by JS (httpOnly=false) and scoped to "/" so portal app routes can read it via document.cookie', () => {
            const { buildCsrfCookieOptions, buildRefreshCookieOptions } = loadModule();
            const csrf = buildCsrfCookieOptions();
            const refresh = buildRefreshCookieOptions();
            expect(csrf.httpOnly).toBe(false);
            expect(csrf.path).toBe('/');
            expect(csrf.sameSite).toBe(refresh.sameSite);
            expect(csrf.secure).toBe(refresh.secure);
            expect(csrf.maxAge).toBe(refresh.maxAge);
        });

        it('uses a different path than the refresh cookie (refresh=/auth, csrf=/)', () => {
            const { buildCsrfCookieOptions, buildRefreshCookieOptions } = loadModule();
            expect(buildRefreshCookieOptions().path).toBe('/auth');
            expect(buildCsrfCookieOptions().path).toBe('/');
        });
    });

    describe('buildRefreshClearCookieOptions', () => {
        it('shares path=/auth and domain with the refresh cookie so clearCookie matches', () => {
            process.env.COOKIE_DOMAIN = '.shanoo.com';
            const { buildRefreshClearCookieOptions, buildRefreshCookieOptions } = loadModule();
            const clear = buildRefreshClearCookieOptions();
            const refresh = buildRefreshCookieOptions();
            expect(clear.path).toBe(refresh.path);
            expect(clear.path).toBe('/auth');
            expect(clear.domain).toBe(refresh.domain);
            expect(clear.sameSite).toBe(refresh.sameSite);
            expect(clear.secure).toBe(refresh.secure);
        });
    });

    describe('buildCsrfClearCookieOptions', () => {
        it('shares path=/ and domain with the csrf cookie so clearCookie matches', () => {
            process.env.COOKIE_DOMAIN = '.shanoo.com';
            const { buildCsrfClearCookieOptions, buildCsrfCookieOptions } = loadModule();
            const clear = buildCsrfClearCookieOptions();
            const csrf = buildCsrfCookieOptions();
            expect(clear.path).toBe(csrf.path);
            expect(clear.path).toBe('/');
            expect(clear.domain).toBe(csrf.domain);
            expect(clear.sameSite).toBe(csrf.sameSite);
            expect(clear.secure).toBe(csrf.secure);
        });
    });

    // Helper that returns one clear-option set per CSRF-cookie identity at
    // Path=/auth. A `res.clearCookie` only removes a cookie when name +
    // Path + Domain all match the original Set-Cookie, so the caller has
    // to emit one Set-Cookie per identity. The host-only identity is
    // always covered; the domain-scoped identity is added when
    // `COOKIE_DOMAIN` is configured.
    describe('buildAuthPathCsrfClearOptionsList', () => {
        it('returns only the host-only Path=/auth identity when COOKIE_DOMAIN is unset', () => {
            const { buildAuthPathCsrfClearOptionsList } = loadModule();
            const list = buildAuthPathCsrfClearOptionsList();
            expect(list).toEqual([{ path: '/auth' }]);
        });

        it('returns BOTH the host-only and the domain-scoped Path=/auth identities when COOKIE_DOMAIN is set', () => {
            process.env.COOKIE_DOMAIN = '.shanoo.com';
            const { buildAuthPathCsrfClearOptionsList } = loadModule();
            const list = buildAuthPathCsrfClearOptionsList();
            expect(list).toHaveLength(2);
            expect(list[0]).toEqual({ path: '/auth' });
            expect(list[1]).toEqual({ path: '/auth', domain: '.shanoo.com' });
        });

        it('returns only the host-only identity when COOKIE_DOMAIN is an empty string', () => {
            process.env.COOKIE_DOMAIN = '';
            const { buildAuthPathCsrfClearOptionsList } = loadModule();
            const list = buildAuthPathCsrfClearOptionsList();
            expect(list).toEqual([{ path: '/auth' }]);
        });
    });

    describe('generateCsrfToken', () => {
        it('returns a base64url string of at least 40 characters (>= 32 random bytes encoded)', () => {
            const { generateCsrfToken } = loadModule();
            const token = generateCsrfToken();
            expect(typeof token).toBe('string');
            expect(token.length).toBeGreaterThanOrEqual(40);
            expect(token).toMatch(/^[A-Za-z0-9_-]+$/);
        });

        it('returns a fresh value each call', () => {
            const { generateCsrfToken } = loadModule();
            const a = generateCsrfToken();
            const b = generateCsrfToken();
            expect(a).not.toBe(b);
        });
    });
});
