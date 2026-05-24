const { body, param, query } = require('express-validator');
const { messageKeys } = require('../../config/messageKeys');

// Canonical key contract. Must start with a lowercase letter and contain
// only lowercase letters, digits, and underscores. Length is bounded so
// the key stays usable as a stable client-side discriminator
// (e.g. `box`, `envelope`, `pallet_xl`).
const PACKAGE_TYPE_KEY_PATTERN = /^[a-z][a-z0-9_]{0,63}$/;

const createPackageTypeValidation = [
    body('key')
        .exists({ checkFalsy: true })
        .withMessage(messageKeys.validation.packageTypeKeyRequired)
        .bail()
        .isString()
        .withMessage(messageKeys.validation.packageTypeKeyInvalid)
        .bail()
        .trim()
        .matches(PACKAGE_TYPE_KEY_PATTERN)
        .withMessage(messageKeys.validation.packageTypeKeyInvalid),

    body('name')
        .trim()
        .notEmpty()
        .withMessage(messageKeys.validation.nameRequired),

    body('name_ar')
        .optional()
        .trim(),

    body('name_plural')
        .exists({ checkFalsy: true })
        .withMessage(messageKeys.validation.packageTypeNamePluralRequired)
        .bail()
        .trim()
        .notEmpty()
        .withMessage(messageKeys.validation.packageTypeNamePluralRequired),

    body('name_plural_ar')
        .optional()
        .trim(),
];

// Update validator: every field is optional, but when supplied it must
// satisfy the same rules as create (no empty strings, key must match the
// canonical pattern).
const updatePackageTypeValidation = [
    body('key')
        .optional()
        .isString()
        .withMessage(messageKeys.validation.packageTypeKeyInvalid)
        .bail()
        .trim()
        .matches(PACKAGE_TYPE_KEY_PATTERN)
        .withMessage(messageKeys.validation.packageTypeKeyInvalid),

    body('name')
        .optional()
        .trim()
        .notEmpty()
        .withMessage(messageKeys.validation.nameRequired),

    body('name_ar')
        .optional()
        .trim(),

    body('name_plural')
        .optional()
        .trim()
        .notEmpty()
        .withMessage(messageKeys.validation.packageTypeNamePluralRequired),

    body('name_plural_ar')
        .optional()
        .trim(),
];

const packageTypeIdValidation = [
    param('id')
        .isMongoId()
        .withMessage('validation.package_type_id_invalid'),
];

const listPackageTypesValidation = [
    query('include_inactive')
        .optional()
        .isIn(['true', 'false'])
        .withMessage('validation.is_active_invalid'),
];

module.exports = {
    createPackageTypeValidation,
    updatePackageTypeValidation,
    listPackageTypesValidation,
    packageTypeIdValidation,
    PACKAGE_TYPE_KEY_PATTERN,
};
