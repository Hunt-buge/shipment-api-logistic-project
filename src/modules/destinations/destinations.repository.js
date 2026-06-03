const DestinationsModel = require('./destinations.model');

async function createDestination(data) {
    return await DestinationsModel.create(data);
}

async function findById(id) {
    return await DestinationsModel.findById(id);
}

// Batch id-set resolver for read models that hydrate many rows at once
// (e.g. the service-routes display read model). Returns whatever exists;
// missing ids are simply absent, so callers build a map and fail neutral
// on a miss rather than echoing a raw id.
async function findByIds(ids) {
    if (!Array.isArray(ids) || ids.length === 0) {
        return [];
    }
    return await DestinationsModel.find({ _id: { $in: ids } });
}

async function findByNameParentAndType({ name, parent_id, type, excludeId } = {}) {
    const query = {
        name,
        parent_id: parent_id || null,
        type,
    };

    if (excludeId) {
        query._id = { $ne: excludeId };
    }

    return await DestinationsModel.findOne(query);
}

async function findChildrenByParentId(parent_id) {
    return await DestinationsModel.find({ parent_id });
}

async function findAll({ parent_id, type, is_active } = {}) {
    const query = {};

    if (parent_id !== undefined) {
        query.parent_id = parent_id;
    }

    if (type) {
        query.type = type;
    }

    if (is_active !== undefined) {
        query.is_active = is_active;
    }

    return await DestinationsModel.find(query).sort({ name: 1 });
}

async function updateById(id, update) {
    return await DestinationsModel.findByIdAndUpdate(id, update, {

        returnDocument: 'after',

    });
}

module.exports = {
    createDestination,
    findById,
    findByIds,
    findByNameParentAndType,
    findChildrenByParentId,
    findAll,
    updateById,
};