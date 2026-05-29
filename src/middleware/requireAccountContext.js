const accountsService = require('../modules/accounts/accounts.service');
const userRolesService = require('../modules/user_roles/user_roles.service');
const { messageKeys } = require('../config/messageKeys');
const { mapReadableMessage } = require('../utils/responseMessages');
const { resolveLocale } = require('../utils/locale');

const OBJECT_ID_PATTERN = /^[a-fA-F0-9]{24}$/;

async function requireAccountContext(req, res, next) {
    try {
        const accountId = req.headers['x-account-id'];
        const { user_id } = req.user;

        if (!accountId) {
            return res.status(400).json({
                message_key: 'account_context.missing_account_id',
                message: 'Missing account context',
            });
        }

        // Reject malformed account ids before any service call so
        // invalid input never reaches Mongo's ObjectId cast and never
        // surfaces as a generic 500.
        if (!OBJECT_ID_PATTERN.test(accountId)) {
            const locale = resolveLocale(req);
            return res.status(400).json({
                message_key: messageKeys.validation.accountIdInvalid,
                message: mapReadableMessage(messageKeys.validation.accountIdInvalid, locale),
            });
        }

        // fire both DB calls at the same time instead of one after the other
        const [account, userRoles] = await Promise.all([
            accountsService.getAccountById(accountId),
            userRolesService.getUserRolesByUserId(user_id),
        ]);

        if (!account || !account.is_active) {
            return res.status(404).json({
                message_key: 'account_context.account_not_found',
                message: 'Account not found',
            });
        }

        const matchingMemberships = userRoles.filter(
            (ur) => String(ur.account_id?._id || ur.account_id) === String(accountId)
        );

        // One non-deleted membership per (user, account) is the persisted
        // invariant. Zero rows means the user has no access; more than one
        // means the data layer is in an unsupported state — fail closed in
        // both cases rather than silently selecting one row.
        if (matchingMemberships.length !== 1) {
            return res.status(403).json({
                message_key: 'account_context.forbidden_account',
                message: 'You do not have access to this account',
            });
        }

        req.account = account;
        req.activeMembership = matchingMemberships[0];
        req.userRoles = userRoles;

        next();
    } catch (error) {
        return res.status(500).json({
            message: 'account_context_failed',
        });
    }
}

module.exports = requireAccountContext;