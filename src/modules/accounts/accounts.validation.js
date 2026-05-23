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

// Hard-reject the retired field name. Clients must send `default_location_id`;
// `default_ship_from_city_id` is no longer accepted on member create/edit
// payloads. The validator surfaces this as a typed key so clients can
// distinguish "wrong field name" from "valid id" / "invalid id".
const rejectLegacyDefaultShipFromCity = body('default_ship_from_city_id')
    .not()
    .exists()
    .withMessage(messageKeys.validation.memberDefaultLocationIdForbidden);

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

    // Optional default location for the membership. The validator only
    // enforces shape (MongoId); cross-field business rules — account
    // ownership, active, destination active + city-type, and the
    // logistics-account requirement — live server-side in the accounts
    // service so create + edit share one rule.
    body('default_location_id')
        .optional({ nullable: true })
        .isMongoId()
        .withMessage(messageKeys.validation.memberDefaultLocationIdInvalid),

    rejectLegacyDefaultShipFromCity,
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

    body('default_location_id')
        .optional({ nullable: true })
        .isMongoId()
        .withMessage(messageKeys.validation.memberDefaultLocationIdInvalid),

    rejectLegacyDefaultShipFromCity,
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
    body('default_location_id')
        .optional({ nullable: true })
        .isMongoId()
        .withMessage(messageKeys.validation.memberDefaultLocationIdInvalid),
    body('is_active')
        .optional()
        .custom((value) => typeof value === 'boolean')
        .withMessage(messageKeys.validation.isActiveInvalid),

    rejectLegacyDefaultShipFromCity,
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
    body('default_location_id')
        .optional({ nullable: true })
        .isMongoId()
        .withMessage(messageKeys.validation.memberDefaultLocationIdInvalid),
    body('is_active')
        .optional()
        .custom((value) => typeof value === 'boolean')
        .withMessage(messageKeys.validation.isActiveInvalid),

    rejectLegacyDefaultShipFromCity,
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
