const ServiceRoutesModel = require('./service_routes.model');

async function createRoute(data) {
    return await ServiceRoutesModel.create(data);
}

async function findById(id) {
    return await ServiceRoutesModel.findById(id);
}

async function findByOriginLocations({ origin_location_ids, destination_city_id }) {
    if (!Array.isArray(origin_location_ids) || origin_location_ids.length === 0) {
        return [];
    }
    if (!destination_city_id) return [];

    return await ServiceRoutesModel.find({
        origin_location_id: { $in: origin_location_ids },
        destination_city_id,
        is_active: true,
    }).sort({ created_at: 1 });
}

async function findByOriginLocation({ origin_location_id, is_active } = {}) {
    if (!origin_location_id) return [];
    const query = { origin_location_id };
    if (is_active !== undefined) {
        query.is_active = is_active;
    }
    return await ServiceRoutesModel.find(query).sort({ created_at: 1 });
}

async function updateById(id, update) {
    return await ServiceRoutesModel.findByIdAndUpdate(id, update, {
        returnDocument: 'after',
    });
}

module.exports = {
    createRoute,
    findById,
    findByOriginLocations,
    findByOriginLocation,
    updateById,
};
