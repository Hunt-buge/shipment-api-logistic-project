jest.mock('ioredis', () => require('ioredis-mock'));

jest.mock('../src/modules/otp_requests/otp_requests.service', () => ({
    createOtpRequest: jest.fn(),
    verifyOtp: jest.fn(),
    invalidateOtpRequest: jest.fn(),
}));

jest.mock('../src/modules/users/users.service', () => ({
    getUserByPhoneNumber: jest.fn(),
    markPhoneAsVerified: jest.fn(),
    getUserById: jest.fn(),
}));

jest.mock('../src/modules/sessions/sessions.service', () => ({
    createSession: jest.fn(),
}));

jest.mock('../src/modules/user_roles/user_roles.service', () => ({
    getUserAccountsWithRoles: jest.fn(),
}));

jest.mock('../src/modules/contacts/contacts.service', () => ({
    linkVerifiedUserToContactsByPhone: jest.fn().mockResolvedValue({ matched_count: 0, modified_count: 0 }),
}));

jest.mock('../src/utils/jwt', () => ({
    generateAccessToken: jest.fn(),
}));

const { flushTestRedis } = require('./helpers/redisMock');
const authService = require('../src/modules/auth/auth.service');
const otpRequestsService = require('../src/modules/otp_requests/otp_requests.service');
const usersService = require('../src/modules/users/users.service');
const sessionsService = require('../src/modules/sessions/sessions.service');
const userRolesService = require('../src/modules/user_roles/user_roles.service');
const { generateAccessToken } = require('../src/utils/jwt');
const { getRedisClient } = require('../src/config/redis');

const PHONE = '+963991234567';
const IP = '203.0.113.7';
const KEYS = authService._testing;

const USER = { _id: 'user-1', phone_number: PHONE, is_active: true };

function setupSuccessfulDeps() {
    usersService.getUserByPhoneNumber.mockResolvedValue(USER);
    usersService.markPhoneAsVerified.mockResolvedValue(USER);
    userRolesService.getUserAccountsWithRoles.mockResolvedValue([
        { account: { _id: 'a1', is_active: true }, role: 'admin' },
    ]);
    sessionsService.createSession.mockResolvedValue({
        session: { _id: 's1' },
        refreshToken: 'r',
    });
    generateAccessToken.mockReturnValue('a');
}

function tooManyAttemptsSeconds(err) {
    expect(err.message).toMatch(/^too_many_attempts:/);
    return Number(err.message.split(':')[1]);
}

function verifyArgs(overrides = {}) {
    return {
        phone_number: PHONE,
        purpose: 'login',
        code: '0000',
        ip: IP,
        ...overrides,
    };
}

describe('failed-verify lockout — counted error set (SHA-50 P0-2)', () => {
    beforeEach(async () => {
        jest.clearAllMocks();
        await flushTestRedis();
        delete process.env.DEV_OTP_BYPASS_ENABLED;
        delete process.env.DEV_OTP_BYPASS_CODE;
        delete process.env.NODE_ENV;
        setupSuccessfulDeps();
    });

    it('10 invalid_otp_code failures trigger lockout', async () => {
        otpRequestsService.verifyOtp.mockRejectedValue(new Error('invalid_otp_code'));

        for (let i = 0; i < KEYS.VERIFY_FAIL_LIMIT - 1; i++) {
            await expect(authService.verifyCode(verifyArgs())).rejects.toThrow('invalid_otp_code');
        }

        let captured;
        try {
            await authService.verifyCode(verifyArgs());
        } catch (err) {
            captured = err;
        }
        expect(captured).toBeDefined();
        expect(tooManyAttemptsSeconds(captured)).toBe(KEYS.VERIFY_LOCKOUT_SECONDS);
    });

    it('10 otp_max_attempts_reached failures trigger lockout', async () => {
        otpRequestsService.verifyOtp.mockRejectedValue(new Error('otp_max_attempts_reached'));

        for (let i = 0; i < KEYS.VERIFY_FAIL_LIMIT - 1; i++) {
            await expect(authService.verifyCode(verifyArgs())).rejects.toThrow('otp_max_attempts_reached');
        }
        await expect(authService.verifyCode(verifyArgs())).rejects.toThrow(/^too_many_attempts:/);
    });

    it('does NOT count user_not_found toward lockout — unregistered phones cannot be locked', async () => {
        usersService.getUserByPhoneNumber.mockResolvedValue(null);

        // Twice the limit's worth of attempts; counter must stay at 0.
        for (let i = 0; i < KEYS.VERIFY_FAIL_LIMIT * 2; i++) {
            await expect(authService.verifyCode(verifyArgs())).rejects.toThrow('user_not_found');
        }

        const count = await getRedisClient().zcard(KEYS.verifyFailKey(PHONE));
        expect(count).toBe(0);
    });

    it('does NOT count invalid_or_expired_otp toward lockout', async () => {
        otpRequestsService.verifyOtp.mockRejectedValue(new Error('invalid_or_expired_otp'));

        for (let i = 0; i < KEYS.VERIFY_FAIL_LIMIT * 2; i++) {
            await expect(authService.verifyCode(verifyArgs())).rejects.toThrow('invalid_or_expired_otp');
        }

        const count = await getRedisClient().zcard(KEYS.verifyFailKey(PHONE));
        expect(count).toBe(0);
    });

    it('does NOT count validation.phone_number_invalid toward lockout', async () => {
        for (let i = 0; i < KEYS.VERIFY_FAIL_LIMIT + 5; i++) {
            await expect(
                authService.verifyCode(verifyArgs({ phone_number: 'garbage' }))
            ).rejects.toThrow('validation.phone_number_invalid');
        }

        const count = await getRedisClient().zcard(KEYS.verifyFailKey(PHONE));
        expect(count).toBe(0);
    });
});

describe('failed-verify lockout — counter reset on trigger (SHA-50 P0-1)', () => {
    beforeEach(async () => {
        jest.clearAllMocks();
        await flushTestRedis();
        delete process.env.DEV_OTP_BYPASS_ENABLED;
        delete process.env.DEV_OTP_BYPASS_CODE;
        delete process.env.NODE_ENV;
        setupSuccessfulDeps();
        otpRequestsService.verifyOtp.mockRejectedValue(new Error('invalid_otp_code'));
    });

    it('clears the failed-verify counter when lockout fires', async () => {
        for (let i = 0; i < KEYS.VERIFY_FAIL_LIMIT - 1; i++) {
            await expect(authService.verifyCode(verifyArgs())).rejects.toThrow('invalid_otp_code');
        }
        await expect(authService.verifyCode(verifyArgs())).rejects.toThrow(/^too_many_attempts:/);

        const failCount = await getRedisClient().zcard(KEYS.verifyFailKey(PHONE));
        expect(failCount).toBe(0);
    });

    it('after the lock expires, one failure does not immediately re-lock', async () => {
        // Trigger lockout.
        for (let i = 0; i < KEYS.VERIFY_FAIL_LIMIT; i++) {
            await expect(authService.verifyCode(verifyArgs())).rejects.toThrow(/invalid_otp_code|too_many_attempts/);
        }

        // Counter should be cleared (verified above). Simulate lock
        // expiry by deleting the lock key directly.
        await getRedisClient().del(KEYS.verifyLockKey(PHONE));

        // One more failure post-expiry. Since the counter is at 0, this
        // should produce the original error, NOT another lockout.
        await expect(authService.verifyCode(verifyArgs())).rejects.toThrow('invalid_otp_code');

        const stillLocked = await getRedisClient().exists(KEYS.verifyLockKey(PHONE));
        expect(stillLocked).toBe(0);
    });
});

describe('failed-verify lockout — success clears counter', () => {
    beforeEach(async () => {
        jest.clearAllMocks();
        await flushTestRedis();
        delete process.env.DEV_OTP_BYPASS_ENABLED;
        delete process.env.DEV_OTP_BYPASS_CODE;
        delete process.env.NODE_ENV;
        setupSuccessfulDeps();
    });

    it('clears the failed-verify counter on a successful real (non-bypass) verify', async () => {
        otpRequestsService.verifyOtp.mockRejectedValueOnce(new Error('invalid_otp_code'));
        otpRequestsService.verifyOtp.mockRejectedValueOnce(new Error('invalid_otp_code'));

        await expect(authService.verifyCode(verifyArgs())).rejects.toThrow('invalid_otp_code');
        await expect(authService.verifyCode(verifyArgs())).rejects.toThrow('invalid_otp_code');

        const midCount = await getRedisClient().zcard(KEYS.verifyFailKey(PHONE));
        expect(midCount).toBe(2);

        otpRequestsService.verifyOtp.mockResolvedValue({ channel: 'whatsapp' });
        await authService.verifyCode(verifyArgs({ code: '1234' }));

        const after = await getRedisClient().zcard(KEYS.verifyFailKey(PHONE));
        expect(after).toBe(0);
    });
});

describe('dev-bypass skips limiter and lockout, then clears counter on success', () => {
    const BYPASS_CODE = 'dev-bypass-1234';

    beforeEach(async () => {
        jest.clearAllMocks();
        await flushTestRedis();
        process.env.DEV_OTP_BYPASS_ENABLED = 'true';
        process.env.DEV_OTP_BYPASS_CODE = BYPASS_CODE;
        process.env.NODE_ENV = 'development';
        setupSuccessfulDeps();
    });

    afterEach(() => {
        delete process.env.DEV_OTP_BYPASS_ENABLED;
        delete process.env.DEV_OTP_BYPASS_CODE;
        delete process.env.NODE_ENV;
    });

    it('does not consume the per-phone or per-IP verify limiter when bypass code is used', async () => {
        // No `ip` needed because dev-bypass skips the ip-required check.
        await authService.verifyCode({
            phone_number: PHONE,
            purpose: 'login',
            code: BYPASS_CODE,
        });

        const phoneLimitCount = await getRedisClient().zcard(KEYS.verifyPhoneKey(PHONE));
        const ipLimitCount = await getRedisClient().zcard(KEYS.verifyIpKey(IP));
        expect(phoneLimitCount).toBe(0);
        expect(ipLimitCount).toBe(0);
    });

    it('bypasses an existing lockout entirely', async () => {
        await getRedisClient().set(KEYS.verifyLockKey(PHONE), '1', 'EX', KEYS.VERIFY_LOCKOUT_SECONDS);

        await authService.verifyCode({
            phone_number: PHONE,
            purpose: 'login',
            code: BYPASS_CODE,
        });
    });

    it('clears the failed-verify counter on successful bypass verify', async () => {
        const client = getRedisClient();
        await client.zadd(KEYS.verifyFailKey(PHONE), Date.now(), 'fake-fail-1');
        await client.zadd(KEYS.verifyFailKey(PHONE), Date.now(), 'fake-fail-2');

        await authService.verifyCode({
            phone_number: PHONE,
            purpose: 'login',
            code: BYPASS_CODE,
        });

        const after = await client.zcard(KEYS.verifyFailKey(PHONE));
        expect(after).toBe(0);
    });
});
