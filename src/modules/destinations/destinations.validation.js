const { body, param, query } = require('express-validator');
const { messageKeys } = require('../../config/messageKeys');

const destinationTypes = ['country', 'governorate', 'city', 'district', 'neighborhood'];

const createDestinationValidation = [
    body('name')
        .trim()
        .notEmpty()
        .withMessage(messageKeys.validation.nameRequired),

    body('name_ar')
        .optional()
        .trim(),

    body('type')
        .isIn(destinationTypes)
        .withMessage(messageKeys.validation.destinationTypeInvalid),

    body('parent_id')
        .optional({ nullable: true, checkFalsy: true })
        .isMongoId()
        .withMessage(messageKeys.validation.parentIdInvalid),
];

const listDestinationsValidation = [
    query('parent_id')
        .optional()
        .isMongoId()
        .withMessage('validation.parent_id_invalid'),

    query('type')
        .optional()
        .isIn(destinationTypes)
        .withMessage('validation.destination_type_invalid'),

    query('include_inactive')
        .optional()
        .isIn(['true', 'false'])
        .withMessage('validation.is_active_invalid'),
];

const destinationIdValidation = [
    param('id')
        .isMongoId()
        .withMessage('validation.destination_id_invalid'),
];

module.exports = {
    createDestinationValidation,
    listDestinationsValidation,
    destinationIdValidation,
};