const usersService = require('./users.service');
const { messageKeys } = require('../../config/messageKeys');
const { mapReadableMessage } = require('../../utils/responseMessages');

// Operator-admin "deactivate user + revoke sessions" handler. The
// route gates with `authMiddleware + requireOperatorAdmin`, and the
// service re-checks operator-admin authorization on the actor plus
// ObjectId shape on the target before any write. Deactivation and
// session revocation run as one logical step inside the service so
// the two writes cannot drift apart.
async function deactivateUser(req, res) {
    try {
        const { user_id } = req.params;
        const actor_user_id = req.user && req.user.user_id;

        const { user, revokedCount, revokedAt } =
            await usersService.deactivateUserAndRevokeSessions({
                user_id,
                actor_user_id,
            });

        // Audit trail for the high-privilege admin action. Single
        // structured line on success so an ops responder can reconstruct
        // who deactivated whom, when, and how many live sessions were
        // revoked. Mirrors the `[auth.refresh] replay-detected …`
        // hygiene already used by sessions.service.
        console.info(
            '[users.admin] action=deactivate '
            + `actor_user_id=${actor_user_id} target_user_id=${String(user._id)} `
            + `revoked_sessions_count=${revokedCount} at=${revokedAt.toISOString()}`
        );

        return res.status(200).json({
            message: 'user_deactivated',
            data: {
                user_id: String(user._id),
                is_active: user.is_active,
                revoked_sessions_count: revokedCount,
                revoked_at: revokedAt,
            },
        });
    } catch (error) {
        if (error.message === 'forbidden_operator_admin') {
            return res.status(403).json({
                message_key: messageKeys.auth.forbidden,
                message: mapReadableMessage(messageKeys.auth.forbidden),
            });
        }

        if (error.message === 'cannot_deactivate_self') {
            return res.status(400).json({
                message: 'cannot_deactivate_self',
            });
        }

        if (error.message === 'user_not_found') {
            return res.status(404).json({
                message: 'user_not_found',
            });
        }

        // `invalid_user_id` is intentionally not mapped here: the
        // route's `param('user_id').isMongoId()` + `validateRequest`
        // short-circuit any malformed id before the controller runs.
        // The service-level guard remains for non-HTTP callers; if it
        // ever fires from this path the unknown-error 500 is the
        // correct response.

        console.warn('[users.controller] unhandled error:', error.message);
        return res.status(500).json({
            message: 'internal_server_error',
        });
    }
}

module.exports = {
    deactivateUser,
};
