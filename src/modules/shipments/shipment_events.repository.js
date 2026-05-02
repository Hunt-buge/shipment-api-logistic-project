const ShipmentEventsModel = require('./shipment_events.model');

async function createShipmentEvent(data, options = {}) {
    const [shipmentEvent] = await ShipmentEventsModel.create([data], { session: options.session });
    return shipmentEvent;
}

async function findByShipmentId(shipment_id) {
    return await ShipmentEventsModel.find({ shipment_id }).sort({ sequence_no: 1 });
}

async function getNextSequenceNo(shipment_id) {
    const latestEvent = await ShipmentEventsModel.findOne({ shipment_id })
        .sort({ sequence_no: -1 })
        .select('sequence_no')
        .lean();

    return Number(latestEvent?.sequence_no || 0) + 1;
}

module.exports = {
    createShipmentEvent,
    findByShipmentId,
    getNextSequenceNo,
};
