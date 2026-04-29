const express = require('express');
const shipmentsController = require('./shipments.controller');
const authMiddleware = require('../../middleware/auth.middleware');
const requireAccountContext = require('../../middleware/requireAccountContext');
const requireAccountRoles = require('../../middleware/requireAccountRoles');
const validateRequest = require('../../middleware/validateRequest');
const {
    createShipmentValidation,
    getShipmentByIdValidation,
    getShipmentByTrackingValidation,
    assignShipmentValidation,
    listShipmentsValidation,
    generateLabelsValidation,
    unassignShipmentValidation,
    pickupFromSenderValidation,
    receiveAtLocationValidation,
    handoverToAccountValidation,
    dispatchToDriverValidation,
    deliverToRecipientValidation,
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
    requireAccountRoles(['admin', 'operations']),
    createShipmentValidation,
    validateRequest,
    shipmentsController.createShipment
);

router.post(
    '/:id/generate-labels',
    authMiddleware,
    requireAccountContext,
    requireAccountRoles(['admin', 'operations']),
    generateLabelsValidation,
    validateRequest,
    shipmentsController.generateLabels
);

router.post(
    '/:id/assignments',
    authMiddleware,
    requireAccountContext,
    requireAccountRoles(['admin', 'operations']),
    assignShipmentValidation,
    validateRequest,
    shipmentsController.assignShipment
);

router.delete(
    '/:id/assignments/current',
    authMiddleware,
    requireAccountContext,
    requireAccountRoles(['admin', 'operations']),
    unassignShipmentValidation,
    validateRequest,
    shipmentsController.unassignShipment
);

router.post(
    '/:id/pickup-from-sender',
    authMiddleware,
    requireAccountContext,
    requireAccountRoles(['admin', 'operations', 'driver']),
    pickupFromSenderValidation,
    validateRequest,
    shipmentsController.pickupFromSender
);

router.post(
    '/:id/receive-at-location',
    authMiddleware,
    requireAccountContext,
    requireAccountRoles(['admin', 'operations']),
    receiveAtLocationValidation,
    validateRequest,
    shipmentsController.receiveAtLocation
);

router.post(
    '/:id/handover-to-account',
    authMiddleware,
    requireAccountContext,
    requireAccountRoles(['admin', 'operations']),
    handoverToAccountValidation,
    validateRequest,
    shipmentsController.handoverToAccount
);

router.post(
    '/:id/dispatch-to-driver',
    authMiddleware,
    requireAccountContext,
    requireAccountRoles(['admin', 'operations', 'driver']),
    dispatchToDriverValidation,
    validateRequest,
    shipmentsController.dispatchToDriver
);

router.post(
    '/:id/deliver-to-recipient',
    authMiddleware,
    requireAccountContext,
    requireAccountRoles(['admin', 'operations', 'driver']),
    deliverToRecipientValidation,
    validateRequest,
    shipmentsController.deliverToRecipient
);

/**
 * @swagger
 * /shipments/by-tracking/{tracking_id}/scanner-result:
 *   get:
 *     summary: Scanner-result envelope for a tracking ID
 *     description: Returns either an action envelope (when the active account can perform a custody action on the shipment) or a shipment_view envelope (read-only Shipment View). Account-scoped. Requires authenticated user with active account context whose role is admin, operations, or driver.
 *     tags: [Shipments]
 *     security:
 *       - bearerAuth: []
 */
router.get(
    '/by-tracking/:tracking_id/scanner-result',
    authMiddleware,
    requireAccountContext,
    requireAccountRoles(['admin', 'operations', 'driver']),
    getShipmentByTrackingValidation,
    validateRequest,
    shipmentsController.getShipmentScannerResultByTrackingId
);

/**
 * @swagger
 * /shipments/by-tracking/{tracking_id}:
 *   get:
 *     summary: Get shipment by tracking ID (read-only Shipment View)
 *     description: Account-scoped read of the Shipment View for a tracking id. Requires authenticated user with active account context whose role is admin, operations, or driver. Visibility is enforced post-load against owner / fulfillment / operator / current_holder account ids.
 *     tags: [Shipments]
 *     security:
 *       - bearerAuth: []
 */
router.get(
    '/by-tracking/:tracking_id',
    authMiddleware,
    requireAccountContext,
    requireAccountRoles(['admin', 'operations', 'driver']),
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
    require('../../middleware/requireOperatorAdmin'),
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
    require('../../middleware/requireOperatorAdmin'),
    listShipmentsValidation,
    validateRequest,
    shipmentsController.listShipments
);

module.exports = router;
