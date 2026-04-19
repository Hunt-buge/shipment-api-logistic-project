const { body, param } = require('express-validator');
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

module.exports = {
    createPackageTypeValidation,
    packageTypeIdValidation,
};