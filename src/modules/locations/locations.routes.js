const express = require('express');
const locationsController = require('./locations.controller');

const authMiddleware = require('../../middleware/auth.middleware');
const requireOperatorAdmin = require('../../middleware/requireOperatorAdmin');
const validateRequest = require('../../middleware/validateRequest');

const {
    createLocationValidation,
    listLocationsValidation,
    locationIdValidation,
    updateLocationValidation,
} = require('./locations.validation');

const router = express.Router();

/**
 * @swagger
 * /locations:
 *   post:
 *     summary: Create a new location
 *     tags: [Locations]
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
 *         description: Location created
 *       400:
 *         description: Validation error
 *       403:
 *         description: Forbidden
 */
router.post(
    '/',
    authMiddleware,
    requireOperatorAdmin,
    createLocationValidation,
    validateRequest,
    locationsController.createLocation
);

/**
 * @swagger
 * /locations:
 *   get:
 *     summary: List locations
 *     tags: [Locations]
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: query
 *         name: account_id
 *         schema:
 *           type: string
 *         description: Filter by account
 *       - in: query
 *         name: destination_id
 *         schema:
 *           type: string
 *         description: Filter by destination
 *       - in: query
 *         name: include_inactive
 *         schema:
 *           type: string
 *           enum: ["true", "false"]
 *           default: "false"
 *         description: When true, include both active and inactive locations. By default, only active locations are returned.
 *     responses:
 *       200:
 *         description: List of locations
 */
router.get(
    '/',
    authMiddleware,
    listLocationsValidation,
    validateRequest,
    locationsController.listLocations
);

/**
 * @swagger
 * /locations/{id}:
 *   get:
 *     summary: Get location by ID
 *     tags: [Locations]
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema:
 *           type: string
 *         description: Location ID
 *     responses:
 *       200:
 *         description: Location details
 *       404:
 *         description: Location not found
 */
router.get(
    '/:id',
    authMiddleware,
    locationIdValidation,
    validateRequest,
    locationsController.getLocationById
);

/**
 * @swagger
 * /locations/{id}:
 *   patch:
 *     summary: Update location
 *     tags: [Locations]
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema:
 *           type: string
 *         description: Location ID
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             additionalProperties: false
 *             properties:
 *               name:
 *                 type: string
 *                 description: Optional non-empty trimmed string
 *               name_ar:
 *                 type: string
 *                 description: Optional trimmed string
 *               destination_id:
 *                 type: string
 *                 description: Optional destination MongoId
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
 *               is_active:
 *                 type: boolean
 *             description: Only the listed fields are allowed in the update payload.
 *     responses:
 *       200:
 *         description: Location updated
 *       400:
 *         description: Validation error
 *       403:
 *         description: Forbidden
 *       404:
 *         description: Location not found
 */
router.patch(
    '/:id',
    authMiddleware,
    requireOperatorAdmin,
    locationIdValidation,
    updateLocationValidation,
    validateRequest,
    locationsController.updateLocation
);

router.patch(
    '/:id/deactivate',
    authMiddleware,
    requireOperatorAdmin,
    locationIdValidation,
    validateRequest,
    locationsController.deactivateLocation
);

module.exports = router;