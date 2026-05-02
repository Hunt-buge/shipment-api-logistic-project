const ShipmentEventsModel = require('./shipment_events.model');

async function createShipmentEvent(data, options = {}) {
    const [shipmentEvent] = await ShipmentEventsModel.create([data], { session: options.session });
    return shipmentEvent;
}

async function findByShipmentId(shipment_id, options = {}) {
    return await ShipmentEventsModel.find({ shipment_id })
        .sort({ sequence_no: 1 })
        .session(options.session || null);
}

// Returns latest_sequence_no + 1 (or 1 when no events exist yet) for the
// given shipment. The session option lets the v3 event-command layer read
// the latest sequence inside the same transaction it appends in, so two
// concurrent commands cannot silently allocate the same number. The unique
// `(shipment_id, sequence_no)` index remains the final guard; the command
// service still retries on E11000 duplicate-key collision.
async function getNextSequenceNo(shipment_id, options = {}) {
    const latestEvent = await ShipmentEventsModel.findOne({ shipment_id })
        .sort({ sequence_no: -1 })
        .select('sequence_no')
        .session(options.session || null)
        .lean();

    return Number(latestEvent?.sequence_no || 0) + 1;
}

module.exports = {
    createShipmentEvent,
    findByShipmentId,
    getNextSequenceNo,
};
