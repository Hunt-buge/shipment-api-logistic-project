const routesService = require('./routes.service');
const { messageKeys } = require('../../config/messageKeys');
const { mapReadableMessage } = require('../../utils/responseMessages');

async function createRoute(req, res) {
    try {
        const { destination_a_id, destination_b_id } = req.body;

        const route = await routesService.createRoute({
            destination_a_id,
            destination_b_id,
        });

        return res.status(201).json({
            message_key: messageKeys.success.routeCreated,
            message: mapReadableMessage(messageKeys.success.routeCreated),
            data: {
                id: route._id,
                destination_a_id: route.destination_a_id,
                destination_b_id: route.destination_b_id,
                is_active: route.is_active,
            },
        });
    } catch (error) {
        if (error.message === 'same_destination_not_allowed') {
            return res.status(400).json({
                message_key: messageKeys.validation.sameDestinationNotAllowed,
                message: mapReadableMessage(messageKeys.validation.sameDestinationNotAllowed),
            });
        }

        if (error.message === 'destination_not_found') {
            return res.status(400).json({
                message_key: messageKeys.validation.destinationNotFound,
                message: mapReadableMessage(messageKeys.validation.destinationNotFound),
            });
        }

        if (error.message === 'route_already_exists') {
            return res.status(400).json({
                message_key: messageKeys.validation.routeAlreadyExists,
                message: mapReadableMessage(messageKeys.validation.routeAlreadyExists),
            });
        }

        return res.status(400).json({
            message: error.message,
        });
    }
}

async function listRoutes(req, res) {
    try {
        const routes = await routesService.listRoutes();

        return res.status(200).json({
            message_key: messageKeys.success.routesFetched,
            message: mapReadableMessage(messageKeys.success.routesFetched),
            data: routes.map((route) => ({
                id: route._id,
                destination_a_id: route.destination_a_id,
                destination_b_id: route.destination_b_id,
                is_active: route.is_active,
            })),
        });
    } catch (error) {
        return res.status(400).json({
            message: error.message,
        });
    }
}

async function getRouteById(req, res) {
    try {
        const { id } = req.params;

        const route = await routesService.getRouteById(id);

        if (!route) {
            return res.status(404).json({
                message: 'route_not_found',
            });
        }

        return res.status(200).json({
            message_key: messageKeys.success.routeFetched,
            message: mapReadableMessage(messageKeys.success.routeFetched),
            data: {
                id: route._id,
                destination_a_id: route.destination_a_id,
                destination_b_id: route.destination_b_id,
                is_active: route.is_active,
            },
        });
    } catch (error) {
        return res.status(400).json({
            message: error.message,
        });
    }
}

async function updateRoute(req, res) {
    try {
        const { id } = req.params;

        const updated = await routesService.updateRoute(id, req.body);

        return res.status(200).json({
            message_key: messageKeys.success.routeUpdated,
            message: mapReadableMessage(messageKeys.success.routeUpdated),
            data: {
                id: updated._id,
                destination_a_id: updated.destination_a_id,
                destination_b_id: updated.destination_b_id,
                is_active: updated.is_active,
            },
        });
    } catch (error) {
        if (error.message === 'same_destination_not_allowed') {
            return res.status(400).json({
                message_key: messageKeys.validation.sameDestinationNotAllowed,
                message: mapReadableMessage(messageKeys.validation.sameDestinationNotAllowed),
            });
        }

        if (error.message === 'destination_not_found') {
            return res.status(400).json({
                message_key: messageKeys.validation.destinationNotFound,
                message: mapReadableMessage(messageKeys.validation.destinationNotFound),
            });
        }

        return res.status(400).json({
            message: error.message,
        });
    }
}

async function deactivateRoute(req, res) {
    try {
        const { id } = req.params;

        await routesService.deactivateRoute(id);

        return res.status(200).json({
            message_key: messageKeys.success.routeDeactivated,
            message: mapReadableMessage(messageKeys.success.routeDeactivated),
        });
    } catch (error) {
        return res.status(400).json({
            message: error.message,
        });
    }
}

module.exports = {
    createRoute,
    listRoutes,
    getRouteById,
    updateRoute,
    deactivateRoute,
};