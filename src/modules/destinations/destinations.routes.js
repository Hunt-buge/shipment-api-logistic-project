const express = require('express');
const destinationsController = require('./destinations.controller');

const authMiddleware = require('../../middleware/auth.middleware');
const requireOperatorAdmin = require('../../middleware/requireOperatorAdmin');
const validateRequest = require('../../middleware/validateRequest');

const {
    createDestinationValidation,
    listDestinationsValidation,
    destinationIdValidation,
} = require('./destinations.validation');

const router = express.Router();

router.post(
    '/',
    authMiddleware,
    requireOperatorAdmin,
    createDestinationValidation,
    validateRequest,
    destinationsController.createDestination
);

router.get(
    '/',
    authMiddleware,
    listDestinationsValidation,
    validateRequest,
    destinationsController.listDestinations
);

router.get(
    '/:id',
    authMiddleware,
    destinationIdValidation,
    validateRequest,
    destinationsController.getDestinationById
);

router.patch(
    '/:id',
    authMiddleware,
    requireOperatorAdmin,
    destinationIdValidation,
    validateRequest,
    destinationsController.updateDestination
);

router.patch(
    '/:id/deactivate',
    authMiddleware,
    requireOperatorAdmin,
    destinationIdValidation,
    validateRequest,
    destinationsController.deactivateDestination
);

module.exports = router;