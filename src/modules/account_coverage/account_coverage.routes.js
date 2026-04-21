const express = require('express');
const accountCoverageController = require('./account_coverage.controller');
const authMiddleware = require('../../middleware/auth.middleware');
const requireOperatorAdmin = require('../../middleware/requireOperatorAdmin');
const validateRequest = require('../../middleware/validateRequest');
const { listCoverageValidation, syncCoverageValidation } = require('./account_coverage.validation');

const router = express.Router();

/**
 * @swagger
 * /account-coverage:
 *   get:
 *     summary: List coverage rows for an account
 *     tags: [Account Coverage]
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: query
 *         name: account_id
 *         required: true
 *         schema:
 *           type: string
 *       - in: query
 *         name: include_inactive
 *         schema:
 *           type: boolean
 *     responses:
 *       200:
 *         description: Coverage rows returned successfully
 *       400:
 *         description: Validation error
 */
router.get(
    '/',
    authMiddleware,
    requireOperatorAdmin,
    listCoverageValidation,
    validateRequest,
    accountCoverageController.listCoverage
);

/**
 * @swagger
 * /account-coverage/sync:
 *   put:
 *     summary: Sync full coverage state for an account
 *     tags: [Account Coverage]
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
 *               - ship_from_city_ids
 *               - deliver_to_city_ids
 *             properties:
 *               account_id:
 *                 type: string
 *               ship_from_city_ids:
 *                 type: array
 *                 items:
 *                   type: string
 *               deliver_to_city_ids:
 *                 type: array
 *                 items:
 *                   type: string
 *     responses:
 *       200:
 *         description: Coverage synced successfully
 *       400:
 *         description: Validation or business rule error
 */
router.put(
    '/sync',
    authMiddleware,
    requireOperatorAdmin,
    syncCoverageValidation,
    validateRequest,
    accountCoverageController.syncCoverage
);

module.exports = router;
