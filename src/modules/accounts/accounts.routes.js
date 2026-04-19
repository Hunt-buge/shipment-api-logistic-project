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
} = require('./accounts.validation');

const validateRequest = require('../../middleware/validateRequest');

const router = express.Router();

router.post(
    '/',
    authMiddleware,
    requireOperatorAdmin,
    createAccountValidation,
    validateRequest,
    accountsController.createAccount
);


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
    '/context/current',
    authMiddleware,
    requireAccountContext,
    accountsController.getAccountContext
);

module.exports = router;