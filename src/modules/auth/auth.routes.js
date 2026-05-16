const express = require('express');
const authController = require('./auth.controller');
const { requestCodeValidation, verifyCodeValidation } = require('./auth.validation');
const authMiddleware = require('../../middleware/auth.middleware');
const validateRequest = require('../../middleware/validateRequest');

const router = express.Router();

/**
 * @swagger
 * /auth/request-code:
 *   post:
 *     summary: Request OTP code
 *     tags: [Auth]
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required:
 *               - phone_number
 *               - channel
 *               - purpose
 *             properties:
 *               phone_number:
 *                 type: string
 *                 example: "+963900005602"
 *               channel:
 *                 type: string
 *                 enum: [whatsapp, sms]
 *                 example: "whatsapp"
 *               purpose:
 *                 type: string
 *                 enum: [login, verify_phone]
 *                 example: "login"
 *     responses:
 *       201:
 *         description: OTP request created
 *       500:
 *         description: Internal server error
 */
router.post('/request-code', requestCodeValidation, validateRequest, authController.requestCode);

/**
 * @swagger
 * /auth/verify-code:
 *   post:
 *     summary: Verify OTP code and authenticate
 *     tags: [Auth]
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required:
 *               - phone_number
 *               - purpose
 *               - code
 *             properties:
 *               phone_number:
 *                 type: string
 *                 example: "+963900005602"
 *               purpose:
 *                 type: string
 *                 enum: [login, verify_phone, second_factor]
 *                 example: "login"
 *               code:
 *                 type: string
 *                 example: "1234"
 *     responses:
 *       200:
 *         description: Authentication successful
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 message:
 *                   type: string
 *                   example: "otp_verified"
 *                 data:
 *                   type: object
 *                   properties:
 *                     user:
 *                       type: object
 *                     session:
 *                       type: object
 *                     tokens:
 *                       type: object
 *       400:
 *         description: Invalid OTP or max attempts reached
 *       403:
 *         description: User not found or no account access
 */
router.post('/verify-code', verifyCodeValidation, validateRequest, authController.verifyCode);

/**
 * @swagger
 * /auth/me:
 *   get:
 *     summary: Get current user info
 *     tags: [Auth]
 *     security:
 *       - bearerAuth: []
 *     responses:
 *       200:
 *         description: User info
 *       401:
 *         description: Unauthorized
 */
router.get('/me', authMiddleware, authController.getMe);

module.exports = router;