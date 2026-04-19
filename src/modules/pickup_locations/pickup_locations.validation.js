const { body, param, query } = require('express-validator');
const { messageKeys } = require('../../config/messageKeys');

const createPickupLocationValidation = [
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

const listPickupLocationsValidation = [
    query('account_id')
        .optional()
        .isMongoId()
        .withMessage('validation.account_id_invalid'),

    query('destination_id')
        .optional()
        .isMongoId()
        .withMessage(messageKeys.validation.destinationIdInvalid),
];

const pickupLocationIdValidation = [
    param('id')
        .isMongoId()
        .withMessage('validation.pickup_location_id_invalid'),
];

module.exports = {
    createPickupLocationValidation,
    listPickupLocationsValidation,
    pickupLocationIdValidation,
};