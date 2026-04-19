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

/**
 * @swagger
 * /pickup-locations:
 *   post:
 *     summary: Create a new pickup location
 *     tags: [Pickup Locations]
 *     security:
 *       - bearerAuth: []
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required:
 *               - account_id
 *               - name
 *               - destination_id
 *             properties:
 *               account_id:
 *                 type: string
 *                 example: "60d5ecb74b24c72b8c8b4567"
 *               name:
 *                 type: string
 *                 example: "Main Warehouse"
 *               name_ar:
 *                 type: string
 *                 example: "المستودع الرئيسي"
 *               destination_id:
 *                 type: string
 *                 example: "60d5ecb74b24c72b8c8b4568"
 *               latitude:
 *                 type: number
 *                 example: 33.5138
 *               longitude:
 *                 type: number
 *                 example: 36.2765
 *               address_line:
 *                 type: string
 *                 example: "Industrial Area"
 *               contact_name:
 *                 type: string
 *                 example: "John Doe"
 *               phone_number:
 *                 type: string
 *                 example: "+963900000000"
 *     responses:
 *       201:
 *         description: Pickup location created
 *       400:
 *         description: Validation error
 *       403:
 *         description: Forbidden
 */
router.post(
    '/',
    authMiddleware,
    requireOperatorAdmin,
    createPickupLocationValidation,
    validateRequest,
    pickupLocationsController.createPickupLocation
);

/**
 * @swagger
 * /pickup-locations:
 *   get:
 *     summary: List pickup locations
 *     tags: [Pickup Locations]
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: query
 *         name: account_id
 *         schema:
 *           type: string
 *         description: Filter by account
 *       - in: query
 *         name: is_active
 *         schema:
 *           type: boolean
 *           default: true
 *         description: Filter by active status
 *     responses:
 *       200:
 *         description: List of pickup locations
 */
router.get(
    '/',
    authMiddleware,
    listPickupLocationsValidation,
    validateRequest,
    pickupLocationsController.listPickupLocations
);

/**
 * @swagger
 * /pickup-locations/{id}:
 *   get:
 *     summary: Get pickup location by ID
 *     tags: [Pickup Locations]
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema:
 *           type: string
 *         description: Pickup location ID
 *     responses:
 *       200:
 *         description: Pickup location details
 *       404:
 *         description: Pickup location not found
 */
router.get(
    '/:id',
    authMiddleware,
    pickupLocationIdValidation,
    validateRequest,
    pickupLocationsController.getPickupLocationById
);

/**
 * @swagger
 * /pickup-locations/{id}:
 *   patch:
 *     summary: Update pickup location
 *     tags: [Pickup Locations]
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema:
 *           type: string
 *         description: Pickup location ID
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             properties:
 *               name:
 *                 type: string
 *               name_ar:
 *                 type: string
 *               latitude:
 *                 type: number
 *               longitude:
 *                 type: number
 *               address_line:
 *                 type: string
 *               contact_name:
 *                 type: string
 *               phone_number:
 *                 type: string
 *     responses:
 *       200:
 *         description: Pickup location updated
 *       400:
 *         description: Validation error
 *       403:
 *         description: Forbidden
 *       404:
 *         description: Pickup location not found
 */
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