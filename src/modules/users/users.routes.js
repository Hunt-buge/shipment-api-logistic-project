const express = require('express');

const usersController = require('./users.controller');
const authMiddleware = require('../../middleware/auth.middleware');
const requireOperatorAdmin = require('../../middleware/requireOperatorAdmin');
const validateRequest = require('../../middleware/validateRequest');

const { deactivateUserValidation } = require('./users.validation');

const router = express.Router();

/**
 * @swagger
 * /users/{user_id}/deactivate:
 *   post:
 *     summary: Deactivate a user and revoke every live session
 *     description: |
 *       Operator-admin endpoint that sets `users.is_active = false`
 *       and revokes every live session for the user in one logical
 *       step. The refresh-time `users.is_active` gate enforces the
 *       same invariant defensively, so a deactivated user cannot
 *       refresh even if a transient revoke failure left a session row
 *       behind. Re-calling this endpoint is idempotent.
 *     tags: [Users]
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: user_id
 *         required: true
 *         schema:
 *           type: string
 *     responses:
 *       200:
 *         description: User deactivated and live sessions revoked
 *       400:
 *         description: |
 *           Either request validation failed (non-MongoId `user_id`,
 *           returned as `{ message: "validation_failed", errors: [...] }`
 *           by the validation middleware), or the caller targeted
 *           themselves (`{ message: "cannot_deactivate_self" }`).
 *       403:
 *         description: Caller is not an operator admin
 *       404:
 *         description: User not found
 */
router.post(
    '/:user_id/deactivate',
    authMiddleware,
    requireOperatorAdmin,
    deactivateUserValidation,
    validateRequest,
    usersController.deactivateUser
);

module.exports = router;
