const express = require('express');
const routesController = require('./routes.controller');

const authMiddleware = require('../../middleware/auth.middleware');
const requireOperatorAdmin = require('../../middleware/requireOperatorAdmin');
const validateRequest = require('../../middleware/validateRequest');

const {
    createRouteValidation,
    routeIdValidation,
} = require('./routes.validation');

const router = express.Router();

router.post(
    '/',
    authMiddleware,
    requireOperatorAdmin,
    createRouteValidation,
    validateRequest,
    routesController.createRoute
);

router.get(
    '/',
    authMiddleware,
    routesController.listRoutes
);

router.get(
    '/:id',
    authMiddleware,
    routeIdValidation,
    validateRequest,
    routesController.getRouteById
);

router.patch(
    '/:id',
    authMiddleware,
    requireOperatorAdmin,
    routeIdValidation,
    validateRequest,
    routesController.updateRoute
);

router.patch(
    '/:id/deactivate',
    authMiddleware,
    requireOperatorAdmin,
    routeIdValidation,
    validateRequest,
    routesController.deactivateRoute
);

module.exports = router;