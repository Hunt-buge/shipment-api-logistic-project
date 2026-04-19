const PickupLocationsModel = require('./pickup_locations.model');

async function createPickupLocation(data) {
    return await PickupLocationsModel.create(data);
}

async function findById(id) {
    return await PickupLocationsModel.findById(id);
}

async function findAll({ account_id, destination_id, is_active = true } = {}) {
    const query = {};

    if (account_id) {
        query.account_id = account_id;
    }

    if (destination_id) {
        query.destination_id = destination_id;
    }

    if (is_active !== undefined) {
        query.is_active = is_active;
    }

    return await PickupLocationsModel.find(query).sort({ name: 1 });
}

async function findByAccountAndName(account_id, name) {
    return await PickupLocationsModel.findOne({
        account_id,
        name,
    });
}

async function updateById(id, update) {
    return await PickupLocationsModel.findByIdAndUpdate(id, update, {
        returnDocument: 'after',
    });
}

module.exports = {
    createPickupLocation,
    findById,
    findAll,
    findByAccountAndName,
    updateById,
};