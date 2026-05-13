const express = require('express');
const serviceRoutesController = require('./service_routes.controller');

const authMiddleware = require('../../middleware/auth.middleware');
const requireAccountContext = require('../../middleware/requireAccountContext');
const requireAccountRoles = require('../../middleware/requireAccountRoles');
const validateRequest = require('../../middleware/validateRequest');

const {
    createServiceRouteValidation,
    updateServiceRouteValidation,
    listServiceRoutesValidation,
    serviceRouteIdValidation,
    availabilityValidation,
} = require('./service_routes.validation');

const router = express.Router();

// Availability is consumed by customer-create and logistics-create
// dialogs. It is account-context scoped so a caller must be acting on
// behalf of an account with admin/operations capability. Authority over
// the route's owner account is NOT required here — availability is a
// read-only "who serves this lane" surface for shipment creation.
router.get(
    '/availability',
    authMiddleware,
    requireAccountContext,
    requireAccountRoles(['admin', 'operations']),
    availabilityValidation,
    validateRequest,
    serviceRoutesController.listAvailability
);

// Setup-side CRUD. Authority gating (operator-admin OR admin/operations
// on the route owner account) is enforced by the service layer.
// `authMiddleware` only at the route line because the route owner is
// derived from the resource (origin_location.account_id), not from a
// fixed active account header.
router.post(
    '/',
    authMiddleware,
    createServiceRouteValidation,
    validateRequest,
    serviceRoutesController.createServiceRoute
);

router.get(
    '/',
    authMiddleware,
    listServiceRoutesValidation,
    validateRequest,
    serviceRoutesController.listServiceRoutes
);

router.get(
    '/:id',
    authMiddleware,
    serviceRouteIdValidation,
    validateRequest,
    serviceRoutesController.getServiceRouteById
);

router.patch(
    '/:id',
    authMiddleware,
    serviceRouteIdValidation,
    updateServiceRouteValidation,
    validateRequest,
    serviceRoutesController.updateServiceRoute
);

router.patch(
    '/:id/deactivate',
    authMiddleware,
    serviceRouteIdValidation,
    validateRequest,
    serviceRoutesController.deactivateServiceRoute
);

module.exports = router;
