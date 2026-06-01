const express = require('express');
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

jest.mock('../src/middleware/auth.middleware', () => (req, res, next) => {
    req.user = { user_id: 'test-user-id' };
    next();
});

const authService = require('../src/modules/auth/auth.service');
const sessionsService = require('../src/modules/sessions/sessions.service');
const authRoutes = require('../src/modules/auth/auth.routes');
const requestId = require('../src/middleware/requestId');

function buildApp() {
    const app = express();
    app.use(requestId);
    app.use(express.json());
    app.use('/auth', authRoutes);
    return app;
}

// Build an app whose req.ip is forced to an empty string so we can
// exercise the SHA-50 P1-10 fail-closed-on-missing-ip path without
// having to break the supertest socket.
function buildAppWithoutIp() {
    const app = express();
    app.use(requestId);
    app.use(express.json());
    app.use((req, res, next) => {
        Object.defineProperty(req, 'ip', { value: '', configurable: true });
        next();
    });
    app.use('/auth', authRoutes);
    return app;
}

const MOCK_OTP_RESPONSE = {
    otpRequest: {
        _id: 'otp-id-123',
        phone_number: '+963991234567',
        channel: 'sms',
        purpose: 'login',
        expires_at: new Date('2026-01-01T01:00:00.000Z'),
    },
    code: '123456',
};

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

const MOCK_ME_RESPONSE = {
    user: {
        id: 'user-id-123',
        phone_number: '+963991234567',
        is_phone_verified: true,
        email: null,
        is_email_verified: false,
        first_name: 'Layla',
        last_name: 'Hassan',
        is_active: true,
    },
    memberships: [
        {
            id: 'membership-id-1',
            account: {
                id: 'account-id-1',
                name: 'Acme Logistics',
                account_type: 'logistics',
                is_active: true,
            },
            role: 'admin',
            is_active: true,
            default_location: null,
        },
    ],
    active_membership: null,
};

describe('Auth endpoint requirements (spec suite)', () => {
    let app;
    const previousNodeEnv = process.env.NODE_ENV;
    const previousReturnOtpCode = process.env.DEV_RETURN_OTP_CODE;

    beforeEach(() => {
        app = buildApp();
        jest.clearAllMocks();
        process.env.NODE_ENV = 'test';
        // Disable the SHA-54 collapsed-failure timing floor so endpoint
        // tests do not pay the 250 ms equalization delay on every
        // collapsed branch. Mock-driven tests do not have the real
        // latency asymmetry the floor exists to mask in production.
        process.env.AUTH_VERIFY_FAILURE_MIN_MS = '0';
        delete process.env.DEV_RETURN_OTP_CODE;
        authService.requestCode.mockResolvedValue(MOCK_OTP_RESPONSE);
        authService.verifyCode.mockResolvedValue(MOCK_VERIFY_RESPONSE);
        authService.getMe.mockResolvedValue(MOCK_ME_RESPONSE);
        sessionsService.refreshAccessToken.mockResolvedValue({ accessToken: 'mock-access-token' });
        sessionsService.revokeSessionBound.mockResolvedValue({ outcome: 'revoked' });
    });

    afterAll(() => {
        if (previousNodeEnv === undefined) {
            delete process.env.NODE_ENV;
        } else {
            process.env.NODE_ENV = previousNodeEnv;
        }

        if (previousReturnOtpCode === undefined) {
            delete process.env.DEV_RETURN_OTP_CODE;
        } else {
            process.env.DEV_RETURN_OTP_CODE = previousReturnOtpCode;
        }
    });

    // ─── POST /auth/request-code ──────────────────────────────────────────

    describe('POST /auth/request-code', () => {
        it('REQ: returns 201 with otp request data on success', async () => {
            const res = await request(app)
                .post('/auth/request-code')
                .send({ phone_number: '+963991234567', channel: 'sms', purpose: 'login' });

            expect(res.status).toBe(201);
            expect(res.body).toMatchObject({
                message: 'otp_request_created',
                data: {
                    id: 'otp-id-123',
                    phone_number: '+963991234567',
                    channel: 'sms',
                    purpose: 'login',
                },
            });
        });

        it('REQ: exposes data.resend_after_seconds on a login success when the service returns it', async () => {
            authService.requestCode.mockResolvedValue({
                ...MOCK_OTP_RESPONSE,
                resendAfterSeconds: 60,
            });

            const res = await request(app)
                .post('/auth/request-code')
                .send({ phone_number: '+963991234567', channel: 'whatsapp', purpose: 'login' });

            expect(res.status).toBe(201);
            expect(res.body.data.resend_after_seconds).toBe(60);
        });

        it('REQ: omits resend_after_seconds when the service does not return it', async () => {
            const res = await request(app)
                .post('/auth/request-code')
                .send({ phone_number: '+963991234567', channel: 'whatsapp', purpose: 'verify_phone' });

            expect(res.status).toBe(201);
            expect(res.body.data.resend_after_seconds).toBeUndefined();
        });

        it('REQ: returns raw OTP code in dev/test only when DEV_RETURN_OTP_CODE=true', async () => {
            process.env.DEV_RETURN_OTP_CODE = 'true';

            const testRes = await request(app)
                .post('/auth/request-code')
                .send({ phone_number: '+963991234567', channel: 'whatsapp', purpose: 'login' });

            expect(testRes.status).toBe(201);
            expect(testRes.body.data.code).toBe('123456');

            process.env.NODE_ENV = 'development';

            const devRes = await request(app)
                .post('/auth/request-code')
                .send({ phone_number: '+963991234567', channel: 'whatsapp', purpose: 'login' });

            expect(devRes.status).toBe(201);
            expect(devRes.body.data.code).toBe('123456');
        });

        it('REQ: does not return raw OTP code when DEV_RETURN_OTP_CODE is unset', async () => {
            const res = await request(app)
                .post('/auth/request-code')
                .send({ phone_number: '+963991234567', channel: 'whatsapp', purpose: 'login' });

            expect(res.status).toBe(201);
            expect(res.body.data).not.toHaveProperty('code');
        });

        it('REQ: never returns raw OTP code in production or prod even with DEV_RETURN_OTP_CODE=true', async () => {
            process.env.DEV_RETURN_OTP_CODE = 'true';
            process.env.NODE_ENV = 'production';

            const prodRes = await request(app)
                .post('/auth/request-code')
                .send({ phone_number: '+963991234567', channel: 'whatsapp', purpose: 'login' });

            expect(prodRes.status).toBe(201);
            expect(prodRes.body.data).not.toHaveProperty('code');

            process.env.NODE_ENV = 'prod';

            const shortProdRes = await request(app)
                .post('/auth/request-code')
                .send({ phone_number: '+963991234567', channel: 'whatsapp', purpose: 'login' });

            expect(shortProdRes.status).toBe(201);
            expect(shortProdRes.body.data).not.toHaveProperty('code');
        });

        it('REQ: does not return raw OTP code with DEV_RETURN_OTP_CODE=true when NODE_ENV is unset', async () => {
            authService.requestCode.mockResolvedValue({ ...MOCK_OTP_RESPONSE, code: 'sentinel-raw-code-xyz' });
            process.env.DEV_RETURN_OTP_CODE = 'true';
            delete process.env.NODE_ENV;

            const res = await request(app)
                .post('/auth/request-code')
                .send({ phone_number: '+963991234567', channel: 'whatsapp', purpose: 'login' });

            expect(res.status).toBe(201);
            expect(res.body.data.code).toBeUndefined();
            expect(JSON.stringify(res.body)).not.toContain('sentinel-raw-code-xyz');
        });

        it('REQ: does not return raw OTP code with DEV_RETURN_OTP_CODE=true when NODE_ENV=staging', async () => {
            authService.requestCode.mockResolvedValue({ ...MOCK_OTP_RESPONSE, code: 'sentinel-raw-code-xyz' });
            process.env.DEV_RETURN_OTP_CODE = 'true';
            process.env.NODE_ENV = 'staging';

            const res = await request(app)
                .post('/auth/request-code')
                .send({ phone_number: '+963991234567', channel: 'whatsapp', purpose: 'login' });

            expect(res.status).toBe(201);
            expect(res.body.data.code).toBeUndefined();
            expect(JSON.stringify(res.body)).not.toContain('sentinel-raw-code-xyz');
        });

        it('REQ: does not return raw OTP code with DEV_RETURN_OTP_CODE=true when NODE_ENV=qa', async () => {
            authService.requestCode.mockResolvedValue({ ...MOCK_OTP_RESPONSE, code: 'sentinel-raw-code-xyz' });
            process.env.DEV_RETURN_OTP_CODE = 'true';
            process.env.NODE_ENV = 'qa';

            const res = await request(app)
                .post('/auth/request-code')
                .send({ phone_number: '+963991234567', channel: 'whatsapp', purpose: 'login' });

            expect(res.status).toBe(201);
            expect(res.body.data.code).toBeUndefined();
            expect(JSON.stringify(res.body)).not.toContain('sentinel-raw-code-xyz');
        });

        it('REQ: does not return raw OTP code with DEV_RETURN_OTP_CODE=true when NODE_ENV is a typo', async () => {
            authService.requestCode.mockResolvedValue({ ...MOCK_OTP_RESPONSE, code: 'sentinel-raw-code-xyz' });
            process.env.DEV_RETURN_OTP_CODE = 'true';
            process.env.NODE_ENV = 'developmnt';

            const res = await request(app)
                .post('/auth/request-code')
                .send({ phone_number: '+963991234567', channel: 'whatsapp', purpose: 'login' });

            expect(res.status).toBe(201);
            expect(res.body.data.code).toBeUndefined();
            expect(JSON.stringify(res.body)).not.toContain('sentinel-raw-code-xyz');
        });

        it('REQ: accepts whatsapp channel on request-code success path', async () => {
            authService.requestCode.mockResolvedValue({
                ...MOCK_OTP_RESPONSE,
                otpRequest: {
                    ...MOCK_OTP_RESPONSE.otpRequest,
                    channel: 'whatsapp',
                },
            });

            const res = await request(app)
                .post('/auth/request-code')
                .send({ phone_number: '+963991234567', channel: 'whatsapp', purpose: 'login' });

            expect(res.status).toBe(201);
            expect(res.body).toMatchObject({
                message: 'otp_request_created',
                data: {
                    phone_number: '+963991234567',
                    channel: 'whatsapp',
                    purpose: 'login',
                },
            });
            expect(authService.requestCode).toHaveBeenCalledWith({
                phone_number: '+963991234567',
                channel: 'whatsapp',
                purpose: 'login',
                ip: expect.any(String),
            });
        });

        it('REQ: forwards phone_number, channel, purpose to service', async () => {
            await request(app)
                .post('/auth/request-code')
                .send({ phone_number: '+963991234567', channel: 'sms', purpose: 'login' });

            expect(authService.requestCode).toHaveBeenCalledWith({
                phone_number: '+963991234567',
                channel: 'sms',
                purpose: 'login',
                ip: expect.any(String),
            });
        });

        it('REQ: returns 500 on unexpected service error', async () => {
            authService.requestCode.mockRejectedValue(new Error('unexpected'));

            const res = await request(app)
                .post('/auth/request-code')
                .send({ phone_number: '+963991234567', channel: 'sms', purpose: 'login' });

            expect(res.status).toBe(500);
        });

        it('REQ: returns controlled 502 when Bird delivery fails', async () => {
            authService.requestCode.mockRejectedValue(new Error('bird_otp_send_failed'));

            const res = await request(app)
                .post('/auth/request-code')
                .send({ phone_number: '+963991234567', channel: 'whatsapp', purpose: 'login' });

            expect(res.status).toBe(502);
            expect(res.body).toEqual({ message: 'otp_delivery_failed' });
        });

        it('REQ: returns controlled 400 with no provider details when SMS delivery is unavailable', async () => {
            authService.requestCode.mockRejectedValue(new Error('otp_delivery_channel_unavailable'));

            const res = await request(app)
                .post('/auth/request-code')
                .send({ phone_number: '+963991234567', channel: 'sms', purpose: 'login' });

            expect(res.status).toBe(400);
            expect(res.body).toEqual({ message: 'otp_delivery_channel_unavailable' });
        });

        it('REQ: rejects voice channel with validation_failed', async () => {
            const res = await request(app)
                .post('/auth/request-code')
                .send({ phone_number: '+963991234567', channel: 'voice', purpose: 'login' });

            expect(res.status).toBe(400);
            expect(res.body).toMatchObject({
                message: 'validation_failed',
                errors: [
                    {
                        field: 'channel',
                        message_key: 'validation.channel_invalid',
                    },
                ],
            });
            expect(authService.requestCode).not.toHaveBeenCalled();
        });

        it('REQ: rejects missing phone_number with validation_failed', async () => {
            const res = await request(app)
                .post('/auth/request-code')
                .send({ channel: 'whatsapp', purpose: 'login' });

            expect(res.status).toBe(400);
            expect(res.body).toMatchObject({
                message: 'validation_failed',
                errors: [
                    {
                        field: 'phone_number',
                        message_key: 'validation.phone_number_invalid',
                    },
                ],
            });
            expect(authService.requestCode).not.toHaveBeenCalled();
        });

        it('REQ: rejects invalid phone_number with validation_failed', async () => {
            const res = await request(app)
                .post('/auth/request-code')
                .send({ phone_number: 'not-a-phone', channel: 'whatsapp', purpose: 'login' });

            expect(res.status).toBe(400);
            expect(res.body).toMatchObject({
                message: 'validation_failed',
                errors: [
                    {
                        field: 'phone_number',
                        message_key: 'validation.phone_number_invalid',
                    },
                ],
            });
            expect(authService.requestCode).not.toHaveBeenCalled();
        });

        it('REQ: rejects missing purpose with validation_failed', async () => {
            const res = await request(app)
                .post('/auth/request-code')
                .send({ phone_number: '+963991234567', channel: 'whatsapp' });

            expect(res.status).toBe(400);
            expect(res.body).toMatchObject({
                message: 'validation_failed',
                errors: [
                    {
                        field: 'purpose',
                        message_key: 'validation.otp_purpose_invalid',
                    },
                ],
            });
            expect(authService.requestCode).not.toHaveBeenCalled();
        });

        it('REQ: rejects invalid purpose with validation_failed', async () => {
            const res = await request(app)
                .post('/auth/request-code')
                .send({ phone_number: '+963991234567', channel: 'whatsapp', purpose: 'unknown' });

            expect(res.status).toBe(400);
            expect(res.body).toMatchObject({
                message: 'validation_failed',
                errors: [
                    {
                        field: 'purpose',
                        message_key: 'validation.otp_purpose_invalid',
                    },
                ],
            });
            expect(authService.requestCode).not.toHaveBeenCalled();
        });
    });

    // ─── POST /auth/verify-code ───────────────────────────────────────────

    describe('POST /auth/verify-code', () => {
        it('REQ: returns 200 with the access token and user on valid OTP; mobile callers (X-Client-Type=mobile) also receive a body refresh_token', async () => {
            const res = await request(app)
                .post('/auth/verify-code')
                .set('X-Client-Type', 'mobile')
                .send({ phone_number: '+963991234567', purpose: 'login', code: '123456' });

            expect(res.status).toBe(200);
            expect(res.body).toMatchObject({
                message: 'otp_verified',
                data: {
                    tokens: {
                        access_token: 'mock-access-token',
                        refresh_token: 'mock-refresh-token',
                    },
                    user: { phone_number: '+963991234567' },
                },
            });
        });

        it('REQ: omits body refresh_token for browser callers (no X-Client-Type header) — cookie-only refresh transport', async () => {
            const res = await request(app)
                .post('/auth/verify-code')
                .send({ phone_number: '+963991234567', purpose: 'login', code: '123456' });

            expect(res.status).toBe(200);
            expect(res.body.data.tokens).toEqual({ access_token: 'mock-access-token' });
            expect(JSON.stringify(res.body)).not.toContain('mock-refresh-token');
        });

        it('REQ: forwards phone_number, purpose, code to service on valid input', async () => {
            const res = await request(app)
                .post('/auth/verify-code')
                .send({ phone_number: '+963991234567', purpose: 'login', code: '123456' });

            expect(res.status).toBe(200);
            expect(authService.verifyCode).toHaveBeenCalledWith({
                phone_number: '+963991234567',
                purpose: 'login',
                code: '123456',
                ip: expect.any(String),
            });
        });

        it('REQ: rejects missing phone_number with validation_failed and does not call service', async () => {
            const res = await request(app)
                .post('/auth/verify-code')
                .send({ purpose: 'login', code: '123456' });

            expect(res.status).toBe(400);
            expect(res.body).toMatchObject({
                message: 'validation_failed',
                errors: [
                    { field: 'phone_number', message_key: 'validation.phone_number_invalid' },
                ],
            });
            expect(authService.verifyCode).not.toHaveBeenCalled();
        });

        it('REQ: rejects invalid phone_number with validation_failed and does not call service', async () => {
            const res = await request(app)
                .post('/auth/verify-code')
                .send({ phone_number: 'not-a-phone', purpose: 'login', code: '123456' });

            expect(res.status).toBe(400);
            expect(res.body).toMatchObject({
                message: 'validation_failed',
                errors: [
                    { field: 'phone_number', message_key: 'validation.phone_number_invalid' },
                ],
            });
            expect(authService.verifyCode).not.toHaveBeenCalled();
        });

        it('REQ: rejects array-shaped phone_number with validation_failed and does not call service', async () => {
            const res = await request(app)
                .post('/auth/verify-code')
                .send({ phone_number: ['+963991234567'], purpose: 'login', code: '123456' });

            expect(res.status).toBe(400);
            expect(res.body).toMatchObject({
                message: 'validation_failed',
                errors: [
                    { field: 'phone_number', message_key: 'validation.phone_number_invalid' },
                ],
            });
            expect(authService.verifyCode).not.toHaveBeenCalled();
        });

        it('REQ: rejects missing purpose with validation_failed and does not call service', async () => {
            const res = await request(app)
                .post('/auth/verify-code')
                .send({ phone_number: '+963991234567', code: '123456' });

            expect(res.status).toBe(400);
            expect(res.body).toMatchObject({
                message: 'validation_failed',
                errors: [
                    { field: 'purpose', message_key: 'validation.otp_purpose_invalid' },
                ],
            });
            expect(authService.verifyCode).not.toHaveBeenCalled();
        });

        it('REQ: rejects unsupported purpose with validation_failed and does not call service', async () => {
            const res = await request(app)
                .post('/auth/verify-code')
                .send({ phone_number: '+963991234567', purpose: 'totally_invalid', code: '123456' });

            expect(res.status).toBe(400);
            expect(res.body).toMatchObject({
                message: 'validation_failed',
                errors: [
                    { field: 'purpose', message_key: 'validation.otp_purpose_invalid' },
                ],
            });
            expect(authService.verifyCode).not.toHaveBeenCalled();
        });

        it('REQ: rejects array-shaped purpose with validation_failed and does not call service', async () => {
            const res = await request(app)
                .post('/auth/verify-code')
                .send({ phone_number: '+963991234567', purpose: ['login'], code: '123456' });

            expect(res.status).toBe(400);
            expect(res.body).toMatchObject({
                message: 'validation_failed',
                errors: [
                    { field: 'purpose', message_key: 'validation.otp_purpose_invalid' },
                ],
            });
            expect(authService.verifyCode).not.toHaveBeenCalled();
        });

        it('REQ: rejects missing code with validation_failed and does not call service', async () => {
            const res = await request(app)
                .post('/auth/verify-code')
                .send({ phone_number: '+963991234567', purpose: 'login' });

            expect(res.status).toBe(400);
            expect(res.body).toMatchObject({
                message: 'validation_failed',
                errors: [
                    { field: 'code', message_key: 'validation.otp_code_required' },
                ],
            });
            expect(authService.verifyCode).not.toHaveBeenCalled();
        });

        it('REQ: rejects non-string code with validation_failed and does not call service', async () => {
            const res = await request(app)
                .post('/auth/verify-code')
                .send({ phone_number: '+963991234567', purpose: 'login', code: { value: 1234 } });

            expect(res.status).toBe(400);
            expect(res.body).toMatchObject({
                message: 'validation_failed',
                errors: [
                    { field: 'code', message_key: 'validation.otp_code_required' },
                ],
            });
            expect(authService.verifyCode).not.toHaveBeenCalled();
        });

        it('REQ: rejects empty code with validation_failed and does not call service', async () => {
            const res = await request(app)
                .post('/auth/verify-code')
                .send({ phone_number: '+963991234567', purpose: 'login', code: '' });

            expect(res.status).toBe(400);
            expect(res.body).toMatchObject({
                message: 'validation_failed',
                errors: [
                    { field: 'code', message_key: 'validation.otp_code_required' },
                ],
            });
            expect(authService.verifyCode).not.toHaveBeenCalled();
        });

        it('REQ: collapses invalid_otp_code into the generic 401 auth.invalid_credentials response', async () => {
            authService.verifyCode.mockRejectedValue(new Error('invalid_otp_code'));

            const res = await request(app)
                .post('/auth/verify-code')
                .send({ phone_number: '+963991234567', purpose: 'login', code: 'wrong' });

            expect(res.status).toBe(401);
            expect(res.body).toEqual({
                message_key: 'auth.invalid_credentials',
                message: 'Invalid login details. Please check your phone number and code.',
            });
        });

        it('REQ: returns 400 with message_key on otp_max_attempts_reached', async () => {
            authService.verifyCode.mockRejectedValue(new Error('otp_max_attempts_reached'));

            const res = await request(app)
                .post('/auth/verify-code')
                .send({ phone_number: '+963991234567', purpose: 'login', code: '000000' });

            expect(res.status).toBe(400);
            expect(res.body.message_key).toBe('auth.otp_max_attempts_reached');
        });

        it('REQ: returns byte-identical 401 auth.invalid_credentials for user_not_found, invalid_otp_code, and no_account_access (SHA-54 no enumeration)', async () => {
            // SHA-54: an attacker probing /auth/verify-code must not be
            // able to distinguish unknown phone, wrong code, or no
            // account access by status code, message_key, or body shape.
            authService.verifyCode.mockRejectedValueOnce(new Error('user_not_found'));
            const unknownRes = await request(app)
                .post('/auth/verify-code')
                .send({ phone_number: '+963990000000', purpose: 'login', code: '123456' });

            authService.verifyCode.mockRejectedValueOnce(new Error('invalid_otp_code'));
            const wrongCodeRes = await request(app)
                .post('/auth/verify-code')
                .send({ phone_number: '+963991234567', purpose: 'login', code: '999999' });

            authService.verifyCode.mockRejectedValueOnce(new Error('no_account_access'));
            const noAccessRes = await request(app)
                .post('/auth/verify-code')
                .send({ phone_number: '+963991234567', purpose: 'login', code: '123456' });

            expect(unknownRes.status).toBe(401);
            expect(unknownRes.body).toEqual({
                message_key: 'auth.invalid_credentials',
                message: 'Invalid login details. Please check your phone number and code.',
            });
            expect(wrongCodeRes.status).toBe(unknownRes.status);
            expect(wrongCodeRes.body).toEqual(unknownRes.body);
            expect(noAccessRes.status).toBe(unknownRes.status);
            expect(noAccessRes.body).toEqual(unknownRes.body);
        });

        it('REQ: also collapses invalid_or_expired_otp into the same 401 auth.invalid_credentials response', async () => {
            authService.verifyCode.mockRejectedValue(new Error('invalid_or_expired_otp'));

            const res = await request(app)
                .post('/auth/verify-code')
                .send({ phone_number: '+963991234567', purpose: 'login', code: '123456' });

            expect(res.status).toBe(401);
            expect(res.body).toEqual({
                message_key: 'auth.invalid_credentials',
                message: 'Invalid login details. Please check your phone number and code.',
            });
        });

        it('REQ: resolves Arabic copy for auth.invalid_credentials when Accept-Language: ar', async () => {
            authService.verifyCode.mockRejectedValue(new Error('user_not_found'));

            const res = await request(app)
                .post('/auth/verify-code')
                .set('Accept-Language', 'ar')
                .send({ phone_number: '+963991234567', purpose: 'login', code: '123456' });

            expect(res.status).toBe(401);
            expect(res.body.message_key).toBe('auth.invalid_credentials');
            expect(res.body.message).toBe('بيانات تسجيل الدخول غير صحيحة. يرجى التحقق من رقم الهاتف والرمز.');
        });

        it('REQ: logs the internal reason and request id for each collapsed failure; never logs OTP code or phone', async () => {
            const warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => {});
            try {
                authService.verifyCode.mockRejectedValueOnce(new Error('user_not_found'));
                const r1 = await request(app)
                    .post('/auth/verify-code')
                    .send({ phone_number: '+963990000000', purpose: 'login', code: 'secret-otp-xyz' });

                authService.verifyCode.mockRejectedValueOnce(new Error('invalid_otp_code'));
                const r2 = await request(app)
                    .post('/auth/verify-code')
                    .send({ phone_number: '+963991234567', purpose: 'login', code: 'secret-otp-xyz' });

                authService.verifyCode.mockRejectedValueOnce(new Error('no_account_access'));
                const r3 = await request(app)
                    .post('/auth/verify-code')
                    .send({ phone_number: '+963991234567', purpose: 'login', code: 'secret-otp-xyz' });

                const reasonsLogged = warnSpy.mock.calls
                    .map((call) => JSON.stringify(call))
                    .filter((entry) => entry.includes('auth.verify-code'));

                expect(reasonsLogged.length).toBeGreaterThanOrEqual(3);
                const joined = reasonsLogged.join('\n');
                expect(joined).toContain('user_not_found');
                expect(joined).toContain('invalid_otp_code');
                expect(joined).toContain('no_account_access');

                // Internal-reason logs must carry a correlation id so
                // operators can match the log to the response.
                expect(joined).toMatch(/request_id|x-request-id|X-Request-Id|reqId/);
                // Each response must expose the same id on the header.
                expect(r1.headers['x-request-id']).toBeTruthy();
                expect(r2.headers['x-request-id']).toBeTruthy();
                expect(r3.headers['x-request-id']).toBeTruthy();

                // The OTP code and the raw phone number must never leak
                // into the collapsed-failure logs.
                expect(joined).not.toContain('secret-otp-xyz');
                expect(joined).not.toContain('+963990000000');
                expect(joined).not.toContain('+963991234567');
            } finally {
                warnSpy.mockRestore();
            }
        });

        it('REQ: returns 500 generic on an unhandled service error (no raw message echo)', async () => {
            authService.verifyCode.mockRejectedValue(new Error('OTP_HASH_PEPPER is not configured.'));

            const res = await request(app)
                .post('/auth/verify-code')
                .send({ phone_number: '+963991234567', purpose: 'login', code: '123456' });

            expect(res.status).toBe(500);
            expect(res.body).toEqual({ message: 'internal_server_error' });
            expect(res.body.message).not.toContain('OTP_HASH_PEPPER');
        });

        it('REQ: collapses no_account_access into the generic 401 auth.invalid_credentials response (SHA-54)', async () => {
            authService.verifyCode.mockRejectedValue(new Error('no_account_access'));

            const res = await request(app)
                .post('/auth/verify-code')
                .send({ phone_number: '+963991234567', purpose: 'login', code: '123456' });

            expect(res.status).toBe(401);
            expect(res.body).toEqual({
                message_key: 'auth.invalid_credentials',
                message: 'Invalid login details. Please check your phone number and code.',
            });
        });

        it('REQ: returns 503 and does not call service when req.ip is missing (SHA-50 P1-10)', async () => {
            const ipMissingApp = buildAppWithoutIp();

            const res = await request(ipMissingApp)
                .post('/auth/verify-code')
                .send({ phone_number: '+963991234567', purpose: 'login', code: '123456' });

            expect(res.status).toBe(503);
            expect(res.body.message_key).toBe('auth.temporarily_unavailable');
            expect(authService.verifyCode).not.toHaveBeenCalled();
        });
    });

    describe('POST /auth/request-code (SHA-50 fail-closed)', () => {
        it('REQ: returns 503 and does not call service when req.ip is missing (SHA-50 P1-10)', async () => {
            const ipMissingApp = buildAppWithoutIp();

            const res = await request(ipMissingApp)
                .post('/auth/request-code')
                .send({ phone_number: '+963991234567', channel: 'whatsapp', purpose: 'login' });

            expect(res.status).toBe(503);
            expect(res.body.message_key).toBe('auth.temporarily_unavailable');
            expect(authService.requestCode).not.toHaveBeenCalled();
        });

        it('REQ: returns 400 with message_key when verify-code hits unsupported channel error', async () => {
            authService.verifyCode.mockRejectedValue(new Error('validation.channel_invalid'));

            const res = await request(app)
                .post('/auth/verify-code')
                .send({ phone_number: '+963991234567', purpose: 'login', code: '123456' });

            expect(res.status).toBe(400);
            expect(res.body).toMatchObject({
                message_key: 'validation.channel_invalid',
                message: 'Invalid OTP channel',
            });
        });
    });

    // ─── SHA-50 Fix 01: locale resolution for new auth response keys ──────
    //
    // Translation Ownership Laws require backend-owned response messages
    // to resolve readable copy server-side using the request locale
    // (Accept-Language). These tests pin the contract for the two new
    // SHA-50 message keys.

    describe('SHA-50 localized backend response messages', () => {
        describe('auth.too_many_attempts', () => {
            it('REQ: resolves English copy when Accept-Language is missing', async () => {
                authService.verifyCode.mockRejectedValue(new Error('too_many_attempts:42'));

                const res = await request(app)
                    .post('/auth/verify-code')
                    .send({ phone_number: '+963991234567', purpose: 'login', code: '123456' });

                expect(res.status).toBe(429);
                expect(res.headers['retry-after']).toBe('42');
                expect(res.body.message_key).toBe('auth.too_many_attempts');
                expect(res.body.message).toBe('Too many attempts. Please wait and try again.');
                expect(res.body.retry_after_seconds).toBe(42);
            });

            it('REQ: resolves Arabic copy when Accept-Language: ar', async () => {
                authService.verifyCode.mockRejectedValue(new Error('too_many_attempts:42'));

                const res = await request(app)
                    .post('/auth/verify-code')
                    .set('Accept-Language', 'ar')
                    .send({ phone_number: '+963991234567', purpose: 'login', code: '123456' });

                expect(res.status).toBe(429);
                expect(res.body.message_key).toBe('auth.too_many_attempts');
                expect(res.body.message).toBe('عدد محاولات كبير. يرجى الانتظار ثم المحاولة مجدداً.');
            });

            it('REQ: also localizes on request-code (Arabic)', async () => {
                authService.requestCode.mockRejectedValue(new Error('too_many_attempts:60'));

                const res = await request(app)
                    .post('/auth/request-code')
                    .set('Accept-Language', 'ar')
                    .send({ phone_number: '+963991234567', channel: 'whatsapp', purpose: 'login' });

                expect(res.status).toBe(429);
                expect(res.body.message).toBe('عدد محاولات كبير. يرجى الانتظار ثم المحاولة مجدداً.');
            });
        });

        describe('auth.resend_cooldown', () => {
            it('REQ: login resend cooldown returns a distinct 429 with Retry-After (English)', async () => {
                authService.requestCode.mockRejectedValue(new Error('resend_cooldown:45'));

                const res = await request(app)
                    .post('/auth/request-code')
                    .send({ phone_number: '+963991234567', channel: 'whatsapp', purpose: 'login' });

                expect(res.status).toBe(429);
                expect(res.headers['retry-after']).toBe('45');
                expect(res.body.message_key).toBe('auth.resend_cooldown');
                expect(res.body.message).toBe('A code was already sent. You can request another one shortly.');
                expect(res.body.retry_after_seconds).toBe(45);
            });

            it('REQ: localizes the resend cooldown copy (Arabic)', async () => {
                authService.requestCode.mockRejectedValue(new Error('resend_cooldown:45'));

                const res = await request(app)
                    .post('/auth/request-code')
                    .set('Accept-Language', 'ar')
                    .send({ phone_number: '+963991234567', channel: 'whatsapp', purpose: 'login' });

                expect(res.status).toBe(429);
                expect(res.body.message_key).toBe('auth.resend_cooldown');
                expect(res.body.message).toBe('تم إرسال رمز بالفعل. يمكنك طلب رمز آخر بعد قليل.');
            });
        });

        describe('auth.temporarily_unavailable', () => {
            it('REQ: resolves English copy when Accept-Language is missing', async () => {
                authService.verifyCode.mockRejectedValue(new Error('rate_limit_unavailable'));

                const res = await request(app)
                    .post('/auth/verify-code')
                    .send({ phone_number: '+963991234567', purpose: 'login', code: '123456' });

                expect(res.status).toBe(503);
                expect(res.headers['retry-after']).toBeUndefined();
                expect(res.body.message_key).toBe('auth.temporarily_unavailable');
                expect(res.body.message).toBe('Authentication is temporarily unavailable. Please try again shortly.');
            });

            it('REQ: resolves Arabic copy when Accept-Language: ar', async () => {
                authService.verifyCode.mockRejectedValue(new Error('rate_limit_unavailable'));

                const res = await request(app)
                    .post('/auth/verify-code')
                    .set('Accept-Language', 'ar')
                    .send({ phone_number: '+963991234567', purpose: 'login', code: '123456' });

                expect(res.status).toBe(503);
                expect(res.body.message_key).toBe('auth.temporarily_unavailable');
                expect(res.body.message).toBe('خدمة المصادقة غير متاحة مؤقتاً. يرجى المحاولة بعد قليل.');
            });

            it('REQ: localized for the missing-ip 503 branch (Arabic)', async () => {
                const ipMissingApp = buildAppWithoutIp();

                const res = await request(ipMissingApp)
                    .post('/auth/verify-code')
                    .set('Accept-Language', 'ar')
                    .send({ phone_number: '+963991234567', purpose: 'login', code: '123456' });

                expect(res.status).toBe(503);
                expect(res.body.message_key).toBe('auth.temporarily_unavailable');
                expect(res.body.message).toBe('خدمة المصادقة غير متاحة مؤقتاً. يرجى المحاولة بعد قليل.');
            });

            it('REQ: prefers a supported locale from a multi-tag Accept-Language list', async () => {
                authService.verifyCode.mockRejectedValue(new Error('rate_limit_unavailable'));

                const res = await request(app)
                    .post('/auth/verify-code')
                    .set('Accept-Language', 'fr-FR,ar;q=0.8,en;q=0.5')
                    .send({ phone_number: '+963991234567', purpose: 'login', code: '123456' });

                expect(res.status).toBe(503);
                expect(res.body.message).toBe('خدمة المصادقة غير متاحة مؤقتاً. يرجى المحاولة بعد قليل.');
            });
        });
    });

    // ─── GET /auth/me ─────────────────────────────────────────────────────

    describe('GET /auth/me', () => {
        it('REQ: returns 200 with user data when authenticated', async () => {
            const res = await request(app)
                .get('/auth/me')
                .set('Authorization', 'Bearer mock-token');

            expect(res.status).toBe(200);
            expect(res.body).toMatchObject({ message: 'me' });
            expect(authService.getMe).toHaveBeenCalledWith({ user_id: 'test-user-id', locale: 'en' });
        });

        it('REQ: emits the membership-first contract: user, memberships, active_membership', async () => {
            const res = await request(app)
                .get('/auth/me')
                .set('Authorization', 'Bearer mock-token');

            expect(res.status).toBe(200);
            expect(res.body).toEqual({
                message: 'me',
                data: MOCK_ME_RESPONSE,
            });

            expect(res.body.data).toHaveProperty('memberships');
            expect(res.body.data).toHaveProperty('active_membership');
            expect(Array.isArray(res.body.data.memberships)).toBe(true);
            expect(res.body.data.memberships[0]).toMatchObject({
                id: 'membership-id-1',
                account: { id: 'account-id-1', account_type: 'logistics' },
                role: 'admin',
                is_active: true,
            });
        });

        it('REQ: response does not expose accounts, active_account, or top-level roles', async () => {
            const res = await request(app)
                .get('/auth/me')
                .set('Authorization', 'Bearer mock-token');

            expect(res.status).toBe(200);
            expect(res.body.data).not.toHaveProperty('accounts');
            expect(res.body.data).not.toHaveProperty('active_account');
            expect(res.body.data).not.toHaveProperty('roles');
        });

        it('REQ: identity rejection (user_not_found) returns 401 auth.user_not_found (SHA-60)', async () => {
            authService.getMe.mockRejectedValue(new Error('user_not_found'));

            const res = await request(app)
                .get('/auth/me')
                .set('Authorization', 'Bearer mock-token');

            expect(res.status).toBe(401);
            expect(res.body).toEqual({
                message_key: 'auth.user_not_found',
                message: 'Your session has expired. Please log in again.',
            });
        });

        it('REQ: identity rejection (user_not_found) returns Arabic copy when Accept-Language: ar (SHA-60)', async () => {
            authService.getMe.mockRejectedValue(new Error('user_not_found'));

            const res = await request(app)
                .get('/auth/me')
                .set('Authorization', 'Bearer mock-token')
                .set('Accept-Language', 'ar');

            expect(res.status).toBe(401);
            expect(res.body).toEqual({
                message_key: 'auth.user_not_found',
                message: 'انتهت صلاحية جلستك. يرجى تسجيل الدخول مرة أخرى.',
            });
        });

        it('REQ: unknown getMe errors return generic 500 without leaking the raw error message (SHA-54)', async () => {
            authService.getMe.mockRejectedValue(new Error('mongo_pool_exhausted: internal detail'));

            const res = await request(app)
                .get('/auth/me')
                .set('Authorization', 'Bearer mock-token');

            expect(res.status).toBe(500);
            expect(res.body).toEqual({ message: 'internal_server_error' });
            expect(JSON.stringify(res.body)).not.toContain('mongo_pool_exhausted');
        });
    });

    // ─── POST /auth/refresh ───────────────────────────────────────────────

    describe('POST /auth/refresh', () => {
        it('REQ: returns 200 with a new access token on a valid refresh token', async () => {
            sessionsService.refreshAccessToken.mockResolvedValue({ accessToken: 'fresh-access-token' });

            const res = await request(app)
                .post('/auth/refresh')
                .send({ refresh_token: 'valid-refresh-token' });

            expect(res.status).toBe(200);
            expect(res.body).toEqual({
                message: 'token_refreshed',
                data: { access_token: 'fresh-access-token' },
            });
            expect(sessionsService.refreshAccessToken).toHaveBeenCalledWith('valid-refresh-token', expect.any(Object));
        });

        it('REQ: with rotation off, the service returns only an access token and the body omits refresh_token entirely', async () => {
            sessionsService.refreshAccessToken.mockResolvedValue({ accessToken: 'fresh-access-token' });

            const res = await request(app)
                .post('/auth/refresh')
                .send({ refresh_token: 'valid-refresh-token' });

            expect(res.status).toBe(200);
            expect(res.body.data).not.toHaveProperty('refresh_token');
            expect(JSON.stringify(res.body)).not.toContain('refresh_token');
        });

        it('REQ: with rotation on, a browser caller (no X-Client-Type) still gets only access_token in the body — rotated refresh stays in the cookie', async () => {
            sessionsService.refreshAccessToken.mockResolvedValue({
                accessToken: 'fresh-access-token',
                refreshToken: 'rotated-refresh-token',
            });

            const res = await request(app)
                .post('/auth/refresh')
                .send({ refresh_token: 'valid-refresh-token' });

            expect(res.status).toBe(200);
            expect(res.body.data).toEqual({ access_token: 'fresh-access-token' });
            expect(JSON.stringify(res.body)).not.toContain('rotated-refresh-token');
        });

        it('REQ: with rotation on and X-Client-Type=mobile, the body includes refresh_token (parity with verify-code mobile gating)', async () => {
            sessionsService.refreshAccessToken.mockResolvedValue({
                accessToken: 'fresh-access-token',
                refreshToken: 'rotated-refresh-token',
            });

            const res = await request(app)
                .post('/auth/refresh')
                .set('X-Client-Type', 'mobile')
                .send({ refresh_token: 'valid-refresh-token' });

            expect(res.status).toBe(200);
            expect(res.body.data).toEqual({
                access_token: 'fresh-access-token',
                refresh_token: 'rotated-refresh-token',
            });
        });

        it('REQ: with rotation on and X-Client-Type set to anything other than the literal "mobile", body refresh_token stays omitted', async () => {
            sessionsService.refreshAccessToken.mockResolvedValue({
                accessToken: 'fresh-access-token',
                refreshToken: 'rotated-refresh-token',
            });

            for (const value of ['MOBILE', 'browser', 'web', 'mobile-app', '']) {
                const res = await request(app)
                    .post('/auth/refresh')
                    .set('X-Client-Type', value)
                    .send({ refresh_token: 'valid-refresh-token' });

                expect(res.status).toBe(200);
                expect(res.body.data.refresh_token).toBeUndefined();
            }
        });

        it('REQ: returns 401 with auth.invalid_or_expired_token when the refresh token is invalid', async () => {
            sessionsService.refreshAccessToken.mockRejectedValue(new Error('invalid_refresh_token'));

            const res = await request(app)
                .post('/auth/refresh')
                .send({ refresh_token: 'unknown-or-revoked-token' });

            expect(res.status).toBe(401);
            expect(res.body).toMatchObject({
                message_key: 'auth.invalid_or_expired_token',
                message: 'Your session has expired. Please log in again.',
            });
        });

        it('REQ: rejects missing refresh_token with validation_failed and does not call the service', async () => {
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

        it('REQ: rejects non-string refresh_token with validation_failed and does not call the service', async () => {
            const res = await request(app)
                .post('/auth/refresh')
                .send({ refresh_token: { value: 'token' } });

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

    // ─── POST /auth/logout ────────────────────────────────────────────────

    describe('POST /auth/logout', () => {
        it('REQ: returns 200 logged_out and revokes through the bound flow on a known refresh token (transition mode, no bearer)', async () => {
            sessionsService.revokeSessionBound.mockResolvedValue({ outcome: 'revoked' });

            const res = await request(app)
                .post('/auth/logout')
                .send({ refresh_token: 'valid-refresh-token' });

            expect(res.status).toBe(200);
            expect(res.body).toEqual({ message: 'logged_out' });
            // SHA-51: revocation goes through the load-then-revoke-by-id
            // path, even when no Authorization bearer is attached.
            expect(sessionsService.revokeSessionBound).toHaveBeenCalledTimes(1);
            const callArg = sessionsService.revokeSessionBound.mock.calls[0][0];
            expect(callArg.refreshToken).toBe('valid-refresh-token');
            // Transition-mode refresh-only logout does NOT bind ownership.
            expect(callArg.assertOwnership).toBeUndefined();
        });

        it('REQ: returns 200 logged_out for an unknown refresh token (idempotent)', async () => {
            sessionsService.revokeSessionBound.mockResolvedValue({ outcome: 'no_session' });

            const res = await request(app)
                .post('/auth/logout')
                .send({ refresh_token: 'unknown-token' });

            expect(res.status).toBe(200);
            expect(res.body).toEqual({ message: 'logged_out' });
        });

        it('REQ: returns 200 logged_out for an already-revoked refresh token (idempotent)', async () => {
            sessionsService.revokeSessionBound.mockResolvedValue({ outcome: 'no_session' });

            const res = await request(app)
                .post('/auth/logout')
                .send({ refresh_token: 'already-revoked-token' });

            expect(res.status).toBe(200);
            expect(res.body).toEqual({ message: 'logged_out' });
        });

        it('REQ: rejects missing refresh_token with validation_failed and does not call the service', async () => {
            const res = await request(app).post('/auth/logout').send({});

            expect(res.status).toBe(400);
            expect(res.body).toMatchObject({
                message: 'validation_failed',
                errors: [
                    { field: 'refresh_token', message_key: 'validation.refresh_token_required' },
                ],
            });
            expect(sessionsService.revokeSessionBound).not.toHaveBeenCalled();
        });

        it('REQ: rejects non-string refresh_token with validation_failed and does not call the service', async () => {
            const res = await request(app)
                .post('/auth/logout')
                .send({ refresh_token: 12345 });

            expect(res.status).toBe(400);
            expect(res.body).toMatchObject({
                message: 'validation_failed',
                errors: [
                    { field: 'refresh_token', message_key: 'validation.refresh_token_required' },
                ],
            });
            expect(sessionsService.revokeSessionBound).not.toHaveBeenCalled();
        });
    });
});
