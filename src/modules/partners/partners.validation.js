const { body, param, query } = require('express-validator');
const { messageKeys } = require('../../config/messageKeys');
const { normalizePhoneNumber, isValidPhoneNumber } = require('../../utils/phone');

const ALLOWED_CREATE_FIELDS = new Set([
    'name',
    'phone_number',
    'city_id',
]);

// Generic account-scoped PATCH /partners/:id intentionally does NOT accept
// linked_account_id. Partner-account linking is an operator-admin
// onboarding action; see operator-admin routes
// (PATCH /operator/partners/:partnerId/link-account).
const ALLOWED_UPDATE_FIELDS = new Set([
    'name',
    'phone_number',
    'city_id',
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

// Operator-admin partner linking. The `:accountId` is the target logistics
// account; the operator routes do NOT use the active-account context.
const operatorPartnerLinkCandidatesValidation = [
    param('accountId')
        .isMongoId()
        .withMessage(messageKeys.validation.partnerLinkTargetAccountNotFound),
];

const operatorPartnerLinkValidation = [
    param('partnerId')
        .isMongoId()
        .withMessage(messageKeys.validation.partnerIdInvalid),
    body().custom((value) => {
        if (!value || typeof value !== 'object' || Array.isArray(value)) {
            throw new Error(messageKeys.validation.partnerPayloadInvalid);
        }
        const keys = Object.keys(value);
        if (keys.length !== 1 || keys[0] !== 'linked_account_id') {
            throw new Error(messageKeys.validation.partnerPayloadInvalid);
        }
        return true;
    }),
    body('linked_account_id')
        .exists({ checkNull: false })
        .withMessage(messageKeys.validation.partnerLinkedAccountInvalid)
        .bail()
        .custom((value) => {
            if (value === null) return true;
            return /^[a-fA-F0-9]{24}$/.test(String(value));
        })
        .withMessage(messageKeys.validation.partnerLinkedAccountInvalid),
];

const customerShipmentCandidatesValidation = [
    query('from_city_id')
        .exists({ checkNull: true })
        .withMessage(messageKeys.validation.partnerPayloadInvalid)
        .bail()
        .isMongoId()
        .withMessage(messageKeys.validation.partnerPayloadInvalid),

    query('to_city_id')
        .exists({ checkNull: true })
        .withMessage(messageKeys.validation.partnerPayloadInvalid)
        .bail()
        .isMongoId()
        .withMessage(messageKeys.validation.partnerPayloadInvalid),
];

module.exports = {
    createPartnerValidation,
    listPartnersValidation,
    updatePartnerValidation,
    partnerIdValidation,
    operatorPartnerLinkCandidatesValidation,
    operatorPartnerLinkValidation,
    customerShipmentCandidatesValidation,
};
