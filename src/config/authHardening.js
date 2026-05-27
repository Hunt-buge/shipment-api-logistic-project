/**
 * Boot-time validators for SHA-50 OTP hardening.
 *
 * Each validator throws synchronously when its required configuration is
 * missing or invalid. The server bootstrap is expected to invoke them
 * before any route is mounted and before connections to external
 * services are opened, so a misconfigured deploy fails fast instead of
 * starting in a degraded state.
 */

const OTP_HASH_PEPPER_MIN_BYTES = 32;

function validateOtpHashPepperConfig(env = process.env) {
    const value = env.OTP_HASH_PEPPER;

    if (typeof value !== 'string' || value.length === 0) {
        throw new Error(
            '[CONFIG] OTP_HASH_PEPPER is required. Generate one with `openssl rand -base64 32` and set it before starting the server.'
        );
    }

    if (Buffer.byteLength(value, 'utf8') < OTP_HASH_PEPPER_MIN_BYTES) {
        throw new Error(
            `[CONFIG] OTP_HASH_PEPPER must be at least ${OTP_HASH_PEPPER_MIN_BYTES} UTF-8 bytes. Generate a stronger value with \`openssl rand -base64 32\`.`
        );
    }
}

function validateRedisUrlConfig(env = process.env) {
    const value = env.REDIS_URL;

    if (typeof value !== 'string' || value.length === 0) {
        throw new Error(
            '[CONFIG] REDIS_URL is required. Use redis://host:port or rediss://host:port for TLS.'
        );
    }

    if (!value.startsWith('redis://') && !value.startsWith('rediss://')) {
        throw new Error(
            '[CONFIG] REDIS_URL must start with redis:// or rediss://. No other transports are supported.'
        );
    }
}

function validateTrustProxyConfig(env = process.env) {
    const raw = env.TRUST_PROXY_HOPS;

    if (typeof raw !== 'string' || raw.length === 0) {
        throw new Error(
            '[CONFIG] TRUST_PROXY_HOPS is required. Set it to the integer number of proxy hops in front of the API (0 for direct).'
        );
    }

    if (!/^\d+$/.test(raw)) {
        throw new Error(
            '[CONFIG] TRUST_PROXY_HOPS must be a non-negative integer.'
        );
    }
}

function validateAuthHardeningConfig(env = process.env) {
    validateOtpHashPepperConfig(env);
    validateRedisUrlConfig(env);
    validateTrustProxyConfig(env);
}

module.exports = {
    OTP_HASH_PEPPER_MIN_BYTES,
    validateOtpHashPepperConfig,
    validateRedisUrlConfig,
    validateTrustProxyConfig,
    validateAuthHardeningConfig,
};
