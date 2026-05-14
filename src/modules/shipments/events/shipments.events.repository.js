const ShipmentEventsModel = require('./shipments.events.model');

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

// Returns the distinct shipment ids on which `driver_user_id` was the
// driver actor in a final driver-completing event (`delivered` or
// `transferred`) under the supplied `account_id`, reported within the
// `since` time window. Used by the driver workspace completed bucket
// to show recent finished work as event-backed proof, not as a
// lifecycle status guess.
//
// The query uses the existing `(shipment_id, sequence_no)` ordering
// — no new index is required because the filter is bounded by
// account + recency and downstream code re-fetches the shipment to
// verify the driver is no longer the current holder.
async function findRecentDriverCompletedShipmentIds(
    { account_id, driver_user_id, since, limit },
    options = {},
) {
    if (!account_id || !driver_user_id || !(since instanceof Date)) return [];
    const cappedLimit = Number.isFinite(limit) && limit > 0 ? Math.floor(limit) : 50;
    const rows = await ShipmentEventsModel.find({
        reported_by_account_id: account_id,
        event_type: { $in: ['delivered', 'transferred'] },
        'from_holder.holder_type': 'driver',
        'from_holder.user_id': driver_user_id,
        created_at: { $gte: since },
    })
        .select('shipment_id created_at')
        .sort({ created_at: -1 })
        .limit(cappedLimit * 4)
        .session(options.session || null)
        .lean();

    const seen = new Map();
    for (const row of rows) {
        const key = row.shipment_id ? String(row.shipment_id) : null;
        if (!key) continue;
        if (!seen.has(key)) seen.set(key, row.created_at);
        if (seen.size >= cappedLimit) break;
    }
    return Array.from(seen.entries()).map(([shipment_id, completed_at]) => ({
        shipment_id,
        completed_at,
    }));
}

module.exports = {
    createShipmentEvent,
    findByShipmentId,
    getNextSequenceNo,
    findRecentDriverCompletedShipmentIds,
};
