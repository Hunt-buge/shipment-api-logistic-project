const express = require('express');
const accountRoutesController = require('./account_routes.controller');

const authMiddleware = require('../../middleware/auth.middleware');
const requireOperatorAdmin = require('../../middleware/requireOperatorAdmin');
const validateRequest = require('../../middleware/validateRequest');

const {
    createAccountRouteValidation,
    listAccountRoutesValidation,
    accountRouteIdValidation,
} = require('./account_routes.validation');

const router = express.Router();

router.post(
    '/',
    authMiddleware,
    requireOperatorAdmin,
    createAccountRouteValidation,
    validateRequest,
    accountRoutesController.createAccountRoute
);

router.get(
    '/',
    authMiddleware,
    listAccountRoutesValidation,
    validateRequest,
    accountRoutesController.listAccountRoutes
);

router.patch(
    '/:id/deactivate',
    authMiddleware,
    requireOperatorAdmin,
    accountRouteIdValidation,
    validateRequest,
    accountRoutesController.deactivateAccountRoute
);

module.exports = router;