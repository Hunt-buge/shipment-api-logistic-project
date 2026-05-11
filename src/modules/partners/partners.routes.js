const express = require('express');
const partnersController = require('./partners.controller');

const authMiddleware = require('../../middleware/auth.middleware');
const requireAccountContext = require('../../middleware/requireAccountContext');
const requireAccountRoles = require('../../middleware/requireAccountRoles');
const validateRequest = require('../../middleware/validateRequest');

const {
    createPartnerValidation,
    listPartnersValidation,
    updatePartnerValidation,
    partnerIdValidation,
    customerShipmentCandidatesValidation,
} = require('./partners.validation');

const router = express.Router();

/**
 * @swagger
 * /partners:
 *   post:
 *     summary: Create a partner in the active account
 *     tags: [Partners]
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
 *               - phone_number
 *             properties:
 *               name:
 *                 type: string
 *               phone_number:
 *                 type: string
 *               city_id:
 *                 type: string
 *                 nullable: true
 *     responses:
 *       201:
 *         description: Partner created or restored from soft-deleted state
 *       400:
 *         description: Validation error
 *       409:
 *         description: Active partner with the same phone already exists
 */
router.post(
    '/',
    authMiddleware,
    requireAccountContext,
    requireAccountRoles(['admin', 'operations']),
    createPartnerValidation,
    validateRequest,
    partnersController.createPartner
);

/**
 * @swagger
 * /partners:
 *   get:
 *     summary: List or search partners in the active account
 *     description: Always scoped to the active account. Defaults exclude soft-deleted and inactive partners. Phone search uses exact normalized match. Name search uses case-insensitive partial match.
 *     tags: [Partners]
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: query
 *         name: phone
 *         schema:
 *           type: string
 *       - in: query
 *         name: name
 *         schema:
 *           type: string
 *       - in: query
 *         name: city_id
 *         schema:
 *           type: string
 *       - in: query
 *         name: linked_account_id
 *         schema:
 *           type: string
 *       - in: query
 *         name: include_inactive
 *         schema:
 *           type: string
 *           enum: [true, false]
 *     responses:
 *       200:
 *         description: Active partners
 */
router.get(
    '/',
    authMiddleware,
    requireAccountContext,
    requireAccountRoles(['admin', 'operations']),
    listPartnersValidation,
    validateRequest,
    partnersController.listPartners
);

/**
 * @swagger
 * /partners/customer-shipment-candidates:
 *   get:
 *     summary: List customer-create partner candidates for a city pair
 *     description: |
 *       Customer-create-only partner read path. Returns the active,
 *       non-deleted partners of the active account that may carry a
 *       customer-origin shipment from `from_city_id` to `to_city_id`.
 *       Linked partners are gated by the linked logistics account's
 *       active coverage pair (`can_ship_from` for `from_city_id` and
 *       `can_deliver_to` for `to_city_id`). Unlinked/off-platform
 *       partners are always included because the system cannot verify
 *       their serviceability. This is NOT the generic logistics-create
 *       partner selection surface.
 *     tags: [Partners]
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: query
 *         name: from_city_id
 *         required: true
 *         schema:
 *           type: string
 *       - in: query
 *         name: to_city_id
 *         required: true
 *         schema:
 *           type: string
 *     responses:
 *       200:
 *         description: Eligible partners for the supplied city pair
 *       400:
 *         description: Validation error
 */
router.get(
    '/customer-shipment-candidates',
    authMiddleware,
    requireAccountContext,
    requireAccountRoles(['admin', 'operations']),
    customerShipmentCandidatesValidation,
    validateRequest,
    partnersController.listCustomerShipmentCandidates
);

router.get(
    '/:id',
    authMiddleware,
    requireAccountContext,
    requireAccountRoles(['admin', 'operations']),
    partnerIdValidation,
    validateRequest,
    partnersController.getPartnerById
);

router.patch(
    '/:id',
    authMiddleware,
    requireAccountContext,
    requireAccountRoles(['admin', 'operations']),
    partnerIdValidation,
    updatePartnerValidation,
    validateRequest,
    partnersController.updatePartner
);

router.delete(
    '/:id',
    authMiddleware,
    requireAccountContext,
    requireAccountRoles(['admin', 'operations']),
    partnerIdValidation,
    validateRequest,
    partnersController.deletePartner
);

module.exports = router;
