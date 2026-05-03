const express = require('express');
const accountsController = require('./accounts.controller');

const authMiddleware = require('../../middleware/auth.middleware');
const requireOperatorAdmin = require('../../middleware/requireOperatorAdmin');
const requireAccountContext = require('../../middleware/requireAccountContext');
const requireAccountRoles = require('../../middleware/requireAccountRoles');

const {
    createAccountValidation,
    addUserToAccountValidation,
    addUserToCurrentAccountValidation,
    accountIdParamValidation,
    updateAccountValidation,
    editMemberValidation,
    memberActionValidation,
    editCurrentAccountMemberValidation,
    currentAccountMemberActionValidation,
} = require('./accounts.validation');
const validateRequest = require('../../middleware/validateRequest');

const router = express.Router();

router.get(
    '/',
    authMiddleware,
    requireOperatorAdmin,
    accountsController.listAccounts
);

/**
 * @swagger
 * /accounts:
 *   post:
 *     summary: Create a new account
 *     tags: [Accounts]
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
 *               - account_type
 *             properties:
 *               name:
 *                 type: string
 *                 example: "Test Logistics"
 *               account_type:
 *                 type: string
 *                 enum: [operator, logistics, customer]
 *                 example: "logistics"
 *     responses:
 *       201:
 *         description: Account created
 *       400:
 *         description: Validation error
 *       403:
 *         description: Forbidden
 */
router.post(
    '/',
    authMiddleware,
    requireOperatorAdmin,
    createAccountValidation,
    validateRequest,
    accountsController.createAccount
);

/**
 * @swagger
 * /accounts/users:
 *   post:
 *     summary: Add user to current account
 *     tags: [Accounts]
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: header
 *         name: x-account-id
 *         required: true
 *         schema:
 *           type: string
 *         description: Account ID
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required:
 *               - phone_number
 *               - role
 *             properties:
 *               phone_number:
 *                 type: string
 *                 example: "+963900005603"
 *               role:
 *                 type: string
 *                 enum: [admin, driver]
 *                 example: "driver"
 *     responses:
 *       201:
 *         description: User added to account
 *       400:
 *         description: Validation error
 *       403:
 *         description: Forbidden
 */
router.post(
    '/users',
    authMiddleware,
    requireAccountContext,
    requireAccountRoles(['admin']),
    addUserToCurrentAccountValidation,
    validateRequest,
    accountsController.addUserToCurrentAccount
);

router.get(
    '/users',
    authMiddleware,
    requireAccountContext,
    requireAccountRoles(['admin']),
    accountsController.getCurrentAccountMembers
);

// Active-account-scoped member management. Mirrors the operator-admin
// /:accountId/members/:userRoleId tools, but scoped to the active account
// and gated by requireAccountRoles(['admin']) so logistics / customer
// admins can manage their own account's members directly. The service
// validates that the user_role belongs to the active account.
router.patch(
    '/users/:userRoleId',
    authMiddleware,
    requireAccountContext,
    requireAccountRoles(['admin']),
    editCurrentAccountMemberValidation,
    validateRequest,
    accountsController.editCurrentAccountMember
);

router.patch(
    '/users/:userRoleId/activate',
    authMiddleware,
    requireAccountContext,
    requireAccountRoles(['admin']),
    currentAccountMemberActionValidation,
    validateRequest,
    accountsController.activateCurrentAccountMember
);

router.patch(
    '/users/:userRoleId/inactivate',
    authMiddleware,
    requireAccountContext,
    requireAccountRoles(['admin']),
    currentAccountMemberActionValidation,
    validateRequest,
    accountsController.inactivateCurrentAccountMember
);

router.delete(
    '/users/:userRoleId',
    authMiddleware,
    requireAccountContext,
    requireAccountRoles(['admin']),
    currentAccountMemberActionValidation,
    validateRequest,
    accountsController.removeCurrentAccountMember
);

/**
 * @swagger
 * /accounts/context/current:
 *   get:
 *     summary: Get current account context
 *     tags: [Accounts]
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: header
 *         name: x-account-id
 *         required: true
 *         schema:
 *           type: string
 *         description: Account ID
 *     responses:
 *       200:
 *         description: Account context
 *       403:
 *         description: Forbidden
 */
router.get(
    '/context/current',
    authMiddleware,
    requireAccountContext,
    accountsController.getAccountContext
);

router.get(
    '/:accountId',
    authMiddleware,
    requireOperatorAdmin,
    accountIdParamValidation,
    validateRequest,
    accountsController.getAccountById
);

router.patch(
    '/:accountId',
    authMiddleware,
    requireOperatorAdmin,
    accountIdParamValidation,
    updateAccountValidation,
    validateRequest,
    accountsController.updateAccount
);

router.get(
    '/:accountId/members',
    authMiddleware,
    requireOperatorAdmin,
    accountIdParamValidation,
    validateRequest,
    accountsController.getAccountMembers
);

router.post(
    '/:accountId/members',
    authMiddleware,
    requireOperatorAdmin,
    addUserToAccountValidation,
    validateRequest,
    accountsController.addUserToAccount
);

router.patch(
    '/:accountId/members/:userRoleId',
    authMiddleware,
    requireOperatorAdmin,
    editMemberValidation,
    validateRequest,
    accountsController.editAccountMember
);

router.patch(
    '/:accountId/members/:userRoleId/inactivate',
    authMiddleware,
    requireOperatorAdmin,
    memberActionValidation,
    validateRequest,
    accountsController.inactivateAccountMember
);

router.patch(
    '/:accountId/members/:userRoleId/activate',
    authMiddleware,
    requireOperatorAdmin,
    memberActionValidation,
    validateRequest,
    accountsController.activateAccountMember
);

router.delete(
    '/:accountId/members/:userRoleId',
    authMiddleware,
    requireOperatorAdmin,
    memberActionValidation,
    validateRequest,
    accountsController.removeAccountMember
);

module.exports = router;