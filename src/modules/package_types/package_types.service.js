const packageTypesRepository = require('./package_types.repository');
const { isDuplicateKeyError } = require('../../utils/mongoErrors');

// Maps an E11000 duplicate-key error from the package_types collection
// to the typed error matching the colliding field. Uses error.keyPattern
// directly — a post-error reread is unsafe inside an active transaction
// (Mongo aborts on E11000), and the keyPattern is the only reliable
// signal of which unique index fired.
function buildPackageTypeDuplicateKeyError(error) {
    const keyPattern = (error && error.keyPattern) || {};

    if (Object.prototype.hasOwnProperty.call(keyPattern, 'key')) {
        return new Error('package_type_key_already_exists');
    }

    // Default to the name-collision wire vocabulary. The unique index on
    // `name` predates the `key` index, and callers map
    // `package_type_already_exists` to the name-collision message key.
    return new Error('package_type_already_exists');
}

function buildPackageTypePayload({ key, name, name_ar, name_plural, name_plural_ar }) {
    const payload = {};
    if (key !== undefined) payload.key = key;
    if (name !== undefined) payload.name = name;
    if (name_ar !== undefined) payload.name_ar = name_ar;
    if (name_plural !== undefined) payload.name_plural = name_plural;
    if (name_plural_ar !== undefined) payload.name_plural_ar = name_plural_ar;
    return payload;
}

async function createPackageType(payload) {
    try {
        return await packageTypesRepository.createPackageType(buildPackageTypePayload(payload));
    } catch (error) {
        if (isDuplicateKeyError(error)) {
            throw buildPackageTypeDuplicateKeyError(error);
        }
        throw error;
    }
}

async function getPackageTypeById(id) {
    return await packageTypesRepository.findById(id);
}

async function listPackageTypes({ is_active } = {}) {
    return await packageTypesRepository.findAll({
        is_active,
    });
}

async function updatePackageType(id, update) {
    try {
        return await packageTypesRepository.updateById(id, buildPackageTypePayload(update));
    } catch (error) {
        if (isDuplicateKeyError(error)) {
            throw buildPackageTypeDuplicateKeyError(error);
        }
        throw error;
    }
}

async function deactivatePackageType(id) {
    return await packageTypesRepository.updateById(id, {
        is_active: false,
    });
}

module.exports = {
    createPackageType,
    getPackageTypeById,
    listPackageTypes,
    updatePackageType,
    deactivatePackageType,
};
