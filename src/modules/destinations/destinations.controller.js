const destinationsService = require('./destinations.service');
const { messageKeys } = require('../../config/messageKeys');
const { mapReadableMessage } = require('../../utils/responseMessages');

async function createDestination(req, res) {
    try {
        const { name, name_ar, parent_id, type } = req.body;

        const destination = await destinationsService.createDestination({
            name,
            name_ar,
            parent_id,
            type,
        });

        return res.status(201).json({
            message_key: messageKeys.success.destinationCreated,
            message: mapReadableMessage(messageKeys.success.destinationCreated),
            data: {
                id: destination._id,
                name: destination.name,
                name_ar: destination.name_ar,
                parent_id: destination.parent_id,
                type: destination.type,
                is_active: destination.is_active,
            },
        });
    } catch (error) {
        if (error.message === 'destination_already_exists') {
            return res.status(400).json({
                message_key: messageKeys.validation.destinationAlreadyExists,
                message: mapReadableMessage(messageKeys.validation.destinationAlreadyExists),
            });
        }
        return res.status(400).json({
            message: error.message,
        });
    }
}

async function listDestinations(req, res) {
    try {
        const { parent_id, type, include_inactive } = req.query;
        const includeInactive = include_inactive === 'true';

        const destinations = await destinationsService.listDestinations({
            parent_id,
            type,
            is_active: includeInactive ? undefined : true,
        });

        return res.status(200).json({
            message_key: messageKeys.success.destinationsFetched,
            message: mapReadableMessage(messageKeys.success.destinationsFetched),
            data: destinations.map((d) => ({
                id: d._id,
                name: d.name,
                name_ar: d.name_ar,
                parent_id: d.parent_id,
                type: d.type,
                is_active: d.is_active,
            })),
        });
    } catch (error) {
        return res.status(400).json({
            message: error.message,
        });
    }
}

async function getDestinationById(req, res) {
    try {
        const { id } = req.params;

        const destination = await destinationsService.getDestinationById(id);

        if (!destination) {
            return res.status(404).json({
                message: 'destination_not_found',
            });
        }

        return res.status(200).json({
            message_key: messageKeys.success.destinationFetched,
            message: mapReadableMessage(messageKeys.success.destinationFetched),
            data: {
                id: destination._id,
                name: destination.name,
                name_ar: destination.name_ar,
                parent_id: destination.parent_id,
                type: destination.type,
                is_active: destination.is_active,
            },
        });
    } catch (error) {
        return res.status(400).json({
            message: error.message,
        });
    }
}

async function updateDestination(req, res) {
    try {
        const { id } = req.params;

        const updated = await destinationsService.updateDestination(id, req.body);

        return res.status(200).json({
            message_key: messageKeys.success.destinationUpdated,
            message: mapReadableMessage(messageKeys.success.destinationUpdated),
            data: {
                id: updated._id,
                name: updated.name,
                name_ar: updated.name_ar,
                parent_id: updated.parent_id,
                type: updated.type,
                is_active: updated.is_active,
            },
        });
    } catch (error) {
        if (error.message === 'destination_already_exists') {
            return res.status(400).json({
                message_key: messageKeys.validation.destinationAlreadyExists,
                message: mapReadableMessage(messageKeys.validation.destinationAlreadyExists),
            });
        }
        return res.status(400).json({
            message: error.message,
        });
    }
}

async function deactivateDestination(req, res) {
    try {
        const { id } = req.params;

        await destinationsService.deactivateDestination(id);

        return res.status(200).json({
            message_key: messageKeys.success.destinationDeactivated,
            message: mapReadableMessage(messageKeys.success.destinationDeactivated),
        });
    } catch (error) {
        return res.status(400).json({
            message: error.message,
        });
    }
}

module.exports = {
    createDestination,
    listDestinations,
    getDestinationById,
    updateDestination,
    deactivateDestination,
};