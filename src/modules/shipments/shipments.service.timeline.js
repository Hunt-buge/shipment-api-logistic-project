const { messageKeys } = require('../../config/messageKeys');
const { mapReadableMessage } = require('../../utils/responseMessages');
const { ROUTE_HOP_TYPE_ACCOUNT } = require('../service_routes/service_routes.constants');
const { HOP_STATUSES } = require('./route_chain/shipments.route_chain.custody');

const ADVANCING_CONFIRMATION_STATES = new Set(['reported', 'confirmed']);

// Projection states that imply each milestone has already occurred even
// without an explicit event row. Events remain authoritative when present;
// these maps describe the *current state* of a shipment whose history we
// did not load (e.g., focused detail tests). Both signals are valid read
// inputs per the smart-timeline architecture: events are ordered history;
// projection is current-state truth.
const PROJECTION_PICKED_UP_REACHED = new Set([
    'in_transit',
    'ready_for_collection',
    'out_for_delivery',
    'delivery_failed',
    'returning',
    'delivered',
    'returned',
]);

const PROJECTION_OUT_FOR_DELIVERY_REACHED = new Set([
    'out_for_delivery',
    'delivery_failed',
    'returning',
    'returned',
]);

const PROJECTION_READY_FOR_COLLECTION_REACHED = new Set([
    'ready_for_collection',
]);

function isNonCancelledAccountHop(hop) {
    return Boolean(
        hop
        && hop.type === ROUTE_HOP_TYPE_ACCOUNT
        && hop.status !== HOP_STATUSES.CANCELLED
        && hop.account_id
    );
}

function listNonCancelledAccountHops(shipment) {
    const hops = shipment && shipment.route_chain && Array.isArray(shipment.route_chain.hops)
        ? shipment.route_chain.hops
        : [];
    return hops.filter(isNonCancelledAccountHop);
}

function pickCarriers(shipment) {
    const accountHops = listNonCancelledAccountHops(shipment);
    if (accountHops.length === 0) {
        return { first: null, final: null };
    }
    const first = accountHops[0];
    const last = accountHops[accountHops.length - 1];
    if (String(first.account_id) === String(last.account_id)) {
        return { first, final: null };
    }
    return { first, final: last };
}

function isAdvancingEvent(event) {
    return Boolean(event)
        && ADVANCING_CONFIRMATION_STATES.has(String(event.confirmation_state || ''));
}

function eventCreatedIso(event) {
    if (!event || !event.created_at) return undefined;
    return new Date(event.created_at).toISOString();
}

function firstEventOfType(events, eventType) {
    for (const event of events) {
        if (!isAdvancingEvent(event)) continue;
        if (event.event_type === eventType) return event;
    }
    return null;
}

function firstTransferredEventToAccount(events, accountId) {
    if (!accountId) return null;
    const target = String(accountId);
    for (const event of events) {
        if (!isAdvancingEvent(event)) continue;
        if (event.event_type !== 'transferred') continue;
        const toHolder = event.to_holder;
        if (!toHolder || toHolder.holder_type !== 'account') continue;
        if (!toHolder.account_id) continue;
        if (String(toHolder.account_id) === target) return event;
    }
    return null;
}

function resolveAccountName(accountNames, accountId) {
    if (!accountId || !accountNames) return null;
    const entry = accountNames.get(String(accountId));
    if (!entry) return null;
    const name = typeof entry.name === 'string' ? entry.name.trim() : '';
    return name || null;
}

function evidenceCreated(shipment, events) {
    const event = firstEventOfType(events, 'created');
    const timestamp = eventCreatedIso(event)
        || (shipment.created_at ? new Date(shipment.created_at).toISOString() : undefined);
    return { achieved: true, timestamp, event };
}

function evidencePickedUp(shipment, events) {
    const event = firstEventOfType(events, 'picked_up');
    if (event) {
        return { achieved: true, timestamp: eventCreatedIso(event), event };
    }
    const status = String(shipment.current_status || '');
    if (PROJECTION_PICKED_UP_REACHED.has(status)) {
        return { achieved: true };
    }
    return { achieved: false };
}

function evidenceHandedToFirstCarrier(shipment, events, firstCarrier) {
    if (!firstCarrier) return { achieved: false };
    const accountId = String(firstCarrier.account_id);
    const event = firstTransferredEventToAccount(events, accountId);
    if (event) {
        return { achieved: true, timestamp: eventCreatedIso(event), event };
    }
    if (shipment.current_account_id && String(shipment.current_account_id) === accountId) {
        return { achieved: true };
    }
    return { achieved: false };
}

function nonCancelledAccountHopIds(shipment) {
    return new Set(
        listNonCancelledAccountHops(shipment).map((hop) => String(hop.account_id)),
    );
}

function isSameCityShipment(shipment) {
    const fromCity = shipment.from_city_id ? String(shipment.from_city_id) : '';
    const toCity = shipment.to_city_id ? String(shipment.to_city_id) : '';
    return Boolean(fromCity && toCity && fromCity === toCity);
}

// `heading_to_destination_city` completes only when a logistics/carrier
// driver has taken custody to move the shipment toward the destination
// city. The qualifying event is a carrier-driver custody move — either a
// `picked_up` or a `transferred` whose `to_holder` is a driver — reported
// by an account that participates in the shipment's non-cancelled route.
// That route-account check is what distinguishes a carrier-driver pickup
// from the origin customer/sender pickup: the customer/sender account is
// never a non-cancelled route account hop, so its pickup is excluded.
//
// It is NOT satisfied by account/partner/location handoff, admin receipt
// confirmation, inferred lazy receipt, or last-mile out_for_delivery.
// Projection state alone never completes this milestone — a real carrier
// driver custody event must be present in the loaded history.
function evidenceHeadingToDestinationCity(shipment, events) {
    const fromCity = shipment.from_city_id ? String(shipment.from_city_id) : '';
    const toCity = shipment.to_city_id ? String(shipment.to_city_id) : '';
    if (!fromCity || !toCity || fromCity === toCity) {
        return { achieved: false };
    }
    const carrierAccountIds = nonCancelledAccountHopIds(shipment);
    if (carrierAccountIds.size === 0) {
        return { achieved: false };
    }
    for (const event of events) {
        if (!isAdvancingEvent(event)) continue;
        if (event.event_type !== 'picked_up' && event.event_type !== 'transferred') {
            continue;
        }
        const toHolder = event.to_holder;
        if (!toHolder || toHolder.holder_type !== 'driver' || !toHolder.user_id) continue;
        const reportedBy = event.reported_by_account_id
            ? String(event.reported_by_account_id)
            : '';
        if (!reportedBy || !carrierAccountIds.has(reportedBy)) continue;
        return { achieved: true, timestamp: eventCreatedIso(event), event };
    }
    return { achieved: false };
}

function evidenceArrivedAtFinalCarrier(shipment, events, finalCarrier) {
    if (!finalCarrier) return { achieved: false };
    const accountId = String(finalCarrier.account_id);
    const event = firstTransferredEventToAccount(events, accountId);
    if (event) {
        return { achieved: true, timestamp: eventCreatedIso(event), event };
    }
    if (shipment.current_account_id && String(shipment.current_account_id) === accountId) {
        return { achieved: true };
    }
    return { achieved: false };
}

function evidenceOutForDelivery(shipment, events) {
    const event = firstEventOfType(events, 'out_for_delivery');
    if (event) {
        return { achieved: true, timestamp: eventCreatedIso(event), event };
    }
    const status = String(shipment.current_status || '');
    if (PROJECTION_OUT_FOR_DELIVERY_REACHED.has(status) || status === 'delivered') {
        return { achieved: true };
    }
    return { achieved: false };
}

function evidenceDelivered(shipment, events) {
    if (shipment.delivery_type !== 'to_address') return { achieved: false };
    if (String(shipment.current_status || '') !== 'delivered') return { achieved: false };
    const event = firstEventOfType(events, 'delivered');
    return { achieved: true, timestamp: eventCreatedIso(event), event };
}

function evidenceReadyForCollection(shipment, events, finalCarrier, firstCarrier) {
    if (shipment.delivery_type !== 'collection_location') return { achieved: false };
    const status = String(shipment.current_status || '');
    if (PROJECTION_READY_FOR_COLLECTION_REACHED.has(status) || status === 'delivered') {
        const targetHop = finalCarrier || firstCarrier;
        const transferEvent = targetHop
            ? firstTransferredEventToAccount(events, targetHop.account_id)
            : null;
        return { achieved: true, timestamp: eventCreatedIso(transferEvent), event: transferEvent };
    }
    return { achieved: false };
}

function evidenceCollected(shipment, events) {
    if (shipment.delivery_type !== 'collection_location') return { achieved: false };
    if (String(shipment.current_status || '') !== 'delivered') return { achieved: false };
    const event = firstEventOfType(events, 'delivered');
    return { achieved: true, timestamp: eventCreatedIso(event), event };
}

// Viewer-scoped context is emitted only for an authenticated logistics
// account viewing its own context-visible response. Public/base tracking
// and non-logistics viewers never receive `context`.
const RECEIPT_CONTEXT_KEYS = new Set([
    'handed_to_shipping_partner',
    'arrived_at_destination_city',
]);

const DRIVER_CONTEXT_KEYS = new Set([
    'picked_up',
    'out_for_delivery',
    'delivered',
    'collected',
]);

function viewerContextEnabled(viewer) {
    return Boolean(
        viewer
        && viewer.visibility === 'context'
        && viewer.accountType === 'logistics'
        && viewer.accountId
    );
}

function isDriverHolderEvent(event) {
    const to = event && event.to_holder;
    const from = event && event.from_holder;
    return Boolean(
        (to && to.holder_type === 'driver' && to.user_id)
        || (from && from.holder_type === 'driver' && from.user_id)
    );
}

function extractOwnDriverUserId(event, viewerAccountId) {
    if (!event) return null;
    if (String(event.reported_by_account_id || '') !== String(viewerAccountId)) return null;
    const to = event.to_holder;
    if (to && to.holder_type === 'driver' && to.user_id) return String(to.user_id);
    const from = event.from_holder;
    if (from && from.holder_type === 'driver' && from.user_id) return String(from.user_id);
    return null;
}

function resolveDriverName(driverNames, userId) {
    if (!userId || !(driverNames instanceof Map)) return null;
    const name = driverNames.get(String(userId));
    if (typeof name !== 'string') return null;
    const trimmed = name.trim();
    return trimmed || null;
}

// Receipt context for the viewer's own carrier entry. `confirmed` when the
// viewer account recorded its own receipt; `inferred` when the shipment
// was handed toward the viewer account without a confirmed receipt but the
// viewer account later continued it through its own driver action (the
// "lazy admin" case).
function resolveReceiptContext(events, viewerAccountId, locale) {
    const accountId = String(viewerAccountId);
    let handedIndex = -1;
    for (let i = 0; i < events.length; i += 1) {
        const ev = events[i];
        if (!isAdvancingEvent(ev)) continue;
        if (ev.event_type !== 'transferred') continue;
        const to = ev.to_holder;
        if (!to || to.holder_type !== 'account' || !to.account_id) continue;
        if (String(to.account_id) !== accountId) continue;
        if (handedIndex === -1) handedIndex = i;
        if (ev.confirmation_state === 'confirmed') {
            return {
                receipt_status: {
                    key: 'confirmed',
                    label: mapReadableMessage(
                        messageKeys.shipmentView.timelineReceiptConfirmed,
                        locale,
                    ),
                },
            };
        }
    }
    if (handedIndex === -1) return null;
    for (let i = handedIndex + 1; i < events.length; i += 1) {
        const ev = events[i];
        if (!isAdvancingEvent(ev)) continue;
        if (String(ev.reported_by_account_id || '') !== accountId) continue;
        if (!isDriverHolderEvent(ev)) continue;
        return {
            receipt_status: {
                key: 'inferred',
                label: mapReadableMessage(
                    messageKeys.shipmentView.timelineReceiptInferred,
                    locale,
                ),
            },
            inferred_from: {
                key: 'driver_action',
                label: mapReadableMessage(
                    messageKeys.shipmentView.timelineInferredFromDriverAction,
                    locale,
                ),
            },
        };
    }
    return null;
}

function resolveEntryContext(descriptor, evidenceEvent, events, viewer, driverNames, locale) {
    if (!viewerContextEnabled(viewer)) return undefined;

    if (RECEIPT_CONTEXT_KEYS.has(descriptor.key)) {
        if (!descriptor.actorAccountId) return undefined;
        if (String(descriptor.actorAccountId) !== String(viewer.accountId)) return undefined;
        const receipt = resolveReceiptContext(events, viewer.accountId, locale);
        return receipt || undefined;
    }

    if (DRIVER_CONTEXT_KEYS.has(descriptor.key)) {
        const uid = extractOwnDriverUserId(evidenceEvent, viewer.accountId);
        if (!uid) return undefined;
        const driverName = resolveDriverName(driverNames, uid);
        if (!driverName) return undefined;
        return { driver_name: driverName };
    }

    return undefined;
}

function buildMilestoneDescriptors(shipment) {
    const { first, final } = pickCarriers(shipment);
    const descriptors = [
        { key: 'created', messageKey: messageKeys.shipmentView.timelineCreated },
        { key: 'picked_up', messageKey: messageKeys.shipmentView.timelinePickedUp },
    ];
    // City-to-city milestones only apply when origin and destination
    // cities differ. A same-city shipment never heads to or arrives at a
    // different destination city, so those entries are omitted entirely
    // rather than left pending forever.
    const sameCity = isSameCityShipment(shipment);
    if (first) {
        descriptors.push({
            key: 'handed_to_shipping_partner',
            messageKey: messageKeys.shipmentView.timelineHandedToShippingPartner,
            actorAccountId: first.account_id,
        });
        if (!sameCity) {
            descriptors.push({
                key: 'heading_to_destination_city',
                messageKey: messageKeys.shipmentView.timelineHeadingToDestinationCity,
            });
        }
    }
    if (final && !sameCity) {
        descriptors.push({
            key: 'arrived_at_destination_city',
            messageKey: messageKeys.shipmentView.timelineArrivedAtDestinationCity,
            actorAccountId: final.account_id,
        });
    }
    if (shipment.delivery_type === 'to_address') {
        descriptors.push({ key: 'out_for_delivery', messageKey: messageKeys.shipmentView.timelineOutForDelivery });
        descriptors.push({ key: 'delivered', messageKey: messageKeys.shipmentView.timelineDelivered });
    } else if (shipment.delivery_type === 'collection_location') {
        descriptors.push({ key: 'ready_for_collection', messageKey: messageKeys.shipmentView.timelineReadyForCollection });
        descriptors.push({ key: 'collected', messageKey: messageKeys.shipmentView.timelineCollected });
    }
    return { descriptors, firstCarrier: first, finalCarrier: final };
}

function computeEvidence(descriptor, shipment, events, firstCarrier, finalCarrier) {
    switch (descriptor.key) {
        case 'created':
            return evidenceCreated(shipment, events);
        case 'picked_up':
            return evidencePickedUp(shipment, events);
        case 'handed_to_shipping_partner':
            return evidenceHandedToFirstCarrier(shipment, events, firstCarrier);
        case 'heading_to_destination_city':
            return evidenceHeadingToDestinationCity(shipment, events);
        case 'arrived_at_destination_city':
            return evidenceArrivedAtFinalCarrier(shipment, events, finalCarrier);
        case 'out_for_delivery':
            return evidenceOutForDelivery(shipment, events);
        case 'delivered':
            return evidenceDelivered(shipment, events);
        case 'ready_for_collection':
            return evidenceReadyForCollection(shipment, events, finalCarrier, firstCarrier);
        case 'collected':
            return evidenceCollected(shipment, events);
        default:
            return { achieved: false };
    }
}

function buildShipmentTimeline(
    { shipment, events = [], accountNames, driverNames, viewer } = {},
    locale,
) {
    if (!shipment) return [];
    const safeEvents = Array.isArray(events) ? events : [];
    const safeAccountNames = accountNames instanceof Map ? accountNames : new Map();
    const safeDriverNames = driverNames instanceof Map ? driverNames : new Map();
    const status = String(shipment.current_status || '');
    const { descriptors, firstCarrier, finalCarrier } = buildMilestoneDescriptors(shipment);

    const evidence = descriptors.map((descriptor) => computeEvidence(
        descriptor,
        shipment,
        safeEvents,
        firstCarrier,
        finalCarrier,
    ));

    const isCancelled = status === 'cancelled';
    let highestAchievedIndex = -1;
    if (!isCancelled) {
        for (let i = 0; i < descriptors.length; i += 1) {
            if (evidence[i].achieved) highestAchievedIndex = i;
        }
    }

    const lastEventIso = shipment.last_event_at
        ? new Date(shipment.last_event_at).toISOString()
        : undefined;

    return descriptors.map((descriptor, index) => {
        const ev = evidence[index];
        let entryStatus;
        if (isCancelled) {
            entryStatus = index === 0 ? 'completed' : 'pending';
        } else if (!ev.achieved) {
            entryStatus = 'pending';
        } else if (index === highestAchievedIndex) {
            entryStatus = 'current';
        } else {
            entryStatus = 'completed';
        }

        const entry = {
            key: descriptor.key,
            label: mapReadableMessage(descriptor.messageKey, locale),
            status: entryStatus,
        };

        let timestamp = ev.timestamp;
        if (!timestamp && entryStatus === 'current' && index !== 0) {
            timestamp = lastEventIso;
        }
        if (timestamp) entry.timestamp = timestamp;

        if (descriptor.actorAccountId && ev.achieved) {
            const actorName = resolveAccountName(safeAccountNames, descriptor.actorAccountId);
            if (actorName) entry.actor_label = actorName;
        }

        if (ev.achieved) {
            const context = resolveEntryContext(
                descriptor,
                ev.event,
                safeEvents,
                viewer,
                safeDriverNames,
                locale,
            );
            if (context) entry.context = context;
        }

        return entry;
    });
}

module.exports = {
    buildShipmentTimeline,
};
