const express = require('express');
const packageTypesController = require('./package_types.controller');

const authMiddleware = require('../../middleware/auth.middleware');
const requireOperatorAdmin = require('../../middleware/requireOperatorAdmin');
const validateRequest = require('../../middleware/validateRequest');

const {
    createPackageTypeValidation,
    packageTypeIdValidation,
} = require('./package_types.validation');

const router = express.Router();

router.post(
    '/',
    authMiddleware,
    requireOperatorAdmin,
    createPackageTypeValidation,
    validateRequest,
    packageTypesController.createPackageType
);

router.get(
    '/',
    authMiddleware,
    packageTypesController.listPackageTypes
);

router.get(
    '/:id',
    authMiddleware,
    packageTypeIdValidation,
    validateRequest,
    packageTypesController.getPackageTypeById
);

router.patch(
    '/:id',
    authMiddleware,
    requireOperatorAdmin,
    packageTypeIdValidation,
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