const { body } = require('express-validator');

const { SUPPORTED_OTP_CHANNELS } = require('../otp_requests/otp_requests.service');

const requestCodeValidation = [
    body('channel')
        .isIn(SUPPORTED_OTP_CHANNELS)
        .withMessage('validation.channel_invalid'),
];

module.exports = {
    requestCodeValidation,
};
