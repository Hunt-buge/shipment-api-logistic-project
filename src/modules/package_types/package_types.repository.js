const PackageTypesModel = require('./package_types.model');

async function createPackageType(data) {
    return await PackageTypesModel.create(data);
}

async function findById(id) {
    return await PackageTypesModel.findById(id);
}

async function findAll({ is_active = true } = {}) {
    const query = {};

    if (is_active !== undefined) {
        query.is_active = is_active;
    }

    return await PackageTypesModel.find(query).sort({ name: 1 });
}

async function updateById(id, update) {
    return await PackageTypesModel.findByIdAndUpdate(id, update, {
        returnDocument: 'after',
    });
}

module.exports = {
    createPackageType,
    findById,
    findAll,
    updateById,
};