const { body } = require('express-validator');

const {
    SUPPORTED_OTP_CHANNELS,
    SUPPORTED_OTP_PURPOSES,
} = require('../otp_requests/otp_requests.constants');
const { normalizePhoneNumber, isValidPhoneNumber } = require('../../utils/phone');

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

const refreshTokenValidation = [
    body('refresh_token')
        .isString()
        .withMessage('validation.refresh_token_required')
        .bail()
        .notEmpty()
        .withMessage('validation.refresh_token_required'),
];

module.exports = {
    requestCodeValidation,
    verifyCodeValidation,
    refreshTokenValidation,
};
