jest.mock('ioredis', () => require('ioredis-mock'));

jest.mock('../src/modules/otp_requests/otp_requests.service', () => ({
    createOtpRequest: jest.fn(),
    verifyOtp: jest.fn(),
    invalidateOtpRequest: jest.fn(),
}));

jest.mock('../src/integrations/bird/bird.service', () => ({
    sendAuthOtp: jest.fn(),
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
const birdService = require('../src/integrations/bird/bird.service');
const usersService = require('../src/modules/users/users.service');
const sessionsService = require('../src/modules/sessions/sessions.service');
const userRolesService = require('../src/modules/user_roles/user_roles.service');
const { generateAccessToken } = require('../src/utils/jwt');
const rateLimit = require('../src/modules/auth/rateLimit.service');
const { getRedisClient } = require('../src/config/redis');

const PHONE = '+963991234567';
const IP = '203.0.113.7';
const KEYS = authService._testing;

function tooManyAttemptsSeconds(error) {
    expect(error.message).toMatch(/^too_many_attempts:/);
    return Number(error.message.split(':')[1]);
}

async function happyOtpCreate() {
    otpRequestsService.createOtpRequest.mockResolvedValue({
        otpRequest: {
            _id: 'otp-1',
            phone_number: PHONE,
            channel: 'whatsapp',
            purpose: 'login',
        },
        code: '1234',
    });
    birdService.sendAuthOtp.mockResolvedValue({
        provider_message_id: 'bird-1',
        provider_status: 'accepted',
    });
}

describe('requestCode sliding-window rate limits', () => {
    beforeEach(async () => {
        jest.clearAllMocks();
        await flushTestRedis();
        delete process.env.DEV_APPROVED_OTP_PHONES;
        happyOtpCreate();
    });

    it('allows up to REQUEST_PHONE_LIMIT calls then rejects the next as too_many_attempts', async () => {
        for (let i = 0; i < KEYS.REQUEST_PHONE_LIMIT; i++) {
            await authService.requestCode({
                phone_number: PHONE,
                channel: 'whatsapp',
                purpose: 'login',
                ip: `203.0.113.${i + 10}`, // distinct IPs so per-IP limit is not the trigger
            });
        }

        let captured;
        try {
            await authService.requestCode({
                phone_number: PHONE,
                channel: 'whatsapp',
                purpose: 'login',
                ip: '203.0.113.99',
            });
        } catch (err) {
            captured = err;
        }
        expect(captured).toBeDefined();
        const retry = tooManyAttemptsSeconds(captured);
        expect(retry).toBeGreaterThan(0);
        expect(retry).toBeLessThanOrEqual(60 * 60);
    });

    it('rejects when REQUEST_IP_LIMIT is exceeded from the same IP across different phones', async () => {
        // Each request must use a distinct valid phone so per-phone limit
        // does not trip first. We bracket-cycle the last digit of a known
        // valid +9639XXXXXXXX pattern.
        for (let i = 0; i < KEYS.REQUEST_IP_LIMIT; i++) {
            const phone = `+96399123${String(4500 + i).padStart(4, '0')}`;
            await authService.requestCode({
                phone_number: phone,
                channel: 'whatsapp',
                purpose: 'login',
                ip: IP,
            });
        }

        let captured;
        try {
            await authService.requestCode({
                phone_number: '+963991239999',
                channel: 'whatsapp',
                purpose: 'login',
                ip: IP,
            });
        } catch (err) {
            captured = err;
        }
        expect(captured).toBeDefined();
        tooManyAttemptsSeconds(captured);
    });

    it('refunds the per-phone window when the per-IP limit denies', async () => {
        // Burn the per-IP limit using distinct phones.
        for (let i = 0; i < KEYS.REQUEST_IP_LIMIT; i++) {
            const phone = `+96399123${String(4500 + i).padStart(4, '0')}`;
            await authService.requestCode({
                phone_number: phone,
                channel: 'whatsapp',
                purpose: 'login',
                ip: IP,
            });
        }

        // Now a fresh phone hitting the saturated IP — denied, and the
        // phone's window should be left at 0 (so the legitimate user
        // sharing the IP keeps their full hourly budget).
        await expect(
            authService.requestCode({
                phone_number: PHONE,
                channel: 'whatsapp',
                purpose: 'login',
                ip: IP,
            })
        ).rejects.toThrow(/^too_many_attempts:/);

        const phoneKey = KEYS.requestPhoneKey(PHONE);
        const remaining = await getRedisClient().zcard(phoneKey);
        expect(remaining).toBe(0);
    });
});

describe('requestCode Bird-failure refund', () => {
    beforeEach(async () => {
        jest.clearAllMocks();
        await flushTestRedis();
        delete process.env.DEV_APPROVED_OTP_PHONES;
        otpRequestsService.createOtpRequest.mockResolvedValue({
            otpRequest: {
                _id: 'otp-1',
                phone_number: PHONE,
                channel: 'whatsapp',
                purpose: 'login',
            },
            code: '1234',
        });
        otpRequestsService.invalidateOtpRequest.mockResolvedValue();
    });

    it('refunds both per-phone and per-IP windows on Bird failure', async () => {
        birdService.sendAuthOtp.mockRejectedValue(new Error('bird_otp_send_failed'));

        await expect(
            authService.requestCode({
                phone_number: PHONE,
                channel: 'whatsapp',
                purpose: 'login',
                ip: IP,
            })
        ).rejects.toThrow('bird_otp_send_failed');

        expect(otpRequestsService.invalidateOtpRequest).toHaveBeenCalledWith('otp-1');

        const phoneCount = await getRedisClient().zcard(KEYS.requestPhoneKey(PHONE));
        const ipCount = await getRedisClient().zcard(KEYS.requestIpKey(IP));
        expect(phoneCount).toBe(0);
        expect(ipCount).toBe(0);
    });
});

describe('verifyCode sliding-window rate limits', () => {
    const user = { _id: 'user-1', phone_number: PHONE, is_active: true };

    beforeEach(async () => {
        jest.clearAllMocks();
        await flushTestRedis();
        usersService.getUserByPhoneNumber.mockResolvedValue(user);
        usersService.markPhoneAsVerified.mockResolvedValue(user);
        userRolesService.getUserAccountsWithRoles.mockResolvedValue([
            { account: { _id: 'a1', is_active: true }, role: 'admin' },
        ]);
        sessionsService.createSession.mockResolvedValue({
            session: { _id: 's1' },
            refreshToken: 'r',
        });
        generateAccessToken.mockReturnValue('a');
        otpRequestsService.verifyOtp.mockResolvedValue({ channel: 'whatsapp' });
    });

    it('denies the (VERIFY_PHONE_LIMIT + 1)th call from the same phone with too_many_attempts', async () => {
        for (let i = 0; i < KEYS.VERIFY_PHONE_LIMIT; i++) {
            await authService.verifyCode({
                phone_number: PHONE,
                purpose: 'login',
                code: '1234',
                ip: `203.0.113.${(i % 200) + 10}`,
            });
        }

        let captured;
        try {
            await authService.verifyCode({
                phone_number: PHONE,
                purpose: 'login',
                code: '1234',
                ip: '203.0.113.250',
            });
        } catch (err) {
            captured = err;
        }
        expect(captured).toBeDefined();
        tooManyAttemptsSeconds(captured);
    });

    it('denies the (VERIFY_IP_LIMIT + 1)th call from one IP across many phones (SHA-50 P0-4)', async () => {
        // Use distinct registered phones from a single IP so the per-IP
        // window is the bottleneck. Each phone returns the same mocked
        // success so neither the per-phone limit nor the failed-verify
        // counter is exercised.
        const userByPhone = new Map();
        usersService.getUserByPhoneNumber.mockImplementation(async (phone) => {
            if (!userByPhone.has(phone)) {
                userByPhone.set(phone, { _id: `user-${phone}`, phone_number: phone, is_active: true });
            }
            return userByPhone.get(phone);
        });
        usersService.markPhoneAsVerified.mockImplementation(async (id) => ({ _id: id }));

        for (let i = 0; i < KEYS.VERIFY_IP_LIMIT; i++) {
            const phone = `+96399123${String(4500 + i).padStart(4, '0')}`;
            await authService.verifyCode({
                phone_number: phone,
                purpose: 'login',
                code: '1234',
                ip: IP,
            });
        }

        let captured;
        try {
            await authService.verifyCode({
                phone_number: '+963991239999',
                purpose: 'login',
                code: '1234',
                ip: IP,
            });
        } catch (err) {
            captured = err;
        }
        expect(captured).toBeDefined();
        tooManyAttemptsSeconds(captured);
    });
});

describe('verifyCode Bird refund best-effort (SHA-50 P1-6)', () => {
    // This block re-tests the requestCode refund hygiene: if Redis fails
    // during refund after Bird already failed, the user must still see
    // the Bird delivery failure (502 upstream), NOT a 503 limiter-down.
    beforeEach(async () => {
        jest.clearAllMocks();
        await flushTestRedis();
        delete process.env.DEV_APPROVED_OTP_PHONES;
        otpRequestsService.createOtpRequest.mockResolvedValue({
            otpRequest: { _id: 'otp-1', phone_number: PHONE, channel: 'whatsapp', purpose: 'login' },
            code: '1234',
        });
        otpRequestsService.invalidateOtpRequest.mockResolvedValue();
    });

    it('preserves the Bird error when Redis refund also fails', async () => {
        birdService.sendAuthOtp.mockRejectedValue(new Error('bird_otp_send_failed'));

        // Spy on refundSlidingWindow to simulate Redis failure during
        // the refund phase only. Consume calls still go through real
        // ioredis-mock so the consumes themselves succeed.
        const refundSpy = jest.spyOn(rateLimit, 'refundSlidingWindow').mockImplementation(async () => {
            throw new Error('rate_limit_unavailable');
        });

        await expect(
            authService.requestCode({
                phone_number: PHONE,
                channel: 'whatsapp',
                purpose: 'login',
                ip: IP,
            })
        ).rejects.toThrow('bird_otp_send_failed');

        expect(otpRequestsService.invalidateOtpRequest).toHaveBeenCalledWith('otp-1');

        refundSpy.mockRestore();
    });
});

describe('Redis outage fails closed (rate_limit_unavailable)', () => {
    beforeEach(async () => {
        jest.clearAllMocks();
        await flushTestRedis();
    });

    it('rate-limit helper surfaces rate_limit_unavailable when Redis eval throws', async () => {
        const client = getRedisClient();
        const evalSpy = jest.spyOn(client, 'eval').mockImplementation(async () => {
            throw new Error('boom');
        });

        await expect(
            rateLimit.consumeSlidingWindow({
                key: 'test:outage',
                windowMs: 1000,
                limit: 5,
            })
        ).rejects.toThrow('rate_limit_unavailable');

        evalSpy.mockRestore();
    });

    it('requestCode surfaces rate_limit_unavailable when the limiter eval throws', async () => {
        otpRequestsService.createOtpRequest.mockResolvedValue({
            otpRequest: { _id: 'otp-x', phone_number: PHONE, channel: 'whatsapp', purpose: 'login' },
            code: '1234',
        });

        const client = getRedisClient();
        const evalSpy = jest.spyOn(client, 'eval').mockImplementation(async () => {
            throw new Error('boom');
        });

        await expect(
            authService.requestCode({
                phone_number: PHONE,
                channel: 'whatsapp',
                purpose: 'login',
                ip: IP,
            })
        ).rejects.toThrow('rate_limit_unavailable');

        evalSpy.mockRestore();
    });
});
