const { body, query } = require('express-validator');

const listCoverageValidation = [
    query('account_id')
        .notEmpty()
        .withMessage('validation.account_id_required')
        .isMongoId()
        .withMessage('validation.account_id_invalid'),

    query('include_inactive')
        .optional()
        .isIn(['true', 'false'])
        .withMessage('validation.include_inactive_invalid'),
];

const syncCoverageValidation = [
    body('account_id')
        .notEmpty()
        .withMessage('validation.account_id_required')
        .isMongoId()
        .withMessage('validation.account_id_invalid'),

    body('ship_from_city_ids')
        .isArray()
        .withMessage('validation.ship_from_city_ids_must_be_array'),

    body('ship_from_city_ids.*')
        .isMongoId()
        .withMessage('validation.ship_from_city_ids_invalid'),

    body('deliver_to_city_ids')
        .isArray()
        .withMessage('validation.deliver_to_city_ids_must_be_array'),

    body('deliver_to_city_ids.*')
        .isMongoId()
        .withMessage('validation.deliver_to_city_ids_invalid'),
];

module.exports = {
    listCoverageValidation,
    syncCoverageValidation,
};
