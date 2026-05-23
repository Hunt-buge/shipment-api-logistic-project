const { body, param, query } = require('express-validator');
const { messageKeys } = require('../../config/messageKeys');
const { ROUTE_HOP_TYPES } = require('./service_routes.constants');

const ALLOWED_UPDATE_FIELDS = new Set(['hops', 'is_active']);

function isMongoIdLike(value) {
    return typeof value === 'string' && /^[a-fA-F0-9]{24}$/.test(value);
}

function validateHopShape(hop, position) {
    if (!hop || typeof hop !== 'object' || Array.isArray(hop)) {
        throw new Error(messageKeys.validation.serviceRouteTemplateHopInvalid);
    }
    if (
        typeof hop.index !== 'number'
        || !Number.isInteger(hop.index)
        || hop.index < 0
        || hop.index !== position
    ) {
        throw new Error(messageKeys.validation.serviceRouteTemplateHopIndexInvalid);
    }
    if (!ROUTE_HOP_TYPES.includes(hop.type)) {
        throw new Error(messageKeys.validation.serviceRouteTemplateHopTypeInvalid);
    }
    if (hop.account_id !== undefined && hop.account_id !== null && !isMongoIdLike(hop.account_id)) {
        throw new Error(messageKeys.validation.serviceRouteTemplateHopAccountIdInvalid);
    }
    if (hop.location_id !== undefined && hop.location_id !== null && !isMongoIdLike(hop.location_id)) {
        throw new Error(messageKeys.validation.serviceRouteTemplateHopLocationIdInvalid);
    }
    if (hop.partner_id !== undefined && hop.partner_id !== null && !isMongoIdLike(hop.partner_id)) {
        throw new Error(messageKeys.validation.serviceRouteTemplateHopPartnerIdInvalid);
    }
}

const createServiceRouteValidation = [
    body('origin_location_id')
        .isMongoId()
        .withMessage(messageKeys.validation.serviceRouteOriginLocationIdInvalid),

    body('destination_city_id')
        .isMongoId()
        .withMessage(messageKeys.validation.serviceRouteDestinationCityIdInvalid),

    body('hops')
        .isArray({ min: 1 })
        .withMessage(messageKeys.validation.serviceRouteTemplateEmpty)
        .bail()
        .custom((hops) => {
            for (let i = 0; i < hops.length; i += 1) {
                validateHopShape(hops[i], i);
            }
            return true;
        }),
];

const updateServiceRouteValidation = [
    body()
        .custom((value) => {
            if (!value || typeof value !== 'object' || Array.isArray(value)) {
                throw new Error(messageKeys.validation.serviceRouteUpdatePayloadInvalid);
            }
            const keys = Object.keys(value);
            if (keys.length === 0) {
                throw new Error(messageKeys.validation.serviceRouteUpdatePayloadInvalid);
            }
            const invalid = keys.find((k) => !ALLOWED_UPDATE_FIELDS.has(k));
            if (invalid) {
                throw new Error(messageKeys.validation.serviceRouteUpdateFieldNotAllowed);
            }
            return true;
        }),

    body('hops')
        .optional()
        .isArray({ min: 1 })
        .withMessage(messageKeys.validation.serviceRouteTemplateEmpty)
        .bail()
        .custom((hops) => {
            for (let i = 0; i < hops.length; i += 1) {
                validateHopShape(hops[i], i);
            }
            return true;
        }),

    body('is_active')
        .optional()
        .isBoolean()
        .withMessage(messageKeys.validation.isActiveInvalid),
];

const listServiceRoutesValidation = [
    query('account_id')
        .notEmpty()
        .withMessage(messageKeys.validation.accountIdInvalid)
        .bail()
        .isMongoId()
        .withMessage(messageKeys.validation.accountIdInvalid),
];

const serviceRouteIdValidation = [
    param('id')
        .isMongoId()
        .withMessage(messageKeys.validation.serviceRouteIdInvalid),
];

const availabilityValidation = [
    query('from_city_id')
        .notEmpty()
        .withMessage(messageKeys.validation.serviceRouteFromCityIdRequired)
        .bail()
        .isMongoId()
        .withMessage(messageKeys.validation.serviceRouteFromCityIdRequired),

    query('to_city_id')
        .notEmpty()
        .withMessage(messageKeys.validation.serviceRouteToCityIdRequired)
        .bail()
        .isMongoId()
        .withMessage(messageKeys.validation.serviceRouteToCityIdRequired),

    // Optional exact-origin scope. Callers that already know which
    // origin location to ship from (e.g. a logistics member with a
    // fixed default location) pass it here so availability returns
    // only routes anchored at that location. Omitting it preserves
    // the city-wide availability used by customer create.
    query('origin_location_id')
        .optional({ nullable: true })
        .isMongoId()
        .withMessage(messageKeys.validation.serviceRouteOriginLocationIdInvalid),
];

module.exports = {
    createServiceRouteValidation,
    updateServiceRouteValidation,
    listServiceRoutesValidation,
    serviceRouteIdValidation,
    availabilityValidation,
};
