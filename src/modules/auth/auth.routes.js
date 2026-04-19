const express = require('express');
const authController = require('./auth.controller');
const authMiddleware = require('../../middleware/auth.middleware');


const router = express.Router();

router.post('/request-code', authController.requestCode);
router.post('/verify-code', authController.verifyCode);
router.get('/me', authMiddleware, authController.getMe);

module.exports = router;