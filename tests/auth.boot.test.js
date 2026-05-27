const {
    validateOtpHashPepperConfig,
    validateRedisUrlConfig,
    validateTrustProxyConfig,
    validateAuthHardeningConfig,
    OTP_HASH_PEPPER_MIN_BYTES,
} = require('../src/config/authHardening');

function fullyValidEnv() {
    return {
        OTP_HASH_PEPPER: 'a'.repeat(OTP_HASH_PEPPER_MIN_BYTES),
        REDIS_URL: 'redis://localhost:6379/0',
        TRUST_PROXY_HOPS: '0',
    };
}

describe('authHardening boot validators', () => {
    describe('validateOtpHashPepperConfig', () => {
        it('accepts a 32-byte pepper', () => {
            expect(() => validateOtpHashPepperConfig({
                OTP_HASH_PEPPER: 'a'.repeat(OTP_HASH_PEPPER_MIN_BYTES),
            })).not.toThrow();
        });

        it('throws when OTP_HASH_PEPPER is missing', () => {
            expect(() => validateOtpHashPepperConfig({})).toThrow(/OTP_HASH_PEPPER/);
        });

        it('throws when OTP_HASH_PEPPER is empty', () => {
            expect(() => validateOtpHashPepperConfig({ OTP_HASH_PEPPER: '' })).toThrow(/OTP_HASH_PEPPER/);
        });

        it('throws when OTP_HASH_PEPPER is shorter than 32 bytes', () => {
            expect(() => validateOtpHashPepperConfig({
                OTP_HASH_PEPPER: 'a'.repeat(OTP_HASH_PEPPER_MIN_BYTES - 1),
            })).toThrow(/32 UTF-8 bytes/);
        });

        it('measures bytes not characters (rejects 31 emoji that look like 32 chars)', () => {
            // Each 😀 is 4 UTF-8 bytes. 7 emojis = 28 bytes, still too short.
            expect(() => validateOtpHashPepperConfig({
                OTP_HASH_PEPPER: '😀'.repeat(7),
            })).toThrow(/32 UTF-8 bytes/);
        });

        it('accepts a base64-style pepper at the minimum length', () => {
            expect(() => validateOtpHashPepperConfig({
                OTP_HASH_PEPPER: 'a'.repeat(44),
            })).not.toThrow();
        });
    });

    describe('validateRedisUrlConfig', () => {
        it('accepts redis://', () => {
            expect(() => validateRedisUrlConfig({ REDIS_URL: 'redis://localhost:6379' })).not.toThrow();
        });

        it('accepts rediss://', () => {
            expect(() => validateRedisUrlConfig({ REDIS_URL: 'rediss://example.com:6380' })).not.toThrow();
        });

        it('throws when REDIS_URL is missing', () => {
            expect(() => validateRedisUrlConfig({})).toThrow(/REDIS_URL/);
        });

        it('throws when REDIS_URL is empty', () => {
            expect(() => validateRedisUrlConfig({ REDIS_URL: '' })).toThrow(/REDIS_URL/);
        });

        it('throws on http:// scheme', () => {
            expect(() => validateRedisUrlConfig({ REDIS_URL: 'http://localhost:6379' })).toThrow(/redis:\/\/ or rediss:\/\//);
        });

        it('throws on a bare hostname without scheme', () => {
            expect(() => validateRedisUrlConfig({ REDIS_URL: 'localhost:6379' })).toThrow();
        });
    });

    describe('validateTrustProxyConfig', () => {
        it('accepts 0', () => {
            expect(() => validateTrustProxyConfig({ TRUST_PROXY_HOPS: '0' })).not.toThrow();
        });

        it('accepts a positive integer', () => {
            expect(() => validateTrustProxyConfig({ TRUST_PROXY_HOPS: '3' })).not.toThrow();
        });

        it('throws when TRUST_PROXY_HOPS is missing', () => {
            expect(() => validateTrustProxyConfig({})).toThrow(/TRUST_PROXY_HOPS/);
        });

        it('throws when TRUST_PROXY_HOPS is empty', () => {
            expect(() => validateTrustProxyConfig({ TRUST_PROXY_HOPS: '' })).toThrow(/TRUST_PROXY_HOPS/);
        });

        it('throws on a non-integer string', () => {
            expect(() => validateTrustProxyConfig({ TRUST_PROXY_HOPS: '1.5' })).toThrow(/non-negative integer/);
        });

        it('throws on a negative integer', () => {
            expect(() => validateTrustProxyConfig({ TRUST_PROXY_HOPS: '-1' })).toThrow(/non-negative integer/);
        });

        it('throws on garbage', () => {
            expect(() => validateTrustProxyConfig({ TRUST_PROXY_HOPS: 'true' })).toThrow(/non-negative integer/);
        });
    });

    describe('validateAuthHardeningConfig', () => {
        it('passes when all three are valid', () => {
            expect(() => validateAuthHardeningConfig(fullyValidEnv())).not.toThrow();
        });

        it('fails when any one is invalid (pepper)', () => {
            const env = fullyValidEnv();
            delete env.OTP_HASH_PEPPER;
            expect(() => validateAuthHardeningConfig(env)).toThrow(/OTP_HASH_PEPPER/);
        });

        it('fails when any one is invalid (redis)', () => {
            const env = fullyValidEnv();
            env.REDIS_URL = 'tcp://nope';
            expect(() => validateAuthHardeningConfig(env)).toThrow(/REDIS_URL/);
        });

        it('fails when any one is invalid (trust-proxy)', () => {
            const env = fullyValidEnv();
            env.TRUST_PROXY_HOPS = 'abc';
            expect(() => validateAuthHardeningConfig(env)).toThrow(/TRUST_PROXY_HOPS/);
        });
    });
});
