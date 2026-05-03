const { resolveCapabilities } = require('../modules/capabilities/capabilities.service');

// Route guard backed by the central capability matrix. Run AFTER
// requireAccountContext so req.account and req.activeMembership are set.
// Fails closed: any missing context, unknown role, or false capability
// results in 403.
function requireCapability(capabilityKey) {
    return function capabilityGuard(req, res, next) {
        const capabilities = resolveCapabilities({
            account: req.account,
            membership: req.activeMembership,
        });

        if (capabilities[capabilityKey] !== true) {
            return res.status(403).json({
                message_key: 'auth.forbidden',
                message: 'You do not have permission to perform this action',
            });
        }

        next();
    };
}

module.exports = requireCapability;
