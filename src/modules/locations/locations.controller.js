const locationsService = require('./locations.service');
const { messageKeys } = require('../../config/messageKeys');
const { mapReadableMessage } = require('../../utils/responseMessages');

async function createLocation(req, res) {
    try {
        const {
            account_id,
            name,
            name_ar,
            destination_id,
            latitude,
            longitude,
            address_line,
            contact_name,
            phone_number,
        } = req.body;

        const location = await locationsService.createLocation({
            account_id,
            name,
            name_ar,
            destination_id,
            latitude,
            longitude,
            address_line,
            contact_name,
            phone_number,
        });

        return res.status(201).json({
            message_key: messageKeys.success.locationCreated,
            message: mapReadableMessage(messageKeys.success.locationCreated),
            data: {
                id: location._id,
                account_id: location.account_id,
                name: location.name,
                name_ar: location.name_ar,
                destination_id: location.destination_id,
                latitude: location.latitude,
                longitude: location.longitude,
                address_line: location.address_line,
                contact_name: location.contact_name,
                phone_number: location.phone_number,
                is_active: location.is_active,
            },
        });
    } catch (error) {
        if (error.message === 'account_not_found') {
            return res.status(400).json({
                message_key: messageKeys.validation.accountNotFound,
                message: mapReadableMessage(messageKeys.validation.accountNotFound),
            });
        }

        if (error.message === 'business_account_location_limit_reached') {
            return res.status(400).json({
                message_key: messageKeys.validation.businessAccountLocationLimitReached,
                message: mapReadableMessage(messageKeys.validation.businessAccountLocationLimitReached),
            });
        }

        if (error.message === 'destination_not_found') {
            return res.status(400).json({
                message_key: messageKeys.validation.destinationNotFound,
                message: mapReadableMessage(messageKeys.validation.destinationNotFound),
            });
        }

        if (error.message === 'location_already_exists') {
            return res.status(400).json({
                message_key: messageKeys.validation.locationAlreadyExists,
                message: mapReadableMessage(messageKeys.validation.locationAlreadyExists),
            });
        }

        return res.status(400).json({
            message: error.message,
        });
    }
}

async function listLocations(req, res) {
    try {
        const { account_id, destination_id, include_inactive } = req.query;

        const list = await locationsService.listLocations({
            account_id,
            destination_id,
            include_inactive: include_inactive === 'true',
        });

        return res.status(200).json({
            message_key: messageKeys.success.locationsFetched,
            message: mapReadableMessage(messageKeys.success.locationsFetched),
            data: list.map((location) => ({
                id: location._id,
                account_id: location.account_id,
                name: location.name,
                name_ar: location.name_ar,
                destination_id: location.destination_id,
                latitude: location.latitude,
                longitude: location.longitude,
                address_line: location.address_line,
                contact_name: location.contact_name,
                phone_number: location.phone_number,
                is_active: location.is_active,
            })),
        });
    } catch (error) {
        return res.status(400).json({
            message: error.message,
        });
    }
}

async function getLocationById(req, res) {
    try {
        const { id } = req.params;

        const location = await locationsService.getLocationById(id);

        if (!location) {
            return res.status(404).json({
                message: 'location_not_found',
            });
        }

        return res.status(200).json({
            message_key: messageKeys.success.locationFetched,
            message: mapReadableMessage(messageKeys.success.locationFetched),
            data: {
                id: location._id,
                account_id: location.account_id,
                name: location.name,
                name_ar: location.name_ar,
                destination_id: location.destination_id,
                latitude: location.latitude,
                longitude: location.longitude,
                address_line: location.address_line,
                contact_name: location.contact_name,
                phone_number: location.phone_number,
                is_active: location.is_active,
            },
        });
    } catch (error) {
        return res.status(400).json({
            message: error.message,
        });
    }
}

async function updateLocation(req, res) {
    try {
        const { id } = req.params;

        const updated = await locationsService.updateLocation(id, req.body);

        if (!updated) {
            return res.status(404).json({
                message: 'location_not_found',
            });
        }

        return res.status(200).json({
            message_key: messageKeys.success.locationUpdated,
            message: mapReadableMessage(messageKeys.success.locationUpdated),
            data: {
                id: updated._id,
                account_id: updated.account_id,
                name: updated.name,
                name_ar: updated.name_ar,
                destination_id: updated.destination_id,
                latitude: updated.latitude,
                longitude: updated.longitude,
                address_line: updated.address_line,
                contact_name: updated.contact_name,
                phone_number: updated.phone_number,
                is_active: updated.is_active,
            },
        });
    } catch (error) {
        if (error.message === 'location_already_exists') {
            return res.status(400).json({
                message_key: messageKeys.validation.locationAlreadyExists,
                message: mapReadableMessage(messageKeys.validation.locationAlreadyExists),
            });
        }

        return res.status(400).json({
            message: error.message,
        });
    }
}

async function deactivateLocation(req, res) {
    try {
        const { id } = req.params;

        await locationsService.deactivateLocation(id);

        return res.status(200).json({
            message_key: messageKeys.success.locationDeactivated,
            message: mapReadableMessage(messageKeys.success.locationDeactivated),
        });
    } catch (error) {
        return res.status(400).json({
            message: error.message,
        });
    }
}

module.exports = {
    createLocation,
    listLocations,
    getLocationById,
    updateLocation,
    deactivateLocation,
};