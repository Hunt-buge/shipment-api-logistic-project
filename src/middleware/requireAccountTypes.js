const { messageKeys } = require('../config/messageKeys');
const { mapReadableMessage } = require('../utils/responseMessages');

// Restricts a route to specific account types (e.g. 'customer', 'logistics').
// Must run after requireAccountContext, which attaches req.account with
// account_type. Responds 403 with auth.forbidden when the active account's
// type is not in the allow list.
function requireAccountTypes(allowedTypes) {
    return function (req, res, next) {
        const accountType = req.account && req.account.account_type;

        if (!accountType || !allowedTypes.includes(accountType)) {
            return res.status(403).json({
                message_key: messageKeys.auth.forbidden,
                message: mapReadableMessage(messageKeys.auth.forbidden),
            });
        }

        next();
    };
}

module.exports = requireAccountTypes;
