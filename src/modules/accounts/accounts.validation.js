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

    body('account_profile')
        .isIn(['business', 'individual'])
        .withMessage(messageKeys.validation.accountProfileInvalid),

    body('account_profile').custom((accountProfile, { req }) => {
        const { account_type: accountType } = req.body;

        if (
            (accountType === 'operator' || accountType === 'logistics') &&
            accountProfile !== 'business'
        ) {
            throw new Error('validation.account_profile_not_allowed_for_account_type');
        }

        return true;
    }),
];

const addUserToAccountValidation = [
    param('accountId')
        .isMongoId()
        .withMessage('validation.account_id_invalid'),

    body('phone_number')
        .trim()
        .notEmpty()
        .withMessage('validation.phone_number_required'),

    body('role')
        .isIn(['admin', 'operations', 'driver'])
        .withMessage('validation.role_invalid'),
];

const addUserToCurrentAccountValidation = [
    body('phone_number')
        .trim()
        .notEmpty()
        .withMessage(messageKeys.validation.phoneNumberRequired),

    body('role')
        .isIn(['admin', 'operations', 'driver'])
        .withMessage(messageKeys.validation.roleInvalid),
];

module.exports = {
    createAccountValidation,
    addUserToAccountValidation,
    addUserToCurrentAccountValidation,
};