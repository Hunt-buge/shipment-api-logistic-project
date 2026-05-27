const express = require('express');
const cookieParser = require('cookie-parser');
const request = require('supertest');

const csrfMiddleware = require('../src/modules/auth/auth.csrf');
const {
    REFRESH_COOKIE_NAME,
    CSRF_COOKIE_NAME,
} = require('../src/modules/auth/auth.cookie');

function buildApp() {
    const app = express();
    app.use(cookieParser());
    app.use(express.json());
    app.post('/protected', csrfMiddleware, (req, res) => res.status(200).json({ ok: true }));
    return app;
}

describe('auth.csrf middleware', () => {
    it('passes through when no refresh cookie is present (mobile/bearer flow)', async () => {
        const res = await request(buildApp())
            .post('/protected')
            .send({});

        expect(res.status).toBe(200);
        expect(res.body).toEqual({ ok: true });
    });

    it('passes through when no refresh cookie is present even if a csrf header arrives', async () => {
        const res = await request(buildApp())
            .post('/protected')
            .set('X-CSRF-Token', 'whatever')
            .send({});

        expect(res.status).toBe(200);
    });

    // React Native's HTTP stack stores the Set-Cookie issued by
    // `/auth/verify-code` in its per-host cookie jar and ships it back
    // on subsequent requests. Cookie presence alone is therefore not a
    // reliable browser-caller signal — the `X-Client-Type: mobile` header
    // is the authoritative bypass for bearer callers.
    it('passes through when a refresh cookie is present but X-Client-Type=mobile (bearer flow)', async () => {
        const res = await request(buildApp())
            .post('/protected')
            .set('Cookie', [`${REFRESH_COOKIE_NAME}=refresh-token`])
            .set('X-Client-Type', 'mobile')
            .send({});

        expect(res.status).toBe(200);
        expect(res.body).toEqual({ ok: true });
    });

    it('still enforces CSRF when X-Client-Type is anything other than the literal "mobile"', async () => {
        for (const value of ['MOBILE', 'browser', 'web', 'mobile-app', '']) {
            const res = await request(buildApp())
                .post('/protected')
                .set('Cookie', [`${REFRESH_COOKIE_NAME}=refresh-token`])
                .set('X-Client-Type', value)
                .send({});

            expect(res.status).toBe(403);
            expect(res.body).toMatchObject({ message_key: 'auth.csrf_invalid' });
        }
    });

    it('emits a structured one-line warn on rejection — diagnostic fields present, token/cookie/header bytes absent', async () => {
        const warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => {});
        try {
            const COOKIE_VALUE = 'sensitive-csrf-cookie-value';
            const HEADER_VALUE = 'different-csrf-header-value';
            const REFRESH_VALUE = 'sensitive-refresh-token-value';

            const res = await request(buildApp())
                .post('/protected')
                .set('Cookie', [
                    `${REFRESH_COOKIE_NAME}=${REFRESH_VALUE}`,
                    `${CSRF_COOKIE_NAME}=${COOKIE_VALUE}`,
                ])
                .set('X-CSRF-Token', HEADER_VALUE)
                .set('User-Agent', 'jest-csrf-test')
                .send({});

            expect(res.status).toBe(403);
            expect(warnSpy).toHaveBeenCalledTimes(1);
            const line = warnSpy.mock.calls[0].join(' ');

            // Diagnostic fields present.
            expect(line).toContain('[auth.csrf] rejected');
            expect(line).toMatch(/route=POST \/protected/);
            expect(line).toContain('has_refresh_cookie=true');
            expect(line).toContain('has_csrf_cookie=true');
            expect(line).toContain('has_csrf_header=true');
            expect(line).toContain('user_agent=jest-csrf-test');

            // Cookie and header VALUES never appear in the warn line.
            expect(line).not.toContain(COOKIE_VALUE);
            expect(line).not.toContain(HEADER_VALUE);
            expect(line).not.toContain(REFRESH_VALUE);
        } finally {
            warnSpy.mockRestore();
        }
    });

    it('rejects with 403 when refresh cookie is present but csrf cookie is missing', async () => {
        const res = await request(buildApp())
            .post('/protected')
            .set('Cookie', [`${REFRESH_COOKIE_NAME}=refresh-token`])
            .set('X-CSRF-Token', 'header-value')
            .send({});

        expect(res.status).toBe(403);
        expect(res.body).toMatchObject({
            message_key: 'auth.csrf_invalid',
        });
    });

    it('rejects with 403 when refresh cookie is present but X-CSRF-Token header is missing', async () => {
        const res = await request(buildApp())
            .post('/protected')
            .set('Cookie', [
                `${REFRESH_COOKIE_NAME}=refresh-token`,
                `${CSRF_COOKIE_NAME}=csrf-value`,
            ])
            .send({});

        expect(res.status).toBe(403);
        expect(res.body).toMatchObject({
            message_key: 'auth.csrf_invalid',
        });
    });

    it('rejects with 403 when csrf cookie and X-CSRF-Token header differ', async () => {
        const res = await request(buildApp())
            .post('/protected')
            .set('Cookie', [
                `${REFRESH_COOKIE_NAME}=refresh-token`,
                `${CSRF_COOKIE_NAME}=csrf-value`,
            ])
            .set('X-CSRF-Token', 'wrong-value')
            .send({});

        expect(res.status).toBe(403);
        expect(res.body).toMatchObject({
            message_key: 'auth.csrf_invalid',
        });
    });

    it('rejects with 403 when csrf cookie and header have the same content but different lengths', async () => {
        const res = await request(buildApp())
            .post('/protected')
            .set('Cookie', [
                `${REFRESH_COOKIE_NAME}=refresh-token`,
                `${CSRF_COOKIE_NAME}=abc`,
            ])
            .set('X-CSRF-Token', 'abcd')
            .send({});

        expect(res.status).toBe(403);
    });

    it('passes through with 200 when csrf cookie and X-CSRF-Token header match exactly', async () => {
        const token = 'matching-csrf-token-value';
        const res = await request(buildApp())
            .post('/protected')
            .set('Cookie', [
                `${REFRESH_COOKIE_NAME}=refresh-token`,
                `${CSRF_COOKIE_NAME}=${token}`,
            ])
            .set('X-CSRF-Token', token)
            .send({});

        expect(res.status).toBe(200);
        expect(res.body).toEqual({ ok: true });
    });

    it('rejects with 403 when X-CSRF-Token is an empty string even with matching empty cookie', async () => {
        const res = await request(buildApp())
            .post('/protected')
            .set('Cookie', [
                `${REFRESH_COOKIE_NAME}=refresh-token`,
                `${CSRF_COOKIE_NAME}=`,
            ])
            .set('X-CSRF-Token', '')
            .send({});

        expect(res.status).toBe(403);
    });

    // Locale-aware CSRF rejection message. The middleware must read the
    // request locale from Accept-Language and pass it into the response-
    // message resolver so portal users see the Arabic copy when the
    // browser asks for Arabic. The English path is exercised by all the
    // tests above (no Accept-Language header → DEFAULT_LOCALE 'en').
    describe('CSRF error message localization', () => {
        it('returns the English message when Accept-Language is en', async () => {
            const res = await request(buildApp())
                .post('/protected')
                .set('Cookie', [
                    `${REFRESH_COOKIE_NAME}=refresh-token`,
                    `${CSRF_COOKIE_NAME}=cookie-value`,
                ])
                .set('X-CSRF-Token', 'wrong-value')
                .set('Accept-Language', 'en')
                .send({});

            expect(res.status).toBe(403);
            expect(res.body.message_key).toBe('auth.csrf_invalid');
            expect(res.body.message).toBe('Your request could not be verified. Please refresh and try again.');
        });

        it('returns the English message when Accept-Language is absent (default locale)', async () => {
            const res = await request(buildApp())
                .post('/protected')
                .set('Cookie', [
                    `${REFRESH_COOKIE_NAME}=refresh-token`,
                    `${CSRF_COOKIE_NAME}=cookie-value`,
                ])
                .set('X-CSRF-Token', 'wrong-value')
                .send({});

            expect(res.status).toBe(403);
            expect(res.body.message_key).toBe('auth.csrf_invalid');
            expect(res.body.message).toBe('Your request could not be verified. Please refresh and try again.');
        });

        it('returns the Arabic message when Accept-Language is ar', async () => {
            const res = await request(buildApp())
                .post('/protected')
                .set('Cookie', [
                    `${REFRESH_COOKIE_NAME}=refresh-token`,
                    `${CSRF_COOKIE_NAME}=cookie-value`,
                ])
                .set('X-CSRF-Token', 'wrong-value')
                .set('Accept-Language', 'ar')
                .send({});

            expect(res.status).toBe(403);
            expect(res.body.message_key).toBe('auth.csrf_invalid');
            expect(res.body.message).toBe('تعذّر التحقق من طلبك. يرجى إعادة تحميل الصفحة والمحاولة مجدداً.');
        });

        it('returns the Arabic message when Accept-Language is a regional Arabic tag (ar-SA)', async () => {
            const res = await request(buildApp())
                .post('/protected')
                .set('Cookie', [
                    `${REFRESH_COOKIE_NAME}=refresh-token`,
                    `${CSRF_COOKIE_NAME}=cookie-value`,
                ])
                .set('X-CSRF-Token', 'wrong-value')
                .set('Accept-Language', 'ar-SA,ar;q=0.9,en;q=0.8')
                .send({});

            expect(res.status).toBe(403);
            expect(res.body.message_key).toBe('auth.csrf_invalid');
            expect(res.body.message).toBe('تعذّر التحقق من طلبك. يرجى إعادة تحميل الصفحة والمحاولة مجدداً.');
        });
    });
});
