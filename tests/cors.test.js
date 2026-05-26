const { parseCorsAllowlist, assertCorsAllowlistConfigured, buildCorsOriginFn } = require('../src/config/cors');

describe('CORS allowlist configuration', () => {
    const originalEnv = process.env;

    beforeEach(() => {
        process.env = { ...originalEnv };
        delete process.env.CORS_ALLOWED_ORIGINS;
        process.env.NODE_ENV = 'test';
    });

    afterAll(() => {
        process.env = originalEnv;
    });

    describe('parseCorsAllowlist', () => {
        it('returns an empty array when input is undefined', () => {
            expect(parseCorsAllowlist(undefined)).toEqual([]);
        });

        it('returns an empty array when input is an empty string', () => {
            expect(parseCorsAllowlist('')).toEqual([]);
        });

        it('splits comma-separated origins and trims whitespace', () => {
            expect(parseCorsAllowlist(' http://localhost:3001 , https://portal.shanoo.com ')).toEqual([
                'http://localhost:3001',
                'https://portal.shanoo.com',
            ]);
        });

        it('drops empty segments produced by stray commas', () => {
            expect(parseCorsAllowlist('http://a,, http://b,')).toEqual(['http://a', 'http://b']);
        });
    });

    describe('assertCorsAllowlistConfigured', () => {
        it('does not throw when not in production, even with empty allowlist', () => {
            process.env.NODE_ENV = 'test';
            expect(() => assertCorsAllowlistConfigured()).not.toThrow();
        });

        it('does not throw when NODE_ENV is development with empty allowlist', () => {
            process.env.NODE_ENV = 'development';
            expect(() => assertCorsAllowlistConfigured()).not.toThrow();
        });

        it('throws when NODE_ENV is production and allowlist is empty', () => {
            process.env.NODE_ENV = 'production';
            expect(() => assertCorsAllowlistConfigured()).toThrow(/CORS_ALLOWED_ORIGINS/);
        });

        it('throws when NODE_ENV is prod and allowlist is empty', () => {
            process.env.NODE_ENV = 'prod';
            expect(() => assertCorsAllowlistConfigured()).toThrow(/CORS_ALLOWED_ORIGINS/);
        });

        it('does not throw when NODE_ENV is production and allowlist is non-empty', () => {
            process.env.NODE_ENV = 'production';
            process.env.CORS_ALLOWED_ORIGINS = 'https://portal.shanoo.com';
            expect(() => assertCorsAllowlistConfigured()).not.toThrow();
        });
    });

    describe('buildCorsOriginFn', () => {
        it('allows requests with no Origin header (same-origin / non-browser callers)', () => {
            const originFn = buildCorsOriginFn();
            const cb = jest.fn();
            originFn(undefined, cb);
            expect(cb).toHaveBeenCalledWith(null, true);
        });

        it('allows an origin in the allowlist', () => {
            process.env.CORS_ALLOWED_ORIGINS = 'https://portal.shanoo.com,http://localhost:3001';
            const originFn = buildCorsOriginFn();
            const cb = jest.fn();
            originFn('http://localhost:3001', cb);
            expect(cb).toHaveBeenCalledWith(null, true);
        });

        it('rejects an origin not in the allowlist with a clean (null, false) block (no Error → no 500)', () => {
            process.env.NODE_ENV = 'production';
            process.env.CORS_ALLOWED_ORIGINS = 'https://portal.shanoo.com';
            const originFn = buildCorsOriginFn();
            const cb = jest.fn();
            originFn('https://evil.com', cb);
            expect(cb).toHaveBeenCalledTimes(1);
            expect(cb).toHaveBeenCalledWith(null, false);
        });

        it('non-prod + empty allowlist falls back to allowing any browser origin', () => {
            process.env.NODE_ENV = 'development';
            const originFn = buildCorsOriginFn();
            const cb = jest.fn();
            originFn('http://localhost:3001', cb);
            expect(cb).toHaveBeenCalledWith(null, true);

            const cb2 = jest.fn();
            originFn('http://any-other-host:9999', cb2);
            expect(cb2).toHaveBeenCalledWith(null, true);
        });

        it('non-prod with a configured allowlist still rejects non-listed origins with a clean block', () => {
            process.env.NODE_ENV = 'development';
            process.env.CORS_ALLOWED_ORIGINS = 'http://localhost:3001';
            const originFn = buildCorsOriginFn();
            const cb = jest.fn();
            originFn('https://evil.com', cb);
            expect(cb).toHaveBeenCalledWith(null, false);
        });

        it('production + empty allowlist still throws on boot (fail-closed regression guard)', () => {
            process.env.NODE_ENV = 'production';
            expect(() => assertCorsAllowlistConfigured()).toThrow(/CORS_ALLOWED_ORIGINS/);
        });
    });
});
