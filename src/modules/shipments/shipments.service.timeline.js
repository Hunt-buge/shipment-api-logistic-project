const { messageKeys } = require('../../config/messageKeys');
const { mapReadableMessage } = require('../../utils/responseMessages');

const TIMELINE_MILESTONES = [
    { key: 'created', messageKey: messageKeys.shipmentView.timelineCreated },
    { key: 'picked_up_or_received', messageKey: messageKeys.shipmentView.timelinePickedUpOrReceived },
    { key: 'in_transit', messageKey: messageKeys.shipmentView.timelineInTransit },
    { key: 'out_for_delivery', messageKey: messageKeys.shipmentView.timelineOutForDelivery },
    { key: 'delivered', messageKey: messageKeys.shipmentView.timelineDelivered },
];

const STATUS_TO_TIMELINE_INDEX = {
    created: 0,
    ready_for_pickup: 1,
    in_transit: 2,
    out_for_delivery: 3,
    delivery_failed: 3,
    returning: 2,
    delivered: 4,
    returned: 4,
    cancelled: -1,
};

function buildShipmentTimeline(shipment, locale) {
    const status = String(shipment.current_status || '');
    const currentIdx = Object.prototype.hasOwnProperty.call(STATUS_TO_TIMELINE_INDEX, status)
        ? STATUS_TO_TIMELINE_INDEX[status]
        : -1;

    const createdAt = shipment.created_at ? new Date(shipment.created_at).toISOString() : undefined;
    const lastTransferAt = shipment.last_event_at
        ? new Date(shipment.last_event_at).toISOString()
        : undefined;

    return TIMELINE_MILESTONES.map((milestone, index) => {
        let entryStatus;
        if (status === 'cancelled') {
            // Cancelled: only the creation milestone is truthful; do not mark
            // a current step. Remaining milestones are pending.
            entryStatus = index === 0 ? 'completed' : 'pending';
        } else if (currentIdx === -1) {
            entryStatus = 'pending';
        } else if (index < currentIdx) {
            entryStatus = 'completed';
        } else if (index === currentIdx) {
            entryStatus = 'current';
        } else {
            entryStatus = 'pending';
        }

        const entry = {
            key: milestone.key,
            label: mapReadableMessage(milestone.messageKey, locale),
            status: entryStatus,
        };

        if (milestone.key === 'created' && createdAt) {
            entry.timestamp = createdAt;
        } else if (entryStatus === 'current' && lastTransferAt) {
            entry.timestamp = lastTransferAt;
        }

        return entry;
    });
}

module.exports = {
    buildShipmentTimeline,
};
