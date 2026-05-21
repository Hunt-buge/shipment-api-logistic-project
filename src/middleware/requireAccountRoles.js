const userRolesService = require('../modules/user_roles/user_roles.service');
const { messageKeys } = require('../config/messageKeys');
const { mapReadableMessage } = require('../utils/responseMessages');

// Role gate for routes already inside requireAccountContext. The selected
// account exposes exactly one non-deleted membership per user, so the role
// authority is membership.role on the singular req.activeMembership — not a
// union over req.userRoles. The fallback paths (direct service lookup, or
// callers that only supplied req.userRoles) reduce to the same singular
// membership and fail closed if the data layer ever surfaces more than one
// matching row.
function requireAccountRoles(allowedRoles) {
    return async function (req, res, next) {
        try {
            const accountId = req.account._id;

            const selectedRole = await resolveSelectedRoleForAccount({
                req,
                accountId,
            });

            if (selectedRole === null) {
                return res.status(403).json({
                    message_key: messageKeys.auth.forbidden,
                    message: mapReadableMessage(messageKeys.auth.forbidden),
                });
            }

            if (!allowedRoles.includes(selectedRole)) {
                return res.status(403).json({
                    message_key: messageKeys.auth.forbidden,
                    message: mapReadableMessage(messageKeys.auth.forbidden),
                });
            }

            next();
        } catch (error) {
            return res.status(500).json({
                message: 'authorization_failed',
            });
        }
    };
}

async function resolveSelectedRoleForAccount({ req, accountId }) {
    if (req.activeMembership && typeof req.activeMembership.role === 'string') {
        return req.activeMembership.role;
    }

    const { user_id } = req.user;
    const userRoles = req.userRoles
        || await userRolesService.getUserRolesByUserId(user_id);

    const matching = userRoles.filter((ur) => {
        const rowAccountId = ur && ur.account_id && (ur.account_id._id || ur.account_id);
        return String(rowAccountId) === String(accountId);
    });

    if (matching.length !== 1) {
        return null;
    }
    return matching[0].role;
}

module.exports = requireAccountRoles;
