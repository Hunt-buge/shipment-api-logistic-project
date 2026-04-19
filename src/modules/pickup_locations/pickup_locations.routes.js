const express = require('express');
const pickupLocationsController = require('./pickup_locations.controller');

const authMiddleware = require('../../middleware/auth.middleware');
const requireOperatorAdmin = require('../../middleware/requireOperatorAdmin');
const validateRequest = require('../../middleware/validateRequest');

const {
    createPickupLocationValidation,
    listPickupLocationsValidation,
    pickupLocationIdValidation,
} = require('./pickup_locations.validation');

const router = express.Router();

router.post(
    '/',
    authMiddleware,
    requireOperatorAdmin,
    createPickupLocationValidation,
    validateRequest,
    pickupLocationsController.createPickupLocation
);

router.get(
    '/',
    authMiddleware,
    listPickupLocationsValidation,
    validateRequest,
    pickupLocationsController.listPickupLocations
);

router.get(
    '/:id',
    authMiddleware,
    pickupLocationIdValidation,
    validateRequest,
    pickupLocationsController.getPickupLocationById
);

router.patch(
    '/:id',
    authMiddleware,
    requireOperatorAdmin,
    pickupLocationIdValidation,
    validateRequest,
    pickupLocationsController.updatePickupLocation
);

router.patch(
    '/:id/deactivate',
    authMiddleware,
    requireOperatorAdmin,
    pickupLocationIdValidation,
    validateRequest,
    pickupLocationsController.deactivatePickupLocation
);

module.exports = router;