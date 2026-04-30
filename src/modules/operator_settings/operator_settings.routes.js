const express = require('express');
const operatorSettingsController = require('./operator_settings.controller');
const authMiddleware = require('../../middleware/auth.middleware');
const requireAccountContext = require('../../middleware/requireAccountContext');
const requireAccountRoles = require('../../middleware/requireAccountRoles');
const validateRequest = require('../../middleware/validateRequest');
const {
    updateCurrentOperatorSettingsValidation,
} = require('./operator_settings.validation');

const router = express.Router();

router.get(
    '/current',
    authMiddleware,
    requireAccountContext,
    requireAccountRoles(['admin']),
    operatorSettingsController.getCurrentOperatorSettings
);

router.patch(
    '/current',
    authMiddleware,
    requireAccountContext,
    requireAccountRoles(['admin']),
    updateCurrentOperatorSettingsValidation,
    validateRequest,
    operatorSettingsController.updateCurrentOperatorSettings
);

module.exports = router;
