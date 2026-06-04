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
router.post(
  '/refresh',
  csrfMiddleware,
  refreshTokenValidation,
  validateRequest,
  authController.refresh,
);

/**
 * @swagger
 * /auth/logout:
 *   post:
 *     summary: Revoke the session bound to the presented refresh token
 *     description: |
 *       Access-token-bound logout. The controller:
 *
 *       1. Reads the refresh token (cookie for browser callers,
 *          `refresh_token` body for `X-Client-Type: mobile`).
 *       2. Inspects the optional `Authorization: Bearer <access>` and
 *          accepts normally-signed tokens or expired-but-signed tokens
 *          (documented idle-logout fallback). Malformed and bad-
 *          signature bearers are rejected.
 *       3. Loads the live session by the refresh-token hash, asserts
 *          bearer ownership (`user_id` always; `session_id` when the
 *          bearer carries one), and revokes by session `_id`.
 *
 *       Rollout flag `LOGOUT_ACCESS_BINDING_REQUIRED`:
 *
 *       - `false` (default, transition mode): refresh-token-only
 *         logout is still accepted; a supplied bearer is still
 *         ownership-checked and a mismatch fails 401.
 *       - `true` (post-rollout): missing or invalid-signature bearer
 *         fails 401; expired-but-signed bearer keeps the documented
 *         fallback.
 *
 *       Cookies are cleared only on a successful revoke so a transient
 *       failure does not force a logout the client cannot retry. All
 *       authorization failures share one response body so the endpoint
 *       cannot be used to probe whether a refresh token belongs to a
 *       given user or session.
 *     tags: [Auth]
 *     security:
 *       - bearerAuth: []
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
 *         description: Session revoked (idempotent — unknown/already-revoked refresh tokens also return 200)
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
 *       401:
 *         description: Bearer rejected (missing in required mode, invalid signature, malformed, or ownership mismatch). Single body shape across every failure branch, emitted via the backend-owned `message_key` + localized `message` contract.
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 message_key:
 *                   type: string
 *                   example: "auth.unauthorized_logout"
 *                 message:
 *                   type: string
 *                   example: "We could not end your session. Please sign in again, then try again."
 */
router.post(
  '/logout',
  csrfMiddleware,
  refreshTokenValidation,
  validateRequest,
  authController.logout,
);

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
