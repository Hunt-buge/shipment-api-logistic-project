const userRolesService = require('../modules/user_roles/user_roles.service');
const { messageKeys } = require('../config/messageKeys');
const { mapReadableMessage } = require('../utils/responseMessages');

function requireAccountRoles(allowedRoles) {
    return async function (req, res, next) {
        try {
            const { user_id } = req.user;
            const accountId = req.account._id;

            const userRoles = req.userRoles || await userRolesService.getUserRolesByUserId(user_id);

            const hasAllowedRole = userRoles.some(
                (ur) =>
                    String(ur.account_id._id) === String(accountId) &&
                    allowedRoles.includes(ur.role)
            );

            if (!hasAllowedRole) {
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

module.exports = requireAccountRoles;