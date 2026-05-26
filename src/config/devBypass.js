/**
 * DEV OTP BYPASS CONFIG
 *
 * This module is for local / dev / test use ONLY.
 * It is NEVER safe to enable in production.
 *
 * Controlled by environment variables:
 *   DEV_OTP_BYPASS_ENABLED=true
 *   DEV_OTP_BYPASS_CODE=<any secret code you choose>
 *
 * If DEV_OTP_BYPASS_ENABLED is true in a production environment,
 * the server will REFUSE TO START.
 */

const PRODUCTION_ENV_VALUES = new Set(['production', 'prod']);

function isProductionEnvironment() {
    const env = (process.env.NODE_ENV || '').toLowerCase();
    return PRODUCTION_ENV_VALUES.has(env);
}

function isBypassEnabled() {
    return process.env.DEV_OTP_BYPASS_ENABLED === 'true';
}

function hasDevOtpPhoneAllowlist() {
    return typeof process.env.DEV_APPROVED_OTP_PHONES === 'string'
        && process.env.DEV_APPROVED_OTP_PHONES.trim().length > 0;
}

function isDevReturnOtpCodeEnabled() {
    return process.env.DEV_RETURN_OTP_CODE === 'true';
}

/**
 * Called once at server startup.
 * Hard-fails if dev-only OTP controls are enabled in production.
 */
function validateDevBypassConfig() {
    if (isBypassEnabled() && isProductionEnvironment()) {
        throw new Error(
            '[SECURITY] DEV_OTP_BYPASS_ENABLED=true is set but NODE_ENV is production. ' +
            'This configuration is forbidden. Remove DEV_OTP_BYPASS_ENABLED or set NODE_ENV to a non-production value.'
        );
    }

    if (hasDevOtpPhoneAllowlist() && isProductionEnvironment()) {
        throw new Error(
            '[SECURITY] DEV_APPROVED_OTP_PHONES is set but NODE_ENV is production. ' +
            'This configuration is forbidden. Remove DEV_APPROVED_OTP_PHONES or set NODE_ENV to a non-production value.'
        );
    }

    if (isDevReturnOtpCodeEnabled() && isProductionEnvironment()) {
        throw new Error(
            '[SECURITY] DEV_RETURN_OTP_CODE=true is set but NODE_ENV is production. ' +
            'This configuration is forbidden. Remove DEV_RETURN_OTP_CODE or set NODE_ENV to a non-production value.'
        );
    }
}

/**
 * Returns true if the given code matches the bypass code and all
 * conditions for dev-bypass are met.
 *
 * @param {string} code - the OTP code submitted by the user
 */
function isDevBypassAttempt(code) {
    if (!isBypassEnabled()) return false;
    if (isProductionEnvironment()) return false;

    const bypassCode = process.env.DEV_OTP_BYPASS_CODE;
    if (!bypassCode) return false;

    return code === bypassCode;
}

module.exports = {
    validateDevBypassConfig,
    isDevBypassAttempt,
    isBypassEnabled,
    isProductionEnvironment,
};
