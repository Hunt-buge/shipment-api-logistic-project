const { param } = require('express-validator');

const deactivateUserValidation = [
    param('user_id')
        .isMongoId()
        .withMessage('validation.user_id_invalid'),
];

module.exports = {
    deactivateUserValidation,
};
