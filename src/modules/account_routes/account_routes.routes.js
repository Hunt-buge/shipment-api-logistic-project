const express = require('express');
const accountRoutesController = require('./account_routes.controller');

const authMiddleware = require('../../middleware/auth.middleware');
const requireOperatorAdmin = require('../../middleware/requireOperatorAdmin');
const validateRequest = require('../../middleware/validateRequest');

const {
    createAccountRouteValidation,
    listAccountRoutesValidation,
    accountRouteIdValidation,
} = require('./account_routes.validation');

const router = express.Router();

/**
 * @swagger
 * /account-routes:
 *   post:
 *     summary: Create a new account route assignment
 *     tags: [Account Routes]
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
 *               - route_id
 *             properties:
 *               account_id:
 *                 type: string
 *                 example: "60d5ecb74b24c72b8c8b4567"
 *               route_id:
 *                 type: string
 *                 example: "60d5ecb74b24c72b8c8b4568"
 *     responses:
 *       201:
 *         description: Account route created
 *       400:
 *         description: Validation error or already exists
 *       403:
 *         description: Forbidden
 */
router.post(
    '/',
    authMiddleware,
    requireOperatorAdmin,
    createAccountRouteValidation,
    validateRequest,
    accountRoutesController.createAccountRoute
);

/**
 * @swagger
 * /account-routes:
 *   get:
 *     summary: List account routes
 *     tags: [Account Routes]
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: query
 *         name: account_id
 *         schema:
 *           type: string
 *         description: Filter by account
 *       - in: query
 *         name: route_id
 *         schema:
 *           type: string
 *         description: Filter by route
 *       - in: query
 *         name: is_active
 *         schema:
 *           type: boolean
 *           default: true
 *         description: Filter by active status
 *     responses:
 *       200:
 *         description: List of account routes
 */
router.get(
    '/',
    authMiddleware,
    listAccountRoutesValidation,
    validateRequest,
    accountRoutesController.listAccountRoutes
);

/**
 * @swagger
 * /account-routes/{id}/deactivate:
 *   patch:
 *     summary: Deactivate account route
 *     tags: [Account Routes]
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema:
 *           type: string
 *         description: Account route ID
 *     responses:
 *       200:
 *         description: Account route deactivated
 *       403:
 *         description: Forbidden
 *       404:
 *         description: Account route not found
 */
router.patch(
    '/:id/deactivate',
    authMiddleware,
    requireOperatorAdmin,
    accountRouteIdValidation,
    validateRequest,
    accountRoutesController.deactivateAccountRoute
);

module.exports = router;