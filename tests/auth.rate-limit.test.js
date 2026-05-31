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

function resendCooldownSeconds(error) {
    expect(error.message).toMatch(/^resend_cooldown:/);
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
            // Clear the login resend cooldown between iterations so this
            // test exercises the per-phone hourly window and not the
            // 60s cooldown, which would otherwise trip on the 2nd call.
            await getRedisClient().del(KEYS.requestLoginCooldownKey(PHONE));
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

describe('requestCode login resend cooldown', () => {
    beforeEach(async () => {
        jest.clearAllMocks();
        await flushTestRedis();
        delete process.env.DEV_APPROVED_OTP_PHONES;
        happyOtpCreate();
    });

    it('rejects a repeated login request-code within the cooldown window', async () => {
        await authService.requestCode({
            phone_number: PHONE,
            channel: 'whatsapp',
            purpose: 'login',
            ip: IP,
        });

        let captured;
        try {
            await authService.requestCode({
                phone_number: PHONE,
                channel: 'whatsapp',
                purpose: 'login',
                ip: IP,
            });
        } catch (err) {
            captured = err;
        }
        expect(captured).toBeDefined();
        // A normal early resend is the cooldown, not abuse — distinct error.
        const retry = resendCooldownSeconds(captured);
        expect(retry).toBeGreaterThan(0);
        expect(retry).toBeLessThanOrEqual(KEYS.LOGIN_RESEND_COOLDOWN_SECONDS);

        // The blocked resend must not have created a second OTP or burned
        // the phone's hourly budget beyond the single successful call.
        expect(otpRequestsService.createOtpRequest).toHaveBeenCalledTimes(1);
        const phoneCount = await getRedisClient().zcard(KEYS.requestPhoneKey(PHONE));
        expect(phoneCount).toBe(1);
    });

    it('returns the longer wait when both the cooldown and the hourly cap are active', async () => {
        // Fill the per-phone hourly window to its limit, clearing the
        // cooldown between calls so the loop is not the thing under test.
        for (let i = 0; i < KEYS.REQUEST_PHONE_LIMIT; i++) {
            await authService.requestCode({
                phone_number: PHONE,
                channel: 'whatsapp',
                purpose: 'login',
                ip: `203.0.113.${i + 10}`,
            });
            if (i < KEYS.REQUEST_PHONE_LIMIT - 1) {
                await getRedisClient().del(KEYS.requestLoginCooldownKey(PHONE));
            }
        }

        // Cooldown from the final call is active (~60s) and the hourly
        // window is now exhausted (~3600s). The authoritative wait is the
        // longer hourly value.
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
        expect(retry).toBeGreaterThan(KEYS.LOGIN_RESEND_COOLDOWN_SECONDS);
    });

    it('returns the cooldown wait when an hourly window blocks for a shorter wait than the active cooldown', async () => {
        const client = getRedisClient();
        const now = Date.now();

        // Seed a full per-phone hourly window whose oldest entry is about
        // to age out, so the hourly retry is small (~50s).
        const phoneKey = KEYS.requestPhoneKey(PHONE);
        const nearExpiryScore = now - (KEYS.ONE_HOUR_MS - 50_000);
        for (let i = 0; i < KEYS.REQUEST_PHONE_LIMIT; i++) {
            await client.zadd(phoneKey, nearExpiryScore, `seed-${i}:${now}`);
        }

        // An active login cooldown with a longer remaining wait (~60s).
        await client.set(KEYS.requestLoginCooldownKey(PHONE), '1', 'EX', 60);

        // The hourly-denied path must NOT acquire or refresh a cooldown.
        const acquireSpy = jest.spyOn(rateLimit, 'acquireExpiringFlag');

        let captured;
        try {
            await authService.requestCode({
                phone_number: PHONE,
                channel: 'whatsapp',
                purpose: 'login',
                ip: IP,
            });
        } catch (err) {
            captured = err;
        }

        expect(captured).toBeDefined();
        const retry = tooManyAttemptsSeconds(captured);
        // The longer cooldown wait wins over the shorter hourly wait.
        expect(retry).toBeGreaterThan(50);
        expect(retry).toBeLessThanOrEqual(KEYS.LOGIN_RESEND_COOLDOWN_SECONDS);

        // No cooldown acquisition/refresh, and no OTP work on a denied path.
        expect(acquireSpy).not.toHaveBeenCalled();
        expect(otpRequestsService.createOtpRequest).not.toHaveBeenCalled();
        expect(birdService.sendAuthOtp).not.toHaveBeenCalled();

        acquireSpy.mockRestore();
    });

    it('does not apply the login cooldown to non-login purposes', async () => {
        await authService.requestCode({
            phone_number: PHONE,
            channel: 'whatsapp',
            purpose: 'verify_phone',
            ip: IP,
        });

        // A second verify_phone request for the same phone is not blocked
        // by the login cooldown, and no login cooldown key is set.
        await expect(
            authService.requestCode({
                phone_number: PHONE,
                channel: 'whatsapp',
                purpose: 'verify_phone',
                ip: IP,
            })
        ).resolves.toBeDefined();

        expect(otpRequestsService.createOtpRequest).toHaveBeenCalledTimes(2);
        const cooldownTtl = await getRedisClient().pttl(KEYS.requestLoginCooldownKey(PHONE));
        expect(cooldownTtl).toBe(-2); // key never created
    });

    it('does not leave a cooldown behind when Bird delivery fails', async () => {
        otpRequestsService.invalidateOtpRequest.mockResolvedValue();
        birdService.sendAuthOtp.mockRejectedValue(new Error('bird_otp_send_failed'));

        await expect(
            authService.requestCode({
                phone_number: PHONE,
                channel: 'whatsapp',
                purpose: 'login',
                ip: IP,
            })
        ).rejects.toThrow('bird_otp_send_failed');

        // Cooldown is set before delivery, then cleared when delivery
        // fails, so no cooldown outlives a failed Bird send.
        const cooldownTtl = await getRedisClient().pttl(KEYS.requestLoginCooldownKey(PHONE));
        expect(cooldownTtl).toBe(-2);
        const phoneCount = await getRedisClient().zcard(KEYS.requestPhoneKey(PHONE));
        const ipCount = await getRedisClient().zcard(KEYS.requestIpKey(IP));
        expect(phoneCount).toBe(0);
        expect(ipCount).toBe(0);
    });

    it('fails closed and sends no OTP when the cooldown gate cannot be acquired (Redis down)', async () => {
        const acquireSpy = jest
            .spyOn(rateLimit, 'acquireExpiringFlag')
            .mockRejectedValue(new Error('rate_limit_unavailable'));

        let captured;
        try {
            await authService.requestCode({
                phone_number: PHONE,
                channel: 'whatsapp',
                purpose: 'login',
                ip: IP,
            });
        } catch (err) {
            captured = err;
        }

        // No success: the limiter failure propagates so the controller
        // maps it to the existing 503 rate_limit_unavailable contract.
        expect(captured).toBeDefined();
        expect(captured.message).toBe('rate_limit_unavailable');

        // The gate is checked before any OTP is created or budget is
        // consumed, so a gate failure has nothing to undo.
        expect(otpRequestsService.createOtpRequest).not.toHaveBeenCalled();
        expect(birdService.sendAuthOtp).not.toHaveBeenCalled();
        expect(await getRedisClient().zcard(KEYS.requestPhoneKey(PHONE))).toBe(0);
        expect(await getRedisClient().zcard(KEYS.requestIpKey(IP))).toBe(0);

        acquireSpy.mockRestore();
    });

    it('lets only one of two concurrent login resends past the cooldown gate', async () => {
        const settled = await Promise.allSettled([
            authService.requestCode({
                phone_number: PHONE,
                channel: 'whatsapp',
                purpose: 'login',
                ip: IP,
            }),
            authService.requestCode({
                phone_number: PHONE,
                channel: 'whatsapp',
                purpose: 'login',
                ip: IP,
            }),
        ]);

        const fulfilled = settled.filter((r) => r.status === 'fulfilled');
        const rejected = settled.filter((r) => r.status === 'rejected');

        // The atomic gate admits exactly one; the loser hits the cooldown.
        expect(fulfilled).toHaveLength(1);
        expect(rejected).toHaveLength(1);
        expect(rejected[0].reason.message).toMatch(/^resend_cooldown:/);

        // Only the winner created and delivered an OTP.
        expect(otpRequestsService.createOtpRequest).toHaveBeenCalledTimes(1);
        expect(birdService.sendAuthOtp).toHaveBeenCalledTimes(1);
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

describe('acquireExpiringFlag atomic gate', () => {
    const KEY = 'auth:test:gate';

    beforeEach(async () => {
        jest.clearAllMocks();
        await flushTestRedis();
    });

    it('acquires an absent flag and reports no wait', async () => {
        const result = await rateLimit.acquireExpiringFlag({ key: KEY, ttlSeconds: 60 });
        expect(result.acquired).toBe(true);
        expect(result.retryAfterSeconds).toBe(0);
    });

    it('refuses a second acquire and reports the holder remaining TTL', async () => {
        await rateLimit.acquireExpiringFlag({ key: KEY, ttlSeconds: 60 });

        const second = await rateLimit.acquireExpiringFlag({ key: KEY, ttlSeconds: 60 });
        expect(second.acquired).toBe(false);
        expect(second.retryAfterSeconds).toBeGreaterThan(0);
        expect(second.retryAfterSeconds).toBeLessThanOrEqual(60);
    });

    it('fails closed as rate_limit_unavailable when Redis set throws', async () => {
        const client = getRedisClient();
        const setSpy = jest.spyOn(client, 'set').mockImplementation(async () => {
            throw new Error('boom');
        });

        await expect(
            rateLimit.acquireExpiringFlag({ key: KEY, ttlSeconds: 60 })
        ).rejects.toThrow('rate_limit_unavailable');

        setSpy.mockRestore();
    });
});
