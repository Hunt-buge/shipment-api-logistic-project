const LocationsModel = require('./locations.model');

async function createLocation(data) {
    return await LocationsModel.create(data);
}

async function findById(id) {
    return await LocationsModel.findById(id);
}

// Batch id-set resolver for read models that hydrate many rows at once
// (e.g. the service-routes display read model). Returns whatever exists;
// missing ids are simply absent from the result, so callers build a map
// and fail neutral on a miss rather than echoing a raw id.
async function findByIds(ids) {
    if (!Array.isArray(ids) || ids.length === 0) {
        return [];
    }
    return await LocationsModel.find({ _id: { $in: ids } });
}

async function findAll({ account_id, destination_id, is_active } = {}) {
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

    return await LocationsModel.find(query).sort({ name: 1 });
}

async function findByAccountAndName(account_id, name) {
    return await LocationsModel.findOne({
        account_id,
        name,
    });
}

async function countActiveByAccountId(account_id) {
    return await LocationsModel.countDocuments({ account_id, is_active: true });
}

async function findActiveByAccountId(account_id) {
    return await LocationsModel.find({ account_id, is_active: true }).sort({ name: 1 });
}

async function countByAccountId(account_id) {
    return await LocationsModel.countDocuments({ account_id });
}

async function updateById(id, update) {
    return await LocationsModel.findByIdAndUpdate(id, update, {
        returnDocument: 'after',
    });
}

module.exports = {
    createLocation,
    findById,
    findByIds,
    findAll,
    findByAccountAndName,
    countActiveByAccountId,
    findActiveByAccountId,
    countByAccountId,
    updateById,
};