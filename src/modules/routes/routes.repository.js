const RoutesModel = require('./routes.model');

async function createRoute(data) {
    return await RoutesModel.create(data);
}

async function findById(id) {
    return await RoutesModel.findById(id);
}

async function findAll({ is_active = true } = {}) {
    const query = {};

    if (is_active !== undefined) {
        query.is_active = is_active;
    }

    return await RoutesModel.find(query);
}

async function findByDestinations(destination_a_id, destination_b_id) {
    return await RoutesModel.findOne({
        destination_a_id,
        destination_b_id,
    });
}

async function updateById(id, update) {
    return await RoutesModel.findByIdAndUpdate(id, update, {
        returnDocument: 'after',
    });
}

module.exports = {
    createRoute,
    findById,
    findAll,
    findByDestinations,
    updateById,
};