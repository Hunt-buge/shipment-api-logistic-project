// Shipment-owned lifecycle DisplayValue formatters.
//
// Single source of truth for the user-facing `{ key, label }` shapes of
// backend-owned shipment lifecycle concepts (status, holder type,
// delivery type) and the canonical list/workspace holder shape. The
// status/holder/delivery-type vocabulary is defined here once and
// imported by every response surface (detail/list/scanner read models
// and the driver workspace) so the surfaces cannot drift from each
// other. The canonical holder-type list itself is owned by
// shipments.lifecycle.constants (HOLDER_TYPES); this module owns only
// response formatting, not the holder-type list.

const { messageKeys } = require('../../config/messageKeys');
const { mapReadableMessage } = require('../../utils/responseMessages');
const { HOLDER_TYPES } = require('./lifecycle/shipments.lifecycle.constants');

const SHIPMENT_STATUS_KEYS = {
    created: { key: 'shipment.status.created', messageKey: messageKeys.shipmentView.statusCreated },
    awaiting_pickup: { key: 'shipment.status.awaiting_pickup', messageKey: messageKeys.shipmentView.statusAwaitingPickup },
    ready_for_collection: { key: 'shipment.status.ready_for_collection', messageKey: messageKeys.shipmentView.statusReadyForCollection },
    in_transit: { key: 'shipment.status.in_transit', messageKey: messageKeys.shipmentView.statusInTransit },
    out_for_delivery: { key: 'shipment.status.out_for_delivery', messageKey: messageKeys.shipmentView.statusOutForDelivery },
    delivery_failed: { key: 'shipment.status.delivery_failed', messageKey: messageKeys.shipmentView.statusDeliveryFailed },
    delivered: { key: 'shipment.status.delivered', messageKey: messageKeys.shipmentView.statusDelivered },
    returning: { key: 'shipment.status.returning', messageKey: messageKeys.shipmentView.statusReturning },
    returned: { key: 'shipment.status.returned', messageKey: messageKeys.shipmentView.statusReturned },
    cancelled: { key: 'shipment.status.cancelled', messageKey: messageKeys.shipmentView.statusCancelled },
};

function formatShipmentStatus(status, locale) {
    const raw = status ? String(status) : '';
    const entry = SHIPMENT_STATUS_KEYS[raw];
    if (entry) {
        return { key: entry.key, label: mapReadableMessage(entry.messageKey, locale) };
    }
    return {
        key: 'shipment.status.unavailable',
        label: mapReadableMessage(messageKeys.shipmentView.statusUnavailable, locale),
    };
}

// Holder display metadata: maps each canonical holder type to its
// DisplayValue key and backend message key. Generic `contact` is not a
// holder type — sender/recipient holders reference a contact through the
// holder snapshot's contact_id.
const HOLDER_TYPE_KEYS = {
    account: { key: 'holder.account', messageKey: messageKeys.shipmentView.holderAccount },
    driver: { key: 'holder.driver', messageKey: messageKeys.shipmentView.holderDriver },
    location: { key: 'holder.location', messageKey: messageKeys.shipmentView.holderLocation },
    partner: { key: 'holder.partner', messageKey: messageKeys.shipmentView.holderPartner },
    sender: { key: 'holder.sender', messageKey: messageKeys.shipmentView.holderSender },
    recipient: { key: 'holder.recipient', messageKey: messageKeys.shipmentView.holderRecipient },
};

// Drift guard: holder display metadata must cover exactly the canonical
// HOLDER_TYPES. This module owns holder formatting, not the holder-type
// vocabulary, so it must not silently diverge from the canonical owner.
for (const holderType of HOLDER_TYPES) {
    if (!HOLDER_TYPE_KEYS[holderType]) {
        throw new Error(
            `shipments.display_values: HOLDER_TYPE_KEYS is missing canonical holder type "${holderType}"`
        );
    }
}
for (const holderType of Object.keys(HOLDER_TYPE_KEYS)) {
    if (!HOLDER_TYPES.includes(holderType)) {
        throw new Error(
            `shipments.display_values: HOLDER_TYPE_KEYS declares "${holderType}" which is not a canonical HOLDER_TYPES value`
        );
    }
}

// Strict holder display lookup: returns null for unknown / unsupported
// holder types. Callers must omit the holder type from the response
// payload rather than fall back to `account`.
function formatHolderTypeDisplayValue(rawType, locale) {
    const value = HOLDER_TYPE_KEYS[rawType];
    if (!value) {
        return null;
    }
    return { key: value.key, label: mapReadableMessage(value.messageKey, locale) };
}

const DELIVERY_TYPE_KEYS = {
    to_address: { key: 'shipment.delivery_type.to_address', messageKey: messageKeys.shipmentView.deliveryTypeToAddress },
    collection_location: { key: 'shipment.delivery_type.collection_location', messageKey: messageKeys.shipmentView.deliveryTypeCollectionLocation },
};

function formatDeliveryType(value, locale) {
    const raw = value ? String(value) : '';
    const entry = DELIVERY_TYPE_KEYS[raw];
    if (!entry) {
        return undefined;
    }
    return { key: entry.key, label: mapReadableMessage(entry.messageKey, locale) };
}

// Backend-resolved dynamic holder name (account / location / partner /
// driver full name / sender or recipient data name). Falls back to null
// when nothing useful is populated; callers decide the non-null contract
// (the list/workspace holder shape falls back to the type label).
function resolveHolderDisplayName(holder, sender, recipient) {
    if (!holder) return null;
    switch (holder.holder_type) {
        case 'account': {
            const account = holder.account_id;
            return (account && typeof account === 'object' && account.name) || null;
        }
        case 'location': {
            const location = holder.location_id;
            if (!location || typeof location !== 'object') return null;
            return location.name || location.name_ar || location.contact_name || null;
        }
        case 'partner': {
            const partner = holder.partner_id;
            return (partner && typeof partner === 'object' && partner.name) || null;
        }
        case 'driver': {
            const user = holder.user_id;
            if (!user || typeof user !== 'object') return null;
            const parts = [user.first_name, user.last_name].filter(Boolean);
            return parts.length > 0 ? parts.join(' ') : null;
        }
        case 'sender':
            return sender?.company_name || sender?.name || null;
        case 'recipient':
            return recipient?.company_name || recipient?.name || null;
        default:
            return null;
    }
}

// Canonical list/workspace holder shape. The holder type is a
// backend-owned DisplayValue (same key family as the detail view), one
// useful id is preserved for future linking/debugging, and the display
// name is a non-empty data-owned string. An absent or unrecognized
// holder type yields null so the consumer never exposes a raw holder
// enum or scattered holder-id fields.
function formatListCurrentHolder(holder, locale, sender, recipient) {
    if (!holder) return null;

    const type = formatHolderTypeDisplayValue(holder.holder_type, locale);
    if (!type) return null;

    const idFieldByHolderType = {
        account: 'account_id',
        driver: 'user_id',
        location: 'location_id',
        partner: 'partner_id',
        sender: 'contact_id',
        recipient: 'contact_id',
    };
    const idField = idFieldByHolderType[holder.holder_type] || null;
    let id = null;
    if (idField) {
        const value = holder[idField];
        if (value && typeof value === 'object' && value._id) {
            id = String(value._id);
        } else if (value) {
            id = String(value);
        }
    }

    const resolvedName = resolveHolderDisplayName(holder, sender, recipient);
    const trimmedName = typeof resolvedName === 'string' ? resolvedName.trim() : '';
    const display_name = trimmedName.length > 0 ? trimmedName : type.label;

    return { type, id, display_name };
}

module.exports = {
    SHIPMENT_STATUS_KEYS,
    formatShipmentStatus,
    HOLDER_TYPE_KEYS,
    formatHolderTypeDisplayValue,
    DELIVERY_TYPE_KEYS,
    formatDeliveryType,
    resolveHolderDisplayName,
    formatListCurrentHolder,
};
