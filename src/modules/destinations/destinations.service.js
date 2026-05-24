const destinationsRepository = require('./destinations.repository');
const { isDuplicateKeyError } = require('../../utils/mongoErrors');

const DESTINATION_TYPES = ['country', 'governorate', 'city', 'district', 'neighborhood'];

const PARENT_TYPE_BY_TYPE = {
    country: null,
    governorate: 'country',
    city: 'governorate',
    district: 'city',
    neighborhood: 'district',
};

const CHILD_TYPE_BY_TYPE = {
    country: 'governorate',
    governorate: 'city',
    city: 'district',
    district: 'neighborhood',
    neighborhood: null,
};

function normalizeParentId(parent_id) {
    if (parent_id === undefined) {
        return undefined;
    }

    if (parent_id === null || parent_id === '') {
        return null;
    }

    return String(parent_id);
}

function ensureValidType(type) {
    if (!DESTINATION_TYPES.includes(type)) {
        throw new Error('validation.destination_type_invalid');
    }
}

async function resolveAndValidateParentForType({ destinationId, type, parentId }) {
    const requiredParentType = PARENT_TYPE_BY_TYPE[type];

    if (requiredParentType === null) {
        if (parentId !== null) {
            throw new Error('validation.parent_not_allowed_for_type');
        }

        return null;
    }

    if (!parentId) {
        throw new Error('validation.parent_required_for_type');
    }

    if (String(parentId) === String(destinationId)) {
        throw new Error('validation.destination_self_parent_not_allowed');
    }

    const parent = await destinationsRepository.findById(parentId);

    if (!parent) {
        throw new Error('validation.parent_not_found');
    }

    if (parent.type !== requiredParentType) {
        throw new Error('validation.parent_type_invalid_for_destination_type');
    }

    return String(parent._id);
}

async function ensureNoCycle({ destinationId, parentId }) {
    if (!destinationId || !parentId) {
        return;
    }

    let cursorId = parentId;
    const visited = new Set();

    while (cursorId) {
        const currentId = String(cursorId);

        if (currentId === String(destinationId)) {
            throw new Error('validation.destination_cycle_detected');
        }

        if (visited.has(currentId)) {
            return;
        }

        visited.add(currentId);
        const node = await destinationsRepository.findById(currentId);

        if (!node || !node.parent_id) {
            return;
        }

        cursorId = String(node.parent_id);
    }
}

async function ensureDirectChildrenCompatible({ destinationId, type }) {
    if (!destinationId) {
        return;
    }

    const expectedChildType = CHILD_TYPE_BY_TYPE[type];
    const directChildren = await destinationsRepository.findChildrenByParentId(destinationId);

    if (!expectedChildType && directChildren.length > 0) {
        throw new Error('validation.destination_type_change_children_incompatible');
    }

    if (expectedChildType) {
        const hasIncompatibleChild = directChildren.some((child) => child.type !== expectedChildType);

        if (hasIncompatibleChild) {
            throw new Error('validation.destination_type_change_children_incompatible');
        }
    }
}

async function ensureUniqueDestination({ id, name, parent_id, type }) {
    const existing = await destinationsRepository.findByNameParentAndType({
        name,
        parent_id,
        type,
        excludeId: id,
    });

    if (existing) {
        throw new Error('destination_already_exists');
    }
}

async function createDestination({ name, name_ar, parent_id = null, type }) {
    ensureValidType(type);

    const normalizedParentId = normalizeParentId(parent_id);
    const resolvedParentId = await resolveAndValidateParentForType({
        destinationId: null,
        type,
        parentId: normalizedParentId,
    });

    await ensureUniqueDestination({
        id: null,
        name,
        parent_id: resolvedParentId,
        type,
    });

    try {
        return await destinationsRepository.createDestination({
            name,
            name_ar,
            parent_id: resolvedParentId,
            type,
        });
    } catch (error) {
        if (isDuplicateKeyError(error)) {
            throw new Error('destination_already_exists');
        }
        throw error;
    }
}

async function getDestinationById(id) {
    return await destinationsRepository.findById(id);
}

async function listDestinations({ parent_id, type, is_active } = {}) {
    return await destinationsRepository.findAll({
        parent_id,
        type,
        is_active,
    });
}

async function updateDestination(id, update) {
    const existing = await destinationsRepository.findById(id);

    if (!existing) {
        throw new Error('destination_not_found');
    }

    const finalName = typeof update.name === 'string' ? update.name.trim() : existing.name;
    const finalType = update.type || existing.type;
    const normalizedParentId = normalizeParentId(
        update.parent_id !== undefined ? update.parent_id : existing.parent_id
    );

    ensureValidType(finalType);

    const resolvedParentId = await resolveAndValidateParentForType({
        destinationId: id,
        type: finalType,
        parentId: normalizedParentId,
    });

    await ensureNoCycle({
        destinationId: id,
        parentId: resolvedParentId,
    });

    await ensureDirectChildrenCompatible({
        destinationId: id,
        type: finalType,
    });

    await ensureUniqueDestination({
        id,
        name: finalName,
        parent_id: resolvedParentId,
        type: finalType,
    });

    const nextUpdate = {
        ...update,
        name: finalName,
        type: finalType,
        parent_id: resolvedParentId,
    };

    try {
        return await destinationsRepository.updateById(id, nextUpdate);
    } catch (error) {
        if (isDuplicateKeyError(error)) {
            throw new Error('destination_already_exists');
        }
        throw error;
    }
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