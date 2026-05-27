jest.mock('../src/modules/otp_requests/otp_requests.repository', () => ({
    createOtpRequest: jest.fn(),
    findValidOtp: jest.fn(),
    markOtpAsUsed: jest.fn(),
    incrementAttemptCount: jest.fn(),
}));

const crypto = require('crypto');
const otpRequestsService = require('../src/modules/otp_requests/otp_requests.service');
const otpRequestsRepository = require('../src/modules/otp_requests/otp_requests.repository');
const { AUTH_CONSTANTS } = require('../src/config/constants');

const VALID_PHONE = '+963991234567';

describe('otp_requests.service — CSPRNG generation', () => {
    beforeEach(() => {
        jest.clearAllMocks();
        otpRequestsRepository.createOtpRequest.mockResolvedValue({
            _id: 'otp-1',
            phone_number: VALID_PHONE,
            channel: 'whatsapp',
            purpose: 'login',
        });
    });

    it('uses crypto.randomInt for OTP generation, never Math.random', async () => {
        const randomIntSpy = jest.spyOn(crypto, 'randomInt');
        const mathRandomSpy = jest.spyOn(Math, 'random');

        await otpRequestsService.createOtpRequest({
            phone_number: VALID_PHONE,
            channel: 'whatsapp',
            purpose: 'login',
        });

        expect(randomIntSpy).toHaveBeenCalled();
        expect(mathRandomSpy).not.toHaveBeenCalled();

        randomIntSpy.mockRestore();
        mathRandomSpy.mockRestore();
    });

    it('emits the boundary values (1000 and 9999) when randomInt returns them', () => {
        const randomIntSpy = jest.spyOn(crypto, 'randomInt');
        try {
            randomIntSpy.mockReturnValueOnce(1000);
            expect(otpRequestsService.generateOtpCode()).toBe('1000');
            randomIntSpy.mockReturnValueOnce(9999);
            expect(otpRequestsService.generateOtpCode()).toBe('9999');
        } finally {
            randomIntSpy.mockRestore();
        }
    });

    it('respects the SHA-50 locked 9,000-code keyspace (1000..9999, no leading-zero codes)', () => {
        // Run many real samples and assert every one falls inside the
        // locked range. The keyspace size is a product decision; this
        // test anchors that decision so any drift to a 10,000 keyspace
        // (which would emit leading-zero codes) fails loud.
        const samples = 1000;
        for (let i = 0; i < samples; i++) {
            const code = otpRequestsService.generateOtpCode();
            expect(code).toMatch(/^[1-9]\d{3}$/);
            const n = Number(code);
            expect(n).toBeGreaterThanOrEqual(1000);
            expect(n).toBeLessThanOrEqual(9999);
        }
    });
});

describe('otp_requests.service — HMAC pepper hashing', () => {
    const PEPPER = 'a-test-pepper-of-at-least-thirty-two-bytes';

    beforeEach(() => {
        process.env.OTP_HASH_PEPPER = PEPPER;
    });

    it('produces HMAC-SHA-256 with the configured pepper (matches the standard crypto path)', () => {
        const expected = crypto.createHmac('sha256', PEPPER).update('1234').digest('hex');
        const actual = otpRequestsService.hashOtpCode('1234');
        expect(actual).toBe(expected);
    });

    it('differs from the raw SHA-256 (no compatibility path with pre-SHA-50 hashes)', () => {
        const raw = crypto.createHash('sha256').update('1234').digest('hex');
        const peppered = otpRequestsService.hashOtpCode('1234');
        expect(peppered).not.toBe(raw);
    });

    it('depends on the pepper (changing the pepper changes the hash)', () => {
        const hashA = otpRequestsService.hashOtpCode('1234');
        process.env.OTP_HASH_PEPPER = 'another-pepper-of-at-least-thirty-two-bytes';
        const hashB = otpRequestsService.hashOtpCode('1234');
        expect(hashA).not.toBe(hashB);
    });

    it('throws when OTP_HASH_PEPPER is missing at hash time', () => {
        const original = process.env.OTP_HASH_PEPPER;
        delete process.env.OTP_HASH_PEPPER;
        expect(() => otpRequestsService.hashOtpCode('1234')).toThrow(/OTP_HASH_PEPPER/);
        process.env.OTP_HASH_PEPPER = original;
    });
});

describe('otp_requests.service createOtpRequest — phone normalization is strict', () => {
    beforeEach(() => {
        jest.clearAllMocks();
        otpRequestsRepository.createOtpRequest.mockResolvedValue({
            _id: 'otp-1',
            phone_number: VALID_PHONE,
            channel: 'whatsapp',
            purpose: 'login',
        });
    });

    it('normalizes a Syrian local-format phone and stores the canonical form', async () => {
        await otpRequestsService.createOtpRequest({
            phone_number: '0991234567',
            channel: 'whatsapp',
            purpose: 'login',
        });

        expect(otpRequestsRepository.createOtpRequest).toHaveBeenCalledWith(
            expect.objectContaining({ phone_number: VALID_PHONE })
        );
    });

    it('throws validation.phone_number_invalid on garbage input (no raw-input fallback)', async () => {
        await expect(
            otpRequestsService.createOtpRequest({
                phone_number: 'not-a-phone',
                channel: 'whatsapp',
                purpose: 'login',
            })
        ).rejects.toThrow('validation.phone_number_invalid');

        expect(otpRequestsRepository.createOtpRequest).not.toHaveBeenCalled();
    });

    it('throws validation.phone_number_invalid when the normalized form fails E.164 shape check', async () => {
        // +1xxxx is normalize-pass (passes the cleanInput step) but
        // isValidPhoneNumber requires +9639XXXXXXXX.
        await expect(
            otpRequestsService.createOtpRequest({
                phone_number: '+12025551234',
                channel: 'whatsapp',
                purpose: 'login',
            })
        ).rejects.toThrow('validation.phone_number_invalid');

        expect(otpRequestsRepository.createOtpRequest).not.toHaveBeenCalled();
    });
});
