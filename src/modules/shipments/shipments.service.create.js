const mongoose = require('mongoose');
const shipmentsRepository = require('./shipments.repository');
const shipmentPackagesRepository = require('../shipment_packages/shipment_packages.repository');
const shipmentEventsRepository = require('./events/shipments.events.repository');
const { hasDuplicateKeyForField } = require('../../utils/mongoErrors');
const accountsService = require('../accounts/accounts.service');
const destinationsRepository = require('../destinations/destinations.repository');
const packageTypesService = require('../package_types/package_types.service');
const locationsRepository = require('../locations/locations.repository');
const contactsService = require('../contacts/contacts.service');
const { normalizePhoneNumber, isValidPhoneNumber } = require('../../utils/phone');
const serviceRoutesRepository = require('../service_routes/service_routes.repository');
const partnersRepository = require('../partners/partners.repository');
const {
    ROUTE_HOP_TYPE_ACCOUNT,
    ROUTE_HOP_TYPE_LOCATION,
    ROUTE_HOP_TYPE_PARTNER,
} = require('../service_routes/service_routes.constants');
const {
    compileServiceRouteTemplateHops,
    validatePersistedRoutePlanHops,
} = require('./route_plan/shipments.route_plan.rules');

const MAX_TRACKING_RETRIES = 12;
const MAX_CREATE_RETRIES = 5;

// V3 enum guards used by the create-shipment service-level
// hardening. Mirrors the model's DELIVERY_TYPES / HANDOVER_METHODS so
// direct service callers (internal flows / tests) cannot bypass the
// route validator and rely on Mongoose to catch invalid enum values.
// Kept inline (not imported from the model) so the service-layer
// contract is self-evident at the throw site.
const CREATE_DELIVERY_TYPES = ['collection_location', 'to_address'];
const CREATE_HANDOVER_METHODS = ['request_pickup', 'drop_off'];

function computeChecksum(core11) {
    const sum = core11.split('').reduce((acc, digit) => acc + Number(digit), 0);
    return String((10 - (sum % 10)) % 10);
}

function generateTrackingCandidate() {
    const version = '1';
    const timestampPart = String(Date.now()).slice(-3).padStart(3, '0');
    const randomPart = String(Math.floor(Math.random() * 10000000)).padStart(7, '0');
    const core11 = `${version}${timestampPart}${randomPart}`;
    const checksum = computeChecksum(core11);
    return `${core11}${checksum}`;
}

async function generateUniqueTrackingId(session) {
    for (let i = 0; i < MAX_TRACKING_RETRIES; i += 1) {
        const candidate = generateTrackingCandidate();
        const exists = await shipmentsRepository.existsByTrackingId(candidate, { session });

        if (!exists) {
            return candidate;
        }
    }

    throw new Error('shipment_tracking_generation_failed');
}

function isDuplicateKeyError(error) {
    return Boolean(error && error.code === 11000);
}

// Only the tracking_id collision is safe to silently retry from the shipment
// create loop — any other unique-index collision (e.g. contacts) signals a
// real validation problem that must surface as itself, not as
// shipment_tracking_generation_failed after exhausting retries.
function isTrackingIdDuplicateKeyError(error) {
    if (!isDuplicateKeyError(error)) {
        return false;
    }

    const keyPattern = error.keyPattern || {};
    const keyValue = error.keyValue || {};

    return Object.prototype.hasOwnProperty.call(keyPattern, 'tracking_id')
        || Object.prototype.hasOwnProperty.call(keyValue, 'tracking_id');
}

function ensureValidPhone(phone, errorCode) {
    const normalized = normalizePhoneNumber(phone);

    if (!normalized || !isValidPhoneNumber(normalized)) {
        throw new Error(errorCode);
    }

    return normalized;
}

async function validateCity(cityId, prefix) {
    const city = await destinationsRepository.findById(cityId);

    if (!city) {
        throw new Error(`${prefix}_not_found`);
    }

    if (city.type !== 'city') {
        throw new Error(`${prefix}_not_city`);
    }

    if (!city.is_active) {
        throw new Error(`${prefix}_not_active`);
    }

    return city;
}

// Distinguish a raw id (string or Mongoose ObjectId) from a populated
// Mongoose document. Looking only at `typeof value === 'object'` is
// not enough: ObjectId is itself an object that exposes an `_id`-like
// surface, so a present-but-unpopulated membership field would be
// misclassified as a populated document and skip the repository load.
// Strings are also raw ids. Anything else that is an object is treated
// as a populated document.
function isRawObjectIdLike(value) {
    if (typeof value === 'string') return true;
    if (!value || typeof value !== 'object') return false;
    if (value instanceof mongoose.Types.ObjectId) return true;
    if (value._bsontype === 'ObjectId' || value._bsontype === 'ObjectID') return true;
    return false;
}

// Resolve the active member's default location and its destination city.
// Returns `{ location_id, destination_id }` — both are required by the
// shipment-create logistics path: `destination_id` derives the shipment
// `from_city_id`, and `location_id` anchors the service-route exact
// origin-location match (city alone is not sufficient).
//
// Shipment-create reads the *populated membership field*
// `activeMembership.default_location_id` (with its nested populated
// `destination_id`), not the response alias `default_location`
// returned by account/member responses. When the caller has not
// populated either layer, fall back to direct repository lookups using
// the same validation set the membership write path enforces.
//
// Rules (mirrors `accounts.service.validateMemberDefaultLocation` plus
// the membership-required check):
//   1. Membership and `membership.default_location_id` are both present.
//   2. Location resolves (if not populated, load by id).
//   3. Location belongs to the active account.
//   4. Location is active.
//   5. Location has a destination.
//   6. Destination resolves (if not populated, load by id).
//   7. Destination is active and `type === 'city'`.
async function resolveActiveMemberDefaultLocation({ membership, account }) {
    if (!membership || !membership.default_location_id) {
        throw new Error('member_default_location_required');
    }

    let location = membership.default_location_id;
    if (isRawObjectIdLike(location)) {
        const loaded = await locationsRepository.findById(String(location));
        if (!loaded) {
            throw new Error('member_default_location_invalid_or_inactive');
        }
        location = loaded;
    }

    // The location's account_id may itself be a populated account doc
    // (with `_id`) or a raw ObjectId / string. Normalize both shapes
    // before comparing to the active account id.
    let locationAccountId = null;
    if (location.account_id) {
        if (isRawObjectIdLike(location.account_id)) {
            locationAccountId = String(location.account_id);
        } else if (location.account_id._id) {
            locationAccountId = String(location.account_id._id);
        }
    }
    if (!locationAccountId || !account || locationAccountId !== String(account._id)) {
        throw new Error('member_default_location_account_mismatch');
    }

    if (location.is_active !== true) {
        throw new Error('member_default_location_invalid_or_inactive');
    }

    if (!location.destination_id) {
        throw new Error('member_default_location_destination_invalid');
    }

    let destination = location.destination_id;
    if (isRawObjectIdLike(destination)) {
        destination = await destinationsRepository.findById(String(destination));
    }
    if (!destination || destination.type !== 'city' || destination.is_active !== true) {
        throw new Error('member_default_location_destination_invalid');
    }

    return {
        location_id: String(location._id),
        destination_id: String(destination._id),
    };
}

// Customer-origin shipment-create resolver. Given the active customer
// account, find the single usable active origin location, validate its
// destination and phone, and return the derived `from_city_id` plus the
// sender snapshot the create path persists.
//
// Rules:
//   1. Account has exactly one active origin location, otherwise
//      `shipment_origin_location_required` (zero) or
//      `shipment_origin_location_ambiguous` (more than one).
//   2. Location.destination_id resolves to an active destination of
//      type `city`, otherwise `shipment_origin_location_destination_invalid`.
//   3. Location.phone_number normalizes to a valid phone, otherwise
//      `shipment_origin_location_phone_required`.
//
// Exposed via the `shipments.service.js` facade so focused tests can
// drive it directly without exercising the full create pipeline.
async function resolveCustomerOriginLocationContext({ account }) {
    if (!account || !account._id) {
        throw new Error('shipment_origin_location_required');
    }

    const activeLocations = await locationsRepository.findActiveByAccountId(account._id);

    if (!Array.isArray(activeLocations) || activeLocations.length === 0) {
        throw new Error('shipment_origin_location_required');
    }

    if (activeLocations.length > 1) {
        throw new Error('shipment_origin_location_ambiguous');
    }

    const location = activeLocations[0];

    if (!location.destination_id) {
        throw new Error('shipment_origin_location_destination_invalid');
    }

    let destination = location.destination_id;
    if (isRawObjectIdLike(destination)) {
        destination = await destinationsRepository.findById(String(destination));
    }
    if (!destination || destination.type !== 'city' || destination.is_active !== true) {
        throw new Error('shipment_origin_location_destination_invalid');
    }

    const normalizedPhone = normalizePhoneNumber(location.phone_number);
    if (!normalizedPhone || !isValidPhoneNumber(normalizedPhone)) {
        throw new Error('shipment_origin_location_phone_required');
    }

    const accountName = typeof account.name === 'string' ? account.name : '';
    const contactName = typeof location.contact_name === 'string' && location.contact_name.trim()
        ? location.contact_name
        : null;

    return {
        from_city_id: String(destination._id),
        sender: {
            company_name: accountName,
            phone: normalizedPhone,
            name: contactName || accountName,
        },
    };
}

// Shipment-create owns the `from_city_id` rule. Logistics-origin
// shipments consult the active member's default location — either to
// derive `from_city_id` when the client omits it, or to match against
// an explicit value. Customer-origin shipments are explicitly exempt:
// customer memberships do not carry `default_location_id`; customer-origin
// create derives `from_city_id` from the active account's origin location.
//
// Network routing is selected via top-level `service_route_id` only;
// direct client `route_chain` and `partner_id` are rejected at the
// request validation layer. The service-route compile happens in
// `validateCreateRouting` after this resolver runs.
async function resolveCreateShipmentContext(payload, { account, membership }) {
    if (!account) {
        throw new Error('shipment_legacy_lifecycle_unsupported');
    }

    const activeAccountId = String(account._id);
    const accountType = String(account.account_type);

    const serviceRouteId = payload.service_route_id
        ? String(payload.service_route_id)
        : null;

    // Distinguish "not supplied" (undefined / null) from "supplied".
    // Empty string is NOT the same as omitted — it is an invalid id
    // that must surface as `from_city_id_invalid` regardless of
    // origin path. This guards direct service callers that bypass
    // the route validator (which already rejects `""`).
    const explicitFromCityIdRaw = payload.from_city_id;
    if (explicitFromCityIdRaw === '') {
        throw new Error('from_city_id_invalid');
    }
    const explicitFromCityId =
        explicitFromCityIdRaw === undefined || explicitFromCityIdRaw === null
            ? null
            : String(explicitFromCityIdRaw);

    if (accountType === 'logistics') {
        const derivedFulfillmentType = 'network';
        const derivedOwnerAccountId = activeAccountId;

        if (
            payload.fulfillment_type !== undefined
            && payload.fulfillment_type !== null
            && payload.fulfillment_type !== derivedFulfillmentType
        ) {
            throw new Error('shipment_logistics_fulfillment_type_must_be_network');
        }

        if (
            payload.origin_account_id !== undefined
            && payload.origin_account_id !== null
            && String(payload.origin_account_id) !== derivedOwnerAccountId
        ) {
            throw new Error('shipment_logistics_origin_account_mismatch');
        }

        // Derive-or-match against the active member's default location.
        // Throws location-named errors directly to the controller.
        // The resolver also returns the default location's id so the
        // service-route compile can match the route's origin location
        // exactly — same city is NOT sufficient.
        const memberDefault = await resolveActiveMemberDefaultLocation({
            membership,
            account,
        });
        const memberDefaultDestinationId = memberDefault.destination_id;
        const memberDefaultLocationId = memberDefault.location_id;

        let resolvedFromCityId;
        if (explicitFromCityId === null) {
            resolvedFromCityId = memberDefaultDestinationId;
        } else if (explicitFromCityId !== memberDefaultDestinationId) {
            throw new Error('shipment_from_city_id_member_default_location_mismatch');
        } else {
            resolvedFromCityId = explicitFromCityId;
        }

        // Logistics creator: route_chain may be empty (logistics handles it
        // itself) or carry typed account / location / partner hops. No
        // hidden operator default.
        //
        // current_account_id defaults to the origin (the creating
        // logistics account) so the V1 next_action cascade can surface
        // `transfer_to_account` after pickup. The picked_up event has a
        // driver to_holder, so applyAccountResponsibility leaves
        // current_account_id where it is — meaning if it starts at null,
        // the origin loses `isCurrentControllingAccount` after pickup
        // and `transfer_to_account` is silently suppressed. Defaulting
        // to the origin matches the documented "logistics A is the
        // operator until it reports a transfer to the next route_chain
        // hop" model. An explicit payload value still wins (e.g.
        // operator-flow tests).
        // Logistics-network routing is selected via service_route_id when
        // a handoff is needed. Self-handling shipments omit it. Compiled
        // typed hops are filled by `validateCreateRouting`; persistence
        // always writes the compiled list (or empty when self-handling).
        return {
            origin_account_id: derivedOwnerAccountId,
            current_account_id: payload.current_account_id
                ? String(payload.current_account_id)
                : derivedOwnerAccountId,
            from_city_id: resolvedFromCityId,
            fulfillment_type: derivedFulfillmentType,
            service_route_id: serviceRouteId,
            route_chain_hops: [],
            _is_logistics_context: true,
            _member_default_location_id: memberDefaultLocationId,
        };
    }

    if (accountType !== 'customer') {
        throw new Error('shipment_legacy_lifecycle_unsupported');
    }

    if (
        payload.origin_account_id !== undefined
        && payload.origin_account_id !== null
        && String(payload.origin_account_id) !== activeAccountId
    ) {
        throw new Error('shipment_origin_account_context_mismatch');
    }

    // Customer creators must NOT submit `current_account_id`. Backend
    // derives lifecycle control from the active customer account so
    // post-pickup admin/ops actions surface for the origin. Allowing a
    // payload override would let a direct service / API caller poison
    // `current_account_id` and break post-pickup action authority.
    // Mirrors the sender-forbidden contract: presence (including
    // `null`) is the spoof shape, so the guard rejects the property's
    // presence rather than just a mismatched value.
    if (Object.prototype.hasOwnProperty.call(payload, 'current_account_id')) {
        throw new Error('shipment_current_account_id_forbidden_for_account_origin');
    }

    // Customer creators derive `from_city_id` from the active account's
    // single usable origin location. The origin-location resolver
    // enforces:
    //   * exactly one active origin location for the active account;
    //   * destination exists, is active, type = 'city';
    //   * location phone normalizes to a valid sender phone.
    // The sender snapshot (`name`, `phone`, `company_name`) is derived
    // from the same origin location and returned via
    // `_customer_origin_sender` so `createShipment` replaces the
    // (forbidden) client-supplied sender on persistence.
    const customerOrigin = await resolveCustomerOriginLocationContext({ account });
    const derivedFromCityId = customerOrigin.from_city_id;

    // Direct-API back-compat: a customer caller MAY supply `from_city_id`
    // only when it equals the derived origin-location city. The portal
    // must omit it. Mismatch is a hard reject — never silently overridden.
    if (explicitFromCityId !== null && explicitFromCityId !== derivedFromCityId) {
        throw new Error('shipment_from_city_id_origin_location_mismatch');
    }

    if (payload.fulfillment_type === 'private') {
        // Customer private fulfillment: the customer carries the shipment
        // themselves. Service routes apply only to network fulfillment;
        // a service_route_id alongside `private` is a contract error.
        if (serviceRouteId) {
            throw new Error('shipment_service_route_forbidden_for_private');
        }
        return {
            origin_account_id: activeAccountId,
            current_account_id: activeAccountId,
            from_city_id: derivedFromCityId,
            fulfillment_type: 'private',
            service_route_id: null,
            route_chain_hops: [],
            _is_logistics_context: false,
            _customer_origin_sender: customerOrigin.sender,
        };
    }

    // Customer + network fulfillment: routing is selected via
    // service_route_id. validateCreateRouting compiles the route into
    // typed account hops.
    if (!serviceRouteId) {
        throw new Error('shipment_service_route_required');
    }

    return {
        origin_account_id: activeAccountId,
        current_account_id: activeAccountId,
        from_city_id: derivedFromCityId,
        fulfillment_type: payload.fulfillment_type,
        service_route_id: serviceRouteId,
        route_chain_hops: [],
        _is_logistics_context: false,
        _customer_origin_sender: customerOrigin.sender,
    };
}

// Validate routing inputs and compile the selected service route into
// typed `route_chain.hops[]`. The request validator rejects direct
// client-supplied `route_chain`/`partner_id`; this layer loads the
// service route, validates referential integrity against the active
// context, and replaces `context.route_chain_hops` with the compiled
// list. Compile supports typed `account`, `location`, and `partner`
// template hops; any other type or a partner hop whose target fails
// the active/non-deleted/owned/not-linked checks is rejected with
// `shipment_service_route_unsupported_template`. Partner targets are
// persisted as typed `partner` route_chain hops; no top-level partner
// field is written by create.
async function validateCreateRouting(context, payload) {
    if (context._is_logistics_context) {
        const originAccount = await accountsService.getAccountById(context.origin_account_id);
        if (!originAccount) {
            throw new Error('shipment_logistics_origin_account_not_found');
        }
    }

    if (context.service_route_id) {
        await compileShipmentCreateServiceRoute(context);
    }

    await validateCreateCollectionTarget(context, payload);
}

// Recipient-collection target contract. `delivery_type` is already
// validated to be a supported enum value before routing runs.
//
//   delivery_type === 'collection_location':
//     exactly one of collection_location_id / collection_partner_id is
//     required. Neither -> shipment_collection_location_required.
//     Both -> shipment_collection_target_ambiguous.
//   delivery_type === 'to_address':
//     no collection target may be supplied.
//
// This is the single owning layer for the target contract and runs
// from the create service flow, so direct service callers get the same
// fail-closed rule as the HTTP path.
async function validateCreateCollectionTarget(context, payload) {
    const locationId = payload && payload.collection_location_id
        ? payload.collection_location_id
        : null;
    const partnerId = payload && payload.collection_partner_id
        ? payload.collection_partner_id
        : null;

    if (payload.delivery_type === 'collection_location') {
        if (!locationId && !partnerId) {
            throw new Error('shipment_collection_location_required');
        }
        if (locationId && partnerId) {
            throw new Error('shipment_collection_target_ambiguous');
        }
        if (locationId) {
            await validateCreateCollectionLocation(context, payload);
            return;
        }
        await validateCreateCollectionPartner(context, payload);
        return;
    }

    // to_address (the only other supported delivery_type): a collection
    // target must not be carried.
    if (locationId || partnerId) {
        throw new Error('shipment_collection_target_forbidden_for_to_address');
    }
}

// collection_partner_id business validation. Fail-closed: the partner
// must exist, be active, not soft-deleted, be off-platform/unlinked,
// and be the shipment route's terminal partner target.
//
// The terminal target is read from the freshly compiled
// `context.route_chain_hops`. "Terminal" follows the canonical
// route-chain convention (see route_chain custody
// `isFinalAccountReceiverByRouteChain`): the hop with the highest
// stable `hop.index` among non-cancelled hops is the route's final
// target. Off-platform partner collection is only valid when that
// final hop is a `partner` hop for this exact partner. No compiled
// route, or a non-partner final hop, means there is no terminal
// partner target — reject rather than search for any matching partner.
async function validateCreateCollectionPartner(context, payload) {
    const partner = await partnersRepository.findById(payload.collection_partner_id);
    if (!partner) {
        throw new Error('shipment_collection_partner_not_found');
    }
    if (partner.is_active !== true) {
        throw new Error('shipment_collection_partner_inactive');
    }
    if (partner.is_deleted === true) {
        throw new Error('shipment_collection_partner_deleted');
    }
    if (partner.linked_account_id) {
        throw new Error('shipment_collection_partner_linked_forbidden');
    }

    const hops = Array.isArray(context.route_chain_hops) ? context.route_chain_hops : [];
    let terminalHop = null;
    let terminalIndex = -Infinity;
    for (const hop of hops) {
        if (!hop || hop.status === 'cancelled') continue;
        const idx = Number.isFinite(Number(hop.index)) ? Number(hop.index) : -Infinity;
        if (idx > terminalIndex) {
            terminalHop = hop;
            terminalIndex = idx;
        }
    }
    if (
        !terminalHop
        || terminalHop.type !== ROUTE_HOP_TYPE_PARTNER
        || !terminalHop.partner_id
        || String(terminalHop.partner_id) !== String(payload.collection_partner_id)
    ) {
        throw new Error('shipment_collection_partner_not_route_target');
    }
}

// Load and compile the service route into typed account hops, then
// mutate the create context. Throws typed errors that the controller
// maps to the `shipmentServiceRoute*` message keys.
async function compileShipmentCreateServiceRoute(context) {
    const route = await serviceRoutesRepository.findById(context.service_route_id);
    if (!route) {
        throw new Error('shipment_service_route_not_found');
    }
    if (route.is_active !== true) {
        throw new Error('shipment_service_route_inactive');
    }

    const originLocation = await locationsRepository.findById(route.origin_location_id);
    if (!originLocation || originLocation.is_active !== true) {
        throw new Error('shipment_service_route_not_found');
    }
    const ownerAccountId = originLocation.account_id ? String(originLocation.account_id) : null;
    if (!ownerAccountId) {
        throw new Error('shipment_service_route_not_found');
    }

    if (context._is_logistics_context) {
        // Logistics may only consume service routes they own AND whose
        // origin location equals the active member's default location.
        if (ownerAccountId !== String(context.origin_account_id)) {
            throw new Error('shipment_service_route_cross_account');
        }
        // Exact-location match: the service route's origin_location_id
        // must equal the active member's default location id. Two
        // own-locations in the same city are NOT interchangeable — the
        // member's default location anchors who actually intakes the
        // shipment.
        const memberDefaultLocationId = context._member_default_location_id
            ? String(context._member_default_location_id)
            : null;
        if (
            !memberDefaultLocationId
            || String(route.origin_location_id) !== memberDefaultLocationId
        ) {
            throw new Error('shipment_service_route_origin_location_mismatch');
        }
    } else {
        // Customer-network: the route's origin city must equal the
        // customer's resolved origin city.
        if (String(originLocation.destination_id) !== String(context.from_city_id)) {
            throw new Error('shipment_service_route_origin_city_mismatch');
        }
    }

    const templateHops = Array.isArray(route.hops) ? route.hops : [];
    for (const hop of templateHops) {
        // Account, location, and partner template hops all compile into
        // persisted typed hops. Any other (or missing) type is rejected
        // with the unsupported-template error.
        if (
            !hop
            || (
                hop.type !== ROUTE_HOP_TYPE_ACCOUNT
                && hop.type !== ROUTE_HOP_TYPE_LOCATION
                && hop.type !== ROUTE_HOP_TYPE_PARTNER
            )
        ) {
            throw new Error('shipment_service_route_unsupported_template');
        }
    }

    const { hops: compiled } = compileServiceRouteTemplateHops({
        templateHops: templateHops.map((hop) => {
            if (hop.type === ROUTE_HOP_TYPE_LOCATION) {
                return {
                    index: hop.index,
                    type: hop.type,
                    account_id: hop.account_id,
                    location_id: hop.location_id,
                };
            }
            if (hop.type === ROUTE_HOP_TYPE_PARTNER) {
                return {
                    index: hop.index,
                    type: hop.type,
                    partner_id: hop.partner_id,
                };
            }
            return {
                index: hop.index,
                type: hop.type,
                account_id: hop.account_id,
            };
        }),
        routeOwnerAccountId: ownerAccountId,
        originAccountId: String(context.origin_account_id),
        isCustomerOrigin: context._is_logistics_context !== true,
    });

    // Defense-in-depth on compiled hops:
    //   - every account-typed hop must point at an active logistics
    //     account;
    //   - every location-typed hop must point at an active location
    //     owned by an active logistics account, and its `account_id`
    //     must match that owner;
    //   - every partner-typed hop must point at an active, non-deleted,
    //     non-linked partner owned by the route owner account.
    // Template-side service-route validation enforces these invariants
    // at setup; this is the read-time mirror that surfaces stored-route
    // drift (deactivation, soft-delete, post-setup linking) as a hard
    // reject rather than silently producing an unusable shipment.
    for (const hop of compiled) {
        if (hop.type === ROUTE_HOP_TYPE_ACCOUNT) {
            const account = await accountsService.getAccountById(hop.account_id);
            if (!account) {
                throw new Error('shipment_route_chain_hop_account_not_found');
            }
            if (String(account.account_type) !== 'logistics') {
                throw new Error('shipment_route_chain_hop_account_not_logistics');
            }
            if (account.is_active !== true) {
                throw new Error('shipment_route_chain_hop_account_inactive');
            }
            continue;
        }
        if (hop.type === ROUTE_HOP_TYPE_LOCATION) {
            const location = await locationsRepository.findById(hop.location_id);
            if (!location || location.is_active !== true) {
                throw new Error('shipment_service_route_unsupported_template');
            }
            if (String(location.account_id) !== String(hop.account_id)) {
                throw new Error('shipment_service_route_unsupported_template');
            }
            const owner = await accountsService.getAccountById(hop.account_id);
            if (
                !owner
                || String(owner.account_type) !== 'logistics'
                || owner.is_active !== true
            ) {
                throw new Error('shipment_service_route_unsupported_template');
            }
            continue;
        }
        if (hop.type === ROUTE_HOP_TYPE_PARTNER) {
            const partner = await partnersRepository.findById(hop.partner_id);
            if (!partner) {
                throw new Error('shipment_service_route_unsupported_template');
            }
            if (partner.is_active !== true || partner.is_deleted === true) {
                throw new Error('shipment_service_route_unsupported_template');
            }
            // Partner must be owned by the route owner account, and
            // must NOT be linked to an on-platform logistics account.
            // Linked partners are represented as `account` hops, never
            // as `partner` hops.
            if (String(partner.account_id) !== String(ownerAccountId)) {
                throw new Error('shipment_service_route_unsupported_template');
            }
            if (partner.linked_account_id) {
                throw new Error('shipment_service_route_unsupported_template');
            }
            continue;
        }
    }

    // Final shape check before persistence so any compile drift is
    // surfaced via the same typed errors the rules module emits.
    validatePersistedRoutePlanHops(compiled);

    context.route_chain_hops = compiled;
}

// Returns the non-cancelled hop with the highest stable `hop.index`.
// Mirrors the canonical "final route target" rule used by route-chain
// custody (`isFinalAccountReceiverByRouteChain`) and by the collection
// partner validator, so collection-location and collection-partner
// authority agree on which hop is the route's terminal target.
function getTerminalNonCancelledRouteHop(hops) {
    let terminalHop = null;
    let terminalIndex = -Infinity;
    for (const hop of Array.isArray(hops) ? hops : []) {
        if (!hop || hop.status === 'cancelled') continue;
        const idx = Number.isFinite(Number(hop.index)) ? Number(hop.index) : -Infinity;
        if (idx > terminalIndex) {
            terminalHop = hop;
            terminalIndex = idx;
        }
    }
    return terminalHop;
}

// collection_location_id business validation (see shipment-routing-plan.md
// recipient-collection rules). Runs only when the create payload supplied
// a collection_location_id; absence is allowed and validated by other
// rules.
//
// Rules:
//   1. The location must exist.
//   2. The location must be active.
//   3. The location's destination/city must match payload.to_city_id.
//      A missing/null location.destination_id rejects.
//   4. Authority for the supplied collection_location_id depends on the
//      route's terminal non-cancelled hop:
//      - Terminal `location` hop with `location_id`: the route resolves
//        an exact pickup branch; `collection_location_id` is valid only
//        when it equals that terminal hop's `location_id`. A different
//        branch — even one owned by the same account in the same city —
//        rejects. Non-terminal `account` hops do NOT back-door an
//        alternative branch in this case.
//      - Otherwise (terminal `account` hop, terminal `partner` hop, or
//        no route): authority is the existing account-backed set —
//        any non-cancelled `account`-typed hop's `account_id` may own
//        the location; logistics-origin self-handling (no account hops
//        at all on a logistics-context create) falls back to the origin
//        account. Customer-origin self-handling is intentionally NOT
//        permitted here: a customer account never operates as the
//        logistics handler.
//
// Typed `partner` hops never grant `collection_location_id` authority.
// Intermediate `location` hops never grant authority — only a terminal
// `location` hop authorizes, and only its own `location_id`.
async function validateCreateCollectionLocation(context, payload) {
    const location = await locationsRepository.findById(payload.collection_location_id);
    if (!location) {
        throw new Error('shipment_collection_location_not_found');
    }

    if (location.is_active !== true) {
        throw new Error('shipment_collection_location_inactive');
    }

    const locationCityId = location.destination_id ? String(location.destination_id) : null;
    const toCityId = payload.to_city_id ? String(payload.to_city_id) : null;
    if (!locationCityId || !toCityId || locationCityId !== toCityId) {
        throw new Error('shipment_collection_location_city_mismatch');
    }

    const hops = context.route_chain_hops || [];
    const terminalHop = getTerminalNonCancelledRouteHop(hops);

    // Exact terminal-location route: the route ends at a specific
    // branch, so the only valid collection_location_id is that exact
    // branch's location_id. No account-backed fallback is permitted in
    // this case — an exact terminal branch is the canonical pickup
    // target.
    if (
        terminalHop
        && terminalHop.type === ROUTE_HOP_TYPE_LOCATION
        && terminalHop.location_id
    ) {
        if (String(payload.collection_location_id) !== String(terminalHop.location_id)) {
            throw new Error('shipment_collection_location_account_mismatch');
        }
        return;
    }

    // Account-backed authority for routes that do not terminate in a
    // location hop. Any non-cancelled `account`-typed hop's account_id
    // may own the location; logistics-origin self-handling (no account
    // hops at all on a logistics-context create) falls back to the
    // origin account. Typed `location` and `partner` hops do NOT grant
    // ownership here.
    const accountBackedHopIds = hops
        .filter((hop) => hop
            && hop.status !== 'cancelled'
            && hop.type === ROUTE_HOP_TYPE_ACCOUNT
            && hop.account_id)
        .map((hop) => String(hop.account_id));

    const allowedAccountIds = new Set(accountBackedHopIds);
    if (allowedAccountIds.size === 0 && context._is_logistics_context === true) {
        allowedAccountIds.add(String(context.origin_account_id));
    }

    const locationAccountId = location.account_id ? String(location.account_id) : null;
    if (!locationAccountId || !allowedAccountIds.has(locationAccountId)) {
        throw new Error('shipment_collection_location_account_mismatch');
    }
}

const SHIPMENT_CONTACT_ERROR_MAP = {
    sender: {
        contact_not_found: 'shipment_sender_contact_not_found',
        contact_phone_mismatch: 'shipment_sender_contact_phone_mismatch',
        contact_phone_invalid: 'shipment_sender_phone_invalid',
        contact_external_id_phone_conflict: 'shipment_sender_external_id_phone_conflict',
        contact_external_id_mismatch: 'shipment_sender_external_id_mismatch',
        contact_external_id_not_set_on_contact: 'shipment_sender_external_id_not_on_contact',
        // Distinct from external_id_phone_conflict: the external_id is taken
        // by another row in the same account, which is a per-account
        // uniqueness violation, not a phone-vs-external_id resolution split.
        contact_duplicate_external_id: 'shipment_sender_external_id_taken',
        // Surfaced when a write race violates (account_id, phone_number)
        // during shipment-side resolution. The shipment caller should retry
        // the whole request — we cannot recover safely inside the aborted
        // transaction.
        contact_duplicate_phone: 'shipment_sender_contact_persistence_conflict',
    },
    recipient: {
        contact_not_found: 'shipment_recipient_contact_not_found',
        contact_phone_mismatch: 'shipment_recipient_contact_phone_mismatch',
        contact_phone_invalid: 'shipment_recipient_phone_invalid',
        contact_external_id_phone_conflict: 'shipment_recipient_external_id_phone_conflict',
        contact_external_id_mismatch: 'shipment_recipient_external_id_mismatch',
        contact_external_id_not_set_on_contact: 'shipment_recipient_external_id_not_on_contact',
        contact_duplicate_external_id: 'shipment_recipient_external_id_taken',
        contact_duplicate_phone: 'shipment_recipient_contact_persistence_conflict',
    },
};

async function resolveShipmentSideContact({
    side,
    account_id,
    contact_id,
    external_id,
    name,
    phone_number,
    session,
}) {
    try {
        return await contactsService.resolveShipmentContact(
            { account_id, contact_id, external_id, name, phone_number },
            { session }
        );
    } catch (error) {
        const mapping = SHIPMENT_CONTACT_ERROR_MAP[side] || {};
        const mapped = mapping[error.message];

        if (mapped) {
            throw new Error(mapped);
        }

        throw error;
    }
}

// Customer-origin recipient resolution + saved contact field refresh.
// Customer shipment create persists submitted recipient details
// (name, company_name, external_id, city_id = to_city_id, area,
// address) onto the recipient's contact record so the next customer
// create form can prefill from the latest saved values. Logistics
// recipient resolution is unchanged and continues to flow through
// `resolveShipmentSideContact` above.
async function resolveCustomerRecipientContactQuickFill({
    account_id,
    contact_id,
    external_id,
    name,
    phone_number,
    company_name,
    city_id,
    area,
    address,
    session,
}) {
    try {
        return await contactsService.resolveShipmentContactWithQuickFill(
            {
                account_id,
                contact_id,
                external_id,
                name,
                phone_number,
                company_name,
                city_id,
                area,
                address,
            },
            { session }
        );
    } catch (error) {
        const mapping = SHIPMENT_CONTACT_ERROR_MAP.recipient || {};
        const mapped = mapping[error.message];

        if (mapped) {
            throw new Error(mapped);
        }

        throw error;
    }
}

// Initial current_holder is the origin account at create-time. v3 event
// commands do not introduce account/location switching at create —
// sender/recipient are person snapshots and never carry account/location
// authority, so the initial holder is the account that created and
// authoritatively holds the shipment.
function buildInitialCurrentHolder({ origin_account_id, acquired_at }) {
    return {
        holder_type: 'account',
        account_id: origin_account_id,
        location_id: null,
        partner_id: null,
        contact_id: null,
        user_id: null,
        acquired_at,
    };
}

async function createShipment(payload, { created_by, account, membership }) {
    if (!mongoose.isValidObjectId(created_by)) {
        throw new Error('shipment_created_by_invalid');
    }

    if (!account || !account._id) {
        // Active account context is required for the create-time reporter
        // anchor. We do NOT fall back to a planned account or any other
        // shipment-internal id — every event command path must carry the
        // active reporter explicitly.
        throw new Error('shipment_legacy_lifecycle_unsupported');
    }

    // Defensive guard: the request validator rejects direct client
    // `route_chain` and top-level `partner_id` payloads with
    // `validation.shipment_forbidden_field`. Direct service callers
    // (internal flows / tests) must not bypass that contract — network
    // routing is server-compiled from `service_route_id` and direct
    // route inputs are not accepted on any code path.
    if (payload && typeof payload === 'object' && !Array.isArray(payload)) {
        if (Object.prototype.hasOwnProperty.call(payload, 'route_chain')) {
            throw new Error('shipment_forbidden_field');
        }
        if (Object.prototype.hasOwnProperty.call(payload, 'partner_id')) {
            throw new Error('shipment_forbidden_field');
        }
    }

    let effectivePayload = payload;

    // delivery_type is required for ALL shipments (customer + logistics)
    // AND must be a valid enum value. Defensive: route validator catches
    // this first, but the service must independently enforce it for
    // direct service callers (internal flows / tests). Both missing and
    // out-of-enum collapse to the same error → maps to the existing
    // `validation.delivery_type_invalid` wire key (no new plumbing).
    if (
        !effectivePayload.delivery_type
        || !CREATE_DELIVERY_TYPES.includes(effectivePayload.delivery_type)
    ) {
        throw new Error('shipment_delivery_type_required');
    }

    // Customer sender contract: customer accounts must NEVER submit
    // `sender`, regardless of fulfillment_type. The backend derives the
    // sender snapshot from the active account origin location. The
    // route validator rejects this at the wire layer; this is the
    // defensive service-level guard for direct service callers
    // (internal flows / tests) so the contract is identical at both
    // entry points. Reject any presence of the `sender` property on the
    // payload — including `sender: null` — because "key absent" is the
    // only acceptable shape. A null value is just as spoof-attempting
    // as an object. Runs BEFORE `resolveCreateShipmentContext(...)` so
    // a supplied sender on a private customer create is rejected before
    // the origin-location resolver runs.
    const isCustomerCreate = String(account?.account_type || '') === 'customer';
    if (
        isCustomerCreate
        && Object.prototype.hasOwnProperty.call(effectivePayload, 'sender')
    ) {
        throw new Error('shipment_sender_forbidden_for_account_origin');
    }

    // handover_method rules (V3):
    //   * customer network creator → required AND must be a valid enum
    //     value (request_pickup | drop_off). Missing or out-of-enum
    //     throws.
    //   * customer private creator → not applicable. Persist null.
    //   * non-customer creator (logistics, operator) → field is ignored
    //     entirely. We do NOT validate it. The persist site below
    //     normalizes whatever was sent to null. This prevents a
    //     logistics-supplied "request_pickup" from being treated as
    //     intake/lifecycle state.
    const isCustomerNetworkCreate =
        isCustomerCreate && effectivePayload.fulfillment_type !== 'private';
    if (isCustomerNetworkCreate) {
        if (
            !effectivePayload.handover_method
            || !CREATE_HANDOVER_METHODS.includes(effectivePayload.handover_method)
        ) {
            throw new Error('shipment_handover_method_required');
        }
    }

    const context = await resolveCreateShipmentContext(effectivePayload, { account, membership });

    // Customer accounts derive sender from the resolver. Replace the
    // local `effectivePayload` (NOT the caller's `payload` object) so
    // downstream sender reads — phone normalization, contact resolution,
    // and persistence — see the derived snapshot. Logistics and any
    // other non-customer paths pass through unchanged.
    if (context._customer_origin_sender) {
        effectivePayload = {
            ...effectivePayload,
            sender: {
                name: context._customer_origin_sender.name,
                phone: context._customer_origin_sender.phone,
                company_name: context._customer_origin_sender.company_name,
            },
        };
    }

    const senderPhone = ensureValidPhone(effectivePayload.sender.phone, 'shipment_sender_phone_invalid');
    const recipientPhone = ensureValidPhone(effectivePayload.recipient.phone, 'shipment_recipient_phone_invalid');

    if (effectivePayload.is_cod === true && Number(effectivePayload.cod_amount) <= 0) {
        throw new Error('shipment_cod_amount_invalid');
    }

    if (effectivePayload.is_cod === false) {
        const codAmount = effectivePayload.cod_amount;
        if (!(codAmount === undefined || codAmount === null || Number(codAmount) === 0)) {
            throw new Error('shipment_cod_amount_invalid');
        }
    }

    // Collection location is concrete-and-optional (see
    // docs/architecture/shipment-routing-plan.md). Recipient-collection
    // shipments persist `collection_location_id` as the collection target;
    // typed `account`, `location`, and `partner` route hops describe the
    // routing plan independently of the pickup-collection field.
    await validateCity(context.from_city_id, 'shipment_from_city');
    await validateCity(effectivePayload.to_city_id, 'shipment_to_city');
    await validateCreateRouting(context, effectivePayload);

    const packageType = await packageTypesService.getPackageTypeById(effectivePayload.package_type_id);

    if (!packageType) {
        throw new Error('shipment_package_type_not_found');
    }

    if (!packageType.is_active) {
        throw new Error('shipment_package_type_inactive');
    }

    // V3: sender is a person snapshot only (name, phone, optional
    // contact_id / company_name / external_id). Account- and location-based
    // sender authority were retired; lifecycle authority comes from
    // origin_account_id, current_account_id, route_chain standing, and
    // event reporting rules, not from the sender snapshot.

    const session = await mongoose.startSession();

    let shipment = null;
    let packages = [];

    try {
        let lastError = null;

        for (let attempt = 0; attempt < MAX_CREATE_RETRIES; attempt += 1) {
            try {
                await session.withTransaction(async () => {
                    const tracking_id = await generateUniqueTrackingId(session);
                    const createdAt = new Date();
                    const currentHolder = buildInitialCurrentHolder({
                        origin_account_id: context.origin_account_id,
                        acquired_at: createdAt,
                    });

                    // Customer-origin sender is a backend-derived shipment
                    // SNAPSHOT only. The derived sender carries no
                    // client-supplied contact_id / external_id, and
                    // resolving it through `resolveShipmentSideContact`
                    // would create / restore / update sender contact rows
                    // from the derived phone — mutating account-local
                    // contact memory as a side effect of customer create.
                    // Skip sender contact resolution and persist sender
                    // with `contact_id: null` and `external_id: null`
                    // directly. Recipient contact resolution is unaffected
                    // and runs unchanged below. Logistics sender contact
                    // resolution is also unaffected.
                    const senderContact = context._customer_origin_sender
                        ? { contact_id: null }
                        : await resolveShipmentSideContact({
                            side: 'sender',
                            account_id: context.origin_account_id,
                            contact_id: effectivePayload.sender?.contact_id || null,
                            external_id: effectivePayload.sender?.external_id || null,
                            name: effectivePayload.sender.name,
                            phone_number: senderPhone,
                            session,
                        });

                    // Customer-origin shipment create refreshes the
                    // recipient contact's saved fields (name,
                    // company_name, external_id, city_id = to_city_id,
                    // area, address) so the next customer-create form
                    // can prefill from the latest saved values.
                    // Logistics recipient resolution stays on the
                    // strict shipment-side resolver, which preserves
                    // the existing "no silent backfill" external_id
                    // semantics and never writes address-memory fields.
                    const recipientPayload = effectivePayload.recipient || {};
                    const recipientExternalId = Object.prototype.hasOwnProperty.call(recipientPayload, 'external_id')
                        ? recipientPayload.external_id
                        : undefined;

                    const recipientContact = context._customer_origin_sender
                        ? await resolveCustomerRecipientContactQuickFill({
                            account_id: context.origin_account_id,
                            contact_id: recipientPayload.contact_id || null,
                            external_id: recipientExternalId,
                            name: recipientPayload.name,
                            phone_number: recipientPhone,
                            company_name: recipientPayload.company_name,
                            city_id: effectivePayload.to_city_id,
                            area: effectivePayload.area,
                            address: effectivePayload.address,
                            session,
                        })
                        : await resolveShipmentSideContact({
                        side: 'recipient',
                        account_id: context.origin_account_id,
                        contact_id: effectivePayload.recipient?.contact_id || null,
                        external_id: effectivePayload.recipient?.external_id || null,
                        name: effectivePayload.recipient.name,
                        phone_number: recipientPhone,
                        session,
                    });

                    // Logistics recipient address-memory refresh:
                    // after the strict resolver succeeds, write the
                    // submitted `to_city_id`, `area`, and optional
                    // `address` back onto the resolved recipient
                    // contact's saved address memory so the next
                    // logistics create dialog can autoload the same
                    // values. Only `to_address` creates refresh;
                    // collection-location creates skip — the parcel is
                    // collected at the partner / branch, not at the
                    // recipient's saved address. Sender never refreshes
                    // (logistics sender is operator-side and carries no
                    // saved address). The strict resolver above
                    // continues to own identity, external_id, and
                    // per-account-scope semantics; this refresh writes
                    // only the three address-memory fields and runs
                    // inside the same create transaction.
                    if (
                        !context._customer_origin_sender
                        && effectivePayload.delivery_type === 'to_address'
                    ) {
                        await contactsService.refreshContactAddressMemory(
                            {
                                id: recipientContact.contact_id,
                                account_id: context.origin_account_id,
                                city_id: effectivePayload.to_city_id,
                                area: effectivePayload.area,
                                address: effectivePayload.address,
                            },
                            { session },
                        );
                    }

                    shipment = await shipmentsRepository.createShipment(
                        {
                            tracking_id,
                            sender: {
                                name: effectivePayload.sender.name.trim(),
                                phone: senderPhone,
                                contact_id: senderContact.contact_id,
                                company_name: effectivePayload.sender?.company_name || null,
                                external_id: effectivePayload.sender?.external_id || null,
                            },
                            recipient: {
                                name: effectivePayload.recipient.name.trim(),
                                phone: recipientPhone,
                                contact_id: recipientContact.contact_id,
                                company_name: effectivePayload.recipient?.company_name || null,
                                external_id: effectivePayload.recipient?.external_id || null,
                            },
                            from_city_id: context.from_city_id,
                            to_city_id: effectivePayload.to_city_id,
                            delivery_type: effectivePayload.delivery_type,
                            // V3: handover_method is customer-facing
                            // intake behavior for customer network
                            // handoff only. Private-fleet customer
                            // shipments and non-customer shipments
                            // persist null regardless of client input.
                            handover_method: String(account?.account_type || '') === 'customer'
                                && context.fulfillment_type !== 'private'
                                ? effectivePayload.handover_method
                                : null,
                            // collection_location_id is a concrete optional
                            // location reference. Persist whatever the
                            // payload supplied (validator already enforces
                            // shape); local-partner pickup persists null.
                            collection_location_id: effectivePayload.collection_location_id || null,
                            // Off-platform partner collection target.
                            // Mutually exclusive with
                            // collection_location_id; the create target
                            // contract guarantees at most one is set.
                            collection_partner_id: effectivePayload.collection_partner_id || null,
                            area: effectivePayload.area,
                            address: effectivePayload.address,
                            package_type_id: effectivePayload.package_type_id,
                            package_count: Number(effectivePayload.package_count),
                            is_cod: effectivePayload.is_cod,
                            cod_amount: effectivePayload.is_cod ? Number(effectivePayload.cod_amount) : 0,
                            unit_price: effectivePayload.unit_price,
                            total_amount: effectivePayload.total_amount,
                            fulfillment_type: context.fulfillment_type ?? effectivePayload.fulfillment_type,
                            origin_account_id: context.origin_account_id,
                            current_account_id: context.current_account_id,
                            // Typed route plan: persist the compiled hop
                            // list. Account / location / partner targets
                            // are encoded inside the hops; no top-level
                            // partner field is written.
                            route_chain: { hops: context.route_chain_hops || [] },
                            reference_number: effectivePayload.reference_number,
                            // First-mile operational status: the shipment
                            // enters the pickup queue as `awaiting_pickup`.
                            // The `created` event appended below is the
                            // birth/timeline fact, kept distinct from the
                            // operational status.
                            current_status: 'awaiting_pickup',
                            current_holder: currentHolder,
                            active_assignment: null,
                            status_reason_code: null,
                            last_event_at: null,
                            created_by,
                        },
                        { session }
                    );

                    const packageRows = Array.from({ length: Number(effectivePayload.package_count) }, (_, idx) => {
                        const package_index = idx + 1;
                        return {
                            shipment_id: shipment._id,
                            package_index,
                            package_tracking_id: `${shipment.tracking_id}-${String(package_index).padStart(2, '0')}`,
                        };
                    });

                    packages = await shipmentPackagesRepository.createMany(packageRows, { session });

                    await shipmentEventsRepository.createShipmentEvent(
                        {
                            shipment_id: shipment._id,
                            sequence_no: 1,
                            event_type: 'created',
                            from_holder: null,
                            to_holder: { ...currentHolder },
                            confirmation_state: 'confirmed',
                            initiated_by_user_id: created_by,
                            // Reporter is the active account creating the
                            // shipment. NEVER falls back to a planned
                            // account or any other shipment-internal id.
                            reported_by_account_id: String(account._id),
                        },
                        { session }
                    );
                });

                lastError = null;
                break;
            } catch (error) {
                shipment = null;
                packages = [];

                if (isTrackingIdDuplicateKeyError(error)) {
                    lastError = error;
                    continue;
                }

                lastError = null;

                // A unique-index collision from the package insert names
                // either `package_tracking_id` or the compound
                // `{shipment_id, package_index}` — surface each as its
                // own typed shipment error so direct callers and
                // controller mapping see the actual cause, not a contact
                // persistence conflict. The keyPattern check is
                // authoritative; message text alone cannot misclassify.
                if (hasDuplicateKeyForField(error, 'package_tracking_id')) {
                    throw new Error('shipment_package_tracking_id_conflict');
                }
                if (hasDuplicateKeyForField(error, 'package_index')) {
                    throw new Error('shipment_package_index_conflict');
                }

                // Any other E11000 that escapes (i.e. a duplicate-key
                // error on a unique index that the contacts service did
                // not already translate to a typed error) surfaces as a
                // stable, mappable shipment error. Without this it
                // would fall through to the controller's generic
                // shipment_operation_failed bucket.
                if (isDuplicateKeyError(error)) {
                    throw new Error('shipment_contact_persistence_conflict');
                }

                throw error;
            }
        }

        if (lastError) {
            throw new Error('shipment_tracking_generation_failed');
        }
    } finally {
        await session.endSession();
    }

    if (!shipment) {
        throw new Error('shipment_operation_failed');
    }

    return { shipment, packages };
}

module.exports = {
    createShipment,
    resolveCustomerOriginLocationContext,
    // Internal, cross-module helpers. `isDuplicateKeyError` is consumed by
    // `shipments.service.js`'s `recordShipmentEvent` sequence-conflict
    // retry; `isRawObjectIdLike` is consumed by the same module's
    // `readMembershipDefaultLocationId`. Neither belongs on the public
    // facade.
    isDuplicateKeyError,
    isRawObjectIdLike,
};
