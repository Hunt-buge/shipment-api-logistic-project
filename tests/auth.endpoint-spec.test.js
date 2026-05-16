const express = require('express');
const request = require('supertest');

jest.mock('../src/modules/auth/auth.service', () => ({
    requestCode: jest.fn(),
    verifyCode: jest.fn(),
    getMe: jest.fn(),
}));

jest.mock('../src/middleware/auth.middleware', () => (req, res, next) => {
    req.user = { user_id: 'test-user-id' };
    next();
});

const authService = require('../src/modules/auth/auth.service');
const authRoutes = require('../src/modules/auth/auth.routes');

function buildApp() {
    const app = express();
    app.use(express.json());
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
    user: { id: 'user-id-123', phone_number: '+963991234567' },
    accounts: [],
    active_account: null,
};

describe('Auth endpoint requirements (spec suite)', () => {
    let app;

    beforeEach(() => {
        app = buildApp();
        jest.clearAllMocks();
        authService.requestCode.mockResolvedValue(MOCK_OTP_RESPONSE);
        authService.verifyCode.mockResolvedValue(MOCK_VERIFY_RESPONSE);
        authService.getMe.mockResolvedValue(MOCK_ME_RESPONSE);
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
            });
        });

        it('REQ: returns 500 on unexpected service error', async () => {
            authService.requestCode.mockRejectedValue(new Error('unexpected'));

            const res = await request(app)
                .post('/auth/request-code')
                .send({ phone_number: '+963991234567', channel: 'sms', purpose: 'login' });

            expect(res.status).toBe(500);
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
    });

    // ─── POST /auth/verify-code ───────────────────────────────────────────

    describe('POST /auth/verify-code', () => {
        it('REQ: returns 200 with tokens and user on valid OTP', async () => {
            const res = await request(app)
                .post('/auth/verify-code')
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

        it('REQ: forwards phone_number, purpose, code to service on valid input', async () => {
            const res = await request(app)
                .post('/auth/verify-code')
                .send({ phone_number: '+963991234567', purpose: 'login', code: '123456' });

            expect(res.status).toBe(200);
            expect(authService.verifyCode).toHaveBeenCalledWith({
                phone_number: '+963991234567',
                purpose: 'login',
                code: '123456',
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

        it('REQ: returns 400 with message_key on invalid_otp_code', async () => {
            authService.verifyCode.mockRejectedValue(new Error('invalid_otp_code'));

            const res = await request(app)
                .post('/auth/verify-code')
                .send({ phone_number: '+963991234567', purpose: 'login', code: 'wrong' });

            expect(res.status).toBe(400);
            expect(res.body.message_key).toBe('auth.invalid_otp_code');
        });

        it('REQ: returns 400 with message_key on otp_max_attempts_reached', async () => {
            authService.verifyCode.mockRejectedValue(new Error('otp_max_attempts_reached'));

            const res = await request(app)
                .post('/auth/verify-code')
                .send({ phone_number: '+963991234567', purpose: 'login', code: '000000' });

            expect(res.status).toBe(400);
            expect(res.body.message_key).toBe('auth.otp_max_attempts_reached');
        });

        it('REQ: returns 403 with message_key when user not found', async () => {
            authService.verifyCode.mockRejectedValue(new Error('user_not_found'));

            const res = await request(app)
                .post('/auth/verify-code')
                .send({ phone_number: '+963990000000', purpose: 'login', code: '123456' });

            expect(res.status).toBe(403);
            expect(res.body.message_key).toBe('auth.user_not_found');
        });

        it('REQ: returns 403 with message_key when user has no account access', async () => {
            authService.verifyCode.mockRejectedValue(new Error('no_account_access'));

            const res = await request(app)
                .post('/auth/verify-code')
                .send({ phone_number: '+963991234567', purpose: 'login', code: '123456' });

            expect(res.status).toBe(403);
            expect(res.body.message_key).toBe('auth.no_account_access');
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

    // ─── GET /auth/me ─────────────────────────────────────────────────────

    describe('GET /auth/me', () => {
        it('REQ: returns 200 with user data when authenticated', async () => {
            const res = await request(app)
                .get('/auth/me')
                .set('Authorization', 'Bearer mock-token');

            expect(res.status).toBe(200);
            expect(res.body).toMatchObject({ message: 'me' });
            expect(authService.getMe).toHaveBeenCalledWith({ user_id: 'test-user-id' });
        });
    });
});
