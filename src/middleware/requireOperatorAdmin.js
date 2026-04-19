const userRolesService = require('../modules/user_roles/user_roles.service');
const { messageKeys } = require('../config/messageKeys');
const { mapReadableMessage } = require('../utils/responseMessages');

async function requireOperatorAdmin(req, res, next) {
    try {
        const { user_id } = req.user;

        // reuse roles from req if requireAccountContext already ran,
        // otherwise fetch from DB
        const userRoles = req.userRoles
            ? req.userRoles
            : await userRolesService.getUserRolesByUserId(user_id);

        const isOperatorAdmin = userRoles.some(
            (ur) =>
                ur.account_id.account_type === 'operator' &&
                ur.role === 'admin'
        );

        if (!isOperatorAdmin) {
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
}

module.exports = requireOperatorAdmin;