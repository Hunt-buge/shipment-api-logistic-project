const pickupLocationsRepository = require('./pickup_locations.repository');
const accountsService = require('../accounts/accounts.service');
const destinationsService = require('../destinations/destinations.service');

async function createPickupLocation({
    account_id,
    name,
    name_ar,
    destination_id,
    latitude,
    longitude,
    address_line,
    contact_name,
    phone_number,
}) {
    // ensure account exists
    const account = await accountsService.getAccountById(account_id);

    if (!account) {
        throw new Error('account_not_found');
    }

    // enforce logistics-only rule
    if (account.account_type !== 'logistics') {
        throw new Error('account_not_logistics');
    }

    // ensure destination exists
    const destination = await destinationsService.getDestinationById(destination_id);

    if (!destination) {
        throw new Error('destination_not_found');
    }

    // prevent duplicate pickup location name for same account
    const existing = await pickupLocationsRepository.findByAccountAndName(
        account_id,
        name
    );

    if (existing) {
        throw new Error('pickup_location_already_exists');
    }

    return await pickupLocationsRepository.createPickupLocation({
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
}

async function getPickupLocationById(id) {
    return await pickupLocationsRepository.findById(id);
}

async function listPickupLocations({
    account_id,
    destination_id,
    is_active = true,
} = {}) {
    return await pickupLocationsRepository.findAll({
        account_id,
        destination_id,
        is_active,
    });
}

async function updatePickupLocation(id, update) {
    return await pickupLocationsRepository.updateById(id, update);
}

async function deactivatePickupLocation(id) {
    return await pickupLocationsRepository.updateById(id, {
        is_active: false,
    });
}

module.exports = {
    createPickupLocation,
    getPickupLocationById,
    listPickupLocations,
    updatePickupLocation,
    deactivatePickupLocation,
};