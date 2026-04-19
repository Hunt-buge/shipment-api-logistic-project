const userRolesService = require('../modules/user_roles/user_roles.service');

async function requireOperatorAdmin(req, res, next) {
    try {
        const { user_id } = req.user;

        const userRoles = await userRolesService.getUserRolesByUserId(user_id);

        const isOperatorAdmin = userRoles.some(
            (ur) =>
                ur.account_id.account_type === 'operator' &&
                ur.role === 'admin'
        );

        if (!isOperatorAdmin) {
            return res.status(403).json({
                message: 'forbidden',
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