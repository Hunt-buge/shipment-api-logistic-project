const { body, param } = require('express-validator');
const { messageKeys } = require('../../config/messageKeys');

const createAccountValidation = [
    body('name')
        .trim()
        .notEmpty()
        .withMessage(messageKeys.validation.nameRequired),

    body('account_type')
        .isIn(['operator', 'logistics', 'customer'])
        .withMessage(messageKeys.validation.accountTypeInvalid),
];

const addUserToAccountValidation = [
    param('accountId')
        .isMongoId()
        .withMessage('validation.account_id_invalid'),

    body('first_name')
        .trim()
        .notEmpty()
        .withMessage(messageKeys.validation.nameRequired),

    body('last_name')
        .trim()
        .notEmpty()
        .withMessage(messageKeys.validation.nameRequired),

    body('phone_number')
        .trim()
        .notEmpty()
        .withMessage('validation.phone_number_required'),

    body('email')
        .optional({ nullable: true, checkFalsy: true })
        .isEmail()
        .withMessage('validation.email_invalid'),

    body('role')
        .isIn(['admin', 'operations', 'driver'])
        .withMessage('validation.role_invalid'),

    // Optional logistics-account default ship-from city. Same shape rule
    // as editMemberValidation: must be a MongoId when provided, may be
    // null/empty to leave the field unset. Cross-field validation
    // (destination exists, type=city, is_active) lives server-side in
    // the service so create + edit share the same rule.
    body('default_ship_from_city_id')
        .optional({ nullable: true, checkFalsy: true })
        .isMongoId()
        .withMessage(messageKeys.validation.destinationIdInvalid),
];

const addUserToCurrentAccountValidation = [
    body('first_name')
        .trim()
        .notEmpty()
        .withMessage(messageKeys.validation.nameRequired),

    body('last_name')
        .trim()
        .notEmpty()
        .withMessage(messageKeys.validation.nameRequired),

    body('phone_number')
        .trim()
        .notEmpty()
        .withMessage(messageKeys.validation.phoneNumberRequired),

    body('email')
        .optional({ nullable: true, checkFalsy: true })
        .isEmail()
        .withMessage('validation.email_invalid'),

    body('role')
        .isIn(['admin', 'operations', 'driver'])
        .withMessage(messageKeys.validation.roleInvalid),

    body('default_ship_from_city_id')
        .optional({ nullable: true, checkFalsy: true })
        .isMongoId()
        .withMessage(messageKeys.validation.destinationIdInvalid),
];

const accountIdParamValidation = [
    param('accountId')
        .isMongoId()
        .withMessage(messageKeys.validation.accountIdInvalid),
];

const updateAccountValidation = [
    body('name')
        .optional()
        .isString()
        .trim()
        .notEmpty()
        .withMessage(messageKeys.validation.nameRequired),

    body('is_active')
        .optional()
        .isBoolean()
        .withMessage(messageKeys.validation.isActiveInvalid),
];

const editMemberValidation = [
    param('accountId').isMongoId().withMessage(messageKeys.validation.accountIdInvalid),
    param('userRoleId').isMongoId().withMessage('validation.user_role_id_invalid'),

    body('first_name').optional().trim().notEmpty().withMessage(messageKeys.validation.nameRequired),
    body('last_name').optional().trim().notEmpty().withMessage(messageKeys.validation.nameRequired),
    body('phone_number').optional().trim().notEmpty().withMessage(messageKeys.validation.phoneNumberRequired),
    body('email').optional({ nullable: true, checkFalsy: true }).isEmail().withMessage('validation.email_invalid'),
    body('role').isIn(['admin', 'operations', 'driver']).withMessage('validation.role_invalid'),
    body('default_ship_from_city_id')
        .optional({ nullable: true })
        .isMongoId()
        .withMessage(messageKeys.validation.destinationIdInvalid),
];

const memberActionValidation = [
    param('accountId').isMongoId().withMessage(messageKeys.validation.accountIdInvalid),
    param('userRoleId').isMongoId().withMessage('validation.user_role_id_invalid'),
];

// Active-account variants — same body shape, no accountId param (it's
// resolved from req.account on the route).
const editCurrentAccountMemberValidation = [
    param('userRoleId').isMongoId().withMessage('validation.user_role_id_invalid'),

    body('first_name').optional().trim().notEmpty().withMessage(messageKeys.validation.nameRequired),
    body('last_name').optional().trim().notEmpty().withMessage(messageKeys.validation.nameRequired),
    body('phone_number').optional().trim().notEmpty().withMessage(messageKeys.validation.phoneNumberRequired),
    body('email').optional({ nullable: true, checkFalsy: true }).isEmail().withMessage('validation.email_invalid'),
    body('role').isIn(['admin', 'operations', 'driver']).withMessage('validation.role_invalid'),
    body('default_ship_from_city_id')
        .optional({ nullable: true })
        .isMongoId()
        .withMessage(messageKeys.validation.destinationIdInvalid),
];

const currentAccountMemberActionValidation = [
    param('userRoleId').isMongoId().withMessage('validation.user_role_id_invalid'),
];

module.exports = {
    createAccountValidation,
    addUserToAccountValidation,
    addUserToCurrentAccountValidation,
    accountIdParamValidation,
    updateAccountValidation,
    editMemberValidation,
    memberActionValidation,
    editCurrentAccountMemberValidation,
    currentAccountMemberActionValidation,
};