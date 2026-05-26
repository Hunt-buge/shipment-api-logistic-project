const { body } = require('express-validator');

const {
    SUPPORTED_OTP_CHANNELS,
    SUPPORTED_OTP_PURPOSES,
} = require('../otp_requests/otp_requests.constants');
const { normalizePhoneNumber, isValidPhoneNumber } = require('../../utils/phone');
const { REFRESH_COOKIE_NAME } = require('./auth.cookie');

const requestCodeValidation = [
    body('phone_number')
        .isString()
        .withMessage('validation.phone_number_invalid')
        .bail()
        .custom((value) => {
            const normalized = normalizePhoneNumber(value);
            return Boolean(normalized && isValidPhoneNumber(normalized));
        })
        .withMessage('validation.phone_number_invalid'),
    body('channel')
        .isIn(SUPPORTED_OTP_CHANNELS)
        .withMessage('validation.channel_invalid'),
    body('purpose')
        .isString()
        .withMessage('validation.otp_purpose_invalid')
        .bail()
        .isIn(SUPPORTED_OTP_PURPOSES)
        .withMessage('validation.otp_purpose_invalid'),
];

const verifyCodeValidation = [
    body('phone_number')
        .isString()
        .withMessage('validation.phone_number_invalid')
        .bail()
        .custom((value) => {
            const normalized = normalizePhoneNumber(value);
            return Boolean(normalized && isValidPhoneNumber(normalized));
        })
        .withMessage('validation.phone_number_invalid'),
    body('purpose')
        .isString()
        .withMessage('validation.otp_purpose_invalid')
        .bail()
        .isIn(SUPPORTED_OTP_PURPOSES)
        .withMessage('validation.otp_purpose_invalid'),
    body('code')
        .isString()
        .withMessage('validation.otp_code_required')
        .bail()
        .notEmpty()
        .withMessage('validation.otp_code_required'),
];

// Refresh token can arrive either as an httpOnly cookie (browser portal) or
// in the JSON body (mobile bearer). When the cookie is present, it is
// authoritative — a stray malformed body field (e.g. an interceptor that
// always sends `refresh_token: ''`) must not block a healthy cookie
// session. Only when no cookie is present do we require a well-formed
// body refresh_token.
const refreshTokenValidation = [
    body('refresh_token').custom((value, { req }) => {
        const cookieValue = req.cookies && req.cookies[REFRESH_COOKIE_NAME];
        const hasCookie = typeof cookieValue === 'string' && cookieValue.length > 0;
        if (hasCookie) {
            return true;
        }
        if (typeof value !== 'string' || value.length === 0) {
            throw new Error('validation.refresh_token_required');
        }
        return true;
    }),
];

module.exports = {
    requestCodeValidation,
    verifyCodeValidation,
    refreshTokenValidation,
};
