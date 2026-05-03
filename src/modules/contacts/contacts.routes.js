const express = require('express');
const contactsController = require('./contacts.controller');

const authMiddleware = require('../../middleware/auth.middleware');
const requireAccountContext = require('../../middleware/requireAccountContext');
const requireAccountRoles = require('../../middleware/requireAccountRoles');
const requireAccountTypes = require('../../middleware/requireAccountTypes');
const validateRequest = require('../../middleware/validateRequest');

// Contacts are scoped to customer/logistics accounts only. Operator accounts
// are explicitly denied for v1 — a contacts surface only makes sense in
// customer/logistics contexts.
const CONTACTS_ACCOUNT_TYPES = ['customer', 'logistics'];

const {
    createContactValidation,
    listContactsValidation,
    updateContactValidation,
    contactIdValidation,
} = require('./contacts.validation');

const router = express.Router();

/**
 * @swagger
 * /contacts:
 *   post:
 *     summary: Create a contact in the active account
 *     tags: [Contacts]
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
 *               company_name:
 *                 type: string
 *                 nullable: true
 *               external_id:
 *                 type: string
 *                 nullable: true
 *     responses:
 *       201:
 *         description: Contact created or restored from soft-deleted state
 *       400:
 *         description: Validation error
 *       409:
 *         description: Active contact with the same phone already exists
 */
router.post(
    '/',
    authMiddleware,
    requireAccountContext,
    requireAccountTypes(CONTACTS_ACCOUNT_TYPES),
    requireAccountRoles(['admin', 'operations']),
    createContactValidation,
    validateRequest,
    contactsController.createContact
);

/**
 * @swagger
 * /contacts:
 *   get:
 *     summary: List or search contacts in the active account
 *     description: Always scoped to the active account and excludes soft-deleted contacts. Phone search uses exact normalized match. Name search uses case-insensitive partial match.
 *     tags: [Contacts]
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
 *     responses:
 *       200:
 *         description: Active contacts
 */
router.get(
    '/',
    authMiddleware,
    requireAccountContext,
    requireAccountTypes(CONTACTS_ACCOUNT_TYPES),
    requireAccountRoles(['admin', 'operations']),
    listContactsValidation,
    validateRequest,
    contactsController.listContacts
);

router.patch(
    '/:id',
    authMiddleware,
    requireAccountContext,
    requireAccountTypes(CONTACTS_ACCOUNT_TYPES),
    requireAccountRoles(['admin', 'operations']),
    contactIdValidation,
    updateContactValidation,
    validateRequest,
    contactsController.updateContact
);

router.delete(
    '/:id',
    authMiddleware,
    requireAccountContext,
    requireAccountTypes(CONTACTS_ACCOUNT_TYPES),
    requireAccountRoles(['admin', 'operations']),
    contactIdValidation,
    validateRequest,
    contactsController.deleteContact
);

module.exports = router;
