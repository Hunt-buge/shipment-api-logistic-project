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
 * components:
 *   schemas:
 *     PackageType:
 *       type: object
 *       properties:
 *         id:
 *           type: string
 *           description: Mongo ObjectId of the package type
 *         key:
 *           type: string
 *           nullable: true
 *           pattern: '^[a-z][a-z0-9_]{0,63}$'
 *           description: |
 *             Canonical key for icon mapping and count-aware cargo summaries.
 *             Lowercase, must start with a letter, may contain letters, digits,
 *             and underscores. Required for new writes; existing pre-SHA-66
 *             rows may surface as null until the rollout runbook backfills them.
 *           example: box
 *         name:
 *           type: string
 *           description: English singular/base display name
 *           example: Box
 *         name_ar:
 *           type: string
 *           nullable: true
 *           description: Arabic singular/base display name
 *           example: صندوق
 *         name_plural:
 *           type: string
 *           nullable: true
 *           description: |
 *             English plural/display name used by the shipment-detail
 *             count-aware cargo summary (`${count} ${name_plural}`).
 *             Required for new writes; existing pre-SHA-66 rows may
 *             surface as null until the rollout runbook backfills them.
 *           example: Boxes
 *         name_plural_ar:
 *           type: string
 *           nullable: true
 *           description: Arabic plural/display name for the cargo summary
 *           example: صناديق
 *         is_active:
 *           type: boolean
 *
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
 *               - key
 *               - name
 *               - name_plural
 *             properties:
 *               key:
 *                 type: string
 *                 pattern: '^[a-z][a-z0-9_]{0,63}$'
 *                 description: |
 *                   Canonical key for icon mapping and count-aware cargo
 *                   summaries. Lowercase, must start with a letter, may
 *                   contain letters, digits, and underscores. Must be
 *                   unique across active package types.
 *                 example: box
 *               name:
 *                 type: string
 *                 description: English singular/base display name
 *                 example: Box
 *               name_ar:
 *                 type: string
 *                 description: Arabic singular/base display name
 *                 example: صندوق
 *               name_plural:
 *                 type: string
 *                 description: |
 *                   English plural/display name. Used by the shipment-detail
 *                   cargo summary for counts other than 1 (e.g. "3 Boxes").
 *                 example: Boxes
 *               name_plural_ar:
 *                 type: string
 *                 description: Arabic plural/display name
 *                 example: صناديق
 *     responses:
 *       201:
 *         description: Package type created
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 message_key:
 *                   type: string
 *                 message:
 *                   type: string
 *                 data:
 *                   $ref: '#/components/schemas/PackageType'
 *       400:
 *         description: |
 *           Validation error. `message_key` discriminates the specific
 *           failure (e.g. `validation.package_type_key_required`,
 *           `validation.package_type_key_invalid`,
 *           `validation.package_type_name_plural_required`,
 *           `validation.package_type_already_exists`,
 *           `validation.package_type_key_already_exists`).
 *       403:
 *         description: Forbidden — operator admin only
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
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 message_key:
 *                   type: string
 *                 message:
 *                   type: string
 *                 data:
 *                   type: array
 *                   items:
 *                     $ref: '#/components/schemas/PackageType'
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
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 message_key:
 *                   type: string
 *                 message:
 *                   type: string
 *                 data:
 *                   $ref: '#/components/schemas/PackageType'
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
 *     description: |
 *       Partial update. Every field is optional, but every field present
 *       in the body must satisfy the same rules as create (`key` must
 *       match the canonical pattern, `name` / `name_plural` must be
 *       non-empty when supplied). This is the surface operators use to
 *       backfill `key` / `name_plural` / `name_plural_ar` on existing
 *       package types — see the SHA-66 rollout runbook
 *       (docs/deployment/runbooks/sha-66-package-types-rollout.md).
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
 *               key:
 *                 type: string
 *                 pattern: '^[a-z][a-z0-9_]{0,63}$'
 *                 example: box
 *               name:
 *                 type: string
 *                 example: Box
 *               name_ar:
 *                 type: string
 *                 example: صندوق
 *               name_plural:
 *                 type: string
 *                 example: Boxes
 *               name_plural_ar:
 *                 type: string
 *                 example: صناديق
 *     responses:
 *       200:
 *         description: Package type updated
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 message_key:
 *                   type: string
 *                 message:
 *                   type: string
 *                 data:
 *                   $ref: '#/components/schemas/PackageType'
 *       400:
 *         description: |
 *           Validation error. `message_key` discriminates the specific
 *           failure (`validation.package_type_key_invalid`,
 *           `validation.package_type_name_plural_required`,
 *           `validation.package_type_already_exists`,
 *           `validation.package_type_key_already_exists`).
 *       403:
 *         description: Forbidden — operator admin only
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