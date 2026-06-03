// Service-route read-model DisplayValue formatters.
//
// Single source of truth for the user-facing `{ key, label }` shapes the
// GET /service-routes list read model emits: the handler type
// (location | partner), the official-partner badge, and the active/inactive
// route status. Labels resolve server-side from the shared dictionary so
// clients render them verbatim and never translate the enum (Translation
// Ownership Law 2/3). This module owns only response formatting; the
// handler-type vocabulary stays owned by service_routes.constants
// (ROUTE_HOP_TYPE_*), reused here rather than redefined (§1.9).

const { messageKeys } = require('../../config/messageKeys');
const { mapReadableMessage } = require('../../utils/responseMessages');
const {
    ROUTE_HOP_TYPE_LOCATION,
    ROUTE_HOP_TYPE_PARTNER,
} = require('./service_routes.constants');

const SERVICE_ROUTE_MESSAGE_KEYS = messageKeys.serviceRoute;

// Status + badge display keys. These are the genuinely new display keys this
// read model adds; handler-type keys reuse ROUTE_HOP_TYPE_* (§1.9).
const ROUTE_STATUS_ACTIVE = 'active';
const ROUTE_STATUS_INACTIVE = 'inactive';
const HANDLER_OFFICIAL = 'official';

const HANDLER_TYPE_MESSAGE_KEYS = {
    [ROUTE_HOP_TYPE_LOCATION]: SERVICE_ROUTE_MESSAGE_KEYS.handlerTypeLocation,
    [ROUTE_HOP_TYPE_PARTNER]: SERVICE_ROUTE_MESSAGE_KEYS.handlerTypePartner,
};

// Backend-owned handler-type DisplayValue. `key` is the reused hop-type
// vocabulary (location | partner); the label comes from the shared
// dictionary. An unrecognized key returns null so an anomalous hop fails
// neutral upstream rather than fabricating a label.
function formatHandlerTypeDisplayValue(handlerTypeKey, locale) {
    const messageKey = HANDLER_TYPE_MESSAGE_KEYS[handlerTypeKey];
    if (!messageKey) return null;
    return { key: handlerTypeKey, label: mapReadableMessage(messageKey, locale) };
}

// Backend-owned official-partner badge DisplayValue, emitted only on an
// official (on-platform/linked) partner handler.
function formatOfficialDisplayValue(locale) {
    return {
        key: HANDLER_OFFICIAL,
        label: mapReadableMessage(SERVICE_ROUTE_MESSAGE_KEYS.official, locale),
    };
}

// Backend-owned route active/inactive status DisplayValue.
function formatRouteStatusDisplayValue(isActive, locale) {
    if (isActive) {
        return {
            key: ROUTE_STATUS_ACTIVE,
            label: mapReadableMessage(SERVICE_ROUTE_MESSAGE_KEYS.statusActive, locale),
        };
    }
    return {
        key: ROUTE_STATUS_INACTIVE,
        label: mapReadableMessage(SERVICE_ROUTE_MESSAGE_KEYS.statusInactive, locale),
    };
}

module.exports = {
    formatHandlerTypeDisplayValue,
    formatOfficialDisplayValue,
    formatRouteStatusDisplayValue,
};
