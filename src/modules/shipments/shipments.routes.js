const express = require('express');
const shipmentsController = require('./shipments.controller');
const authMiddleware = require('../../middleware/auth.middleware');
const requireOperatorAdmin = require('../../middleware/requireOperatorAdmin');
const requireAccountContext = require('../../middleware/requireAccountContext');
const requireAccountRoles = require('../../middleware/requireAccountRoles');
const validateRequest = require('../../middleware/validateRequest');
const {
    createShipmentValidation,
    getShipmentByIdValidation,
    getShipmentByTrackingValidation,
    listShipmentsValidation,
    generateLabelsValidation,
} = require('./shipments.validation');

const router = express.Router();

/**
 * @swagger
 * /shipments:
 *   post:
 *     summary: Create shipment and package labels
 *     tags: [Shipments]
 *     security:
 *       - bearerAuth: []
 *     responses:
 *       201:
 *         description: Shipment created
 */
router.post(
    '/',
    authMiddleware,
    requireAccountContext,
    requireAccountRoles(['admin', 'operations', 'driver']),
    createShipmentValidation,
    validateRequest,
    shipmentsController.createShipment
);

router.post(
    '/:id/generate-labels',
    authMiddleware,
    requireOperatorAdmin,
    generateLabelsValidation,
    validateRequest,
    shipmentsController.generateLabels
);

/**
 * @swagger
 * /shipments/by-tracking/{tracking_id}:
 *   get:
 *     summary: Get shipment by tracking ID with packages
 *     tags: [Shipments]
 *     security:
 *       - bearerAuth: []
 */
router.get(
    '/by-tracking/:tracking_id',
    authMiddleware,
    requireOperatorAdmin,
    getShipmentByTrackingValidation,
    validateRequest,
    shipmentsController.getShipmentByTrackingId
);

/**
 * @swagger
 * /shipments/{id}:
 *   get:
 *     summary: Get shipment by internal ID with packages
 *     tags: [Shipments]
 *     security:
 *       - bearerAuth: []
 */
router.get(
    '/:id',
    authMiddleware,
    requireOperatorAdmin,
    getShipmentByIdValidation,
    validateRequest,
    shipmentsController.getShipmentById
);

/**
 * @swagger
 * /shipments:
 *   get:
 *     summary: List shipments (summary view)
 *     tags: [Shipments]
 *     security:
 *       - bearerAuth: []
 */
router.get(
    '/',
    authMiddleware,
    requireOperatorAdmin,
    listShipmentsValidation,
    validateRequest,
    shipmentsController.listShipments
);

module.exports = router;
