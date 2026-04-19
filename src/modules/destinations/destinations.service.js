const destinationsRepository = require('./destinations.repository');

async function createDestination({ name, parent_id = null, type }) {
    return await destinationsRepository.createDestination({
        name,
        parent_id,
        type,
    });
}

async function getDestinationById(id) {
    return await destinationsRepository.findById(id);
}

async function listDestinations({ parent_id, type, is_active = true } = {}) {
    return await destinationsRepository.findAll({
        parent_id,
        type,
        is_active,
    });
}

async function updateDestination(id, update) {
    return await destinationsRepository.updateById(id, update);
}

async function deactivateDestination(id) {
    return await destinationsRepository.updateById(id, {
        is_active: false,
    });
}

module.exports = {
    createDestination,
    getDestinationById,
    listDestinations,
    updateDestination,
    deactivateDestination,
};