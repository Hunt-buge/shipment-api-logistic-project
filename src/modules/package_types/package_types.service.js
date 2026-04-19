const packageTypesRepository = require('./package_types.repository');

async function createPackageType({ name, name_ar }) {
    return await packageTypesRepository.createPackageType({
        name,
        name_ar,
    });
}

async function getPackageTypeById(id) {
    return await packageTypesRepository.findById(id);
}

async function listPackageTypes({ is_active = true } = {}) {
    return await packageTypesRepository.findAll({
        is_active,
    });
}

async function updatePackageType(id, update) {
    return await packageTypesRepository.updateById(id, update);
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