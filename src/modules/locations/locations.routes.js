const express = require('express');
const locationsController = require('./locations.controller');

const authMiddleware = require('../../middleware/auth.middleware');
const requireOperatorAdmin = require('../../middleware/requireOperatorAdmin');
const validateRequest = require('../../middleware/validateRequest');

const {
    createLocationValidation,
    listLocationsValidation,
    locationIdValidation,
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
 *         name: is_active
 *         schema:
 *           type: boolean
 *           default: true
 *         description: Filter by active status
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