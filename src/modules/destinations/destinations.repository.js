const DestinationsModel = require('./destinations.model');

async function createDestination(data) {
    return await DestinationsModel.create(data);
}

async function findById(id) {
    return await DestinationsModel.findById(id);
}

async function findAll({ parent_id, type, is_active = true } = {}) {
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
    findAll,
    updateById,
};