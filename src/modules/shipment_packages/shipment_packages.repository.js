const ShipmentPackagesModel = require('./shipment_packages.model');

async function createMany(packages, options = {}) {
    return await ShipmentPackagesModel.insertMany(packages, {
        session: options.session,
    });
}

async function findByShipmentId(shipment_id) {
    return await ShipmentPackagesModel.find({ shipment_id }).sort({ package_index: 1 });
}

module.exports = {
    createMany,
    findByShipmentId,
};
