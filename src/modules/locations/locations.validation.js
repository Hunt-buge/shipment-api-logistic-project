const { body, param, query } = require('express-validator');
const { messageKeys } = require('../../config/messageKeys');
const { normalizePhoneNumber, isValidPhoneNumber } = require('../../utils/phone');

const ALLOWED_UPDATE_FIELDS = new Set([
    'name',
    'name_ar',
    'destination_id',
    'latitude',
    'longitude',
    'address_line',
    'contact_name',
    'phone_number',
    'is_active',
]);

function normalizeAndValidatePhone(value) {
    const normalized = normalizePhoneNumber(value);
    return normalized && isValidPhoneNumber(normalized) ? normalized : null;
}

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
        .isString()
        .bail()
        .customSanitizer((value) => normalizeAndValidatePhone(value) || value)
        .custom((value) => {
            return Boolean(normalizeAndValidatePhone(value));
        })
        .withMessage(messageKeys.validation.phoneNumberInvalid),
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

    query('include_inactive')
        .optional()
        .isIn(['true', 'false'])
        .withMessage('validation.include_inactive_invalid'),
];

const updateLocationValidation = [
    body()
        .custom((value) => {
            if (!value || typeof value !== 'object' || Array.isArray(value)) {
                throw new Error('validation.location_update_payload_invalid');
            }

            const invalidFields = Object.keys(value).filter((field) => !ALLOWED_UPDATE_FIELDS.has(field));

            if (invalidFields.length > 0) {
                throw new Error('validation.location_update_field_not_allowed');
            }

            return true;
        }),

    body('name')
        .optional()
        .trim()
        .notEmpty()
        .withMessage(messageKeys.validation.nameRequired),

    body('name_ar')
        .optional()
        .trim(),

    body('destination_id')
        .optional()
        .isMongoId()
        .withMessage(messageKeys.validation.destinationIdInvalid),

    body('latitude')
        .optional()
        .isFloat(),

    body('longitude')
        .optional()
        .isFloat(),

    body('address_line')
        .optional()
        .trim(),

    body('contact_name')
        .optional()
        .trim(),

    body('phone_number')
        .optional()
        .isString()
        .bail()
        .customSanitizer((value) => normalizeAndValidatePhone(value) || value)
        .custom((value) => {
            return Boolean(normalizeAndValidatePhone(value));
        })
        .withMessage(messageKeys.validation.phoneNumberInvalid),

    body('is_active')
        .optional()
        .isBoolean()
        .withMessage(messageKeys.validation.isActiveInvalid),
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
    updateLocationValidation,
};