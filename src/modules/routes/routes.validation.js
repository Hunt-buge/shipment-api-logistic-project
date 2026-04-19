const { body, param } = require('express-validator');
const { messageKeys } = require('../../config/messageKeys');

const createRouteValidation = [
    body('destination_a_id')
        .isMongoId()
        .withMessage(messageKeys.validation.destinationIdInvalid),

    body('destination_b_id')
        .isMongoId()
        .withMessage(messageKeys.validation.destinationIdInvalid),
];

const routeIdValidation = [
    param('id')
        .isMongoId()
        .withMessage('validation.route_id_invalid'),
];

module.exports = {
    createRouteValidation,
    routeIdValidation,
};