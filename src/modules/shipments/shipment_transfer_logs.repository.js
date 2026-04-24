const ShipmentTransferLogsModel = require('./shipment_transfer_logs.model');

async function createTransferLog(data, options = {}) {
    const [transferLog] = await ShipmentTransferLogsModel.create([data], { session: options.session });
    return transferLog;
}

async function findByShipmentId(shipment_id) {
    return await ShipmentTransferLogsModel.find({ shipment_id }).sort({ sequence_no: 1 });
}

async function getNextSequenceNo(shipment_id) {
    const latestLog = await ShipmentTransferLogsModel.findOne({ shipment_id })
        .sort({ sequence_no: -1 })
        .select('sequence_no')
        .lean();

    return Number(latestLog?.sequence_no || 0) + 1;
}

module.exports = {
    createTransferLog,
    findByShipmentId,
    getNextSequenceNo,
};