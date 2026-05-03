const ShipmentsModel = require('./shipments.model');

async function createShipment(data, options = {}) {
    const [shipment] = await ShipmentsModel.create([data], { session: options.session });
    return shipment;
}

async function findById(id) {
    return await ShipmentsModel.findById(id);
}

async function findByTrackingId(tracking_id) {
    return await ShipmentsModel.findOne({ tracking_id });
}

async function existsByTrackingId(tracking_id, options = {}) {
    const found = await ShipmentsModel.findOne({ tracking_id }).session(options.session || null).select('_id').lean();
    return Boolean(found);
}

async function updateShipmentAssignment(id, active_assignment) {
    return await ShipmentsModel.findByIdAndUpdate(
        id,
        {
            $set: { active_assignment },
        },
        {
            returnDocument: 'after',
            runValidators: true,
        }
    );
}

async function listShipments({ filters = {}, limit = 20, skip = 0 } = {}) {
    const query = {};

    if (filters.planned_account_id) {
        query.planned_account_id = filters.planned_account_id;
    }

    if (filters.current_status) {
        query.current_status = filters.current_status;
    }

    if (filters.tracking_id) {
        query.tracking_id = filters.tracking_id;
    }

    if (filters.fulfillment_type) {
        query.fulfillment_type = filters.fulfillment_type;
    }

    if (filters.origin_account_id) {
        query.origin_account_id = filters.origin_account_id;
    }

    if (filters.current_account_id) {
        query.current_account_id = filters.current_account_id;
    }

    if (filters.current_holder_type) {
        query['current_holder.holder_type'] = filters.current_holder_type;
    }

    if (filters.current_holder_account_id) {
        query['current_holder.account_id'] = filters.current_holder_account_id;
    }

    if (filters.current_holder_location_id) {
        query['current_holder.location_id'] = filters.current_holder_location_id;
    }

    if (filters.current_holder_user_id) {
        query['current_holder.user_id'] = filters.current_holder_user_id;
    }

    if (filters.from_city_id) {
        query.from_city_id = filters.from_city_id;
    }

    if (filters.to_city_id) {
        query.to_city_id = filters.to_city_id;
    }

    if (typeof filters.has_active_assignment === 'boolean') {
        query.active_assignment = filters.has_active_assignment ? { $ne: null } : null;
    }

    if (filters.status_reason_code) {
        query.status_reason_code = filters.status_reason_code;
    }

    const [items, total] = await Promise.all([
        ShipmentsModel.find(query)
            .sort({ created_at: -1 })
            .skip(skip)
            .limit(limit),
        ShipmentsModel.countDocuments(query),
    ]);

    return { items, total };
}

async function updateShipmentCustodyTransfer(id, { current_status, current_holder, last_event_at }) {
    return await ShipmentsModel.findByIdAndUpdate(
        id,
        {
            $set: {
                current_status,
                current_holder,
                last_event_at,
            },
        },
        {
            returnDocument: 'after',
            runValidators: true,
        }
    );
}

// V3 Phase 2B — projection persistence for the post-event recompute.
// Updates ONLY the four projection fields. The $set object is built
// from the explicit allowlist (PHASE_2B_PROJECTION_FIELDS) so the
// caller cannot accidentally smuggle origin_account_id /
// planned_account_id / sender / recipient / pricing / package /
// fulfillment fields through this method. Session-aware so the
// projection write happens in the same transaction as the event
// append in shipments.service.recordShipmentEvent.
async function updateShipmentProjection(
    id,
    { current_status, current_holder, current_account_id, last_event_at } = {},
    options = {}
) {
    return await ShipmentsModel.findByIdAndUpdate(
        id,
        {
            $set: {
                current_status,
                current_holder,
                current_account_id,
                last_event_at,
            },
        },
        {
            returnDocument: 'after',
            runValidators: true,
            session: options.session,
        }
    );
}

module.exports = {
    createShipment,
    findById,
    findByTrackingId,
    existsByTrackingId,
    updateShipmentAssignment,
    updateShipmentCustodyTransfer,
    updateShipmentProjection,
    listShipments,
};
