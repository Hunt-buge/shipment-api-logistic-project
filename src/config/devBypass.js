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

/**
 * Called once at server startup.
 * Hard-fails if bypass is enabled in production.
 */
function validateDevBypassConfig() {
    if (isBypassEnabled() && isProductionEnvironment()) {
        throw new Error(
            '[SECURITY] DEV_OTP_BYPASS_ENABLED=true is set but NODE_ENV is production. ' +
            'This configuration is forbidden. Remove DEV_OTP_BYPASS_ENABLED or set NODE_ENV to a non-production value.'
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
};
