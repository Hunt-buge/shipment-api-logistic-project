const { body, param, query } = require('express-validator');
const { messageKeys } = require('../../config/messageKeys');

const createPackageTypeValidation = [
    body('name')
        .trim()
        .notEmpty()
        .withMessage(messageKeys.validation.nameRequired),

    body('name_ar')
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
    listPackageTypesValidation,
    packageTypeIdValidation,
};