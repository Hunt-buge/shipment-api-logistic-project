const { body, param, query } = require('express-validator');
const { messageKeys } = require('../../config/messageKeys');

const createLocationValidation = [
    body('account_id')
        .isMongoId()
        .withMessage('validation.account_id_invalid'),

    body('name')
        .trim()
        .notEmpty()
        .withMessage(messageKeys.validation.nameRequired),

    body('name_ar')
        .optional()
        .trim(),

    body('destination_id')
        .isMongoId()
        .withMessage(messageKeys.validation.destinationIdInvalid),

    body('latitude')
        .optional()
        .isFloat(),

    body('longitude')
        .optional()
        .isFloat(),

    body('phone_number')
        .optional()
        .isString(),
];

const listLocationsValidation = [
    query('account_id')
        .optional()
        .isMongoId()
        .withMessage('validation.account_id_invalid'),

    query('destination_id')
        .optional()
        .isMongoId()
        .withMessage(messageKeys.validation.destinationIdInvalid),
];

const locationIdValidation = [
    param('id')
        .isMongoId()
        .withMessage('validation.location_id_invalid'),
];

module.exports = {
    createLocationValidation,
    listLocationsValidation,
    locationIdValidation,
};