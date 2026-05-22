const ServiceRoutesModel = require('./service_routes.model');
const { ROUTE_HOP_TYPE_PARTNER } = require('./service_routes.constants');

async function createRoute(data) {
    return await ServiceRoutesModel.create(data);
}

async function findById(id) {
    return await ServiceRoutesModel.findById(id);
}

// Returns the single route carrying the given canonical identity
// signature, or null. The unique index on `route_signature` guarantees
// at most one match. Accepts an optional Mongo `session` so partner-link
// conversion can run the duplicate-identity check inside the same
// transaction that will rewrite route templates.
async function findBySignature(route_signature, options = {}) {
    if (!route_signature) return null;
    return await ServiceRoutesModel.findOne({ route_signature }).session(
        options.session || null
    );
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

// Returns every service route whose origin_location_id is in the given
// list AND whose template carries at least one partner hop matching
// `partner_id`. Both active and inactive routes are returned — partner
// linking converts templates regardless of route active state.
//
// Accepts an optional Mongo `session` so callers can read affected
// routes inside the same transaction that will rewrite them; absent a
// session, falls back to the default (non-transactional) read.
async function findRoutesWithPartnerHop(
    { origin_location_ids, partner_id } = {},
    options = {}
) {
    if (!Array.isArray(origin_location_ids) || origin_location_ids.length === 0) {
        return [];
    }
    if (!partner_id) return [];
    return await ServiceRoutesModel.find({
        origin_location_id: { $in: origin_location_ids },
        hops: {
            $elemMatch: { type: ROUTE_HOP_TYPE_PARTNER, partner_id },
        },
    })
        .sort({ created_at: 1 })
        .session(options.session || null);
}

// Persists a service-route update. Accepts an optional Mongo `session`
// so partner-link template conversion can batch every affected route's
// rewrite into a single transaction with the partner-link write.
async function updateById(id, update, options = {}) {
    return await ServiceRoutesModel.findByIdAndUpdate(id, update, {
        returnDocument: 'after',
        session: options.session || null,
    });
}

module.exports = {
    createRoute,
    findById,
    findBySignature,
    findByOriginLocations,
    findByOriginLocation,
    findRoutesWithPartnerHop,
    updateById,
};
