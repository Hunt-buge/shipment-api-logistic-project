const express = require('express');
const shipmentsController = require('./shipments.controller');
const authMiddleware = require('../../middleware/auth.middleware');
const requireAccountContext = require('../../middleware/requireAccountContext');
const requireAccountRoles = require('../../middleware/requireAccountRoles');
const requireCapability = require('../../middleware/requireCapability');
const validateRequest = require('../../middleware/validateRequest');
const {
    createShipmentValidation,
    getShipmentByIdValidation,
    getShipmentByTrackingValidation,
    assignShipmentValidation,
    listShipmentsValidation,
    generateLabelsValidation,
    unassignShipmentValidation,
    pickupActionValidation,
    recordShipmentEventValidation,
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

// Lifecycle action endpoints (POST /:id/pickup-from-sender,
// /:id/receive-at-location, /:id/handover-to-account,
// /:id/dispatch-to-driver, /:id/deliver-to-recipient) were removed in v3
// Phase 1. They are replaced by the v3 event-command surface below.

/**
 * @swagger
 * /shipments/{id}/events:
 *   post:
 *     summary: V3 Phase 2A — record one happy-path shipment event
 *     description: |
 *       Appends exactly one row to `shipment_events` for the target shipment.
 *       Phase 2A only accepts the four happy-path event types (`picked_up`,
 *       `transferred`, `out_for_delivery`, `delivered`) and the two
 *       non-resolution confirmation states (`reported`, `confirmed`).
 *       Active account standing is enforced through `origin_account_id`,
 *       `current_account_id`, or a non-cancelled `route_chain.hops[].account_id`.
 *       The endpoint does NOT mutate shipment projection fields.
 *
 *       Allowed account roles: `admin`, `operations`, `driver`.
 *       `driver` is required so that Phase 2A1 receiving-side proof works:
 *       a driver acting under a standing account is the receiving side for
 *       `picked_up` and `out_for_delivery` (`to_holder.user_id` matches the
 *       active user) and must be able to record those events directly to
 *       earn the backend-derived `confirmed` state.
 *     tags: [Shipments]
 *     security:
 *       - bearerAuth: []
 *     responses:
 *       201:
 *         description: Event recorded
 *       400:
 *         description: Invalid event command payload
 *       403:
 *         description: Active account lacks standing on this shipment
 *       404:
 *         description: Shipment not found
 *       409:
 *         description: Sequence allocation conflict could not be resolved
 */
router.post(
    '/:id/events',
    authMiddleware,
    requireAccountContext,
    requireAccountRoles(['admin', 'operations', 'driver']),
    recordShipmentEventValidation,
    validateRequest,
    shipmentsController.recordShipmentEvent
);

/**
 * @swagger
 * /shipments/{id}/actions/pickup:
 *   post:
 *     summary: Phase 1 — record/confirm pickup as the shipment's `next_action`
 *     description: |
 *       Single shipment-action submit endpoint backing the portal Detail
 *       page's `next_action`. Eligibility, controlling-account resolution,
 *       driver validation, and event payload construction live in the
 *       service. The endpoint delegates to the existing v3 event-recording
 *       path, so backend confirmation derivation (reported vs confirmed)
 *       remains the single source of truth.
 *     tags: [Shipments]
 *     security:
 *       - bearerAuth: []
 */
router.post(
    '/:id/actions/pickup',
    authMiddleware,
    requireAccountContext,
    requireAccountRoles(['admin', 'operations', 'driver']),
    pickupActionValidation,
    validateRequest,
    shipmentsController.performPickupAction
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
 * /shipments/{id}/view:
 *   get:
 *     summary: Account-scoped read-only Shipment Detail view (portal product page)
 *     description: |
 *       Account-standing-scoped detail envelope. Allowed roles match the
 *       sibling /by-tracking/:tracking_id endpoint (admin / operations /
 *       driver) so an eligible driver can see the detail page that backs
 *       their `Confirm Pickup` next_action. The strict-standing check
 *       inside the controller (origin / current / non-cancelled route-chain hop) is the
 *       data gate — without standing, every caller including drivers
 *       receives a 404 with no detail payload. current_holder.account_id
 *       is intentionally NOT a visibility source, and the
 *       network+request_pickup broad-read exception used by the public
 *       tracking endpoint does NOT apply here. The list endpoint keeps
 *       its `shipments.view` capability gate so drivers cannot enumerate
 *       shipments.
 *     tags: [Shipments]
 *     security:
 *       - bearerAuth: []
 */
router.get(
    '/:id/view',
    authMiddleware,
    requireAccountContext,
    requireAccountRoles(['admin', 'operations', 'driver']),
    getShipmentByIdValidation,
    validateRequest,
    shipmentsController.getShipmentDetailView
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
    requireAccountContext,
    requireCapability('shipments.view'),
    listShipmentsValidation,
    validateRequest,
    shipmentsController.listShipments
);

module.exports = router;
