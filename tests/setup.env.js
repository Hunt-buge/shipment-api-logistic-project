/**
 * Jest setupFiles — runs once per test file before the test framework
 * is loaded. Sets default values for required env vars so existing
 * tests that do not exercise the SHA-50 hardening boot path still find
 * a sane configuration. Tests that explicitly test boot validation
 * deliberately override these before requiring the validator.
 *
 * The OTP_HASH_PEPPER value is intentionally a test-only string at
 * least 32 UTF-8 bytes long so validateOtpHashPepperConfig accepts it.
 * The REDIS_URL value points at a non-default DB number; tests that
 * stand up ioredis-mock ignore the URL but the value must still pass
 * validateRedisUrlConfig (redis://-prefixed).
 */

if (typeof process.env.OTP_HASH_PEPPER !== 'string' || process.env.OTP_HASH_PEPPER.length === 0) {
    process.env.OTP_HASH_PEPPER = 'test-only-pepper-min-32-bytes-required-here';
}

if (typeof process.env.REDIS_URL !== 'string' || process.env.REDIS_URL.length === 0) {
    process.env.REDIS_URL = 'redis://localhost:6379/15';
}

if (typeof process.env.TRUST_PROXY_HOPS !== 'string' || process.env.TRUST_PROXY_HOPS.length === 0) {
    process.env.TRUST_PROXY_HOPS = '0';
}
