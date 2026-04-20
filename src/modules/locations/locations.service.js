const locationsRepository = require('./locations.repository');
const accountsService = require('../accounts/accounts.service');
const destinationsService = require('../destinations/destinations.service');

async function createLocation({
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
    const account = await accountsService.getAccountById(account_id);

    if (!account) {
        throw new Error('account_not_found');
    }

    if (account.account_type === 'customer' && account.account_profile === 'business') {
        const existingLocationsCount = await locationsRepository.countByAccountId(account_id);

        if (existingLocationsCount >= 1) {
            throw new Error('business_account_location_limit_reached');
        }
    }

    const destination = await destinationsService.getDestinationById(destination_id);

    if (!destination) {
        throw new Error('destination_not_found');
    }

    const existing = await locationsRepository.findByAccountAndName(account_id, name);

    if (existing) {
        throw new Error('location_already_exists');
    }

    return await locationsRepository.createLocation({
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

async function getLocationById(id) {
    return await locationsRepository.findById(id);
}

async function listLocations({
    account_id,
    destination_id,
    is_active = true,
} = {}) {
    return await locationsRepository.findAll({
        account_id,
        destination_id,
        is_active,
    });
}

async function updateLocation(id, update) {
    return await locationsRepository.updateById(id, update);
}

async function deactivateLocation(id) {
    return await locationsRepository.updateById(id, {
        is_active: false,
    });
}

module.exports = {
    createLocation,
    getLocationById,
    listLocations,
    updateLocation,
    deactivateLocation,
};