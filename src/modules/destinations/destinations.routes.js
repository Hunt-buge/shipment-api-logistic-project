const express = require('express');
const destinationsController = require('./destinations.controller');

const authMiddleware = require('../../middleware/auth.middleware');
const requireAccountContext = require('../../middleware/requireAccountContext');
const requireOperatorAdmin = require('../../middleware/requireOperatorAdmin');
const validateRequest = require('../../middleware/validateRequest');

const {
    createDestinationValidation,
    listDestinationsValidation,
    destinationIdValidation,
} = require('./destinations.validation');

const router = express.Router();

/**
 * @swagger
 * /destinations:
 *   post:
 *     summary: Create a new destination
 *     tags: [Destinations]
 *     security:
 *       - bearerAuth: []
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required:
 *               - name
 *               - type
 *             properties:
 *               name:
 *                 type: string
 *                 example: "Damascus"
 *               name_ar:
 *                 type: string
 *                 example: "دمشق"
 *               parent_id:
 *                 type: string
 *                 nullable: true
 *                 example: "60d5ecb74b24c72b8c8b4567"
 *               type:
 *                 type: string
 *                 enum: [country, governorate, city, district, neighborhood]
 *                 example: "city"
 *     responses:
 *       201:
 *         description: Destination created
 *       400:
 *         description: Validation error
 *       403:
 *         description: Forbidden
 */
router.post(
    '/',
    authMiddleware,
    requireOperatorAdmin,
    createDestinationValidation,
    validateRequest,
    destinationsController.createDestination
);

/**
 * @swagger
 * /destinations:
 *   get:
 *     summary: List destinations
 *     tags: [Destinations]
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: query
 *         name: type
 *         schema:
 *           type: string
 *           enum: [country, governorate, city, district, neighborhood]
 *         description: Filter by type
 *       - in: query
 *         name: parent_id
 *         schema:
 *           type: string
 *         description: Filter by direct parent destination ID
 *       - in: query
 *         name: include_inactive
 *         schema:
 *           type: boolean
 *           default: false
 *         description: Include inactive destinations in results when true
 *     responses:
 *       200:
 *         description: List of destinations
 */
// Listing destinations is read-only metadata used by anyone with an active
// account context (filter dropdowns, ship-from-city pickers, etc.). Write
// endpoints below remain operator-admin-only.
router.get(
    '/',
    authMiddleware,
    requireAccountContext,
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