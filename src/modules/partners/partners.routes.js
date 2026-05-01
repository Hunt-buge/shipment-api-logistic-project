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
 *             properties:
 *               name:
 *                 type: string
 *               phone_number:
 *                 type: string
 *                 nullable: true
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
