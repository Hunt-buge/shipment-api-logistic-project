const express = require('express');
const routesController = require('./routes.controller');

const authMiddleware = require('../../middleware/auth.middleware');
const requireOperatorAdmin = require('../../middleware/requireOperatorAdmin');
const validateRequest = require('../../middleware/validateRequest');

const {
    createRouteValidation,
    routeIdValidation,
} = require('./routes.validation');

const router = express.Router();

/**
 * @swagger
 * /routes:
 *   post:
 *     summary: Create a new route
 *     tags: [Routes]
 *     security:
 *       - bearerAuth: []
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required:
 *               - destination_a_id
 *               - destination_b_id
 *             properties:
 *               destination_a_id:
 *                 type: string
 *                 example: "60d5ecb74b24c72b8c8b4567"
 *               destination_b_id:
 *                 type: string
 *                 example: "60d5ecb74b24c72b8c8b4568"
 *     responses:
 *       201:
 *         description: Route created
 *       400:
 *         description: Validation error or route already exists
 *       403:
 *         description: Forbidden
 */
router.post(
    '/',
    authMiddleware,
    requireOperatorAdmin,
    createRouteValidation,
    validateRequest,
    routesController.createRoute
);

/**
 * @swagger
 * /routes:
 *   get:
 *     summary: List routes
 *     tags: [Routes]
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: query
 *         name: is_active
 *         schema:
 *           type: boolean
 *           default: true
 *         description: Filter by active status
 *     responses:
 *       200:
 *         description: List of routes
 */
router.get(
    '/',
    authMiddleware,
    routesController.listRoutes
);

/**
 * @swagger
 * /routes/{id}:
 *   get:
 *     summary: Get route by ID
 *     tags: [Routes]
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema:
 *           type: string
 *         description: Route ID
 *     responses:
 *       200:
 *         description: Route details
 *       404:
 *         description: Route not found
 */
router.get(
    '/:id',
    authMiddleware,
    routeIdValidation,
    validateRequest,
    routesController.getRouteById
);

/**
 * @swagger
 * /routes/{id}:
 *   patch:
 *     summary: Update route
 *     tags: [Routes]
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema:
 *           type: string
 *         description: Route ID
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             properties:
 *               destination_a_id:
 *                 type: string
 *               destination_b_id:
 *                 type: string
 *     responses:
 *       200:
 *         description: Route updated
 *       400:
 *         description: Validation error
 *       403:
 *         description: Forbidden
 *       404:
 *         description: Route not found
 */
router.patch(
    '/:id',
    authMiddleware,
    requireOperatorAdmin,
    routeIdValidation,
    validateRequest,
    routesController.updateRoute
);

router.patch(
    '/:id/deactivate',
    authMiddleware,
    requireOperatorAdmin,
    routeIdValidation,
    validateRequest,
    routesController.deactivateRoute
);

module.exports = router;