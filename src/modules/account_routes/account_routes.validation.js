const { body, param, query } = require('express-validator');
const { messageKeys } = require('../../config/messageKeys');

const createAccountRouteValidation = [
    body('account_id')
        .isMongoId()
        .withMessage('validation.account_id_invalid'),

    body('route_id')
        .isMongoId()
        .withMessage(messageKeys.validation.routeIdInvalid),
];

const listAccountRoutesValidation = [
    query('account_id')
        .optional()
        .isMongoId()
        .withMessage('validation.account_id_invalid'),

    query('route_id')
        .optional()
        .isMongoId()
        .withMessage(messageKeys.validation.routeIdInvalid),
];

const accountRouteIdValidation = [
    param('id')
        .isMongoId()
        .withMessage('validation.account_route_id_invalid'),
];

module.exports = {
    createAccountRouteValidation,
    listAccountRoutesValidation,
    accountRouteIdValidation,
};