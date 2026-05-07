const { body, param, query } = require('express-validator');
const { messageKeys } = require('../../config/messageKeys');
const { normalizePhoneNumber, isValidPhoneNumber } = require('../../utils/phone');

const ALLOWED_UPDATE_FIELDS = new Set([
    'name',
    'phone_number',
    'company_name',
    'external_id',
    'city_id',
    'area',
    'address',
]);

function normalizeAndValidatePhone(value) {
    const normalized = normalizePhoneNumber(value);
    return normalized && isValidPhoneNumber(normalized) ? normalized : null;
}

const createContactValidation = [
    body('name')
        .trim()
        .notEmpty()
        .withMessage(messageKeys.validation.contactNameRequired),

    body('phone_number')
        .trim()
        .notEmpty()
        .withMessage(messageKeys.validation.contactPhoneRequired)
        .bail()
        .custom((value) => Boolean(normalizeAndValidatePhone(value)))
        .withMessage(messageKeys.validation.contactPhoneInvalid),

    body('company_name').optional({ nullable: true }).isString().trim(),
    body('external_id').optional({ nullable: true }).isString().trim(),

    // Optional address memory. city_id is checked for shape here; existence /
    // active / type=='city' is enforced in the service against the destinations
    // repository (same source of truth as shipment create).
    body('city_id')
        .optional({ nullable: true })
        .isMongoId()
        .withMessage(messageKeys.validation.contactCityIdInvalid),
    body('area').optional({ nullable: true }).isString().trim(),
    body('address').optional({ nullable: true }).isString().trim(),
];

const listContactsValidation = [
    query('phone')
        .optional()
        .custom((value) => Boolean(normalizeAndValidatePhone(value)))
        .withMessage(messageKeys.validation.contactPhoneInvalid),

    query('name').optional().isString(),
    query('external_id').optional().isString(),
];

const updateContactValidation = [
    body().custom((value) => {
        if (!value || typeof value !== 'object' || Array.isArray(value)) {
            throw new Error(messageKeys.validation.contactPayloadInvalid);
        }

        const invalidFields = Object.keys(value).filter((field) => !ALLOWED_UPDATE_FIELDS.has(field));

        if (invalidFields.length > 0) {
            throw new Error(messageKeys.validation.contactUpdateFieldNotAllowed);
        }

        return true;
    }),

    body('name')
        .optional()
        .trim()
        .notEmpty()
        .withMessage(messageKeys.validation.contactNameRequired),

    body('phone_number')
        .optional()
        .trim()
        .notEmpty()
        .withMessage(messageKeys.validation.contactPhoneRequired)
        .bail()
        .custom((value) => Boolean(normalizeAndValidatePhone(value)))
        .withMessage(messageKeys.validation.contactPhoneInvalid),

    body('company_name').optional({ nullable: true }).isString().trim(),
    body('external_id').optional({ nullable: true }).isString().trim(),

    body('city_id')
        .optional({ nullable: true })
        .isMongoId()
        .withMessage(messageKeys.validation.contactCityIdInvalid),
    body('area').optional({ nullable: true }).isString().trim(),
    body('address').optional({ nullable: true }).isString().trim(),
];

const contactIdValidation = [
    param('id').isMongoId().withMessage(messageKeys.validation.contactIdInvalid),
];

module.exports = {
    createContactValidation,
    listContactsValidation,
    updateContactValidation,
    contactIdValidation,
};
