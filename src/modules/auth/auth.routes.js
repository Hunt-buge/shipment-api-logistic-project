const express = require('express');
const authController = require('./auth.controller');
const {
    requestCodeValidation,
    verifyCodeValidation,
    refreshTokenValidation,
} = require('./auth.validation');
const authMiddleware = require('../../middleware/auth.middleware');
const validateRequest = require('../../middleware/validateRequest');
const csrfMiddleware = require('./auth.csrf');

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
 * /auth/refresh:
 *   post:
 *     summary: Exchange a refresh token for a new access token
 *     tags: [Auth]
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required:
 *               - refresh_token
 *             properties:
 *               refresh_token:
 *                 type: string
 *     responses:
 *       200:
 *         description: New access token issued
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 message:
 *                   type: string
 *                   example: "token_refreshed"
 *                 data:
 *                   type: object
 *                   properties:
 *                     tokens:
 *                       type: object
 *                       properties:
 *                         access_token:
 *                           type: string
 *       400:
 *         description: Missing or invalid refresh_token field
 *       401:
 *         description: Refresh token is unknown, revoked, or expired
 */
router.post('/refresh', csrfMiddleware, refreshTokenValidation, validateRequest, authController.refresh);

/**
 * @swagger
 * /auth/logout:
 *   post:
 *     summary: Revoke the session for the presented refresh token
 *     tags: [Auth]
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required:
 *               - refresh_token
 *             properties:
 *               refresh_token:
 *                 type: string
 *     responses:
 *       200:
 *         description: Session revoked
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 message:
 *                   type: string
 *                   example: "logged_out"
 *       400:
 *         description: Missing or invalid refresh_token field
 */
router.post('/logout', csrfMiddleware, refreshTokenValidation, validateRequest, authController.logout);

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