const express = require('express');
const packageTypesController = require('./package_types.controller');

const authMiddleware = require('../../middleware/auth.middleware');
const requireOperatorAdmin = require('../../middleware/requireOperatorAdmin');
const validateRequest = require('../../middleware/validateRequest');

const {
    createPackageTypeValidation,
    updatePackageTypeValidation,
    listPackageTypesValidation,
    packageTypeIdValidation,
} = require('./package_types.validation');

const router = express.Router();

/**
 * @swagger
 * /package-types:
 *   post:
 *     summary: Create a new package type
 *     tags: [Package Types]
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
 *                 example: "Boxes"
 *               name_ar:
 *                 type: string
 *                 example: "صناديق"
 *     responses:
 *       201:
 *         description: Package type created
 *       400:
 *         description: Validation error
 *       403:
 *         description: Forbidden
 */
router.post(
    '/',
    authMiddleware,
    requireOperatorAdmin,
    createPackageTypeValidation,
    validateRequest,
    packageTypesController.createPackageType
);

/**
 * @swagger
 * /package-types:
 *   get:
 *     summary: List package types
 *     tags: [Package Types]
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: query
 *         name: include_inactive
 *         schema:
 *           type: boolean
 *           default: false
 *         description: Include inactive package types when true
 *     responses:
 *       200:
 *         description: List of package types
 */
router.get(
    '/',
    authMiddleware,
    requireOperatorAdmin,
    listPackageTypesValidation,
    validateRequest,
    packageTypesController.listPackageTypes
);

/**
 * @swagger
 * /package-types/{id}:
 *   get:
 *     summary: Get package type by ID
 *     tags: [Package Types]
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema:
 *           type: string
 *         description: Package type ID
 *     responses:
 *       200:
 *         description: Package type details
 *       404:
 *         description: Package type not found
 */
router.get(
    '/:id',
    authMiddleware,
    requireOperatorAdmin,
    packageTypeIdValidation,
    validateRequest,
    packageTypesController.getPackageTypeById
);

/**
 * @swagger
 * /package-types/{id}:
 *   patch:
 *     summary: Update package type
 *     tags: [Package Types]
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema:
 *           type: string
 *         description: Package type ID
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
 *     responses:
 *       200:
 *         description: Package type updated
 *       400:
 *         description: Validation error
 *       403:
 *         description: Forbidden
 *       404:
 *         description: Package type not found
 */
router.patch(
    '/:id',
    authMiddleware,
    requireOperatorAdmin,
    packageTypeIdValidation,
    updatePackageTypeValidation,
    validateRequest,
    packageTypesController.updatePackageType
);

router.patch(
    '/:id/deactivate',
    authMiddleware,
    requireOperatorAdmin,
    packageTypeIdValidation,
    validateRequest,
    packageTypesController.deactivatePackageType
);

module.exports = router;