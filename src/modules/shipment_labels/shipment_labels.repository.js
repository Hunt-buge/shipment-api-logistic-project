const mongoose = require('mongoose');
const ShipmentLabelsModel = require('./shipment_labels.model');
require('./shipment_label_versions.model');

async function findActiveByShipmentId(shipment_id) {
    return await ShipmentLabelsModel.find({ shipment_id, is_active: true }).sort({ package_index: 1 });
}

async function findByShipmentIdAndVersion(shipment_id, version) {
    return await ShipmentLabelsModel.find({ shipment_id, version }).sort({ package_index: 1 });
}

async function findLatestVersionByShipmentId(shipment_id) {
    return await ShipmentLabelsModel.findOne({ shipment_id }).sort({ version: -1 }).select('version').lean();
}

async function insertManyForVersion(rows, options = {}) {
    return await ShipmentLabelsModel.insertMany(rows, { session: options.session });
}

async function deactivateActiveByShipmentId(shipment_id, options = {}) {
    return await ShipmentLabelsModel.updateMany(
        { shipment_id, is_active: true },
        { $set: { is_active: false } },
        { session: options.session }
    );
}

async function countByShipmentIdAndVersion(shipment_id, version, options = {}) {
    return await ShipmentLabelsModel.countDocuments({ shipment_id, version }).session(options.session || null);
}

async function findDistinctVersionsByShipmentId(shipment_id) {
    return await ShipmentLabelsModel.distinct('version', { shipment_id });
}

async function allocateNextVersion(shipment_id) {
    const collection = mongoose.connection.collection('shipment_label_versions');
    const shipmentObjectId = new mongoose.Types.ObjectId(shipment_id);
    const result = await collection.findOneAndUpdate(
        { shipment_id: shipmentObjectId },
        {
            $inc: { next_version: 1 },
            $setOnInsert: {
                shipment_id: shipmentObjectId,
                created_at: new Date(),
            },
            $set: { updated_at: new Date() },
        },
        {
            upsert: true,
            returnDocument: 'after',
        }
    );

    const document = result?.value || result;
    return Number(document?.next_version || 1);
}

module.exports = {
    findActiveByShipmentId,
    findByShipmentIdAndVersion,
    findLatestVersionByShipmentId,
    insertManyForVersion,
    deactivateActiveByShipmentId,
    countByShipmentIdAndVersion,
    findDistinctVersionsByShipmentId,
    allocateNextVersion,
};
