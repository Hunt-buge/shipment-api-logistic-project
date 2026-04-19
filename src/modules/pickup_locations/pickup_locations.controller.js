const pickupLocationsService = require('./pickup_locations.service');
const { messageKeys } = require('../../config/messageKeys');
const { mapReadableMessage } = require('../../utils/responseMessages');

async function createPickupLocation(req, res) {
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

        const pickupLocation = await pickupLocationsService.createPickupLocation({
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
            message_key: messageKeys.success.pickupLocationCreated,
            message: mapReadableMessage(messageKeys.success.pickupLocationCreated),
            data: {
                id: pickupLocation._id,
                account_id: pickupLocation.account_id,
                name: pickupLocation.name,
                name_ar: pickupLocation.name_ar,
                destination_id: pickupLocation.destination_id,
                latitude: pickupLocation.latitude,
                longitude: pickupLocation.longitude,
                address_line: pickupLocation.address_line,
                contact_name: pickupLocation.contact_name,
                phone_number: pickupLocation.phone_number,
                is_active: pickupLocation.is_active,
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

        if (error.message === 'destination_not_found') {
            return res.status(400).json({
                message_key: messageKeys.validation.destinationNotFound,
                message: mapReadableMessage(messageKeys.validation.destinationNotFound),
            });
        }

        if (error.message === 'pickup_location_already_exists') {
            return res.status(400).json({
                message_key: messageKeys.validation.pickupLocationAlreadyExists,
                message: mapReadableMessage(messageKeys.validation.pickupLocationAlreadyExists),
            });
        }

        return res.status(400).json({
            message: error.message,
        });
    }
}

async function listPickupLocations(req, res) {
    try {
        const { account_id, destination_id } = req.query;

        const list = await pickupLocationsService.listPickupLocations({
            account_id,
            destination_id,
        });

        return res.status(200).json({
            message_key: messageKeys.success.pickupLocationsFetched,
            message: mapReadableMessage(messageKeys.success.pickupLocationsFetched),
            data: list.map((pl) => ({
                id: pl._id,
                account_id: pl.account_id,
                name: pl.name,
                name_ar: pl.name_ar,
                destination_id: pl.destination_id,
                latitude: pl.latitude,
                longitude: pl.longitude,
                address_line: pl.address_line,
                contact_name: pl.contact_name,
                phone_number: pl.phone_number,
                is_active: pl.is_active,
            })),
        });
    } catch (error) {
        return res.status(400).json({
            message: error.message,
        });
    }
}

async function getPickupLocationById(req, res) {
    try {
        const { id } = req.params;

        const pickupLocation = await pickupLocationsService.getPickupLocationById(id);

        if (!pickupLocation) {
            return res.status(404).json({
                message: 'pickup_location_not_found',
            });
        }

        return res.status(200).json({
            message_key: messageKeys.success.pickupLocationFetched,
            message: mapReadableMessage(messageKeys.success.pickupLocationFetched),
            data: {
                id: pickupLocation._id,
                account_id: pickupLocation.account_id,
                name: pickupLocation.name,
                name_ar: pickupLocation.name_ar,
                destination_id: pickupLocation.destination_id,
                latitude: pickupLocation.latitude,
                longitude: pickupLocation.longitude,
                address_line: pickupLocation.address_line,
                contact_name: pickupLocation.contact_name,
                phone_number: pickupLocation.phone_number,
                is_active: pickupLocation.is_active,
            },
        });
    } catch (error) {
        return res.status(400).json({
            message: error.message,
        });
    }
}

async function updatePickupLocation(req, res) {
    try {
        const { id } = req.params;

        const updated = await pickupLocationsService.updatePickupLocation(id, req.body);

        return res.status(200).json({
            message_key: messageKeys.success.pickupLocationUpdated,
            message: mapReadableMessage(messageKeys.success.pickupLocationUpdated),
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
        return res.status(400).json({
            message: error.message,
        });
    }
}

async function deactivatePickupLocation(req, res) {
    try {
        const { id } = req.params;

        await pickupLocationsService.deactivatePickupLocation(id);

        return res.status(200).json({
            message_key: messageKeys.success.pickupLocationDeactivated,
            message: mapReadableMessage(messageKeys.success.pickupLocationDeactivated),
        });
    } catch (error) {
        return res.status(400).json({
            message: error.message,
        });
    }
}

module.exports = {
    createPickupLocation,
    listPickupLocations,
    getPickupLocationById,
    updatePickupLocation,
    deactivatePickupLocation,
};