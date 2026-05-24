const packageTypesRepository = require('./package_types.repository');
const { isDuplicateKeyError } = require('../../utils/mongoErrors');

async function createPackageType({ name, name_ar }) {
    try {
        return await packageTypesRepository.createPackageType({
            name,
            name_ar,
        });
    } catch (error) {
        if (isDuplicateKeyError(error)) {
            throw new Error('package_type_already_exists');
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
        return await packageTypesRepository.updateById(id, update);
    } catch (error) {
        if (isDuplicateKeyError(error)) {
            throw new Error('package_type_already_exists');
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