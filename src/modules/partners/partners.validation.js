const { body, param, query } = require('express-validator');
const { messageKeys } = require('../../config/messageKeys');
const { normalizePhoneNumber, isValidPhoneNumber } = require('../../utils/phone');

const ALLOWED_CREATE_FIELDS = new Set([
    'name',
    'phone_number',
    'city_id',
]);

const ALLOWED_UPDATE_FIELDS = new Set([
    'name',
    'phone_number',
    'city_id',
    'linked_account_id',
    'is_active',
]);

function normalizeAndValidatePhone(value) {
    const normalized = normalizePhoneNumber(value);
    return normalized && isValidPhoneNumber(normalized) ? normalized : null;
}

const createPartnerValidation = [
    body().custom((value) => {
        if (!value || typeof value !== 'object' || Array.isArray(value)) {
            throw new Error(messageKeys.validation.partnerPayloadInvalid);
        }

        const invalidFields = Object.keys(value).filter(
            (field) => !ALLOWED_CREATE_FIELDS.has(field)
        );

        if (invalidFields.length > 0) {
            throw new Error(messageKeys.validation.partnerPayloadInvalid);
        }

        return true;
    }),

    body('name')
        .trim()
        .notEmpty()
        .withMessage(messageKeys.validation.partnerNameRequired),

    body('phone_number')
        .exists({ checkNull: true })
        .withMessage(messageKeys.validation.partnerPhoneInvalid)
        .bail()
        .isString()
        .withMessage(messageKeys.validation.partnerPhoneInvalid)
        .bail()
        .custom((value) => {
            if (value.trim() === '') return false;
            return Boolean(normalizeAndValidatePhone(value));
        })
        .withMessage(messageKeys.validation.partnerPhoneInvalid),

    body('city_id')
        .optional({ nullable: true })
        .custom((value) => {
            if (value === null) return true;
            return /^[a-fA-F0-9]{24}$/.test(String(value));
        })
        .withMessage(messageKeys.validation.partnerPayloadInvalid),
];

const listPartnersValidation = [
    query('phone')
        .optional()
        .custom((value) => Boolean(normalizeAndValidatePhone(value)))
        .withMessage(messageKeys.validation.partnerPhoneInvalid),

    query('name').optional().isString(),

    query('city_id')
        .optional()
        .isMongoId()
        .withMessage(messageKeys.validation.partnerPayloadInvalid),

    query('linked_account_id')
        .optional()
        .isMongoId()
        .withMessage(messageKeys.validation.partnerPayloadInvalid),

    query('include_inactive')
        .optional()
        .isIn(['true', 'false'])
        .withMessage(messageKeys.validation.partnerPayloadInvalid),
];

const updatePartnerValidation = [
    body().custom((value) => {
        if (!value || typeof value !== 'object' || Array.isArray(value)) {
            throw new Error(messageKeys.validation.partnerPayloadInvalid);
        }

        const invalidFields = Object.keys(value).filter(
            (field) => !ALLOWED_UPDATE_FIELDS.has(field)
        );

        if (invalidFields.length > 0) {
            throw new Error(messageKeys.validation.partnerUpdateFieldNotAllowed);
        }

        return true;
    }),

    body('name')
        .optional()
        .trim()
        .notEmpty()
        .withMessage(messageKeys.validation.partnerNameRequired),

    body('phone_number')
        .optional()
        .isString()
        .bail()
        .custom((value) => {
            if (value.trim() === '') return false;
            return Boolean(normalizeAndValidatePhone(value));
        })
        .withMessage(messageKeys.validation.partnerPhoneInvalid),

    body('city_id')
        .optional({ nullable: true })
        .custom((value) => {
            if (value === null) return true;
            return /^[a-fA-F0-9]{24}$/.test(String(value));
        })
        .withMessage(messageKeys.validation.partnerPayloadInvalid),

    body('linked_account_id')
        .optional({ nullable: true })
        .custom((value) => {
            if (value === null) return true;
            return /^[a-fA-F0-9]{24}$/.test(String(value));
        })
        .withMessage(messageKeys.validation.partnerLinkedAccountInvalid),

    body('is_active')
        .optional()
        .isBoolean()
        .withMessage(messageKeys.validation.partnerPayloadInvalid),
];

const partnerIdValidation = [
    param('id')
        .isMongoId()
        .withMessage(messageKeys.validation.partnerIdInvalid),
];

module.exports = {
    createPartnerValidation,
    listPartnersValidation,
    updatePartnerValidation,
    partnerIdValidation,
};
