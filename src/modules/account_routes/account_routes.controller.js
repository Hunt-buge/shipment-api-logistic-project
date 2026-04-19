const accountRoutesService = require('./account_routes.service');
const { messageKeys } = require('../../config/messageKeys');
const { mapReadableMessage } = require('../../utils/responseMessages');

async function createAccountRoute(req, res) {
    try {
        const { account_id, route_id } = req.body;

        const ar = await accountRoutesService.createAccountRoute({
            account_id,
            route_id,
        });

        return res.status(201).json({
            message_key: messageKeys.success.accountRouteCreated,
            message: mapReadableMessage(messageKeys.success.accountRouteCreated),
            data: {
                id: ar._id,
                account_id: ar.account_id,
                route_id: ar.route_id,
                is_active: ar.is_active,
            },
        });
    } catch (error) {
        if (error.message === 'account_not_found') {
            return res.status(400).json({
                message_key: messageKeys.validation.accountNotFound,
                message: mapReadableMessage(messageKeys.validation.accountNotFound),
            });
        }

        if (error.message === 'account_not_logistics') {
            return res.status(400).json({
                message_key: messageKeys.validation.accountNotLogistics,
                message: mapReadableMessage(messageKeys.validation.accountNotLogistics),
            });
        }

        if (error.message === 'route_not_found') {
            return res.status(400).json({
                message_key: messageKeys.validation.routeIdInvalid,
                message: mapReadableMessage(messageKeys.validation.routeIdInvalid),
            });
        }

        if (error.message === 'account_route_already_exists') {
            return res.status(400).json({
                message_key: messageKeys.validation.accountRouteAlreadyExists,
                message: mapReadableMessage(messageKeys.validation.accountRouteAlreadyExists),
            });
        }

        return res.status(400).json({
            message: error.message,
        });
    }
}

async function listAccountRoutes(req, res) {
    try {
        const { account_id, route_id } = req.query;

        const list = await accountRoutesService.listAccountRoutes({
            account_id,
            route_id,
        });

        return res.status(200).json({
            message_key: messageKeys.success.accountRoutesFetched,
            message: mapReadableMessage(messageKeys.success.accountRoutesFetched),
            data: list.map((ar) => ({
                id: ar._id,
                account_id: ar.account_id,
                route_id: ar.route_id,
                is_active: ar.is_active,
            })),
        });
    } catch (error) {
        return res.status(400).json({
            message: error.message,
        });
    }
}

async function deactivateAccountRoute(req, res) {
    try {
        const { id } = req.params;

        await accountRoutesService.deactivateAccountRoute(id);

        return res.status(200).json({
            message_key: messageKeys.success.accountRouteDeactivated,
            message: mapReadableMessage(messageKeys.success.accountRouteDeactivated),
        });
    } catch (error) {
        return res.status(400).json({
            message: error.message,
        });
    }
}

module.exports = {
    createAccountRoute,
    listAccountRoutes,
    deactivateAccountRoute,
};