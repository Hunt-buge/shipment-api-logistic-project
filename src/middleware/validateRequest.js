const { validationResult } = require('express-validator');
const { mapReadableMessage } = require('../utils/responseMessages');


function validateRequest(req, res, next) {
    const errors = validationResult(req);

    if (!errors.isEmpty()) {
        return res.status(400).json({
            message: 'validation_failed',
            errors: errors.array().map((err) => ({
                field: err.path,
                message_key: err.msg,
                message: mapReadableMessage(err.msg),
            })),
        });
    }

    next();
}

module.exports = validateRequest;