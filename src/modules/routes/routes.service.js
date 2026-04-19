const routesRepository = require('./routes.repository');
const destinationsService = require('../destinations/destinations.service');

function normalizeRoutePair(destinationAId, destinationBId) {
    const [a, b] = [String(destinationAId), String(destinationBId)].sort();

    return {
        destination_a_id: a,
        destination_b_id: b,
    };
}
/**
 * Creates a route between two destinations.
 * Ensures:
 * - destinations exist
 * - not same destination
 * - normalized pair (undirected)
 * - no duplicate route
 */
async function createRoute({ destination_a_id, destination_b_id }) {
    // prevent creating a route where both destinations are the same
    if (String(destination_a_id) === String(destination_b_id)) {
        throw new Error('same_destination_not_allowed');
    }

    const destinationA = await destinationsService.getDestinationById(destination_a_id);
    const destinationB = await destinationsService.getDestinationById(destination_b_id);

    if (!destinationA || !destinationB) {
        throw new Error('destination_not_found');
    }
    // normalize route so order doesn't matter (A↔B === B↔A)
    const normalized = normalizeRoutePair(destination_a_id, destination_b_id);

    const existing = await routesRepository.findByDestinations(
        normalized.destination_a_id,
        normalized.destination_b_id
    );

    if (existing) {
        throw new Error('route_already_exists');
    }

    return await routesRepository.createRoute(normalized);
}

async function getRouteById(id) {
    return await routesRepository.findById(id);
}

async function listRoutes({ is_active = true } = {}) {
    return await routesRepository.findAll({ is_active });
}

async function updateRoute(id, update) {
    if (update.destination_a_id && update.destination_b_id) {
        if (String(update.destination_a_id) === String(update.destination_b_id)) {
            throw new Error('same_destination_not_allowed');
        }
        
        const destinationA = await destinationsService.getDestinationById(update.destination_a_id);
        const destinationB = await destinationsService.getDestinationById(update.destination_b_id);

        if (!destinationA || !destinationB) {
            throw new Error('destination_not_found');
        }

        const normalized = normalizeRoutePair(update.destination_a_id, update.destination_b_id);
        update.destination_a_id = normalized.destination_a_id;
        update.destination_b_id = normalized.destination_b_id;
    }

    return await routesRepository.updateById(id, update);
}

async function deactivateRoute(id) {
    return await routesRepository.updateById(id, {
        is_active: false,
    });
}

module.exports = {
    createRoute,
    getRouteById,
    listRoutes,
    updateRoute,
    deactivateRoute,
};