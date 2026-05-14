const mongoose = require('mongoose');
const shipmentsRepository = require('./shipments.repository');
const shipmentPackagesRepository = require('../shipment_packages/shipment_packages.repository');
const shipmentLabelsRepository = require('../shipment_labels/shipment_labels.repository');
const shipmentEventsRepository = require('./shipment_events.repository');
const userRolesRepository = require('../user_roles/user_roles.repository');
const deliveryRunsRepository = require('../delivery_runs/delivery_runs.repository');
const accountsService = require('../accounts/accounts.service');
const accountsRepository = require('../accounts/accounts.repository');
const destinationsRepository = require('../destinations/destinations.repository');
const packageTypesService = require('../package_types/package_types.service');
const locationsService = require('../locations/locations.service');
const locationsRepository = require('../locations/locations.repository');
const usersRepository = require('../users/users.repository');
const contactsService = require('../contacts/contacts.service');
const { normalizePhoneNumber, isValidPhoneNumber } = require('../../utils/phone');
const labelLockRepository = require('./label/locks/shipment_label_lock.repository');
const { buildShipmentLabelTemplateData } = require('./label/helpers/labelTemplateData');
const { generateCode128Svg } = require('./label/helpers/barcode');
const { generateQrCodeSvg } = require('./label/helpers/qrcode');
const { buildShipmentLabelHtml } = require('./label/builders/buildShipmentLabelHtml');
const { renderShipmentLabel } = require('./label/renderers/renderShipmentLabel');
const { mapReadableMessage } = require('../../utils/responseMessages');
const messageKeys = require('../../config/messageKeys.shared.json');
const labelStorageAdapter = require('./label/storage/labelStorageAdapter');
const partnersService = require('../partners/partners.service');
const { projectShipment } = require('./shipment_events.projection');
const {
    hasShipmentStanding: hasShipmentStandingHelper,
    isExpectedRouteReceiver,
    getExpectedRouteReceiverAccountId,
    isCurrentControllingAccount,
    hasUnconfirmedInboundReceipt,
    hasAcceptedCustodyHistory,
    findHopForAccount,
    findActiveHopForAccount,
    applyTransferToAccountAdvance,
    applyReceiveFromAccountAdvance,
    applyReportHandoverAdvance,
    applyOriginReclaimRouteChain,
    findReportHandoverDownstreamTarget,
    hasAnyActiveHop,
    hasActiveUnresolvedHop,
    isCollectionLocationState,
} = require('./shipment_route_chain.helpers');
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
    getExpectedLocationReceiver,
    getExpectedPartnerReceiverId,
    isRouteExhausted,
    hasDownstreamPendingHop,
    advanceTransferToLocation,
    advanceTransferToPartner,
} = require('./route_plan/shipment_route_plan.rules');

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
const LOCK_TTL_MS = Number(process.env.SHIPMENT_LABEL_LOCK_TTL_MS || 60000);
const LOCK_EXTEND_INTERVAL_MS = Number(process.env.SHIPMENT_LABEL_LOCK_EXTEND_INTERVAL_MS || 25000);
const STORAGE_MAX_ATTEMPTS = 3;
const STORAGE_RETRY_BASE_MS = Number(process.env.SHIPMENT_LABEL_STORAGE_RETRY_BASE_MS || 200);
const TERMINAL_ASSIGNMENT_STATUSES = new Set(['delivered', 'returned', 'cancelled']);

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

// Slice 1 of the customer-create plan: foundation for the customer-origin
// shipment-create resolver. Given the active customer account, find the
// single usable active origin location, validate its destination and
// phone, and return the derived `from_city_id` plus the sender snapshot
// the create path will eventually persist.
//
// Rules (mirrors the customer-create plan):
//   1. Account has exactly one active origin location, otherwise
//      `shipment_origin_location_required` (zero) or
//      `shipment_origin_location_ambiguous` (more than one).
//   2. Location.destination_id resolves to an active destination of
//      type `city`, otherwise `shipment_origin_location_destination_invalid`.
//   3. Location.phone_number normalizes to a valid phone, otherwise
//      `shipment_origin_location_phone_required`.
//
// Slice 1 does not wire this resolver into the main create path; that
// is Slice 2 work. It is exported from `module.exports` so focused
// tests can drive it directly without exercising the full create
// pipeline.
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

    // Slice 6 P1 fix: customer creators must NOT submit
    // `current_account_id`. Backend derives lifecycle control from the
    // active customer account so post-pickup admin/ops actions surface
    // for the origin. Allowing payload override would let a direct
    // service / API caller poison `current_account_id` and break
    // post-pickup action authority. Mirrors the sender-forbidden
    // contract: presence (including `null`) is the spoof shape, so the
    // guard rejects the property's presence rather than just a
    // mismatched value.
    if (Object.prototype.hasOwnProperty.call(payload, 'current_account_id')) {
        throw new Error('shipment_current_account_id_forbidden_for_account_origin');
    }

    // Slice 2 of the customer-create plan: replace the pre-Slice 2
    // `shipment_from_city_id_required` requirement with backend
    // derivation from the active account's single usable origin location.
    // The Slice 1 resolver enforces:
    //   * exactly one active origin location for the active account;
    //   * destination exists, is active, type = 'city';
    //   * location phone normalizes to a valid sender phone.
    // Sender snapshot (`name`, `phone`, `company_name`) is derived too and
    // returned via `_customer_origin_sender` so `createShipment` can
    // replace the (forbidden) client-supplied sender on persistence.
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

    if (payload && payload.collection_location_id) {
        await validateCreateCollectionLocation(context, payload);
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
//   4. The location must belong to a routing-eligible account:
//        - If route_chain has non-cancelled account hops: any of those
//          hop account_ids may own the location.
//        - Logistics-origin self-handling (no non-cancelled account
//          hops, on a logistics-context create): the origin account
//          may own the location.
//      Customer-origin self-handling is intentionally NOT permitted here:
//      a customer account never operates as the logistics handler, so
//      "no usable routing" must reject rather than silently fall back to
//      the customer origin.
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

    // The collection location must belong to a routing-eligible account:
    // any non-cancelled `account`-typed hop's account, or — for
    // logistics self-handling (no service route compiled) — the origin
    // account itself. Typed `location` and `partner` hops do NOT grant
    // collection-location ownership here (they describe routing targets,
    // not pickup-collection authority). Customer-origin contexts with
    // no account hops fall through and reject — a customer account
    // never operates as the logistics handler.
    const hops = context.route_chain_hops || [];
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

// Initial current_holder is the origin account at create-time. v3 Phase 1
// does not introduce account/location switching at create — sender/recipient
// are person snapshots and never carry account/location authority, so the
// initial holder is the account that created and authoritatively holds the
// shipment.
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

    // Customer sender contract (Slice 2 of the customer-create plan):
    // customer accounts must NEVER submit `sender`, regardless of
    // fulfillment_type. The backend derives the sender snapshot from
    // the active account origin location. The route validator rejects
    // this at the wire layer; this is the defensive service-level
    // guard for direct service callers (internal flows / tests) so the
    // contract is identical at both entry points. Review fix (P2):
    // reject any presence of the `sender` property on the payload —
    // including `sender: null` — because "key absent" is the only
    // acceptable shape. A null value is just as spoof-attempting as an
    // object. Runs BEFORE `resolveCreateShipmentContext(...)` so a
    // supplied sender on a private customer create is rejected before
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

    // Slice 2: customer accounts derive sender from the resolver. Replace
    // the local `effectivePayload` (NOT the caller's `payload` object) so
    // downstream sender reads — phone normalization, contact resolution,
    // and persistence — see the derived snapshot. Logistics and any
    // future non-customer paths pass through unchanged.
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

                    // Slice 2 review fix (P1): customer-origin sender is a
                    // backend-derived shipment SNAPSHOT only. The derived
                    // sender carries no client-supplied contact_id /
                    // external_id, and resolving it through
                    // `resolveShipmentSideContact` would create / restore /
                    // update sender contact rows from the derived phone —
                    // mutating account-local contact memory as a side
                    // effect of customer create. Skip sender contact
                    // resolution and persist sender with `contact_id: null`
                    // and `external_id: null` directly. Recipient contact
                    // resolution is unaffected and runs unchanged below.
                    // Logistics sender contact resolution is also unaffected.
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
                            current_status: 'created',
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

                // Defensive: any non-tracking E11000 that escapes (i.e. a
                // duplicate-key error on a unique index that the contacts
                // service did not already translate to a typed error) must
                // surface as a stable, mappable shipment error. Without this,
                // it would fall through to the controller's generic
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

function classifyLabelState({ packages, activeLabels, packageCount }) {
    if (!activeLabels.length) {
        return 'none';
    }

    const packageIdSet = new Set(packages.map((pkg) => String(pkg._id)));
    const activeIdSet = new Set(activeLabels.map((label) => String(label.shipment_package_id)));
    const allCovered = packageIdSet.size === activeIdSet.size
        && [...packageIdSet].every((id) => activeIdSet.has(id));

    if (allCovered && activeLabels.length === packageCount) {
        return 'full';
    }

    return 'partial';
}

function makeShipmentStorageKey({ trackingId, version }) {
    return `shipments/${trackingId}/v${version}/${trackingId}-shipment.pdf`;
}

function makeShipmentPreviewStorageKey({ trackingId, version }) {
    return `shipments/${trackingId}/v${version}/${trackingId}-preview.png`;
}

async function resolveExistingShipmentLabelPreviewUrl({ trackingId, version }) {
    const previewStorageKey = makeShipmentPreviewStorageKey({ trackingId, version });
    const previewExists = await labelStorageAdapter.objectExists(previewStorageKey);

    if (!previewExists) {
        return null;
    }

    return labelStorageAdapter.getObjectUrl(previewStorageKey);
}

async function hydrateShipmentLabelUrls(labels) {
    if (!Array.isArray(labels) || labels.length === 0) return [];

    return Promise.all(labels.map(async (label) => {
        const plain = label && typeof label.toObject === 'function'
            ? label.toObject()
            : { ...label };

        if (!plain.storage_key) {
            return plain;
        }

        return {
            ...plain,
            label_url: await labelStorageAdapter.getObjectUrl(plain.storage_key),
        };
    }));
}

function extractHeadBlock(html) {
    const headStart = html.indexOf('<head>');
    const headEnd = html.indexOf('</head>');

    if (headStart === -1 || headEnd === -1 || headEnd <= headStart) {
        throw new Error('shipment_label_template_failed');
    }

    return html.slice(headStart, headEnd + '</head>'.length);
}

function extractLabelWrapper(html) {
    const wrapperStart = html.indexOf('<div class="label-wrapper">');
    const bodyEnd = html.indexOf('</body>');

    if (wrapperStart === -1 || bodyEnd === -1 || bodyEnd <= wrapperStart) {
        throw new Error('shipment_label_template_failed');
    }

    const wrapper = html.slice(wrapperStart, bodyEnd).trim();
    if (!wrapper.startsWith('<div class="label-wrapper">')) {
        throw new Error('shipment_label_template_failed');
    }

    return wrapper;
}

function buildMultiPageLabelHtml(pageHtmlList) {
    if (!Array.isArray(pageHtmlList) || pageHtmlList.length === 0) {
        throw new Error('shipment_label_template_failed');
    }

    const headBlock = extractHeadBlock(pageHtmlList[0]);
    const wrappers = pageHtmlList.map(extractLabelWrapper);

    const pageBreakCss = `
<style>
@page {
    size: 100mm 150mm;
    margin: 0;
}
html, body {
    margin: 0 !important;
    padding: 0 !important;
    background: #fff !important;
}
body {
    display: block !important;
    min-height: auto !important;
}
.label-wrapper {
    width: 100mm !important;
    height: 150mm !important;
    min-height: 150mm !important;
    margin: 0 !important;
    page-break-after: always;
    break-after: page;
}
.label-wrapper:last-of-type {
    page-break-after: auto;
    break-after: auto;
}
</style>`;

    const combinedHead = headBlock.replace('</head>', `${pageBreakCss}\n</head>`);

    return `<!DOCTYPE html>
<html lang="ar">
${combinedHead}
<body>
${wrappers.join('\n')}
</body>
</html>`;
}

async function cleanupUploadedFiles(keys) {
    for (const key of keys) {
        for (let attempt = 1; attempt <= 3; attempt += 1) {
            try {
                await labelStorageAdapter.deleteObject(key);
                break;
            } catch (err) {
                if (attempt === 3) {
                    console.error('label_cleanup_failed', { key, error: err.message });
                } else {
                    await new Promise((r) => setTimeout(r, 200 * attempt));
                }
            }
        }
    }
}

function sleep(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
}

function isTransientStorageError(error) {
    const code = String(error?.code || '').toUpperCase();
    const name = String(error?.name || '').toUpperCase();
    const status = Number(error?.$metadata?.httpStatusCode || error?.statusCode || error?.status || 0);

    if ([408, 425, 429, 500, 502, 503, 504].includes(status)) {
        return true;
    }

    if (
        code === 'ETIMEDOUT'
        || code === 'ECONNRESET'
        || code === 'ECONNREFUSED'
        || code === 'EPIPE'
        || code === 'ENETDOWN'
        || code === 'ENETUNREACH'
        || code === 'EAI_AGAIN'
        || code === 'SLOWDOWN'
        || name === 'TIMEOUTERROR'
    ) {
        return true;
    }

    const message = String(error?.message || '').toLowerCase();
    return message.includes('timeout') || message.includes('temporar') || message.includes('throttl');
}

async function withStorageRetry(operation) {
    let lastError;

    for (let attempt = 1; attempt <= STORAGE_MAX_ATTEMPTS; attempt += 1) {
        try {
            return await operation();
        } catch (error) {
            lastError = error;

            if (attempt >= STORAGE_MAX_ATTEMPTS || !isTransientStorageError(error)) {
                throw error;
            }

            const backoffMs = STORAGE_RETRY_BASE_MS * (2 ** (attempt - 1));
            await sleep(backoffMs);
        }
    }

    throw lastError;
}

async function generateLabels(shipmentId, { regenerate = false, generated_by, package_indices } = {}) {
    const errorId = `LBL-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;

    if (!mongoose.isValidObjectId(generated_by)) {
        throw new Error('shipment_created_by_invalid');
    }

    if (package_indices !== undefined) {
        throw new Error('shipment_labels_package_indices_not_supported');
    }

    console.log('[LABEL_GEN_START]', {
        errorId,
        shipmentId,
        regenerate,
    });

    const lockOwner = `labels:${process.pid}:${Date.now()}:${Math.random().toString(36).slice(2, 10)}`;
    const lockAcquired = await labelLockRepository.acquireLock(shipmentId, lockOwner, LOCK_TTL_MS);
    let nextLockExtendAt = Date.now() + LOCK_EXTEND_INTERVAL_MS;

    if (!lockAcquired) {
        throw new Error('shipment_labels_generation_in_progress');
    }

    const uploadedKeys = [];
    let cleanupExecuted = false;

    try {
        console.log('[LABEL_STEP]', { errorId, step: 'lock_acquired' });

        const shipment = await shipmentsRepository.findById(shipmentId);
        if (!shipment) {
            throw new Error('shipment_labels_not_found');
        }

        const packages = await shipmentPackagesRepository.findByShipmentId(shipmentId);

        if (!packages.length) {
            throw new Error('shipment_labels_not_found');
        }

        if (Number(shipment.package_count) !== packages.length) {
            throw new Error('shipment_label_package_count_mismatch');
        }

        console.log('[LABEL_STEP]', {
            errorId,
            step: 'shipment_validated',
            package_count: packages.length,
            version_allocated_next: true,
        });

        const activeLabels = await shipmentLabelsRepository.findActiveByShipmentId(shipmentId);
        const state = classifyLabelState({
            packages,
            activeLabels,
            packageCount: Number(shipment.package_count),
        });

        if (!regenerate && state === 'full') {
            const shipmentLabelPreviewUrl = await resolveExistingShipmentLabelPreviewUrl({
                trackingId: shipment.tracking_id,
                version: activeLabels[0].version,
            });
            const responseLabels = await hydrateShipmentLabelUrls(activeLabels);

            return {
                shipment,
                version: activeLabels[0].version,
                labels: responseLabels,
                shipment_label_url: responseLabels[0]?.label_url || null,
                shipment_label_preview_url: shipmentLabelPreviewUrl,
            };
        }

        if (!regenerate && state === 'partial') {
            throw new Error('shipment_labels_partial_state');
        }

        console.log('[LABEL_STEP]', { errorId, step: 'version_allocate_start' });
        const version = await shipmentLabelsRepository.allocateNextVersion(shipmentId);
        console.log('[LABEL_STEP]', { errorId, step: 'version_allocated', version });
        // Load the origin account once alongside the existing route
        // refs so `buildShipmentLabelTemplateData` can decide the
        // customer-origin / logistics-origin sender layout from
        // `account.account_type` without inferring the variant from
        // display strings (e.g. sender company name). The generation
        // flow, locking, versioning, storage, response shape, QR,
        // barcode, and tracking payloads are unchanged.
        const [fromCity, toCity, routingRefs, originAccount] = await Promise.all([
            destinationsRepository.findById(shipment.from_city_id),
            destinationsRepository.findById(shipment.to_city_id),
            // Reuse the same routing-ref loader the detail view uses so
            // label template data carries current pickup/partner/route-chain
            // refs without adding a second pipeline.
            loadShipmentRoutingRefs(shipment),
            shipment.origin_account_id
                ? accountsRepository.findById(shipment.origin_account_id)
                : null,
        ]);

        const resolvedNames = {
            from_city_name: fromCity?.name_ar || fromCity?.name || String(shipment.from_city_id),
            to_city_name: toCity?.name_ar || toCity?.name || String(shipment.to_city_id),
        };

        const labelPages = [];
        const packageRowsMeta = [];

        // Generate barcode and QR once per shipment — tracking_id is the same for all packages.
        let barcodeSvg;
        try {
            console.log('[LABEL_STEP]', { errorId, shipmentId, step: 'barcode_generate' });
            barcodeSvg = generateCode128Svg(shipment.tracking_id);
        } catch (error) {
            console.error('[LABEL_BARCODE_FAILED]', {
                errorId,
                shipment_tracking_id: shipment.tracking_id,
                error: error.message,
            });
            throw new Error('shipment_label_barcode_failed');
        }

        let qrSvg;
        try {
            console.log('[LABEL_STEP]', { errorId, shipmentId, step: 'qrcode_generate' });
            qrSvg = generateQrCodeSvg(shipment.tracking_id);
        } catch (error) {
            console.error('[LABEL_QRCODE_FAILED]', {
                errorId,
                shipment_tracking_id: shipment.tracking_id,
                error: error.message,
            });
            throw new Error('shipment_label_qrcode_failed');
        }

        const t0BuildHtml = Date.now();
        // Build one label page per package, then render all pages into one shipment PDF.
        for (const shipmentPackage of packages) {
            if (Date.now() >= nextLockExtendAt) {
                const extended = await labelLockRepository.extendLock(shipmentId, lockOwner, LOCK_TTL_MS);
                if (!extended) {
                    throw new Error('shipment_labels_lock_lost');
                }
                nextLockExtendAt = Date.now() + LOCK_EXTEND_INTERVAL_MS;
            }

            const templateData = buildShipmentLabelTemplateData({
                shipment,
                shipmentPackage,
                resolvedNames,
                routingRefs,
                originAccount,
            });

            console.log('[LABEL_STEP]', { errorId, step: 'template_data_ready' });

            let labelHtml;
            try {
                labelHtml = await buildShipmentLabelHtml({ templateData, barcodeSvg, qrSvg });
            } catch (error) {
                console.error('[LABEL_TEMPLATE_BUILD_FAILED]', {
                    errorId,
                    package_tracking_id: shipmentPackage.package_tracking_id,
                    error: error.message,
                });
                throw new Error('shipment_label_template_failed');
            }

            labelPages.push(labelHtml);
            packageRowsMeta.push({
                shipment_package_id: shipmentPackage._id,
                package_tracking_id: shipmentPackage.package_tracking_id,
                package_index: shipmentPackage.package_index,
            });
        }
        console.log('[LABEL_STEP]', { errorId, shipmentId, step: 'build_html_done', durationMs: Date.now() - t0BuildHtml });

        if (Date.now() >= nextLockExtendAt) {
            const extended = await labelLockRepository.extendLock(shipmentId, lockOwner, LOCK_TTL_MS);
            if (!extended) {
                throw new Error('shipment_labels_lock_lost');
            }
            nextLockExtendAt = Date.now() + LOCK_EXTEND_INTERVAL_MS;
        }

        let multiPageHtml;
        try {
            multiPageHtml = buildMultiPageLabelHtml(labelPages);
        } catch (error) {
            console.error('[LABEL_MULTIPAGE_BUILD_FAILED]', {
                errorId,
                shipment_id: shipmentId,
                error: error.message,
            });
            throw new Error('shipment_label_template_failed');
        }

        let shipmentPdfBuffer;
        let shipmentPreviewBuffer = null;
        try {
            const lockExtendedBeforeRender = await labelLockRepository.extendLock(shipmentId, lockOwner, LOCK_TTL_MS);
            if (!lockExtendedBeforeRender) {
                throw new Error('shipment_labels_lock_lost');
            }

            console.log('[LABEL_STEP]', {
                errorId,
                step: 'render_pdf_multipage',
                pages: labelPages.length,
            });
            const t0Render = Date.now();
            const renderedArtifacts = await renderShipmentLabel(multiPageHtml, {
                timeoutMs: Number(process.env.SHIPMENT_LABEL_RENDER_TIMEOUT_MS || 15000),
            });
            shipmentPdfBuffer = renderedArtifacts.pdfBuffer;
            shipmentPreviewBuffer = renderedArtifacts.previewBuffer || null;
            console.log('[LABEL_STEP]', { errorId, shipmentId, step: 'render_done', durationMs: Date.now() - t0Render });

            const lockExtendedAfterRender = await labelLockRepository.extendLock(shipmentId, lockOwner, LOCK_TTL_MS);
            if (!lockExtendedAfterRender) {
                throw new Error('shipment_labels_lock_lost');
            }
        } catch (error) {
            if (error.message === 'shipment_label_render_timeout') {
                console.error('[LABEL_RENDER_TIMEOUT]', {
                    errorId,
                    shipment_id: shipmentId,
                    timeout_ms: Number(process.env.SHIPMENT_LABEL_RENDER_TIMEOUT_MS || 15000),
                });
                throw error;
            }

            console.error('[LABEL_RENDER_FAILED]', {
                errorId,
                shipment_id: shipmentId,
                error: error.message,
            });
            throw new Error('shipment_label_template_failed');
        }

        const storageKey = makeShipmentStorageKey({
            trackingId: shipment.tracking_id,
            version,
        });
        const previewStorageKey = makeShipmentPreviewStorageKey({
            trackingId: shipment.tracking_id,
            version,
        });

        let stored;
        let storedPreview = null;
        try {
            const lockExtendedBeforeUpload = await labelLockRepository.extendLock(shipmentId, lockOwner, LOCK_TTL_MS);
            if (!lockExtendedBeforeUpload) {
                throw new Error('shipment_labels_lock_lost');
            }

            console.log('[LABEL_STEP]', {
                errorId,
                step: 'storage_upload',
                storage_key: storageKey,
            });
            const t0Upload = Date.now();
            stored = await withStorageRetry(() => labelStorageAdapter.putPdf(shipmentPdfBuffer, storageKey));

            if (shipmentPreviewBuffer) {
                try {
                    storedPreview = await withStorageRetry(() => labelStorageAdapter.putPreview(shipmentPreviewBuffer, previewStorageKey));
                    uploadedKeys.push(previewStorageKey);
                } catch (previewError) {
                    console.error('[LABEL_PREVIEW_STORAGE_FAILED]', {
                        errorId,
                        storage_key: previewStorageKey,
                        error: previewError.message,
                    });
                    storedPreview = null;
                }
            }

            console.log('[LABEL_STEP]', { errorId, shipmentId, step: 'upload_done', durationMs: Date.now() - t0Upload });
        } catch (error) {
            console.error('[LABEL_STORAGE_FAILED]', {
                errorId,
                storage_key: storageKey,
                error: error.message,
            });
            throw new Error('shipment_label_storage_failed');
        }

        uploadedKeys.push(storageKey);

        const generatedAt = new Date();
        const labelRows = packageRowsMeta.map((pkg) => ({
            shipment_id: shipment._id,
            shipment_package_id: pkg.shipment_package_id,
            package_tracking_id: pkg.package_tracking_id,
            package_index: pkg.package_index,
            label_type: 'shipment_package_label',
            format: 'pdf',
            version,
            is_active: true,
            storage_key: stored.storage_key,
            label_url: stored.label_url,
            generated_by,
            generated_at: generatedAt,
        }));

        const session = await mongoose.startSession();
        try {
            const lockExtendedBeforeDb = await labelLockRepository.extendLock(shipmentId, lockOwner, LOCK_TTL_MS);
            if (!lockExtendedBeforeDb) {
                throw new Error('shipment_labels_lock_lost');
            }

            const stillOwned = await labelLockRepository.assertLockOwned(shipmentId, lockOwner);
            if (!stillOwned) {
                throw new Error('shipment_labels_lock_lost');
            }

            console.log('[LABEL_STEP]', { errorId, step: 'db_persist_start', label_count: labelRows.length });
            await session.withTransaction(async () => {
                await shipmentLabelsRepository.deactivateActiveByShipmentId(shipmentId, { session });
                await shipmentLabelsRepository.insertManyForVersion(labelRows, { session });

                const persistedCount = await shipmentLabelsRepository.countByShipmentIdAndVersion(shipmentId, version, { session });
                if (persistedCount !== Number(shipment.package_count)) {
                    throw new Error('shipment_label_package_count_mismatch');
                }
            });
            console.log('[LABEL_STEP]', { errorId, step: 'db_persist_complete', version });
        } catch (error) {
            console.error('[LABEL_METADATA_PERSIST_FAILED]', {
                errorId,
                shipment_id: shipmentId,
                version,
                error: error.message,
            });
            if (!cleanupExecuted) {
                await cleanupUploadedFiles(uploadedKeys);
                cleanupExecuted = true;
                uploadedKeys.length = 0;
            }
            if (
                error.message === 'shipment_label_generation_failed'
                || error.message === 'shipment_labels_lock_lost'
                || error.message === 'shipment_labels_generation_in_progress'
            ) {
                throw error;
            }

            console.error('shipment_label_metadata_persist_failed', {
                shipment_id: shipmentId,
                version,
                error: error.message,
            });
            console.error('[LABEL_GEN_ERROR]', {
                shipmentId,
                stage: 'db',
                error: error.message,
                stack: error.stack,
            });
            throw new Error(`shipment_label_generation_failed:${error.message || 'unknown'}`);
        } finally {
            await session.endSession();
        }

        const labels = await shipmentLabelsRepository.findByShipmentIdAndVersion(shipmentId, version);
        const responseLabels = await hydrateShipmentLabelUrls(labels);

        return {
            shipment,
            version,
            labels: responseLabels,
            shipment_label_url: responseLabels[0]?.label_url || null,
            shipment_label_preview_url: storedPreview?.preview_url || null,
        };
    } catch (error) {
        if (!cleanupExecuted && uploadedKeys.length > 0) {
            await cleanupUploadedFiles(uploadedKeys);
            cleanupExecuted = true;
            uploadedKeys.length = 0;
        }

        // Known error codes that are actionable — pass through as-is
        const knownErrorCodes = new Set([
            'shipment_created_by_invalid',
            'shipment_labels_generation_in_progress',
            'shipment_labels_lock_lost',
            'shipment_labels_partial_state',
            'shipment_labels_not_found',
            'shipment_label_render_timeout',
            'shipment_label_template_failed',
            'shipment_label_barcode_failed',
            'shipment_label_qrcode_failed',
            'shipment_label_storage_failed',
            'shipment_label_generation_failed',
            'shipment_label_package_count_mismatch',
            'shipment_labels_package_indices_not_supported',
        ]);

        if (
            knownErrorCodes.has(error.message)
            || String(error.message || '').startsWith('shipment_label_generation_failed:')
        ) {
            throw error;
        }

        // Unknown error: log with marker for backend diagnostics, but return safe generic code
        console.error('[LABEL_GEN_ERROR]', {
            errorId,
            shipment_id: shipmentId,
            step: 'UNKNOWN',
            error_message: error.message,
            error_stack: error.stack,
        });
        console.error('[LABEL_GEN_ERROR]', {
            shipmentId,
            stage: 'unknown',
            error: error.message,
            stack: error.stack,
        });
        throw new Error(`shipment_label_generation_failed:${error.message || 'unknown'}`);
    } finally {
        console.log('[LABEL_GEN_CLEANUP]', { errorId });
        try {
            await labelLockRepository.releaseLock(shipmentId, lockOwner);
            console.log('[LABEL_GEN_UNLOCK]', { errorId });
        } catch (releaseError) {
            console.error('[LABEL_GEN_UNLOCK_FAILED]', {
                errorId,
                shipment_id: shipmentId,
                owner: lockOwner,
                error: releaseError.message,
            });
        }
    }
}

async function attachCityNames(shipment) {
    const [fromCity, toCity] = await Promise.all([
        destinationsRepository.findById(shipment.from_city_id),
        destinationsRepository.findById(shipment.to_city_id),
    ]);

    shipment.from_city_name = fromCity?.name ?? null;
    shipment.from_city_name_ar = fromCity?.name_ar ?? null;
    shipment.to_city_name = toCity?.name ?? null;
    shipment.to_city_name_ar = toCity?.name_ar ?? null;

    return shipment;
}

async function getShipmentById(id) {
    const shipment = await shipmentsRepository.findById(id);

    if (!shipment) {
        return null;
    }

    const [packages] = await Promise.all([
        shipmentPackagesRepository.findByShipmentId(shipment._id),
        attachCityNames(shipment),
    ]);

    return { shipment, packages };
}

async function getShipmentByTrackingId(tracking_id, options = {}) {
    const shipment = await shipmentsRepository.findByTrackingId(tracking_id);

    if (!shipment) {
        return null;
    }

    const [packages, , holder_display_name] = await Promise.all([
        shipmentPackagesRepository.findByShipmentId(shipment._id),
        attachCityNames(shipment),
        resolveHolderDisplayName(shipment.current_holder, options.locale, shipment),
    ]);

    return { shipment, packages, holder_display_name };
}

// Read-only product detail view loader. Mirrors getShipmentByTrackingId in
// what it loads (shipment + city names + holder display name + packages)
// but resolves by internal id. The controller wraps the result in a
// strict-standing view envelope (origin/current/non-cancelled route-chain hop only).
async function getShipmentViewById(id, options = {}) {
    const shipment = await shipmentsRepository.findById(id);

    if (!shipment) {
        return null;
    }

    const [packages, , holder_display_name, routing_refs] = await Promise.all([
        shipmentPackagesRepository.findByShipmentId(shipment._id),
        attachCityNames(shipment),
        resolveHolderDisplayName(shipment.current_holder, options.locale, shipment),
        loadShipmentRoutingRefs(shipment),
    ]);

    return { shipment, packages, holder_display_name, routing_refs };
}

// Internal shipment routing-ref loader. Resolves the optional pickup
// location, optional local routing partner, and per-hop route_chain
// accounts into a small read-only ref bag. Used by:
//   * formatShipmentDetailView (controller) — attaches `context.routing`
//     to the GET /shipments/:id/view response.
//   * generateLabels (this module) — feeds `routing` into label template
//     data so future label layout work can consume the same shape.
//
// Returned shape (all fields are plain values; nothing is attached to the
// shipment document):
//   {
//     collection_location: { id, name, name_ar, destination_id } | null,
//     partner: { id, name } | null,
//     route_chain_accounts: Map<account_id_string, { id, name } | null>,
//   }
//
// Errors loading individual refs are swallowed and surface as null/empty
// entries — the consuming response must never break because a sub-record
// was renamed/removed. Raw IDs on the shipment stay visible in either case.
async function loadShipmentRoutingRefs(shipment) {
    if (!shipment) {
        return {
            collection_location: null,
            partner: null,
            route_chain_accounts: new Map(),
        };
    }

    // The detail-view's partner ref represents the partner the shipment
    // is associated with for display. It is resolved from the route's
    // typed `partner` hop on `route_chain.hops[]`.
    const partnerIdForDisplay = resolvePartnerIdForDisplay(shipment);

    const [collectionLocationDoc, partnerDoc, routeChainAccounts] = await Promise.all([
        loadDetailCollectionLocationDoc(shipment.collection_location_id),
        loadDetailPartnerDoc(partnerIdForDisplay),
        loadDetailRouteChainAccounts(shipment.route_chain),
    ]);

    return {
        collection_location: collectionLocationDoc
            ? {
                id: String(collectionLocationDoc._id),
                name: collectionLocationDoc.name ?? null,
                name_ar: collectionLocationDoc.name_ar ?? null,
                destination_id: collectionLocationDoc.destination_id
                    ? String(collectionLocationDoc.destination_id)
                    : null,
            }
            : null,
        partner: partnerDoc
            ? {
                id: String(partnerDoc._id),
                name: partnerDoc.name ?? null,
            }
            : null,
        route_chain_accounts: routeChainAccounts,
    };
}

async function loadDetailCollectionLocationDoc(collectionLocationId) {
    if (!collectionLocationId) return null;
    try {
        return await locationsRepository.findById(collectionLocationId);
    } catch (_) {
        return null;
    }
}

// Picks the partner id used for detail-view display. Typed `partner`
// route_chain hops are the only routing truth — the first non-cancelled
// partner hop's `partner_id` is the partner associated with the
// shipment.
function resolvePartnerIdForDisplay(shipment) {
    if (!shipment) return null;
    const hops = (shipment.route_chain && Array.isArray(shipment.route_chain.hops))
        ? shipment.route_chain.hops
        : [];
    for (const hop of hops) {
        if (!hop || hop.type !== ROUTE_HOP_TYPE_PARTNER) continue;
        if (hop.status === 'cancelled') continue;
        if (hop.partner_id) return hop.partner_id;
    }
    return null;
}

async function loadDetailPartnerDoc(partnerId) {
    if (!partnerId) return null;
    try {
        return await partnersService.getPartnerById({ id: String(partnerId) });
    } catch (_) {
        // partner_not_found / read errors must not break a read response.
        return null;
    }
}

async function loadDetailRouteChainAccounts(routeChain) {
    const map = new Map();
    const hops = routeChain && Array.isArray(routeChain.hops) ? routeChain.hops : [];
    if (hops.length === 0) return map;

    const seen = new Set();
    const ids = [];
    for (const hop of hops) {
        if (!hop || !hop.account_id) continue;
        const accountId = String(hop.account_id);
        if (seen.has(accountId)) continue;
        seen.add(accountId);
        ids.push(accountId);
    }

    await Promise.all(ids.map(async (accountId) => {
        try {
            const account = await accountsRepository.findById(accountId);
            map.set(accountId, account
                ? { id: accountId, name: account.name ?? null }
                : null);
        } catch (_) {
            map.set(accountId, null);
        }
    }));

    return map;
}

// Resolve a safe, user-facing display name for the shipment's current holder
// without leaking any internal identifiers. Returns undefined when the
// underlying record is missing or has no usable name; callers should omit
// `display_name` from the response in that case.
//
// `shipment` is consulted only for the person-backed sender / recipient
// holder types — those holder snapshots intentionally do not carry
// account/location/driver/partner ids and the display name comes from
// the shipment's sender / recipient person snapshots
// (`company_name || name`). The precedence mirrors the existing list-
// builder helper in the controller. When the shipment argument is
// omitted (legacy callers), sender/recipient holders return undefined
// rather than throwing.
async function resolveHolderDisplayName(holder, locale, shipment) {
    if (!holder) return undefined;

    const type = String(holder.holder_type || '');
    try {
        if (type === 'account' && holder.account_id) {
            const account = await accountsRepository.findById(holder.account_id);
            return account?.name || undefined;
        }
        if (type === 'location' && holder.location_id) {
            const location = await locationsRepository.findById(holder.location_id);
            if (!location) return undefined;
            if (locale === 'ar' && location.name_ar) {
                return location.name_ar;
            }
            return location.name || undefined;
        }
        if (type === 'driver' && holder.user_id) {
            const user = await usersRepository.findById(holder.user_id);
            if (!user) return undefined;
            const fullName = [user.first_name, user.last_name]
                .filter(Boolean)
                .map((part) => String(part).trim())
                .filter(Boolean)
                .join(' ');
            return fullName || undefined;
        }
        if (type === 'partner' && holder.partner_id) {
            // Regular/off-platform partner holder. Reuse the existing
            // detail-view partner lookup helper so a missing/inaccessible
            // partner record degrades to "no display name" rather than
            // breaking the read path. Partners do not have name_ar.
            const partner = await loadDetailPartnerDoc(holder.partner_id);
            return partner?.name || undefined;
        }
        if (type === 'recipient') {
            // Person-backed recipient holder (used by report_delivered's
            // delivered event projection). Read the recipient snapshot
            // from the shipment, with company_name preferred over name —
            // mirrors the list-builder helper's `company_name || name`
            // precedence so the same display rule holds across surfaces.
            const recipient = shipment && shipment.recipient ? shipment.recipient : null;
            if (!recipient) return undefined;
            const company = typeof recipient.company_name === 'string' ? recipient.company_name.trim() : '';
            if (company) return company;
            const name = typeof recipient.name === 'string' ? recipient.name.trim() : '';
            return name || undefined;
        }
        if (type === 'sender') {
            // Person-backed sender holder. Same precedence as recipient.
            // Currently no V1 action moves current_holder to a sender
            // snapshot, but the resolver covers the type for consistency
            // and future use; behavior degrades to undefined when the
            // shipment snapshot is unavailable.
            const sender = shipment && shipment.sender ? shipment.sender : null;
            if (!sender) return undefined;
            const company = typeof sender.company_name === 'string' ? sender.company_name.trim() : '';
            if (company) return company;
            const name = typeof sender.name === 'string' ? sender.name.trim() : '';
            return name || undefined;
        }
    } catch (_) {
        // Holder lookups must never break the read path. Fall through to omit.
        return undefined;
    }

    return undefined;
}

function requireAssignableShipment(shipment) {
    if (!shipment) {
        throw new Error('shipment_not_found');
    }

    if (!shipment.current_status || !shipment.current_holder) {
        throw new Error('shipment_lifecycle_field_missing');
    }
}

function requireControllingAccountMatch(shipment, account) {
    const holderAccountId = shipment.current_holder?.account_id ? String(shipment.current_holder.account_id) : null;

    if (!account?._id || !holderAccountId || holderAccountId !== String(account._id)) {
        throw new Error('shipment_holder_account_mismatch');
    }

    return holderAccountId;
}

// Receive-at-location (Phase 6) controlling-account resolution.
//
// Default rule: current holder driver's account must equal active account.
//
// Narrow claim exception: an unrelated active operator/logistics account may
// take first ownership of a network + request_pickup shipment when the package
// is currently with a driver. This supports the real-world flow where a
// customer-side driver delivers the package to a logistics/operator facility
// that was not previously linked to the shipment.
function resolveReceiveAtLocationControllingAccount(shipment, account) {
    const activeAccountId = account?._id ? String(account._id) : null;
    const holderAccountId = shipment.current_holder?.account_id ? String(shipment.current_holder.account_id) : null;

    if (activeAccountId && holderAccountId && holderAccountId === activeAccountId) {
        return holderAccountId;
    }

    const accountType = account?.account_type ? String(account.account_type) : '';
    const isClaimEligibleAccount = accountType === 'operator' || accountType === 'logistics';
    const isClaimEligibleShipment =
        String(shipment.fulfillment_type) === 'network'
        && String(shipment.handover_method) === 'request_pickup'
        && shipment.current_status === 'in_transit'
        && shipment.current_holder?.holder_type === 'driver';

    if (activeAccountId && isClaimEligibleAccount && isClaimEligibleShipment) {
        return activeAccountId;
    }

    throw new Error('shipment_holder_account_mismatch');
}

// Pickup-from-sender controlling-account resolution.
//
// Default rule: active account must equal current holder's account.
//
// Narrow exception: customer-created network + request_pickup shipments
// transfer custody from the customer (holder + origin) to the next
// account-backed handler in the route. Per the routing plan, the next
// handler is the expected route receiver — the first PENDING hop in
// `route_chain.hops`. Only that hop may take custody at this step.
//
// Standing alone is intentionally NOT enough here:
//   - completed hops keep route standing but never keep current-control.
//   - active hops align with current_account_id and would already match
//     the default rule if they were the holder; they don't bypass it
//     through this exception.
//   - non-expected pending hops (later in the route) don't get pickup
//     until a prior hop completes.
//   - cancelled hops grant nothing.
//   - partner hops never grant standing or current-control.
function resolvePickupFromSenderControllingAccount(shipment, account) {
    const activeAccountId = account?._id ? String(account._id) : null;
    const holderAccountId = shipment.current_holder?.account_id
        ? String(shipment.current_holder.account_id)
        : null;

    if (activeAccountId && holderAccountId && holderAccountId === activeAccountId) {
        return holderAccountId;
    }

    const isRequestPickupException =
        shipment.fulfillment_type === 'network'
        && shipment.handover_method === 'request_pickup'
        && shipment.current_status === 'created'
        && shipment.current_holder?.holder_type === 'account'
        && holderAccountId
        && shipment.origin_account_id
        && holderAccountId === String(shipment.origin_account_id)
        && activeAccountId
        && isExpectedRouteReceiver(shipment, activeAccountId);

    if (isRequestPickupException) {
        return activeAccountId;
    }

    throw new Error('shipment_holder_account_mismatch');
}

async function assignShipment(shipmentId, { driver_user_id, assignment_type, assigned_by, account }) {
    const shipment = await shipmentsRepository.findById(shipmentId);

    requireAssignableShipment(shipment);

    if (TERMINAL_ASSIGNMENT_STATUSES.has(shipment.current_status)) {
        throw new Error('shipment_terminal_not_assignable');
    }

    const controllingAccountId = requireControllingAccountMatch(shipment, account);

    const driverMembership = await userRolesRepository.findUserRole({
        user_id: driver_user_id,
        account_id: controllingAccountId,
        role: 'driver',
    });

    if (!driverMembership) {
        throw new Error('shipment_assignment_driver_invalid');
    }

    if (
        shipment.current_holder.holder_type === 'driver'
        && String(shipment.current_holder.user_id || '') !== String(driver_user_id)
    ) {
        throw new Error('shipment_driver_holder_mismatch');
    }

    const updatedShipment = await shipmentsRepository.updateShipmentAssignment(shipmentId, {
        driver_user_id,
        account_id: controllingAccountId,
        assignment_type,
        assigned_by,
        assigned_at: new Date(),
    });

    if (!updatedShipment) {
        throw new Error('shipment_not_found');
    }

    const packages = await shipmentPackagesRepository.findByShipmentId(updatedShipment._id);

    return { shipment: updatedShipment, packages };
}

async function unassignShipment(shipmentId, { account }) {
    const shipment = await shipmentsRepository.findById(shipmentId);

    requireAssignableShipment(shipment);
    requireControllingAccountMatch(shipment, account);

    const updatedShipment = await shipmentsRepository.updateShipmentAssignment(shipmentId, null);

    if (!updatedShipment) {
        throw new Error('shipment_not_found');
    }

    const packages = await shipmentPackagesRepository.findByShipmentId(updatedShipment._id);

    return { shipment: updatedShipment, packages };
}

async function listShipments({
    visibility_account_id,
    current_status,
    tracking_id,
    fulfillment_type,
    origin_account_id,
    current_account_id,
    current_holder_type,
    current_holder_account_id,
    current_holder_location_id,
    current_holder_user_id,
    from_city_id,
    to_city_id,
    has_active_assignment,
    status_reason_code,
    q,
    page,
    limit,
}) {
    // The list endpoint is account-standing scoped. The controller is the
    // single source of `visibility_account_id` (req.account._id); this
    // service refuses the call without it so a missing-context bug can
    // never widen scope by accident.
    if (!visibility_account_id) {
        throw new Error('visibility_account_id is required to list shipments');
    }

    const parsedPage = Number(page) > 0 ? Number(page) : 1;
    const parsedLimit = Number(limit) > 0 ? Number(limit) : 20;
    const parsedHasActiveAssignment = has_active_assignment === undefined
        ? undefined
        : String(has_active_assignment) === 'true';
    const trimmedSearch = typeof q === 'string' ? q.trim() : '';

    const { items, total } = await shipmentsRepository.listShipments({
        filters: {
            visibility_account_id,
            current_status,
            tracking_id,
            fulfillment_type,
            origin_account_id,
            current_account_id,
            current_holder_type,
            current_holder_account_id,
            current_holder_location_id,
            current_holder_user_id,
            from_city_id,
            to_city_id,
            has_active_assignment: parsedHasActiveAssignment,
            status_reason_code,
            q: trimmedSearch || undefined,
        },
        limit: parsedLimit,
        skip: (parsedPage - 1) * parsedLimit,
    });

    return {
        items,
        pagination: {
            page: parsedPage,
            limit: parsedLimit,
            total,
            total_pages: Math.ceil(total / parsedLimit) || 1,
        },
    };
}

// Lifecycle action service functions (pickupFromSender, receiveAtLocation,
// handoverToAccount, dispatchToDriver, deliverToRecipient) and their helpers
// (requireAssignableShipment, requireControllingAccountMatch with confirmation_method
// branches) were removed in v3 Phase 1 along with their endpoints. v3 event
// commands replace them in a later phase; the only mutator that still appends
// shipment_events is createShipment.


// Scanner action resolver. Decides whether the scanner-result endpoint
// (GET /shipments/by-tracking/:tracking_id/scanner-result) should return an
// action result instead of a Shipment View. Eligibility reuses the existing
// service-level authority (resolvePickupFromSenderControllingAccount) so
// scanner preflight cannot drift from the confirm endpoint. Preflight is
// also actor-aware: an action is only returned when the current scanner
// actor (req.user + req.userRoles) can actually execute it. Failures here
// mean "no scanner action"; the confirm endpoint remains the final
// authority and revalidates lifecycle, custody, account context, driver
// membership, and payload on submit.
function hasActiveDriverRoleInAccount(userRoles, userId, accountId) {
    if (!Array.isArray(userRoles) || !userId || !accountId) {
        return false;
    }

    const userIdStr = String(userId);
    const accountIdStr = String(accountId);

    return userRoles.some((ur) => {
        if (!ur || ur.role !== 'driver') {
            return false;
        }
        if (ur.is_active !== true) {
            return false;
        }
        if (ur.is_deleted === true) {
            return false;
        }
        const ownerId = ur.user_id?._id ? String(ur.user_id._id) : (ur.user_id ? String(ur.user_id) : null);
        if (ownerId && ownerId !== userIdStr) {
            return false;
        }
        const originAccountId = ur.account_id?._id
            ? String(ur.account_id._id)
            : (ur.account_id ? String(ur.account_id) : null);
        return originAccountId === accountIdStr;
    });
}

function resolvePickupFromSenderActionEligibility(shipment, context) {
    if (!shipment) {
        return false;
    }

    const account = context?.account;
    const user = context?.user;
    const userRoles = context?.userRoles;

    if (!account || !account._id) {
        return false;
    }

    if (!user || !user.user_id) {
        return false;
    }

    if (shipment.current_status !== 'created') {
        return false;
    }

    let controllingAccountId;
    try {
        controllingAccountId = resolvePickupFromSenderControllingAccount(shipment, account);
    } catch (error) {
        return false;
    }

    return hasActiveDriverRoleInAccount(userRoles, user.user_id, controllingAccountId);
}

// Scanner action resolver. Returns a pickup-action descriptor when the
// scanning user is an authenticated driver who can actually execute pickup
// on the shipment they just scanned, otherwise null. Drivers are the only
// scanner consumers — admin/operations have the portal detail page.
//
// Eligibility mirrors the driver branch of `resolveShipmentNextAction` so
// scanner preflight cannot drift from the submit endpoint:
//   - shipment.current_status === 'created'
//   - active account has standing (origin/current/non-cancelled hop)
//   - resolvePickupFromSenderControllingAccount succeeds
//   - active membership role is 'driver'
//   - the authenticated user has an active driver role on the controlling
//     account (hasActiveDriverRoleInAccount)
//
// When all checks pass the resolver returns the descriptor consumed by
// `buildScannerActionEnvelope`. The submit endpoint
// (POST /shipments/:id/actions/pickup) re-runs every check on submit, so
// scanner preflight is informational only — a stale or tampered scanner
// envelope cannot let an ineligible driver through.
function resolveScannerAction(result, context = {}) {
    const shipment = result && result.shipment ? result.shipment : null;
    if (!shipment) return null;

    const account = context.account;
    const user = context.user;
    const activeMembership = context.activeMembership;

    if (!account || !account._id) return null;
    if (!user || !user.user_id) return null;
    if (activeMembership?.role !== 'driver') return null;

    // Status-disjoint dispatch: each scanner-supported action targets a
    // single current_status. All scanner surfaces are driver-only.
    //   - 'created'          → pickup
    //   - 'in_transit'       → transfer_to_location / transfer_to_partner /
    //                          transfer_to_account / dispatch_to_driver /
    //                          origin_last_mile_handoff / confirm_delivery
    //                          (driver-held pre-run disabled descriptor)
    //                          (see cascade below)
    //   - 'out_for_delivery' → confirm_delivery (current-holder driver)
    //                          OR take_over_delivery (different driver
    //                          in the same controlling account)
    // confirm_collection is intentionally NOT exposed via scanner —
    // collection-location collection is the admin/operations detail-view
    // workflow.
    const status = shipment.current_status;
    if (status === 'created') {
        return resolveScannerPickupAction(result, context);
    }
    if (status === 'in_transit') {
        // Driver `in_transit` cascade. Predicates are mutually
        // predicate-safe by shape so order does not affect correctness:
        //   - `transfer_to_location` requires the route's next pending
        //     hop to be a typed `location` hop and the driver to be
        //     the current holder;
        //   - `transfer_to_partner` requires the route's next pending
        //     hop to be a typed `partner` hop and current_holder = driver;
        //   - `transfer_to_account` requires
        //     `getExpectedRouteReceiverAccountId !== null`;
        //   - `dispatch_to_driver` driver self-pickup applies when the
        //     active account is the current controller and the holder
        //     is NOT already a driver (account/location holder ready
        //     to hand the parcel to a self-picking-up driver);
        //   - origin reclaim requires `current_account_id !==
        //     origin_account_id`;
        //   - the driver-held pre-run `confirm_delivery` disabled
        //     descriptor surfaces last and only when every upstream
        //     branch returned null — driver currently holds the
        //     shipment, no live run has fanned it out to
        //     `out_for_delivery` yet, and the only blocker to a real
        //     submit is Start Delivery Run. The descriptor is always
        //     `enabled: false` for this status; submit eligibility
        //     remains owned by `performConfirmDeliveryAction`.
        // Order: own-location dropoff → partner handoff → account
        // handoff → driver self-pickup → origin reclaim →
        // driver-held pre-run confirm-delivery.
        const transfer = resolveScannerTransferToLocationAction(result, context);
        if (transfer) return transfer;
        const partner = resolveScannerTransferToPartnerAction(result, context);
        if (partner) return partner;
        const accountHop = resolveScannerTransferToAccountAction(result, context);
        if (accountHop) return accountHop;
        const dispatch = resolveScannerDispatchToDriverAction(result, context);
        if (dispatch) return dispatch;
        const originHandoff = resolveScannerOriginLastMileHandoffAction(result, context);
        if (originHandoff) return originHandoff;
        return resolveScannerConfirmDeliveryAction(result, context);
    }
    if (status === 'out_for_delivery') {
        // confirm_delivery wins for the current-holder driver; for a
        // different active driver in the same controlling account,
        // take_over_delivery surfaces. Origin reclaim is last — it
        // fires only when the active account is the origin AND origin
        // ≠ current controller. The three predicates are mutually
        // exclusive (confirm: holder is auth user; takeover: holder
        // ≠ auth user AND active account = current controller; origin
        // reclaim: active account = origin AND origin ≠ current
        // controller).
        const confirm = resolveScannerConfirmDeliveryAction(result, context);
        if (confirm) return confirm;
        const takeover = resolveScannerTakeOverDeliveryAction(result, context);
        if (takeover) return takeover;
        return resolveScannerOriginLastMileHandoffAction(result, context);
    }
    return null;
}

function resolveScannerPickupAction(result, context) {
    const shipment = result.shipment;
    const account = context.account;
    const user = context.user;
    const userRoles = context.userRoles;
    const locale = context.locale;

    if (shipment.current_status !== 'created') return null;
    if (!hasAccountStanding(shipment, account._id)) return null;

    let controllingAccountId;
    try {
        controllingAccountId = resolvePickupFromSenderControllingAccount(shipment, account);
    } catch (_) {
        return null;
    }
    if (!controllingAccountId) return null;

    if (!hasActiveDriverRoleInAccount(userRoles, user.user_id, controllingAccountId)) {
        return null;
    }

    const shipmentId = shipment._id ? String(shipment._id) : null;
    if (!shipmentId) return null;

    return {
        key: 'pickup',
        label: mapReadableMessage(messageKeys.shipmentAction.confirmPickup, locale),
        screen: 'confirm',
        endpoint: `/shipments/${shipmentId}/actions/pickup`,
        method: 'POST',
    };
}

// Driver scanner extension: `confirm_delivery` for a driver-held
// to-address shipment whose current driver IS the authenticated user.
// Two visibility shapes share one descriptor contract:
//
//   - OFD shape — `current_status === 'out_for_delivery'` and the
//     full `isConfirmDeliveryEligible` predicate. With a live run the
//     descriptor is enabled; with a missing/expired run it is
//     disabled and carries the gate-supplied `disabled_reason`.
//   - Driver-held pre-run shape — `current_status === 'in_transit'`,
//     driver-held, current controller, to_address, no typed partner
//     hop on the route, no collection_location_id, no pending downstream
//     account hop (`isStartDeliveryRunShipmentEligible(...) === null`).
//     The descriptor is always disabled and carries the
//     start-delivery-run dictionary copy so Scan and Track render the
//     same gated CTA the workspace already shows for this shape.
//
// Both shapes use the same `key`, `label`, `endpoint`, `method`,
// and `requires` contract. `performConfirmDeliveryAction` still
// rejects every non-OFD submit with `shipment_confirm_delivery_not_eligible`,
// so the pre-run descriptor is strictly a visibility hint — submit
// authority is unchanged.
function resolveScannerConfirmDeliveryAction(result, context) {
    const shipment = result?.shipment;
    if (!shipment) return null;

    const account = context.account;
    const user = context.user;
    const userRoles = context.userRoles;
    const activeMembership = context.activeMembership;
    const confirmDeliveryDriverRunGate = context.confirmDeliveryDriverRunGate;
    const locale = context.locale;

    if (activeMembership?.role !== 'driver') return null;
    if (!hasAccountStanding(shipment, account._id)) return null;

    const isOfdEligible = isConfirmDeliveryEligible(shipment, account._id);
    const isPreRunEligible = isDriverHeldPreRunConfirmDeliveryShape(
        shipment,
        account._id,
        user.user_id,
    );
    if (!isOfdEligible && !isPreRunEligible) return null;

    if (!hasActiveDriverRoleInAccount(userRoles, user.user_id, String(account._id))) return null;

    const holderUserId = shipment.current_holder?.user_id
        ? String(shipment.current_holder.user_id)
        : null;
    if (!holderUserId || holderUserId !== String(user.user_id)) return null;

    // Visibility for `confirm_delivery` is run-aware. The controller
    // pre-fetches the gate via `loadDriverConfirmDeliveryRunGate` and
    // threads it through the resolver context; for OFD shapes
    // missing/expired runs produce a disabled descriptor with the
    // gate-supplied `disabled_reason`. For the driver-held pre-run
    // shape the descriptor is always disabled with the start-delivery-run
    // copy. The orchestrator (`performConfirmDeliveryAction`) is still
    // the sole authority on submit.
    //
    // If the gate is absent (e.g., a unit-level resolver call that
    // did not pre-fetch), the safe default is to suppress — there is
    // nothing to render disabled because we cannot prove the run is
    // the only blocker.
    if (!confirmDeliveryDriverRunGate) return null;

    const shipmentId = shipment._id ? String(shipment._id) : null;
    if (!shipmentId) return null;

    const baseDescriptor = {
        key: 'confirm_delivery',
        label: mapReadableMessage(messageKeys.shipmentAction.confirmDelivery, locale),
        screen: 'confirm',
        method: 'POST',
        endpoint: `/shipments/${shipmentId}/actions/confirm-delivery`,
    };

    if (isPreRunEligible) {
        return {
            ...baseDescriptor,
            enabled: false,
            disabled_reason: mapReadableMessage(
                messageKeys.validation.shipmentConfirmDeliveryRunRequired,
                locale,
            ),
        };
    }

    if (confirmDeliveryDriverRunGate.live === true) {
        return { ...baseDescriptor, enabled: true, disabled_reason: null };
    }

    return {
        ...baseDescriptor,
        enabled: false,
        disabled_reason: confirmDeliveryDriverRunGate.disabled_reason || null,
    };
}

// Driver scanner extension: transfer_to_location for an in_transit
// own-network shipment whose current driver IS the authenticated user.
// Eligibility mirrors `isTransferToLocationEligible` + the driver
// current-holder + active-driver-role gates. Mobile submits an empty
// body — the scanner never carries a target location. The action
// endpoint server-derives the receiving location from the next typed
// `location` hop on `shipment.route_chain`, so the scanner does not
// need the actor's membership default location to surface.
function resolveScannerTransferToLocationAction(result, context) {
    const shipment = result?.shipment;
    if (!shipment) return null;

    const account = context.account;
    const user = context.user;
    const userRoles = context.userRoles;
    const activeMembership = context.activeMembership;
    const locale = context.locale;

    if (activeMembership?.role !== 'driver') return null;
    if (!hasAccountStanding(shipment, account._id)) return null;
    if (!isTransferToLocationEligible(shipment, account._id)) return null;
    if (!hasActiveDriverRoleInAccount(userRoles, user.user_id, String(account._id))) return null;

    const holderUserId = shipment.current_holder?.user_id
        ? String(shipment.current_holder.user_id)
        : null;
    if (!holderUserId || holderUserId !== String(user.user_id)) return null;

    const shipmentId = shipment._id ? String(shipment._id) : null;
    if (!shipmentId) return null;

    return {
        key: 'transfer_to_location',
        label: mapReadableMessage(messageKeys.shipmentAction.dropAtLocation, locale),
        screen: 'confirm',
        method: 'POST',
        endpoint: `/shipments/${shipmentId}/actions/transfer-to-location`,
    };
}

// Driver scanner extension for regular partner handoff. Mirrors the
// driver branch of `resolveTransferToPartnerNextAction` so Scan and
// Track expose the same descriptor for the same actor + state.
// Predicate disjointness with `transfer_to_location` is enforced by
// `isTransferToLocationEligible` (which already excludes
// `isTransferToPartnerEligible`); disjointness with origin reclaim is
// enforced by `getExpectedRouteReceiverAccountId` and holder rules.
function resolveScannerTransferToPartnerAction(result, context) {
    const shipment = result?.shipment;
    if (!shipment) return null;

    const account = context.account;
    const user = context.user;
    const userRoles = context.userRoles;
    const activeMembership = context.activeMembership;
    const locale = context.locale;

    if (activeMembership?.role !== 'driver') return null;
    if (!hasAccountStanding(shipment, account._id)) return null;
    if (!isTransferToPartnerEligible(shipment, account._id)) return null;
    if (!hasActiveDriverRoleInAccount(userRoles, user.user_id, String(account._id))) return null;

    const holderUserId = shipment.current_holder?.user_id
        ? String(shipment.current_holder.user_id)
        : null;
    if (!holderUserId || holderUserId !== String(user.user_id)) return null;

    const shipmentId = shipment._id ? String(shipment._id) : null;
    if (!shipmentId) return null;

    // Same key/label/endpoint/method the detail driver branch emits.
    // `Confirm Handover` already exists on the detail surface and
    // resolves through the shared dictionary.
    return {
        key: 'transfer_to_partner',
        label: mapReadableMessage(messageKeys.shipmentAction.confirmHandover, locale),
        screen: 'confirm',
        method: 'POST',
        endpoint: `/shipments/${shipmentId}/actions/transfer-to-partner`,
    };
}

// Driver scanner extension for downstream account-hop handoff.
// Mirrors the driver branch of `resolveTransferToAccountNextAction`.
// Eligibility uses the existing `isTransferToAccountEligible`
// predicate plus the driver-self / active-driver-role gates; the
// orchestrator (`performTransferToAccountAction`) re-validates every
// check on submit.
function resolveScannerTransferToAccountAction(result, context) {
    const shipment = result?.shipment;
    if (!shipment) return null;

    const account = context.account;
    const user = context.user;
    const userRoles = context.userRoles;
    const activeMembership = context.activeMembership;
    const locale = context.locale;

    if (activeMembership?.role !== 'driver') return null;
    if (!hasAccountStanding(shipment, account._id)) return null;
    if (!isTransferToAccountEligible(shipment, account._id)) return null;
    if (!hasActiveDriverRoleInAccount(userRoles, user.user_id, String(account._id))) return null;

    const holderUserId = shipment.current_holder?.user_id
        ? String(shipment.current_holder.user_id)
        : null;
    if (!holderUserId || holderUserId !== String(user.user_id)) return null;

    const shipmentId = shipment._id ? String(shipment._id) : null;
    if (!shipmentId) return null;

    return {
        key: 'transfer_to_account',
        label: mapReadableMessage(messageKeys.shipmentAction.confirmHandover, locale),
        screen: 'confirm',
        method: 'POST',
        endpoint: `/shipments/${shipmentId}/actions/transfer-to-account`,
    };
}

// Driver scanner extension for `dispatch_to_driver` self-pickup.
// Mirrors the driver branch of `resolveDispatchToDriverNextAction`
// exactly so Scan and Track expose the same descriptor for the same
// actor + state. Common preconditions are enforced by
// `isDispatchToDriverEligibleDriver`:
//   - `current_status === 'in_transit'`;
//   - active account is current controller;
//   - current holder is not already a driver (re-dispatch blocked);
//   - no pending downstream account hop;
//   - not a partner-handoff shape;
//   - not in collection-location collection state;
//   - authenticated user has an active driver role on the controlling
//     account.
// The driver no-reliance rule applies — the active hop's `received_at`
// is NOT required for the driver branch. The action endpoint
// (`POST /shipments/:id/actions/dispatch-to-driver`) re-validates
// every check on submit; the scanner envelope is informational.
function resolveScannerDispatchToDriverAction(result, context) {
    const shipment = result?.shipment;
    if (!shipment) return null;

    const account = context.account;
    const user = context.user;
    const userRoles = context.userRoles;
    const activeMembership = context.activeMembership;
    const locale = context.locale;

    if (activeMembership?.role !== 'driver') return null;
    if (!account || !account._id) return null;
    if (!user || !user.user_id) return null;
    if (!hasAccountStanding(shipment, account._id)) return null;
    if (!isDispatchToDriverEligibleDriver(
        shipment,
        account._id,
        userRoles,
        user.user_id,
    )) {
        return null;
    }

    const shipmentId = shipment._id ? String(shipment._id) : null;
    if (!shipmentId) return null;

    const labelKey = resolveDriverPickupLabelKey(shipment);
    return {
        key: 'dispatch_to_driver',
        label: mapReadableMessage(labelKey, locale),
        screen: 'confirm',
        method: 'POST',
        endpoint: `/shipments/${shipmentId}/actions/dispatch-to-driver`,
    };
}

// ------------------------------------------------------------------
// Single `next_action` resolver for the portal Shipment Detail page.
// ------------------------------------------------------------------
//
// Returns a single backend-derived action descriptor or null. The
// detail surface does NOT emit a full `available_actions` matrix —
// the portal renders whatever the backend says is currently
// actionable for the active actor.
//
// Eligibility cascade (see body):
//   - active account must have standing (origin / current / non-
//     cancelled route-chain hop);
//   - each action's predicate is the same predicate the orchestrator
//     re-runs on submit;
//   - role-specific gates apply per action (admin/operations vs
//     driver, current-holder-self, active driver role on the
//     controlling account).
//
// `current_holder.account_id` alone never grants action eligibility —
// the standing check above is the only authority source. Terminal /
// non-actionable states return null.
function resolveShipmentNextAction(args = {}) {
    // Every emitted descriptor is normalized through
    // `withAvailabilityDefaults` so the wire shape always carries
    // `enabled` and `disabled_reason`. Per-action resolvers may opt
    // in to the disabled variant (currently: driver-branch
    // `confirm_delivery` when the only blocker is a missing or
    // expired delivery run); for every other descriptor the wrapper
    // supplies the actionable defaults (`enabled: true`,
    // `disabled_reason: null`).
    return withAvailabilityDefaults(_resolveShipmentNextAction(args));
}

function _resolveShipmentNextAction({
    shipment,
    account,
    user,
    userRoles,
    activeMembership,
    // Pre-fetched read-only delivery-run gate for the driver-branch
    // confirm-delivery visibility rule. Computed by the controller via
    // `loadDriverConfirmDeliveryRunGate` when
    // `activeMembership.role === 'driver'`; otherwise undefined.
    confirmDeliveryDriverRunGate,
    // Request locale threaded through so backend-owned action labels
    // (driver `dispatch_to_driver` pickup descriptor) can be resolved
    // via the shared message-key dictionary (Translation Ownership
    // Law 2). Defaults to English at the controller layer; resolvers
    // that need it pass it to `mapReadableMessage`.
    locale,
} = {}) {
    if (!shipment || !account || !account._id) return null;
    if (!hasAccountStanding(shipment, account._id)) return null;

    const shipmentId = shipment._id ? String(shipment._id) : null;
    if (!shipmentId) return null;

    const role = activeMembership?.role;

    // Cascade order matters and is intentional:
    //   1. pickup                 (created → first operational handover)
    //   2. receive_from_account   (Path A: confirm inbound active hop;
    //                              Path B: pending receiver acceptance)
    //   3. report_handover        (prior accepted custodian advances the
    //                              chain past a stuck receiver, downstream
    //                              hops still pending)
    //   4. report_delivered       (admin/operations only — three
    //                              structurally disjoint branches share
    //                              the same key/endpoint:
    //                                a) Path A: prior accepted custodian
    //                                   final-only escape hatch (active
    //                                   account is NOT the current
    //                                   controller; no downstream hop
    //                                   left);
    //                                b) Slice 3 current-controller
    //                                   branch: to-address shipments in
    //                                   `in_transit` or
    //                                   `out_for_delivery` whose active
    //                                   account IS the current
    //                                   controller — admin/ops record
    //                                   delivery truth without faking a
    //                                   driver-facing close action;
    //                                c) Path B: regular off-platform
    //                                   partner outcome report (current
    //                                   controller, partner-held, empty
    //                                   route_chain — label flips to
    //                                   `Report Collected` for
    //                                   `collection_location`).
    //                              Cascade rank 4 is intentional: the
    //                              Slice 3 branch ranks ABOVE
    //                              `dispatch_to_driver` (8) and
    //                              `confirm_delivery` (9), so admin/ops
    //                              see `Report Delivered` on eligible
    //                              current-controller shapes instead of
    //                              the driver-facing close vocabulary.
    //                              The branches are mutually exclusive
    //                              by predicate (Path A:
    //                              !isCurrentControllingAccount; Slice 3
    //                              and Path B: isCurrentControllingAccount;
    //                              Slice 3 vs Path B further split on
    //                              current_holder.holder_type).)
    //   5. transfer_to_account    (current controller hands off to next hop)
    //   6. transfer_to_partner    (current controller hands off to a
    //                              regular/off-platform partner — fires
    //                              ONLY when no account hops remain, so
    //                              the account-handoff branches above
    //                              always win when relevant)
    //   7. transfer_to_location   (current controller records custody
    //                              moving into one of its own active
    //                              locations — Slice 3. Ranks ABOVE
    //                              dispatch_to_driver per the prompt:
    //                              "own-location custody should be
    //                              available before last-mile dispatch".
    //                              Predicate is structurally similar to
    //                              dispatch_to_driver but server-resolves
    //                              location ownership at submit time;
    //                              the resolver itself does not need a
    //                              location id since the predicate is
    //                              identical at the cascade level)
    //   8. dispatch_to_driver     (current controller hands custody to a
    //                              driver while preserving `in_transit`
    //                              — predicate is gated by
    //                              `isDispatchPickupHolderState` (only
    //                              `account` or `location` current
    //                              holders are pickup origins), which
    //                              naturally excludes the partner-handed
    //                              and already-driver-held shapes so
    //                              the upstream cascade owns those. A
    //                              pending downstream account hop is
    //                              NOT a dispatch blocker — admin sees
    //                              `transfer_to_account` first because
    //                              its higher rank wins, while drivers
    //                              (who never surface
    //                              `transfer_to_account` from an
    //                              account-held holder shape) correctly
    //                              fall through to dispatch and pick
    //                              the parcel up for the dropoff leg.
    //                              Admin/ops see this action labelled
    //                              `Dispatch to Driver`; drivers see a
    //                              pickup-for-route descriptor labelled
    //                              `Pick Up For Delivery` or `Pick Up
    //                              For Dropoff` depending on the planned
    //                              delivery shape.)
    //   9. confirm_delivery       (current controller closes its own
    //                              to-address own-network shipment from
    //                              out_for_delivery → delivered; predicate
    //                              is status-disjoint with dispatch so the
    //                              two never collide)
    //  10. confirm_collection     (current controller closes its own
    //                              collection-location own-network shipment
    //                              from ready_for_pickup → delivered;
    //                              predicate is status-disjoint AND
    //                              delivery_type-disjoint with
    //                              confirm_delivery)
    // Only one next_action is emitted. Receive ranks above the report
    // actions because confirming inbound receipt or accepting a pending hop
    // is always the receiver's preferred path. Report-handover ranks above
    // report-delivered because the two predicates are mutually exclusive
    // (handover requires a pending downstream hop; every report_delivered
    // branch requires none). Report-handover (rank 3) and report-delivered
    // Path A (rank 4 sub-branch a) only fire when the active account is
    // NOT the current controller, so they never collide with the normal
    // outbound handoff flow. The Slice 3 current-controller branch and
    // the Path B partner-outcome branch DO require the active account to
    // be the current controller; their predicates intentionally rank
    // above `transfer_to_account` / `transfer_to_partner` /
    // `transfer_to_location` / `dispatch_to_driver` / `confirm_delivery`
    // / `confirm_collection` so admin/ops surface `Report Delivered`
    // (or `Report Collected` for the partner collection-location label) for
    // eligible current-controller shapes instead of driver-facing close
    // actions or outbound handoff. The Slice 3 branch's
    // `getExpectedRouteReceiverAccountId === null`,
    // `current_holder.holder_type !== 'partner'`, and
    // `!isTransferToPartnerEligible` clauses keep it disjoint from
    // higher-priority required receipt/handoff actions and from the
    // partner-handoff cascade.

    const pickup = resolvePickupNextAction({
        shipment,
        account,
        user,
        userRoles,
        role,
        shipmentId,
        locale,
    });
    if (pickup) return pickup;

    const receive = resolveReceiveFromAccountNextAction({ shipment, account, role, shipmentId, locale });
    if (receive) return receive;

    const handover = resolveReportHandoverNextAction({ shipment, account, role, shipmentId, locale });
    if (handover) return handover;

    const report = resolveReportDeliveredNextAction({ shipment, account, role, shipmentId, locale });
    if (report) return report;

    const transfer = resolveTransferToAccountNextAction({
        shipment,
        account,
        user,
        userRoles,
        role,
        shipmentId,
        locale,
    });
    if (transfer) return transfer;

    const partnerHandoff = resolveTransferToPartnerNextAction({
        shipment,
        account,
        user,
        userRoles,
        role,
        shipmentId,
        locale,
    });
    if (partnerHandoff) return partnerHandoff;

    const transferToLocation = resolveTransferToLocationNextAction({
        shipment,
        account,
        user,
        userRoles,
        role,
        shipmentId,
        locale,
    });
    if (transferToLocation) return transferToLocation;

    const dispatch = resolveDispatchToDriverNextAction({
        shipment,
        account,
        user,
        userRoles,
        role,
        shipmentId,
        locale,
    });
    if (dispatch) return dispatch;

    const confirmDelivery = resolveConfirmDeliveryNextAction({
        shipment,
        account,
        user,
        userRoles,
        role,
        shipmentId,
        // Driver-branch run gate pre-fetched by the controller.
        // Admin/operations branch ignores it.
        confirmDeliveryDriverRunGate,
        // Driver-held pre-run disabled descriptor copy resolves
        // through the shared message-key dictionary.
        locale,
    });
    if (confirmDelivery) return confirmDelivery;

    const confirmCollection = resolveConfirmCollectionNextAction({
        shipment,
        account,
        role,
        shipmentId,
        locale,
    });
    if (confirmCollection) return confirmCollection;

    return null;
}

function resolvePickupNextAction({ shipment, account, user, userRoles, role, shipmentId, locale }) {
    if (shipment.current_status !== 'created') return null;

    let controllingAccountId;
    try {
        controllingAccountId = resolvePickupFromSenderControllingAccount(shipment, account);
    } catch (_) {
        return null;
    }
    if (!controllingAccountId) return null;

    const endpoint = `/shipments/${shipmentId}/actions/pickup`;

    if (role === 'admin' || role === 'operations') {
        return {
            key: 'pickup',
            label: mapReadableMessage(messageKeys.shipmentAction.recordPickup, locale),
            endpoint,
            method: 'POST',
            requires: [
                {
                    key: 'driver_user_id',
                    type: 'driver_select',
                    label: mapReadableMessage(messageKeys.shipmentAction.pickedUpBy, locale),
                    required: true,
                },
            ],
        };
    }

    if (role === 'driver') {
        if (!user || !user.user_id) return null;
        if (!hasActiveDriverRoleInAccount(userRoles, user.user_id, controllingAccountId)) {
            return null;
        }
        return {
            key: 'pickup',
            label: mapReadableMessage(messageKeys.shipmentAction.confirmPickup, locale),
            endpoint,
            method: 'POST',
            requires: [],
        };
    }

    return null;
}

// Predicate: active account can confirm receipt for this shipment. Two
// disjoint paths, each gated by its own status allow-set:
//
//   Path A — accepted-custody confirmation. The route_chain has an active
//   hop matching the active account that has not yet been received_at-
//   stamped (the post-state of a reported transfer_to_account). The active
//   account must also be the current controller so this never fires on a
//   misaligned route_chain. Allowed statuses:
//     - 'in_transit'      : normal post-transfer state.
//     - 'delivered'       : a prior accepted custodian's report_delivered
//                           flipped status to delivered while this
//                           receiver hop is still active + received_at=
//                           null. The receiver MUST still see Confirm
//                           Receipt; the post-receive event is an
//                           audit-safe receipt confirmation that
//                           preserves `delivered`.
//     - 'ready_for_pickup': a collection_location final handover (reported
//                           transfer_to_account or report_handover that
//                           landed on the final collection-location account)
//                           has already advanced status to
//                           `ready_for_pickup`. The receiving account
//                           MUST still see Confirm Receipt to record the
//                           accepted-custody marker (received_at). The
//                           transferred event from the receive action
//                           re-projects through the collection_location
//                           rule, preserving `ready_for_pickup`; B's
//                           hop receives `received_at` via the existing
//                           afterProjectionWrite hook.
//
//   Path B — pending receiver no-reliance. The active account matches the
//   first non-cancelled pending route_chain hop AND there is no other
//   active hop in the chain (the chain is "between" hops). This lets a
//   downstream account accept directly without depending on the previous
//   account reporting a transfer first. Allowed statuses:
//     - 'created'      : shipment was created with multi-hop route; the
//                        next pending receiver may accept directly.
//     - 'in_transit'   : prior controller already moved status into
//                        in_transit (e.g. via pickup) but never reported a
//                        transfer to the next hop.
//   'delivered' and 'ready_for_pickup' are intentionally NOT in Path B's
//   allow-set — both imply a prior reported handover has already
//   landed, so the only valid receive shape is Path A confirmation of
//   that prior handover.
//
// Future statuses (returning, delivery_failed, etc.) are intentionally
// excluded from both paths until a slice tests and justifies them.
const RECEIVE_PATH_A_STATUSES = new Set(['in_transit', 'delivered', 'ready_for_pickup']);
const RECEIVE_PATH_B_STATUSES = new Set(['created', 'in_transit']);

function isReceiveFromAccountEligible(shipment, accountId) {
    if (!shipment || !accountId) return false;
    const status = String(shipment.current_status);

    // Path A
    if (
        RECEIVE_PATH_A_STATUSES.has(status)
        && isCurrentControllingAccount(shipment, accountId)
        && hasUnconfirmedInboundReceipt(shipment, accountId)
    ) {
        return true;
    }

    // Path B
    if (
        RECEIVE_PATH_B_STATUSES.has(status)
        && isFirstPendingRouteHop(shipment, accountId)
        && !hasAnyActiveHop(shipment)
    ) {
        return true;
    }

    return false;
}

// Helper: active account matches the expected route receiver — i.e., the
// first non-cancelled pending hop. Used by receive Path B to gate which
// pending hop can accept directly.
function isFirstPendingRouteHop(shipment, accountId) {
    const expected = getExpectedRouteReceiverAccountId(shipment);
    if (expected === null) return false;
    return expected === String(accountId);
}

function resolveReceiveFromAccountNextAction({ shipment, account, role, shipmentId, locale }) {
    // V1: admin/operations only. Driver receive flow is deferred per the
    // actions-button plan ("Driver physical actions are different ...
    // remains backend-authorized per action").
    if (role !== 'admin' && role !== 'operations') return null;
    if (!isReceiveFromAccountEligible(shipment, account._id)) return null;

    return {
        key: 'receive_from_account',
        label: mapReadableMessage(messageKeys.shipmentAction.confirmReceipt, locale),
        endpoint: `/shipments/${shipmentId}/actions/receive-from-account`,
        method: 'POST',
        requires: [],
    };
}

// Predicate: active account is a prior accepted custodian (origin or a
// non-cancelled route_chain hop with received_at) AND has already handed
// off (active account is no longer current_account_id) AND there is NO
// pending downstream route_chain hop (the route is exhausted — this is
// the final leg). When all hold, the active account can finalize the
// shipment as delivered after a stuck receiver. Backend confirmation
// derivation correctly records the resulting `delivered` event as
// `reported` because the actor is not the receiving-side party.
//
// The "no pending hop" clause is what distinguishes report_delivered from
// report_handover: report_delivered is final-only. If a downstream pending
// hop still exists the cascade surfaces report_handover instead. See
// docs/architecture/report-delivered-action-plan.md §4.
//
// Status check is intentionally narrow: 'in_transit' only. After a
// successful report_delivered, status flips to 'delivered' (terminal for
// this predicate), so a second report_delivered from any actor is
// naturally ineligible.
// Status allow-set for report_delivered. Two members:
//   - 'in_transit'        : the to_address happy path (and pre-auto-
//                           transition collection_location states); the
//                           original V1 escape-hatch surface.
//   - 'ready_for_pickup'  : the collection_location post-A-reported-handover
//                           state. Projection auto-advances status to
//                           ready_for_pickup as soon as a transferred
//                           event lands on the final collection_location
//                           account hop. Without this status in the
//                           allow-set, A (origin / prior accepted
//                           custodian) would lose the no-reliance escape
//                           hatch — A's ability to report final delivery
//                           after the recipient collected would depend
//                           on B confirming receipt first, violating the
//                           cross-account no-reliance invariant.
// After a successful report_delivered, status becomes 'delivered'
// (terminal for this predicate), so a second submit is naturally
// ineligible regardless of delivery_type.
const REPORT_DELIVERED_ELIGIBLE_STATUSES = new Set(['in_transit', 'ready_for_pickup']);

function isReportDeliveredEligible(shipment, accountId) {
    if (!shipment || !accountId) return false;
    if (!REPORT_DELIVERED_ELIGIBLE_STATUSES.has(String(shipment.current_status))) return false;
    if (isCurrentControllingAccount(shipment, accountId)) return false;
    if (!hasAcceptedCustodyHistory(shipment, accountId)) return false;
    // Final-only: no pending downstream hop may remain. If the route still
    // has a pending receiver, the correct escape hatch is report_handover.
    // This clause also keeps non-final collection_location multi-hop states
    // from surfacing report_delivered prematurely — the rule defers to
    // report_handover until the route reaches its final account hop.
    if (getExpectedRouteReceiverAccountId(shipment) !== null) return false;
    return true;
}

// Predicate: regular/off-platform partner outcome report. The current
// controlling Shanoo account reports the off-platform partner's terminal
// outcome (delivered / collected) AFTER `transfer_to_partner` has handed
// physical custody to a regular partner.
//
// Structurally DISJOINT from `isReportDeliveredEligible` on the
// `isCurrentControllingAccount` clause:
//   - isReportDeliveredEligible           → !isCurrentControllingAccount
//                                            (prior custodian after handoff)
//   - isRegularPartnerOutcomeReportEligible →  isCurrentControllingAccount
//                                            (current controller reporting
//                                            the off-platform partner's
//                                            outcome)
// The two predicates can never fire together. The orchestrator's
// accept-either logic relies on this mutual exclusion — do not add or
// relax clauses that would let one shape match both.
//
// The typed-partner-hop clause keeps this flow disjoint from the
// account-route flow. A partner-routed shipment after handoff has
// `current_holder.holder_type === 'partner'` AND the matching typed
// partner hop is the active hop on the route_chain. Authority comes
// from `current_account_id` via `isCurrentControllingAccount` above;
// partner hops grant no Shanoo standing of their own. Driver
// eligibility is intentionally false: once the partner becomes the
// current holder, the Shanoo driver is no longer carrying the parcel.
// Role gating happens at the resolver / orchestrator (mirrors the
// existing report-delivered branch).
function isRegularPartnerOutcomeReportEligible(shipment, accountId) {
    if (!shipment || !accountId) return false;
    if (shipment.current_status !== 'in_transit') return false;
    if (!isCurrentControllingAccount(shipment, accountId)) return false;
    const holder = shipment.current_holder;
    if (!holder || holder.holder_type !== 'partner') return false;
    if (!holder.partner_id) return false;
    return isPartnerHolderBackedByActiveRouteHop(shipment, holder.partner_id);
}

// Slice 3 of the Delivery Run lifecycle correction — current-controller
// admin/operations report-delivered path. Existing Path A is the
// prior-accepted-custodian escape hatch (`!isCurrentControllingAccount`);
// existing Path B is the regular off-platform partner outcome report
// (current controller, partner-held, empty `route_chain`). Neither
// admits the central case the lifecycle plan §3.3 demands:
//
//   "Admin/operations can report delivery from in_transit or
//    out_for_delivery when the active account is the current
//    controller."
//
// This predicate fills exactly that gap. It is structurally disjoint
// from Path A on `isCurrentControllingAccount` (Path A: false; this
// path: true) and disjoint from Path B on `current_holder.holder_type`
// (Path B: must be partner; this path: must NOT be partner). The
// orchestrator's existing OR-eligibility composes the three.
//
// Cascade-safety clauses (must NOT shadow higher-priority required
// receipt/handoff actions — see cascade order doc-comment in
// `resolveShipmentNextAction`):
//   - `current_status ∈ {'in_transit', 'out_for_delivery'}` —
//     `pickup` (rank 1) is status-disjoint; `confirm_collection`
//     (rank 10) is status-disjoint (it requires `ready_for_pickup`).
//   - `getExpectedRouteReceiverAccountId === null` — pending downstream
//     hops still belong to `transfer_to_account` /
//     `receive_from_account` / `report_handover`. Slice 3 explicitly
//     defers route-chain cleanup/supersede; the predicate rejects the
//     pending-hop shape with the existing
//     `shipment_report_delivered_not_eligible` error key.
//   - `delivery_type === 'to_address'` — collection-location collection is
//     `confirm_collection`'s territory; never `report_delivered` for
//     the current controller.
//   - `current_holder.holder_type !== 'partner'` — Path B owns that.
//   - `current_holder.holder_type !== 'recipient'` — defensive; status
//     is already `delivered` once holder is recipient, but the explicit
//     clause guards against fixture drift.
//
// The action does NOT mutate `route_chain` and does NOT consult
// `deliveryRunsRepository`. Slice 2's driver run gate is on
// `confirm_delivery`'s driver branch only — admin/operations never
// pass through that gate, and `report_delivered` does not call it.
function isCurrentControllerReportDeliveredEligible(shipment, accountId) {
    if (!shipment || !accountId) return false;
    if (shipment.delivery_type !== 'to_address') return false;
    const status = String(shipment.current_status);
    if (status !== 'in_transit' && status !== 'out_for_delivery') return false;
    if (!isCurrentControllingAccount(shipment, accountId)) return false;
    const holderType = shipment.current_holder && shipment.current_holder.holder_type;
    if (holderType === 'partner') return false;
    if (holderType === 'recipient') return false;
    // An internal location holder is mid-transit, not a deliverable
    // recipient state. After `transfer_to_location` the parcel is in a
    // warehouse / hub and the next physical step is a driver picking
    // it back up — `dispatch_to_driver`, not `report_delivered`. The
    // collection-location recipient case is gated by `delivery_type` /
    // `confirm_collection`, not this predicate.
    if (holderType === 'location') return false;
    if (getExpectedRouteReceiverAccountId(shipment) !== null) return false;
    // Defer to `transfer_to_partner` for the typed-partner pre-handoff
    // shape (next pending hop is a `partner` hop and the driver is the
    // current holder). That shape's correct next step is the partner
    // handoff; once handoff completes, Path B owns the post-handoff
    // partner outcome report. Mirrors `isDispatchToDriverEligibleCommon`'s
    // identical clause so dispatch and the report-delivered path
    // both decline to shadow `transfer_to_partner`.
    if (isTransferToPartnerEligible(shipment, accountId)) return false;
    // Defensive accepted-custody guard, symmetric with
    // `isDispatchToDriverEligibleAdmin`: when the active account is
    // represented by an active route_chain hop that has not yet
    // recorded `received_at`, the correct preceding step is
    // `receive_from_account`. The cascade ranks `receive_from_account`
    // (rank 2) above `report_delivered` (rank 4) so production callers
    // see Confirm Receipt first; this orchestrator-level clause makes
    // the failure mode explicit when the action endpoint is invoked
    // directly. Allowed shapes per the audit: empty hops, only
    // completed/cancelled hops, OR the current account's active hop
    // with `received_at` set. An active+null inbound hop is excluded.
    const ownActiveHop = findActiveHopForAccount(shipment, String(accountId));
    if (ownActiveHop && !ownActiveHop.received_at) return false;
    return true;
}

function resolveReportDeliveredNextAction({ shipment, account, role, shipmentId, locale }) {
    // V1: admin/operations only. Driver report flow is deferred.
    if (role !== 'admin' && role !== 'operations') return null;

    // Three structurally disjoint paths share `key: 'report_delivered'`
    // and the same endpoint. The mutual exclusion lives in the
    // predicates themselves (see `isRegularPartnerOutcomeReportEligible`
    // and `isCurrentControllerReportDeliveredEligible` comment blocks).
    //   - Path A: existing escape hatch for a prior accepted custodian
    //     after a stuck account-route handoff. Label `Report Delivered`.
    //   - Path B: regular partner outcome report — current controller
    //     reports the off-platform partner outcome. Label is
    //     `Report Collected` for `collection_location`, `Report Delivered`
    //     for `to_address`. Same key, same endpoint.
    //   - Current-controller delivery close-out for to_address shipments
    //     in `in_transit` or `out_for_delivery`. Label `Report Delivered`.
    //     Disjoint from Path A on `isCurrentControllingAccount`;
    //     disjoint from Path B on `current_holder.holder_type !== 'partner'`.
    if (isReportDeliveredEligible(shipment, account._id)) {
        return {
            key: 'report_delivered',
            label: mapReadableMessage(messageKeys.shipmentAction.reportDelivered, locale),
            endpoint: `/shipments/${shipmentId}/actions/report-delivered`,
            method: 'POST',
            requires: [],
        };
    }

    if (isRegularPartnerOutcomeReportEligible(shipment, account._id)) {
        const labelKey = shipment.delivery_type === 'collection_location'
            ? messageKeys.shipmentAction.reportCollected
            : messageKeys.shipmentAction.reportDelivered;
        return {
            key: 'report_delivered',
            label: mapReadableMessage(labelKey, locale),
            endpoint: `/shipments/${shipmentId}/actions/report-delivered`,
            method: 'POST',
            requires: [],
        };
    }

    if (isCurrentControllerReportDeliveredEligible(shipment, account._id)) {
        return {
            key: 'report_delivered',
            label: mapReadableMessage(messageKeys.shipmentAction.reportDelivered, locale),
            endpoint: `/shipments/${shipmentId}/actions/report-delivered`,
            method: 'POST',
            requires: [],
        };
    }

    return null;
}

// Predicate: active account is a prior accepted custodian (origin or a
// non-cancelled route_chain hop with received_at) AND has already handed
// off (active account is no longer current_account_id) AND the
// route_chain has both an active-unresolved hop (some account holds the
// active leg without having confirmed receipt) AND a pending hop
// strictly AFTER it by stable hop.index (the next account in the route
// the handover advances to).
//
// IMPORTANT: the pending hop is the one strictly AFTER the active-
// unresolved hop, NOT the first pending hop anywhere in the chain. A
// route with stale pending hops at lower indexes (e.g., [pending, A
// completed+received, B active+null, D pending]) must surface the hop
// AFTER B (D), not the stale pending hop at index 0. Both eligibility
// and orchestration must agree on the same hop, so both go through the
// shared helper `findReportHandoverDownstreamTarget`. If they
// disagreed, the recorded `transferred` event could point at one
// account while route_chain activated another.
//
// Status stays 'in_transit' (multi-hop route is still in flight), and
// the underlying event is a `transferred` event with `from_holder =
// current_holder`, `to_holder = { holder_type: 'account', account_id:
// <next pending hop after active-unresolved> }`.
function isReportHandoverEligible(shipment, accountId) {
    if (!shipment || !accountId) return false;
    if (shipment.current_status !== 'in_transit') return false;
    if (isCurrentControllingAccount(shipment, accountId)) return false;
    if (!hasAcceptedCustodyHistory(shipment, accountId)) return false;
    if (findReportHandoverDownstreamTarget(shipment) === null) return false;
    return true;
}

function resolveReportHandoverNextAction({ shipment, account, role, shipmentId, locale }) {
    // V1: admin/operations only. Driver report flow is deferred.
    if (role !== 'admin' && role !== 'operations') return null;
    if (!isReportHandoverEligible(shipment, account._id)) return null;

    return {
        key: 'report_handover',
        label: mapReadableMessage(messageKeys.shipmentAction.reportHandover, locale),
        endpoint: `/shipments/${shipmentId}/actions/report-handover`,
        method: 'POST',
        requires: [],
    };
}

// Predicate: active account is the current controlling Shanoo account, the
// shipment is in active transit (post-pickup), and there is a pending
// non-cancelled hop downstream that can receive the handoff. If the
// active account itself appears as a hop, its receipt must already be
// confirmed (received_at != null) — we never let an account hand off
// before completing its own receipt step. Origin accounts that aren't
// in the route_chain bypass the received_at check (origin doesn't have
// a hop to confirm).
function isTransferToAccountEligible(shipment, accountId) {
    if (!shipment || !accountId) return false;
    if (shipment.current_status !== 'in_transit') return false;
    if (!isCurrentControllingAccount(shipment, accountId)) return false;

    const expectedReceiver = getExpectedRouteReceiverAccountId(shipment);
    if (!expectedReceiver) return false;

    const actorAccountId = String(accountId);
    const hasAnyActorHop = Boolean(findHopForAccount(shipment, actorAccountId));
    if (hasAnyActorHop) {
        // The active account is a route_chain participant. It must be
        // mid-transit on the CURRENT matching hop and have confirmed
        // receipt before transferring outward. Duplicate-account revisit
        // routes may have earlier completed hops for the same account, so
        // first-match lookup is not enough here.
        const activeOwnHop = findActiveHopForAccount(shipment, actorAccountId);
        if (!activeOwnHop) return false;
        if (!activeOwnHop.received_at) return false;
    }

    return true;
}

function resolveTransferToAccountNextAction({ shipment, account, user, userRoles, role, shipmentId, locale }) {
    if (!isTransferToAccountEligible(shipment, account._id)) return null;

    const endpoint = `/shipments/${shipmentId}/actions/transfer-to-account`;

    if (role === 'admin' || role === 'operations') {
        return {
            key: 'transfer_to_account',
            // Admin/operations display label aligned with `transfer_to_partner`
            // (also "Report Handover"): outbound account handoff is the same
            // operator action from the user's perspective regardless of whether
            // the next leg is a Shanoo account or an off-platform partner.
            // The backend action key/endpoint is unchanged.
            label: mapReadableMessage(messageKeys.shipmentAction.reportHandover, locale),
            endpoint,
            method: 'POST',
            requires: [],
        };
    }

    // Driver outbound account handoff. Driver may see/perform only when
    // they ARE the current holder (post-pickup state), the actor is an
    // active driver in the active account, and the eligibility
    // predicate already proven above for admin/ops also holds.
    // Mirrors `transfer_to_partner`'s driver branch in shape and uses
    // the existing `Confirm Handover` label.
    if (role === 'driver') {
        if (!user || !user.user_id) return null;
        if (!hasActiveDriverRoleInAccount(userRoles, user.user_id, String(account._id))) return null;
        const holderUserId = shipment.current_holder?.user_id
            ? String(shipment.current_holder.user_id)
            : null;
        if (!holderUserId || holderUserId !== String(user.user_id)) return null;
        return {
            key: 'transfer_to_account',
            label: mapReadableMessage(messageKeys.shipmentAction.confirmHandover, locale),
            endpoint,
            method: 'POST',
            requires: [],
        };
    }

    return null;
}

// Predicate: off-platform partner handoff. The route's next step is a
// typed `partner` hop, the active account is the current controlling
// account, status is `in_transit`, and the current_holder is a driver
// — the post-pickup state where the shipment must be physically handed
// off to the off-platform partner. Partner hops grant no account
// standing; authority comes from `current_account_id`.
//
// The first-pending-overall gate keeps this action from leapfrogging
// an earlier pending account or location hop — the route-plan rules
// module's `getExpectedPartnerReceiverId` returns non-null only when
// the first pending non-cancelled hop is a `partner` hop.
function isTransferToPartnerEligible(shipment, accountId) {
    if (!shipment || !accountId) return false;
    if (shipment.current_status !== 'in_transit') return false;
    if (!getExpectedPartnerReceiverId(shipment)) return false;
    if (!isCurrentControllingAccount(shipment, accountId)) return false;
    if (!shipment.current_holder || shipment.current_holder.holder_type !== 'driver') {
        return false;
    }
    return true;
}

function resolveTransferToPartnerNextAction({ shipment, account, user, userRoles, role, shipmentId, locale }) {
    if (!isTransferToPartnerEligible(shipment, account._id)) return null;

    const endpoint = `/shipments/${shipmentId}/actions/transfer-to-partner`;

    if (role === 'admin' || role === 'operations') {
        return {
            key: 'transfer_to_partner',
            label: mapReadableMessage(messageKeys.shipmentAction.reportHandover, locale),
            endpoint,
            method: 'POST',
            requires: [],
        };
    }

    if (role === 'driver') {
        // Driver may see/perform only when they ARE the current holder —
        // the post-pickup driver is the one who must hand the parcel off.
        // Also require an active driver role in the active account so
        // the detail resolver matches the scanner resolver
        // (`resolveScannerTransferToPartnerAction`) exactly. Without
        // this gate, Scan and Track produce different outcomes for the
        // same actor/shipment/state — Parity Law 1 violation.
        if (!user || !user.user_id) return null;
        if (!hasActiveDriverRoleInAccount(userRoles, user.user_id, String(account._id))) {
            return null;
        }
        const holderUserId = shipment.current_holder?.user_id
            ? String(shipment.current_holder.user_id)
            : null;
        const actorUserId = String(user.user_id);
        if (!holderUserId || holderUserId !== actorUserId) {
            return null;
        }
        return {
            key: 'transfer_to_partner',
            label: mapReadableMessage(messageKeys.shipmentAction.confirmHandover, locale),
            endpoint,
            method: 'POST',
            requires: [],
        };
    }

    return null;
}

// Service-level action fact: does the current physical holder allow a
// driver to pick the parcel up via `dispatch_to_driver`? Account and
// own-location holders are pickup-origin states — the next physical
// step is a driver carrying the parcel onward. Every other holder type
// is owned by a different action:
//   - `driver`     : already with a driver. Re-dispatch is
//                    `take_over_delivery`; transfer_to_account /
//                    transfer_to_partner / transfer_to_location own the
//                    driver's outbound handoffs.
//   - `partner`    : post-`transfer_to_partner`. Partner outcome
//                    reporting (`report_delivered` Path B / the regular
//                    partner outcome predicate) owns this state.
//   - `recipient`  : final delivered custody. No pickup.
//   - `sender`     : pre-pickup. `pickup` (the sender-side action)
//                    owns this state, not `dispatch_to_driver`.
//   - missing      : no holder shape — no pickup origin to read.
//
// This predicate is intentionally domain-narrow (action eligibility);
// route position is owned by `route_plan/shipment_route_plan.rules.js`
// (`hasDownstreamPendingHop`, `isRouteExhausted`). The two compose at
// the driver-facing label layer (`isDriverPickupForDeliveryShape`) and
// the fanout gate (`isStartDeliveryRunShipmentEligible`); they do NOT
// compose at dispatch eligibility — a downstream route step does not
// block pickup from the current holder, it changes only what comes
// after pickup (dropoff handoff vs final-mile delivery, fanout vs no
// fanout).
function isDispatchPickupHolderState(shipment) {
    const holder = shipment && shipment.current_holder;
    if (!holder) return false;
    const holderType = holder.holder_type;
    if (holderType === 'account') return true;
    if (holderType === 'location') return true;
    return false;
}

// Predicate: dispatch_to_driver eligibility. The current controlling
// account hands custody to a driver while preserving `in_transit`. The
// dispatched driver becomes the new `current_holder`; status, account
// responsibility and route_chain stay put.
//
// Common preconditions:
//   - current_status === 'in_transit'
//   - the active account is the current controlling account
//   - `isDispatchPickupHolderState(shipment) === true` — current holder
//     is `account` or `location`. The non-pickup holder shapes (driver,
//     partner, recipient, sender, missing) are owned by other actions;
//     see the predicate body for the action mapping.
//   - the shipment is not in the collection_location final-hop received
//     shape — recipient collection (`confirm_collection`) is the next
//     step there; dispatch_to_driver is for last-mile delivery to an
//     address.
//
// Downstream route truth is intentionally NOT a precondition here.
// Route position is owned by `route_plan/shipment_route_plan.rules.js`;
// dispatch is owned by this service layer. A pending downstream hop
// (account, location, or partner) means the driver's pickup is a
// dropoff/handoff (label flips to `Pick Up For Dropoff` via
// `isDriverPickupForDeliveryShape`) and the post-dispatch active-run
// fanout is skipped (`isStartDeliveryRunShipmentEligible` enforces
// that); it does not prevent the driver from picking up.
//
// Admin/operations dispatch additionally requires accepted custody
// (see isDispatchToDriverEligibleAdmin) — when there is a downstream
// pending account hop and admin already confirmed receipt, the
// cascade ranks `transfer_to_account` (5) above `dispatch_to_driver`
// (8) so admin still surfaces the account handoff first. Drivers may
// also use this action to pick up custody for themselves under the
// no-reliance rule (see isDispatchToDriverEligibleDriver) — a driver
// who belongs to the current controlling account does NOT need
// admin/operations to confirm receipt first.
function isDispatchToDriverEligibleCommon(shipment, accountId) {
    if (!shipment || !accountId) return false;
    if (shipment.current_status !== 'in_transit') return false;
    if (!isCurrentControllingAccount(shipment, accountId)) return false;
    if (!isDispatchPickupHolderState(shipment)) return false;
    // Defensive guard: collection_location shipments transition to
    // ready_for_pickup automatically when the final account hop confirms
    // receipt (see projection's applyTransferred). Even if a stale
    // current_status still reads 'in_transit' (test fixture or
    // pre-projection state), the route_chain shape "final hop with
    // received_at set" must NOT surface dispatch — recipient collection
    // is the next step, and dispatch_to_driver is for last-mile delivery
    // to an address, not a collection location.
    if (isCollectionLocationState(shipment, accountId)) return false;
    return true;
}

// Admin/operations dispatch requires accepted custody. If the active
// account is represented by a route_chain hop, that hop's received_at
// MUST be set (admin/ops cannot dispatch on behalf of an unconfirmed
// receipt — the receive_from_account action ranks ahead in the cascade
// and is the correct next step for that case).
function isDispatchToDriverEligibleAdmin(shipment, accountId) {
    if (!isDispatchToDriverEligibleCommon(shipment, accountId)) return false;
    const ownActiveHop = findActiveHopForAccount(shipment, String(accountId));
    if (ownActiveHop && !ownActiveHop.received_at) return false;
    return true;
}

// Driver self-pickup is the no-reliance path: a driver with an active
// driver role on the current controlling account can pick up custody
// without waiting for admin/operations to confirm receipt first. The
// route_chain hop's received_at is intentionally NOT a precondition for
// this path — the driver's authority is the active driver role, not a
// stamped received_at.
function isDispatchToDriverEligibleDriver(shipment, accountId, userRoles, userId) {
    if (!isDispatchToDriverEligibleCommon(shipment, accountId)) return false;
    if (!hasActiveDriverRoleInAccount(userRoles, userId, String(accountId))) return false;
    return true;
}

// Canonical service composition: is the driver picking up a shipment
// whose next physical step is recipient delivery?
//
// Composed from durable shipment plan fields plus the canonical
// route-plan downstream-hop rule:
//   - `delivery_type === 'to_address'`
//   - no `collection_location_id`
//   - no non-cancelled `partner` hop on the route_chain (partner handoff
//     is always its own physical step, even when status is `active`)
//   - no pending non-cancelled hop strictly downstream of the current
//     route position (`hasDownstreamPendingHop`).
//
// Admin receipt confirmation (`received_at` on the current active
// account hop) is intentionally NOT part of this predicate. The
// audit-receipt slot is admin/ops-owned and gates admin-side actions
// (`isDispatchToDriverEligibleAdmin`, `isReceiveFromAccountEligible`);
// driver no-reliance lets the driver carry the parcel forward without
// waiting for that audit step. The audit can be confirmed
// asynchronously via `receive_from_account`.
//
// Single source of truth for "this driver pickup is final-mile
// delivery" — `resolveDriverPickupLabelKey`,
// `isStartDeliveryRunShipmentEligible`, and `classifyDriverWorkspaceTask`
// all compose this predicate so the three surfaces agree.
function isDriverPickupForDeliveryShape(shipment) {
    if (!shipment) return false;
    if (shipment.delivery_type !== 'to_address') return false;
    if (shipment.collection_location_id) return false;
    if (hasNonCancelledPartnerHop(shipment)) return false;
    return !hasDownstreamPendingHop(shipment);
}

// Driver-facing label helper. Drivers see a pickup-for-route descriptor
// instead of admin/ops `Dispatch to Driver`. The label is derived from
// the canonical final-mile predicate (`isDriverPickupForDeliveryShape`)
// so it is stable for the duration the action is offered:
//   - final-mile delivery (`driver_pickup_for_delivery`): no downstream
//     physical route step remains, `delivery_type === 'to_address'`,
//     no `collection_location_id`, no partner hop. The next driver
//     step is Start Delivery Run, which moves the shipment to
//     `out_for_delivery`.
//   - dropoff/handoff (`driver_pickup_for_dropoff`): every other shape —
//     a downstream pending route hop, a non-cancelled partner hop, a
//     planned `collection_location_id`, or `delivery_type === 'collection_location'`.
// The helper returns a backend-owned message key; callers resolve it
// through `mapReadableMessage(key, locale)` so the wire label is
// localized via the shared dictionary (Translation Ownership Law 2).
function resolveDriverPickupLabelKey(shipment) {
    if (isDriverPickupForDeliveryShape(shipment)) {
        return messageKeys.shipmentAction.driverPickupForDelivery;
    }
    return messageKeys.shipmentAction.driverPickupForDropoff;
}

function resolveDispatchToDriverNextAction({
    shipment,
    account,
    user,
    userRoles,
    role,
    shipmentId,
    locale,
}) {
    const endpoint = `/shipments/${shipmentId}/actions/dispatch-to-driver`;

    if (role === 'admin' || role === 'operations') {
        if (!isDispatchToDriverEligibleAdmin(shipment, account._id)) return null;
        return {
            key: 'dispatch_to_driver',
            label: mapReadableMessage(messageKeys.shipmentAction.dispatchToDriver, locale),
            endpoint,
            method: 'POST',
            requires: [
                {
                    key: 'driver_user_id',
                    type: 'driver_select',
                    label: mapReadableMessage(messageKeys.shipmentAction.dispatchTo, locale),
                    required: true,
                },
            ],
        };
    }

    if (role === 'driver') {
        if (!user || !user.user_id) return null;
        if (!isDispatchToDriverEligibleDriver(shipment, account._id, userRoles, user.user_id)) {
            return null;
        }
        const labelKey = resolveDriverPickupLabelKey(shipment);
        return {
            key: 'dispatch_to_driver',
            label: mapReadableMessage(labelKey, locale),
            endpoint,
            method: 'POST',
            requires: [],
        };
    }

    return null;
}

// Own-network custody action: transfer_to_location records custody
// moving into a location on the route plan. This is the normal
// in-network warehouse / hub stop, NOT a delivery terminal — projection
// keeps current_status='in_transit' and only moves current_holder to
// the location holder.
//
// The target location is the typed `location` hop that is the route's
// NEXT step. The route-plan rules module's `getExpectedLocationReceiver`
// returns non-null only when the first pending non-cancelled hop overall
// is a location hop — that gate is what prevents this action from
// skipping past an earlier pending account or partner hop.
//
// Note: clients do not select a location at action time. The
// orchestrator derives `to_holder.location_id` from the route_chain's
// next location hop and validates the location server-side at submit.
//
// Eligibility:
//   - shipment exists, active account is current controller
//   - status === 'in_transit'
//   - the next pending hop overall is a `location` hop (typed location
//     receiver); shipment shapes without one are NOT eligible
//   - current_holder is NOT already a location (defense against repeat
//     loop after a successful transfer to the same target)
//   - current_holder is NOT a partner (post-partner-handoff: parcel is
//     out of our network)
//   - transfer_to_partner is not eligible (partner handoff wins)
//   - not in collection-location collection state (final-hop active received
//     shape — parcel is awaiting recipient collection)
function isTransferToLocationEligible(shipment, accountId) {
    if (!shipment || !accountId) return false;
    if (shipment.current_status !== 'in_transit') return false;
    if (!isCurrentControllingAccount(shipment, accountId)) return false;
    // Post-partner-handoff state: parcel is with a regular/off-platform
    // partner. Custody is no longer in our network — moving to one of
    // our own locations is not a valid in-network step here.
    if (shipment.current_holder && shipment.current_holder.holder_type === 'partner') {
        return false;
    }
    // Already-at-location shape: parcel is sitting at the planned target
    // location. Without this guard the resolver would loop and let a
    // client repeatedly POST transfer-to-location for the same shipment.
    if (shipment.current_holder && shipment.current_holder.holder_type === 'location') {
        return false;
    }
    // The route's next step must be a typed location hop. This getter
    // returns null when the first pending non-cancelled hop overall is
    // not a `location` — preserving the no-skip-past-earlier-hops
    // invariant for any earlier pending account/partner hop.
    if (!getExpectedLocationReceiver(shipment)) return false;
    if (isTransferToPartnerEligible(shipment, accountId)) return false;
    // Collection_location collection shape: a final-hop collection-location
    // shipment is heading toward recipient collection, not toward
    // another own-location. Mirrors dispatch_to_driver's defensive
    // guard.
    if (isCollectionLocationState(shipment, accountId)) return false;
    return true;
}

function resolveTransferToLocationNextAction({ shipment, account, user, userRoles, role, shipmentId, locale }) {
    if (!isTransferToLocationEligible(shipment, account._id)) return null;

    const endpoint = `/shipments/${shipmentId}/actions/transfer-to-location`;

    if (role === 'admin' || role === 'operations') {
        return {
            key: 'transfer_to_location',
            label: mapReadableMessage(messageKeys.shipmentAction.transferToLocation, locale),
            endpoint,
            method: 'POST',
            requires: [],
        };
    }

    if (role === 'driver') {
        if (!user || !user.user_id) return null;
        // Driver-specific gate: driver must be the current holder. The
        // current_holder snapshot is the only audit trail for the
        // delivering / dropping driver — admin/ops do not need
        // driver_user_id and a non-holder driver must not be able to
        // record a custody change for a parcel they aren't carrying.
        const holderUserId = shipment.current_holder?.user_id
            ? String(shipment.current_holder.user_id)
            : null;
        if (!holderUserId || holderUserId !== String(user.user_id)) return null;
        // Driver must also have an active driver role on the controlling
        // account — same constraint dispatch_to_driver enforces.
        if (!hasActiveDriverRoleInAccount(userRoles, user.user_id, String(account._id))) {
            return null;
        }
        return {
            key: 'transfer_to_location',
            label: mapReadableMessage(messageKeys.shipmentAction.dropAtLocation, locale),
            endpoint,
            method: 'POST',
            requires: [],
        };
    }

    return null;
}

// Slice 1 own-network terminal action: confirm_delivery for to_address
// shipments. The active account is the current controlling account and
// the shipment is in out_for_delivery. This is the normal in-network
// terminal step, NOT an escape hatch — it does not reuse, alias, wrap,
// or depend on report_delivered / report_handover / operator /events.
//
// Predicate is current-control based, not accepted-custody-history based:
//   - status === 'out_for_delivery'
//   - delivery_type === 'to_address' (collection_location uses ready_for_pickup
//     and a future collection action; never confirm_delivery)
//   - active account === current_account_id (current controller)
//   - no pending downstream account hop (defense in depth — by the time
//     a shipment is out_for_delivery for an own-network to_address flow,
//     the route_chain shape is already exhausted; this clause guarantees
//     the predicate never surfaces while the chain expects a downstream
//     receiver)
function isConfirmDeliveryEligible(shipment, accountId) {
    if (!shipment || !accountId) return false;
    if (shipment.current_status !== 'out_for_delivery') return false;
    if (shipment.delivery_type !== 'to_address') return false;
    if (!isCurrentControllingAccount(shipment, accountId)) return false;
    if (getExpectedRouteReceiverAccountId(shipment) !== null) return false;
    return true;
}

function resolveConfirmDeliveryNextAction({
    shipment,
    account,
    user,
    role,
    shipmentId,
    confirmDeliveryDriverRunGate,
    locale,
}) {
    const endpoint = `/shipments/${shipmentId}/actions/confirm-delivery`;

    if (role === 'admin' || role === 'operations') {
        // Admin/operations confirm-delivery visibility is OFD-only and
        // unchanged. Submit authority sits in
        // `performConfirmDeliveryAction`'s admin/ops branch.
        if (!isConfirmDeliveryEligible(shipment, account._id)) return null;
        return {
            key: 'confirm_delivery',
            label: mapReadableMessage(messageKeys.shipmentAction.confirmDelivery, locale),
            endpoint,
            method: 'POST',
            requires: [],
        };
    }

    if (role === 'driver') {
        if (!user || !user.user_id) return null;

        const isOfdEligible = isConfirmDeliveryEligible(shipment, account._id);
        const isPreRunEligible = isDriverHeldPreRunConfirmDeliveryShape(
            shipment,
            account._id,
            user.user_id,
        );
        if (!isOfdEligible && !isPreRunEligible) return null;

        // Driver-specific gate: driver must be the current holder. The
        // current_holder snapshot is the only audit trail for the
        // delivering driver — admin/ops do not need driver_user_id and
        // a non-holder driver must not be able to close someone else's
        // delivery. The pre-run predicate already enforces this; the
        // explicit clause keeps OFD parity and survives fixture drift.
        const holderUserId = shipment.current_holder?.user_id
            ? String(shipment.current_holder.user_id)
            : null;
        if (!holderUserId || holderUserId !== String(user.user_id)) return null;

        // Driver visibility for `confirm_delivery` is run-aware. The
        // controller pre-fetches the gate via
        // `loadDriverConfirmDeliveryRunGate`; the gate's cheap-check
        // skip set (role, shape, holder, role-membership) ensures we
        // only see a non-null gate when every other precondition
        // already holds.
        //
        //   - gate absent (e.g. unit call that did not pre-fetch, or
        //     unrelated blocker — wrong holder, wrong account,
        //     terminal status) ⇒ emit no descriptor.
        //   - driver-held pre-run shape ⇒ disabled descriptor with the
        //     start-delivery-run dictionary copy. The shipment is in
        //     `in_transit`; submit would be rejected by
        //     `performConfirmDeliveryAction` with
        //     `shipment_confirm_delivery_not_eligible`, so visibility
        //     surfaces the same disabled CTA the workspace already
        //     shows.
        //   - OFD shape + gate.live === true        ⇒ enabled descriptor.
        //   - OFD shape + gate.live === false       ⇒ disabled descriptor
        //     with the gate-supplied `disabled_reason`. The
        //     orchestrator emits the distinct `_run_required` /
        //     `_run_expired` errors on submit.
        if (!confirmDeliveryDriverRunGate) return null;

        const baseDescriptor = {
            key: 'confirm_delivery',
            label: mapReadableMessage(messageKeys.shipmentAction.confirmDelivery, locale),
            endpoint,
            method: 'POST',
            requires: [],
        };

        if (isPreRunEligible) {
            return {
                ...baseDescriptor,
                enabled: false,
                disabled_reason: mapReadableMessage(
                    messageKeys.validation.shipmentConfirmDeliveryRunRequired,
                    locale,
                ),
            };
        }

        if (confirmDeliveryDriverRunGate.live === true) {
            return { ...baseDescriptor, enabled: true, disabled_reason: null };
        }

        return {
            ...baseDescriptor,
            enabled: false,
            disabled_reason: confirmDeliveryDriverRunGate.disabled_reason || null,
        };
    }

    return null;
}

// Slice 2 own-network terminal action: confirm_collection for
// collection_location shipments already in ready_for_pickup. Symmetric with
// Slice 1's confirm_delivery but covers the recipient-collection branch
// instead of the to-address last-mile branch. The two predicates are
// status-disjoint (out_for_delivery vs ready_for_pickup) AND
// delivery_type-disjoint (to_address vs collection_location), so the
// cascade never has to choose between them.
//
// Predicate is current-control based, not accepted-custody-history based:
//   - status === 'ready_for_pickup'
//   - delivery_type === 'collection_location'
//   - active account === current_account_id (current controller)
//   - no pending downstream account hop (defense in depth — the
//     ready_for_pickup auto-transition only fires when projection lands
//     a transferred event on the FINAL non-cancelled hop, so this clause
//     is structurally always true at that point; the explicit guard
//     prevents a misaligned route_chain from ever surfacing the
//     terminal action prematurely)
//
// Note: location ownership (collection_location_id and current_holder
// location holder, where applicable) is enforced at the orchestrator,
// not at the sync resolver, because it requires a server-side lookup
// against the locations repository.
function isConfirmCollectionEligible(shipment, accountId) {
    if (!shipment || !accountId) return false;
    if (shipment.current_status !== 'ready_for_pickup') return false;
    if (shipment.delivery_type !== 'collection_location') return false;
    if (!isCurrentControllingAccount(shipment, accountId)) return false;
    if (getExpectedRouteReceiverAccountId(shipment) !== null) return false;
    return true;
}

// Confirm-collection close-out is admin/operations only — drivers do
// not surface this action. The collection branch closes the recipient
// custody snapshot for `delivery_type: 'collection_location'`
// shipments; eligibility is owned by `isConfirmCollectionEligible`.
function resolveConfirmCollectionNextAction({ shipment, account, role, shipmentId, locale }) {
    if (role !== 'admin' && role !== 'operations') return null;
    if (!isConfirmCollectionEligible(shipment, account._id)) return null;

    return {
        key: 'confirm_collection',
        label: mapReadableMessage(messageKeys.shipmentAction.confirmCollection, locale),
        endpoint: `/shipments/${shipmentId}/actions/confirm-collection`,
        method: 'POST',
        requires: [],
    };
}

// ------------------------------------------------------------------
// Phase 1 — POST /shipments/:id/actions/pickup orchestrator
// ------------------------------------------------------------------
//
// Loads the shipment, enforces standing + pickup eligibility, picks the
// effective driver_user_id (admin/operations supply it; drivers use
// req.user.user_id), validates that driver belongs to the controlling
// account, builds the v3 event command, and delegates to recordShipmentEvent
// so the existing confirmation-derivation path stays the single source of
// reported/confirmed truth.
//
// This function does NOT decide reported vs confirmed — that's
// recordShipmentEvent's deriveConfirmationState. The driver-acting-on-self
// case naturally derives `confirmed`; admin/operations recording for a
// driver derives `reported` because the authenticated user is not the
// receiving-side driver.
async function performPickupAction(shipmentId, payload, context = {}) {
    if (!shipmentId) {
        throw new Error('shipment_event_payload_invalid');
    }
    const account = context.account;
    const user = context.user;
    const userRoles = context.userRoles;
    const activeMembership = context.activeMembership;
    const initiated_by_user_id = context.initiated_by_user_id || user?.user_id;

    if (!account || !account._id) {
        throw new Error('shipment_event_no_standing');
    }
    if (!initiated_by_user_id) {
        throw new Error('shipment_event_payload_invalid');
    }

    const role = activeMembership?.role;
    if (role !== 'admin' && role !== 'operations' && role !== 'driver') {
        throw new Error('shipment_pickup_action_role_invalid');
    }

    const shipment = await shipmentsRepository.findById(shipmentId);
    if (!shipment) {
        throw new Error('shipment_not_found');
    }

    if (!hasAccountStanding(shipment, account._id)) {
        throw new Error('shipment_event_no_standing');
    }
    if (shipment.current_status !== 'created') {
        throw new Error('shipment_pickup_action_not_eligible');
    }

    let controllingAccountId;
    try {
        controllingAccountId = resolvePickupFromSenderControllingAccount(shipment, account);
    } catch (_) {
        throw new Error('shipment_pickup_action_not_eligible');
    }
    if (!controllingAccountId) {
        throw new Error('shipment_pickup_action_not_eligible');
    }

    let effectiveDriverUserId;
    if (role === 'admin' || role === 'operations') {
        const supplied = payload && typeof payload === 'object' ? payload.driver_user_id : null;
        if (!supplied) {
            throw new Error('shipment_pickup_driver_user_id_required');
        }
        // findUserRole already enforces is_active=true and is_deleted!=true,
        // so a single repository check covers the "active and not deleted"
        // requirement without duplicating it here.
        const driverMembership = await userRolesRepository.findUserRole({
            user_id: supplied,
            account_id: controllingAccountId,
            role: 'driver',
        });
        if (!driverMembership) {
            throw new Error('shipment_pickup_driver_invalid');
        }
        effectiveDriverUserId = supplied;
    } else {
        // Drivers cannot pick another driver. Any supplied driver_user_id
        // is ignored — the authenticated user is always the actor.
        if (!hasActiveDriverRoleInAccount(userRoles, user.user_id, controllingAccountId)) {
            throw new Error('shipment_pickup_driver_invalid');
        }
        effectiveDriverUserId = user.user_id;
    }

    // Build the v3 event command server-side. The portal never constructs
    // raw from_holder / to_holder snapshots — that's a backend trust
    // boundary.
    const fromHolderSnapshot = (() => {
        const ch = shipment.current_holder;
        if (!ch) {
            // Defensive: a created shipment always has a holder snapshot,
            // but if it's missing we cannot record a pickup event.
            throw new Error('shipment_pickup_action_not_eligible');
        }
        const snap = { holder_type: ch.holder_type };
        if (ch.account_id) snap.account_id = String(ch.account_id);
        if (ch.location_id) snap.location_id = String(ch.location_id);
        if (ch.partner_id) snap.partner_id = String(ch.partner_id);
        if (ch.contact_id) snap.contact_id = String(ch.contact_id);
        if (ch.user_id) snap.user_id = String(ch.user_id);
        return snap;
    })();

    const toHolder = {
        holder_type: 'driver',
        user_id: String(effectiveDriverUserId),
    };

    const eventPayload = {
        event_type: 'picked_up',
        from_holder: fromHolderSnapshot,
        to_holder: toHolder,
    };

    // Call through module.exports so jest.spyOn(shipmentsService,
    // 'recordShipmentEvent') intercepts and we don't duplicate the v3
    // event-recording / confirmation-derivation path. Production callers
    // see no functional difference — the export is the same function.
    const pickupResult = await module.exports.recordShipmentEvent(
        shipmentId,
        eventPayload,
        { account, user, initiated_by_user_id }
    );

    // Active-run pickup fanout.
    //
    // When the actor is a driver who already has a live delivery run
    // for `(active account, driver_user_id)` and the just-picked-up
    // shipment satisfies the same eligibility predicate Start
    // Delivery Run uses, immediately fan it into `out_for_delivery`.
    // This closes the gap where a shipment created and picked up
    // AFTER `start_delivery_run` previously stayed `in_transit` and
    // never exposed `confirm_delivery` from any surface.
    //
    // Constraints:
    //   - driver actor only; admin/operations pickups never trigger
    //     the fanout because admin/ops do not carry their own
    //     delivery runs;
    //   - a missing or expired run preserves the current behavior
    //     exactly (no fanout, no lazy end);
    //   - the predicate is `isStartDeliveryRunShipmentEligible`
    //     verbatim, evaluated against the RELOADED shipment so the
    //     `current_status: 'in_transit'` and `current_holder = driver`
    //     fields the projection just produced are the inputs;
    //   - the `out_for_delivery` event payload mirrors the
    //     `performStartDeliveryRunAction` shape exactly so the
    //     projection's `applyAccountResponsibility` no-op is the
    //     same and `current_account_id` is preserved;
    //   - no `afterProjectionWrite` hook, no shipment-level
    //     `delivery_run_id`, no compatibility shim.
    if (role !== 'driver') {
        return pickupResult;
    }

    const reloaded = await shipmentsRepository.findById(shipmentId);
    if (!reloaded) {
        return pickupResult;
    }
    const accountIdStr = String(account._id);
    const driverIdStr = String(effectiveDriverUserId);
    const skipReason = isStartDeliveryRunShipmentEligible(
        reloaded,
        accountIdStr,
        driverIdStr,
    );
    if (skipReason) {
        return pickupResult;
    }
    const run = await deliveryRunsRepository.findCurrentRunByDriverAccount({
        account_id: accountIdStr,
        driver_user_id: driverIdStr,
    });
    if (!isLiveDeliveryRun(run)) {
        return pickupResult;
    }

    const fanoutFromHolder = (() => {
        const ch = reloaded.current_holder;
        const snap = { holder_type: ch.holder_type };
        if (ch.user_id) snap.user_id = String(ch.user_id);
        return snap;
    })();
    const fanoutToHolder = { holder_type: 'driver', user_id: driverIdStr };

    return module.exports.recordShipmentEvent(
        shipmentId,
        {
            event_type: 'out_for_delivery',
            from_holder: fanoutFromHolder,
            to_holder: fanoutToHolder,
        },
        { account, user, initiated_by_user_id }
    );
}

// ------------------------------------------------------------------
// V1 account-custody action orchestrators
// ------------------------------------------------------------------
//
// transfer_to_account and receive_from_account both delegate to the same
// `transferred` event command and let recordShipmentEvent's
// deriveConfirmationState pick the final reported / confirmed value.
// Sender-side transfer derives `reported`; receiver-side receipt derives
// `confirmed` because the active actor matches the to_holder.account_id.
//
// route_chain.hops advancement is applied AFTER the event commits. The
// advancement is idempotent (see helpers) so a retried submit produces
// the same final state and never doubles up.

// Action-neutral holder snapshot helper. Each action passes its own
// missing-holder error key so a missing current_holder maps to the
// action's own user-facing error vocabulary instead of leaking another
// action's error key. Used by performTransferToAccountAction and
// performReportDeliveredAction.
function buildHolderSnapshotOrThrow(currentHolder, missingHolderError) {
    if (!currentHolder) {
        throw new Error(missingHolderError);
    }
    const snap = { holder_type: currentHolder.holder_type };
    if (currentHolder.account_id) snap.account_id = String(currentHolder.account_id);
    if (currentHolder.location_id) snap.location_id = String(currentHolder.location_id);
    if (currentHolder.partner_id) snap.partner_id = String(currentHolder.partner_id);
    if (currentHolder.contact_id) snap.contact_id = String(currentHolder.contact_id);
    if (currentHolder.user_id) snap.user_id = String(currentHolder.user_id);
    return snap;
}

function rejectIfActionPayloadHasFields(payload, errorCode) {
    if (payload === undefined || payload === null) return;
    if (typeof payload !== 'object' || Array.isArray(payload)) {
        throw new Error('shipment_action_payload_invalid');
    }
    if (Object.keys(payload).length > 0) {
        throw new Error(errorCode);
    }
}

async function performTransferToAccountAction(shipmentId, payload, context = {}) {
    if (!shipmentId) {
        throw new Error('shipment_event_payload_invalid');
    }

    const account = context.account;
    const user = context.user;
    const userRoles = context.userRoles;
    const activeMembership = context.activeMembership;
    const initiated_by_user_id = context.initiated_by_user_id || user?.user_id;

    if (!account || !account._id) {
        throw new Error('shipment_event_no_standing');
    }
    if (!initiated_by_user_id) {
        throw new Error('shipment_event_payload_invalid');
    }

    // Scan / Track Action Parity Slice 6B — driver outbound account
    // handoff is now allowed in addition to admin/operations. The
    // driver branch is gated again below (current-holder + active
    // driver role) so a driver who is NOT the current holder cannot
    // hand off someone else's parcel.
    const role = activeMembership?.role;
    if (role !== 'admin' && role !== 'operations' && role !== 'driver') {
        throw new Error('shipment_transfer_to_account_role_invalid');
    }

    // Server derives the receiver from route_chain. Clients cannot smuggle
    // a `to_account_id` or any other field through the payload.
    rejectIfActionPayloadHasFields(payload, 'shipment_action_field_not_allowed');

    const shipment = await shipmentsRepository.findById(shipmentId);
    if (!shipment) {
        throw new Error('shipment_not_found');
    }

    if (!hasAccountStanding(shipment, account._id)) {
        throw new Error('shipment_event_no_standing');
    }

    if (!isTransferToAccountEligible(shipment, account._id)) {
        throw new Error('shipment_transfer_to_account_not_eligible');
    }

    if (role === 'driver') {
        // Driver may submit only when they ARE the current holder. The
        // resolver gates visibility, but the orchestrator re-checks so
        // a crafted submit by a driver who isn't the current holder
        // cannot sneak past — same defense-in-depth pattern used by
        // `performTransferToPartnerAction`.
        if (!hasActiveDriverRoleInAccount(userRoles, user.user_id, String(account._id))) {
            throw new Error('shipment_transfer_to_account_not_eligible');
        }
        const holderUserId = shipment.current_holder?.user_id
            ? String(shipment.current_holder.user_id)
            : null;
        const actorUserId = String(user.user_id);
        if (!holderUserId || holderUserId !== actorUserId) {
            throw new Error('shipment_transfer_to_account_not_eligible');
        }
    }

    const expectedReceiverAccountId = getExpectedRouteReceiverAccountId(shipment);
    if (!expectedReceiverAccountId) {
        throw new Error('shipment_transfer_to_account_no_receiver');
    }

    const fromAccountId = String(account._id);
    const fromHolder = buildHolderSnapshotOrThrow(
        shipment.current_holder,
        'shipment_transfer_to_account_not_eligible'
    );
    const toHolder = {
        holder_type: 'account',
        account_id: String(expectedReceiverAccountId),
    };

    // Pre-compute the advanced route_chain.hops from the in-memory
    // shipment we just read. The advancement is idempotent (cancelled
    // hops never reactivate; re-applying produces the same result), so
    // a withTransaction retry on sequence-conflict re-runs the same
    // computation safely. Persisting INSIDE the recordShipmentEvent
    // transaction guarantees the event/projection/route_chain commit
    // together — no partial state where current_account_id moved but
    // the receiver hop is still pending.
    const advancedRouteChain = applyTransferToAccountAdvance(shipment.route_chain, {
        fromAccountId,
        toAccountId: expectedReceiverAccountId,
    });

    return module.exports.recordShipmentEvent(
        shipmentId,
        {
            event_type: 'transferred',
            from_holder: fromHolder,
            to_holder: toHolder,
        },
        {
            account,
            user,
            initiated_by_user_id,
            afterProjectionWrite: async ({ session }) => {
                await shipmentsRepository.updateShipmentRouteChain(
                    shipmentId,
                    advancedRouteChain.hops,
                    { session }
                );
            },
        }
    );
}

async function performReceiveFromAccountAction(shipmentId, payload, context = {}) {
    if (!shipmentId) {
        throw new Error('shipment_event_payload_invalid');
    }

    const account = context.account;
    const user = context.user;
    const activeMembership = context.activeMembership;
    const initiated_by_user_id = context.initiated_by_user_id || user?.user_id;

    if (!account || !account._id) {
        throw new Error('shipment_event_no_standing');
    }
    if (!initiated_by_user_id) {
        throw new Error('shipment_event_payload_invalid');
    }

    const role = activeMembership?.role;
    if (role !== 'admin' && role !== 'operations') {
        throw new Error('shipment_receive_from_account_role_invalid');
    }

    rejectIfActionPayloadHasFields(payload, 'shipment_action_field_not_allowed');

    const shipment = await shipmentsRepository.findById(shipmentId);
    if (!shipment) {
        throw new Error('shipment_not_found');
    }

    if (!hasAccountStanding(shipment, account._id)) {
        throw new Error('shipment_event_no_standing');
    }

    if (!isReceiveFromAccountEligible(shipment, account._id)) {
        // Distinguish "active account is not the expected receiver" from
        // "already received / wrong status" so the client gets a useful
        // message. The active hop test below is the practical receiver
        // predicate: if the active account has an active hop, it IS a
        // receiver — it's just not currently eligible to confirm again.
        //
        // Use `findActiveHopForAccount` — first-match `findHopForAccount`
        // would mis-classify a duplicate-account revisit (earlier
        // completed A, later active A) as `not_expected_receiver` because
        // it returns the earlier completed hop. The active-only matcher
        // looks past the completed hop to the active one and yields the
        // correct `not_eligible` classification.
        const activeOwnHop = findActiveHopForAccount(shipment, String(account._id));
        if (!activeOwnHop) {
            throw new Error('shipment_receive_from_account_not_expected_receiver');
        }
        throw new Error('shipment_receive_from_account_not_eligible');
    }

    // V1 receive-after-reported-delivered safety: report_delivered moves
    // current_holder to a recipient holder via projection's applyDelivered.
    // If receive_from_account fires after that, we must NOT record a
    // "recipient → account" transferred event — recipient holders are
    // people, not custody-transferring entities. When current_holder is
    // non-account, the action service overrides from_holder to a self-
    // account snapshot of the receiving account. The resulting event
    // matches the existing V1 self-transfer pattern (account B → account
    // B, confirmation_state=confirmed) that receive_from_account already
    // produces in the normal flow where current_holder is already the
    // receiving account. The event is audit-safe receipt confirmation
    // evidence, not a physical movement claim. See
    // docs/architecture/report-delivered-action-plan.md §6.1 + §6.2.
    const fromHolder = shipment.current_holder?.holder_type === 'account'
        ? buildHolderSnapshotOrThrow(
            shipment.current_holder,
            'shipment_receive_from_account_not_eligible'
        )
        : { holder_type: 'account', account_id: String(account._id) };
    const toHolder = {
        holder_type: 'account',
        account_id: String(account._id),
    };

    // Pre-compute the route_chain advancement (received_at stamp). Stamps
    // are idempotent — once received_at is set, the helper preserves it,
    // so a withTransaction retry produces the same result. Persisting
    // INSIDE the recordShipmentEvent transaction guarantees that the
    // confirmation event, projection, and route_chain commit together
    // (or roll back together).
    const advancedRouteChain = applyReceiveFromAccountAdvance(shipment.route_chain, {
        accountId: String(account._id),
        receivedAt: new Date(),
    });

    return module.exports.recordShipmentEvent(
        shipmentId,
        {
            event_type: 'transferred',
            from_holder: fromHolder,
            to_holder: toHolder,
        },
        {
            account,
            user,
            initiated_by_user_id,
            afterProjectionWrite: async ({ session }) => {
                await shipmentsRepository.updateShipmentRouteChain(
                    shipmentId,
                    advancedRouteChain.hops,
                    { session }
                );
            },
        }
    );
}

// `report_delivered` action orchestrator. Three structurally disjoint
// branches share the SAME endpoint, key, and not-eligible error key:
//
//   Path A — V1 account-route escape hatch (`isReportDeliveredEligible`):
//     a prior accepted custodian (origin or any non-cancelled route_chain
//     hop with received_at) reports final delivery after a downstream
//     receiver never confirms a reported transfer. The active account is
//     NOT the current controller; the route is exhausted (no pending
//     downstream hop). See docs/architecture/report-delivered-action-plan.md.
//
//   Path B — regular partner outcome report
//     (`isRegularPartnerOutcomeReportEligible`): the current controller
//     reports the off-platform partner's outcome after
//     `transfer_to_partner` has handed physical custody to a regular
//     partner (current_holder.holder_type === 'partner'). See
//     docs/architecture/regular-partner-360-completion-plan.md and
//     docs/architecture/regular-partner-360-phase-0-audit.md.
//
//   Slice 3 path — current-controller delivery close-out
//     (`isCurrentControllerReportDeliveredEligible`): the current
//     controller closes a to_address shipment from `in_transit` or
//     `out_for_delivery` directly, without faking a driver-facing
//     out_for_delivery step. The action does NOT require an active
//     delivery run — admin/ops never pass through Slice 2's run gate
//     (the gate is on `performConfirmDeliveryAction`'s driver branch
//     only). The predicate keeps `getExpectedRouteReceiverAccountId
//     === null` and `!isTransferToPartnerEligible` clauses so the
//     branch does not shadow higher-priority required receipt /
//     account-handoff / partner-handoff actions; pending downstream
//     route-chain hop cleanup/supersede is intentionally deferred.
//
// All three paths record a `delivered` event whose `to_holder` is the
// recipient. Confirmation derives `'reported'` (existing rule for
// `delivered` — admin/ops actor identity vs. recipient is irrelevant).
// Projection sets `current_status = 'delivered'`; `current_account_id`
// and `route_chain` are both untouched. Path A preserves the
// receiver's outstanding receipt cleanup data; Path B preserves the
// post-handoff typed-partner audit trail (the active partner hop on
// the chain stays where it is); the current-controller path preserves
// the current controller's audit trail without route-chain mutation
// (pending downstream hops are rejected by the predicate; route
// cleanup/supersede design is deferred).
//
// Mutual exclusion among the three predicates:
//   - Path A vs Path B / Slice 3 path: A requires `!isCurrentControllingAccount`;
//     B and Slice 3 require `isCurrentControllingAccount`. Disjoint.
//   - Path B vs Slice 3 path: B requires `current_holder.holder_type === 'partner'`;
//     Slice 3 requires `current_holder.holder_type !== 'partner'`. Disjoint.
// The disjunction therefore cannot conflate any two paths. All three
// share the same client-facing not-eligible error
// (`shipment_report_delivered_not_eligible`) — clients only see "your
// action is not the current available action" and do not need to
// discriminate between the three ineligibility shapes.
async function performReportDeliveredAction(shipmentId, payload, context = {}) {
    if (!shipmentId) {
        throw new Error('shipment_event_payload_invalid');
    }

    const account = context.account;
    const user = context.user;
    const activeMembership = context.activeMembership;
    const initiated_by_user_id = context.initiated_by_user_id || user?.user_id;

    if (!account || !account._id) {
        throw new Error('shipment_event_no_standing');
    }
    if (!initiated_by_user_id) {
        throw new Error('shipment_event_payload_invalid');
    }

    const role = activeMembership?.role;
    if (role !== 'admin' && role !== 'operations') {
        throw new Error('shipment_report_delivered_role_invalid');
    }

    rejectIfActionPayloadHasFields(payload, 'shipment_action_field_not_allowed');

    const shipment = await shipmentsRepository.findById(shipmentId);
    if (!shipment) {
        throw new Error('shipment_not_found');
    }

    if (!hasAccountStanding(shipment, account._id)) {
        throw new Error('shipment_event_no_standing');
    }

    const eligible = isReportDeliveredEligible(shipment, account._id)
        || isRegularPartnerOutcomeReportEligible(shipment, account._id)
        || isCurrentControllerReportDeliveredEligible(shipment, account._id);
    if (!eligible) {
        throw new Error('shipment_report_delivered_not_eligible');
    }

    // Action-neutral holder snapshot — passes its own missing-holder error
    // so we don't leak `shipment_transfer_to_account_not_eligible` from the
    // shared helper into the report path. For Path B, the current holder
    // is `{ holder_type: 'partner', partner_id }`; the snapshot helper
    // serializes that shape directly so the `delivered` event's
    // `from_holder` records the off-platform partner.
    const fromHolder = buildHolderSnapshotOrThrow(
        shipment.current_holder,
        'shipment_report_delivered_not_eligible'
    );
    const toHolder = { holder_type: 'recipient' };

    return module.exports.recordShipmentEvent(
        shipmentId,
        {
            event_type: 'delivered',
            from_holder: fromHolder,
            to_holder: toHolder,
        },
        { account, user, initiated_by_user_id }
    );
}

// V1 escape hatch (multi-hop): a prior accepted custodian advances the
// route_chain past a stuck receiver while downstream hops are still
// pending. Records a `transferred` event whose from_holder is the
// shipment's current_holder snapshot and whose to_holder is the next
// pending hop's account. Confirmation derivation produces `'reported'`
// because the active actor is not the receiving-side party. The
// route_chain advancement is paired atomically via afterProjectionWrite:
// the active-unresolved hop transitions to `completed` (received_at
// stays null — audit evidence the account never accepted custody) and
// the next pending hop transitions to `active`. Status remains
// `in_transit` (route is not yet final). See
// docs/architecture/report-delivered-action-plan.md.
async function performReportHandoverAction(shipmentId, payload, context = {}) {
    if (!shipmentId) {
        throw new Error('shipment_event_payload_invalid');
    }

    const account = context.account;
    const user = context.user;
    const activeMembership = context.activeMembership;
    const initiated_by_user_id = context.initiated_by_user_id || user?.user_id;

    if (!account || !account._id) {
        throw new Error('shipment_event_no_standing');
    }
    if (!initiated_by_user_id) {
        throw new Error('shipment_event_payload_invalid');
    }

    const role = activeMembership?.role;
    if (role !== 'admin' && role !== 'operations') {
        throw new Error('shipment_report_handover_role_invalid');
    }

    rejectIfActionPayloadHasFields(payload, 'shipment_action_field_not_allowed');

    const shipment = await shipmentsRepository.findById(shipmentId);
    if (!shipment) {
        throw new Error('shipment_not_found');
    }

    if (!hasAccountStanding(shipment, account._id)) {
        throw new Error('shipment_event_no_standing');
    }

    if (!isReportHandoverEligible(shipment, account._id)) {
        throw new Error('shipment_report_handover_not_eligible');
    }

    // Resolve the downstream target from the same helper the route_chain
    // advancement uses. The event's `to_holder.account_id` MUST be the
    // exact same hop the route_chain will activate — divergence here
    // would let the recorded `transferred` event point at one account
    // while route_chain activates another. (`isReportHandoverEligible`
    // already requires this target to exist; the throw is defense in
    // depth and surfaces the action's own error key.)
    const target = findReportHandoverDownstreamTarget(shipment);
    if (!target) {
        throw new Error('shipment_report_handover_not_eligible');
    }
    const downstreamAccountId = target.nextPendingHop && target.nextPendingHop.account_id;
    if (!downstreamAccountId) {
        throw new Error('shipment_report_handover_not_eligible');
    }

    const fromHolder = buildHolderSnapshotOrThrow(
        shipment.current_holder,
        'shipment_report_handover_not_eligible'
    );
    const toHolder = {
        holder_type: 'account',
        account_id: String(downstreamAccountId),
    };

    // Pre-compute the route_chain advancement. The helper is idempotent —
    // once the active hop is marked completed and the next pending hop is
    // activated, re-applying produces the same shape. Persisting INSIDE
    // the recordShipmentEvent transaction guarantees the event/projection/
    // route_chain commit together. Both the `to_holder` above and the
    // hop activation below come from `findReportHandoverDownstreamTarget`
    // — they cannot disagree.
    const advanced = applyReportHandoverAdvance(shipment.route_chain);

    return module.exports.recordShipmentEvent(
        shipmentId,
        {
            event_type: 'transferred',
            from_holder: fromHolder,
            to_holder: toHolder,
        },
        {
            account,
            user,
            initiated_by_user_id,
            afterProjectionWrite: async ({ session }) => {
                if (!advanced.advanced) return;
                await shipmentsRepository.updateShipmentRouteChain(
                    shipmentId,
                    advanced.hops,
                    { session }
                );
            },
        }
    );
}

// Off-platform partner handoff action. Records a `transferred` event
// whose `to_holder` is the typed partner hop's partner. The target
// partner is derived server-side from the route's next pending
// `partner` hop via the route-plan rules module — clients never select
// a partner at action time. Partner hops grant no Shanoo account
// standing of their own; the eligibility predicate enforces
// admin/operations OR driver-as-current-holder.
//
// Route_chain advancement:
//   - The matching pending partner hop moves to `active`; any active
//     sender hop on the chain moves to `completed`. The advancement
//     is pre-computed and committed via `afterProjectionWrite` so
//     event / projection / route_chain land in the same transaction.
//
// current_account_id rule:
//   - Not moved. Partner to_holder is non-account, so the projection's
//     applyAccountResponsibility is a no-op. Status stays `in_transit`.
async function performTransferToPartnerAction(shipmentId, payload, context = {}) {
    if (!shipmentId) {
        throw new Error('shipment_event_payload_invalid');
    }

    const account = context.account;
    const user = context.user;
    const userRoles = context.userRoles;
    const activeMembership = context.activeMembership;
    const initiated_by_user_id = context.initiated_by_user_id || user?.user_id;

    if (!account || !account._id) {
        throw new Error('shipment_event_no_standing');
    }
    if (!initiated_by_user_id) {
        throw new Error('shipment_event_payload_invalid');
    }

    const role = activeMembership?.role;
    if (role !== 'admin' && role !== 'operations' && role !== 'driver') {
        throw new Error('shipment_transfer_to_partner_role_invalid');
    }

    rejectIfActionPayloadHasFields(payload, 'shipment_action_field_not_allowed');

    const shipment = await shipmentsRepository.findById(shipmentId);
    if (!shipment) {
        throw new Error('shipment_not_found');
    }

    if (!hasAccountStanding(shipment, account._id)) {
        throw new Error('shipment_event_no_standing');
    }

    if (!isTransferToPartnerEligible(shipment, account._id)) {
        throw new Error('shipment_transfer_to_partner_not_eligible');
    }

    if (role === 'driver') {
        // Driver may submit only when they ARE the current holder AND
        // hold an active driver role in the active account. The resolver
        // gates visibility, but the orchestrator re-checks so a crafted
        // submit by a driver without active membership or who isn't the
        // current holder cannot sneak past.
        // Slice 6B review fix: align the POST with the detail/scanner
        // resolvers; without this, a driver whose role was deactivated
        // could still submit successfully (Parity Law 2 / endpoint
        // safety).
        if (!hasActiveDriverRoleInAccount(userRoles, user.user_id, String(account._id))) {
            throw new Error('shipment_transfer_to_partner_not_eligible');
        }
        const holderUserId = shipment.current_holder?.user_id
            ? String(shipment.current_holder.user_id)
            : null;
        const actorUserId = String(user.user_id);
        if (!holderUserId || holderUserId !== actorUserId) {
            throw new Error('shipment_transfer_to_partner_not_eligible');
        }
    }

    const fromHolder = buildHolderSnapshotOrThrow(
        shipment.current_holder,
        'shipment_transfer_to_partner_not_eligible'
    );

    // Derive the target from the route_chain's next typed `partner`
    // hop. The eligibility predicate already enforced this exists;
    // re-deriving here keeps the contract local to readers of this
    // function and surfaces drift as a hard reject.
    const targetPartnerId = getExpectedPartnerReceiverId(shipment);
    if (!targetPartnerId) {
        throw new Error('shipment_transfer_to_partner_not_eligible');
    }
    const toHolder = {
        holder_type: 'partner',
        partner_id: String(targetPartnerId),
    };

    // Pre-compute the typed partner-hop advancement so the event,
    // projection, and route_chain write commit together inside the
    // recordShipmentEvent transaction. The advancement is idempotent —
    // re-applying the same args after a successful run is a no-op —
    // so withTransaction retries re-run safely.
    const advancedRouteChain = advanceTransferToPartner(shipment.route_chain, {
        partnerId: String(targetPartnerId),
    });

    return module.exports.recordShipmentEvent(
        shipmentId,
        {
            event_type: 'transferred',
            from_holder: fromHolder,
            to_holder: toHolder,
        },
        {
            account,
            user,
            initiated_by_user_id,
            afterProjectionWrite: async ({ session }) => {
                await shipmentsRepository.updateShipmentRouteChain(
                    shipmentId,
                    advancedRouteChain.hops,
                    { session }
                );
            },
        }
    );
}

// Custody-handoff dispatch action. Records a `transferred` event whose
// `to_holder` is the dispatched driver. Status stays `in_transit` and
// `current_holder` becomes the driver. Backend confirmation derivation
// produces `'reported'` for admin/ops (the actor is not the receiving-
// side driver) and `'confirmed'` for a driver picking up custody for
// themselves (the actor IS the receiving-side driver).
//
// Strict non-mutation rules:
//   - route_chain is NOT touched (dispatch is a custody change inside
//     the current account, not a route advancement).
//   - current_account_id is NOT moved by this action — the driver
//     to_holder is non-account, so projection's
//     applyAccountResponsibility is a no-op for it.
//
// Authority and gating rules:
//   - admin/operations: supply `driver_user_id` for an active driver in
//     the controlling account. If the active account has an active
//     route_chain hop, that hop's received_at MUST be set — admin/ops
//     cannot dispatch on top of an unconfirmed receipt; the receiver
//     should run receive_from_account first. The cascade ranks
//     receive_from_account ahead, so this is also defense-in-depth at
//     the orchestrator.
//   - driver: pick up custody for themselves. Body may be empty; if
//     `driver_user_id` is supplied it MUST equal the authenticated user.
//     The driver's authority is their active driver role on the
//     controlling account — the no-reliance rule (no `received_at`
//     dependency on admin/ops).
//   - re-dispatch is rejected when the shipment is already driver-held;
//     driver-to-driver custody movement is not within this action's
//     scope (Slice 4's `take_over_delivery`).
async function performDispatchToDriverAction(shipmentId, payload, context = {}) {
    if (!shipmentId) {
        throw new Error('shipment_event_payload_invalid');
    }

    const account = context.account;
    const user = context.user;
    const userRoles = context.userRoles;
    const activeMembership = context.activeMembership;
    const initiated_by_user_id = context.initiated_by_user_id || user?.user_id;

    if (!account || !account._id) {
        throw new Error('shipment_event_no_standing');
    }
    if (!initiated_by_user_id) {
        throw new Error('shipment_event_payload_invalid');
    }

    const role = activeMembership?.role;
    if (role !== 'admin' && role !== 'operations' && role !== 'driver') {
        throw new Error('shipment_dispatch_to_driver_role_invalid');
    }

    const shipment = await shipmentsRepository.findById(shipmentId);
    if (!shipment) {
        throw new Error('shipment_not_found');
    }

    if (!hasAccountStanding(shipment, account._id)) {
        throw new Error('shipment_event_no_standing');
    }

    if (!isDispatchToDriverEligibleCommon(shipment, account._id)) {
        throw new Error('shipment_dispatch_to_driver_not_eligible');
    }

    const controllingAccountId = String(account._id);

    let effectiveDriverUserId;
    if (role === 'admin' || role === 'operations') {
        // Admin/ops accepted-custody check. Eligibility predicate covers
        // the same rule, but re-asserting at the orchestrator makes the
        // failure mode explicit and gives the test a stable error key.
        const ownActiveHop = findActiveHopForAccount(shipment, controllingAccountId);
        if (ownActiveHop && !ownActiveHop.received_at) {
            throw new Error('shipment_dispatch_to_driver_not_eligible');
        }

        const supplied = payload && typeof payload === 'object' ? payload.driver_user_id : null;
        if (!supplied) {
            throw new Error('shipment_dispatch_driver_user_id_required');
        }
        const driverMembership = await userRolesRepository.findUserRole({
            user_id: supplied,
            account_id: controllingAccountId,
            role: 'driver',
        });
        if (!driverMembership) {
            throw new Error('shipment_dispatch_driver_invalid');
        }
        effectiveDriverUserId = String(supplied);
    } else {
        // Driver self-pickup. Drivers cannot dispatch another driver via
        // this endpoint: any supplied driver_user_id that does not match
        // the authenticated user is rejected, and the authenticated user
        // is always the actor. The active driver role on the controlling
        // account is the driver's authority — independent of admin/ops
        // confirming receipt (no-reliance rule).
        const supplied = payload && typeof payload === 'object' ? payload.driver_user_id : null;
        if (supplied && String(supplied) !== String(user.user_id)) {
            throw new Error('shipment_dispatch_driver_invalid');
        }
        if (!hasActiveDriverRoleInAccount(userRoles, user.user_id, controllingAccountId)) {
            throw new Error('shipment_dispatch_driver_invalid');
        }
        effectiveDriverUserId = String(user.user_id);
    }

    // Build the v3 event command server-side. The portal never
    // constructs raw from_holder / to_holder snapshots.
    const fromHolder = (() => {
        const ch = shipment.current_holder;
        if (!ch) {
            throw new Error('shipment_dispatch_to_driver_not_eligible');
        }
        const snap = { holder_type: ch.holder_type };
        if (ch.account_id) snap.account_id = String(ch.account_id);
        if (ch.location_id) snap.location_id = String(ch.location_id);
        if (ch.partner_id) snap.partner_id = String(ch.partner_id);
        if (ch.contact_id) snap.contact_id = String(ch.contact_id);
        if (ch.user_id) snap.user_id = String(ch.user_id);
        return snap;
    })();

    const toHolder = {
        holder_type: 'driver',
        user_id: effectiveDriverUserId,
    };

    // `transferred` event preserves `in_transit` outside the
    // PRESERVE_ON_TRANSFERRED set (see projection's applyTransferred),
    // updates `current_holder` to the dispatched driver, and leaves
    // `current_account_id` untouched (driver to_holder is non-account so
    // applyAccountResponsibility is a no-op). No route_chain mutation.
    const dispatchResult = await module.exports.recordShipmentEvent(
        shipmentId,
        {
            event_type: 'transferred',
            from_holder: fromHolder,
            to_holder: toHolder,
        },
        { account, user, initiated_by_user_id }
    );

    // Active-run dispatch fanout. Mirrors the active-run pickup
    // fanout in `performPickupAction`: when the dispatched driver is
    // the authenticated actor AND they already have a live delivery
    // run for `(active account, driver_user_id)` AND the resulting
    // shipment shape satisfies `isStartDeliveryRunShipmentEligible`,
    // record `out_for_delivery` immediately so the just-claimed
    // shipment does not get stuck `in_transit` with a hidden
    // Start Delivery Run card. Admin/ops dispatch never triggers the
    // fanout because admin/ops do not carry their own delivery runs.
    //
    // Constraints (identical to the pickup fanout):
    //   - driver actor only;
    //   - missing or expired run preserves current behavior (no
    //     fanout, no lazy end);
    //   - `isStartDeliveryRunShipmentEligible` is evaluated against
    //     the RELOADED shipment so the post-projection
    //     `current_status: 'in_transit'` / `current_holder = driver`
    //     fields are the inputs;
    //   - the `out_for_delivery` event payload mirrors
    //     `performStartDeliveryRunAction` exactly;
    //   - no per-shipment `start_delivery_run` next_action;
    //   - no `afterProjectionWrite` hook, no compatibility shim.
    if (role !== 'driver') {
        return dispatchResult;
    }

    const reloaded = await shipmentsRepository.findById(shipmentId);
    if (!reloaded) {
        return dispatchResult;
    }
    const skipReason = isStartDeliveryRunShipmentEligible(
        reloaded,
        controllingAccountId,
        effectiveDriverUserId,
    );
    if (skipReason) {
        return dispatchResult;
    }
    const run = await deliveryRunsRepository.findCurrentRunByDriverAccount({
        account_id: controllingAccountId,
        driver_user_id: effectiveDriverUserId,
    });
    if (!isLiveDeliveryRun(run)) {
        return dispatchResult;
    }

    const fanoutFromHolder = (() => {
        const ch = reloaded.current_holder;
        const snap = { holder_type: ch.holder_type };
        if (ch.user_id) snap.user_id = String(ch.user_id);
        return snap;
    })();
    const fanoutToHolder = { holder_type: 'driver', user_id: effectiveDriverUserId };

    return module.exports.recordShipmentEvent(
        shipmentId,
        {
            event_type: 'out_for_delivery',
            from_holder: fanoutFromHolder,
            to_holder: fanoutToHolder,
        },
        { account, user, initiated_by_user_id }
    );
}

// =====================================================================
// Slice 4 of the Delivery Run lifecycle correction — take_over_delivery
// =====================================================================
//
// Driver-to-driver custody takeover during the recipient-facing
// delivery phase. Driver B in the same controlling account scans an
// `out_for_delivery` shipment held by Driver A and takes physical
// custody. The shipment's `current_status` stays `out_for_delivery`
// (preserved by `applyTransferred`'s `PRESERVE_ON_TRANSFERRED` set);
// only `current_holder` changes.
//
// What this slice does NOT do:
//   - it is NOT admin dispatch (that's Slice 1's `dispatch_to_driver`);
//   - it is NOT origin last-mile handoff (Slice 5);
//   - it is NOT route-chain cleanup (no `afterProjectionWrite` hook);
//   - it does NOT change `current_account_id` (driver to_holder is
//     non-account; `applyAccountResponsibility` is a no-op);
//   - it is NOT exposed as a broad portal/detail `next_action` —
//     surfaces only via scanner for the eligible scanning driver.
//
// Active-run rule: takeover does NOT require the actor to have an
// active delivery run. The Slice 2 confirm-delivery run gate is on
// `performConfirmDeliveryAction`'s driver branch only — it remains
// untouched, so the new holder still needs an active, non-expired
// delivery run to confirm delivery once they take custody.
function isTakeOverDeliveryEligible(shipment, accountId, userId) {
    if (!shipment || !accountId || !userId) return false;
    if (shipment.current_status !== 'out_for_delivery') return false;
    if (!isCurrentControllingAccount(shipment, accountId)) return false;

    const holder = shipment.current_holder;
    if (!holder || holder.holder_type !== 'driver') return false;
    if (!holder.user_id) return false;
    // Mutual-exclusion with `confirm_delivery`'s scanner branch: when
    // the current holder IS the authenticated driver, takeover is a
    // no-op shape and must surface as null so the cascade falls back
    // to the existing `confirm_delivery` resolution.
    if (String(holder.user_id) === String(userId)) return false;
    return true;
}

// Scanner driver-only resolver for `take_over_delivery`. Mirrors the
// confirm-delivery scanner pattern (informational preflight; the
// action endpoint re-validates everything on submit). Status branch
// in `resolveScannerAction` is unchanged at `out_for_delivery`: when
// the scanning driver IS the current holder, the existing
// confirm-delivery scanner descriptor wins; when the driver is a
// different active driver in the controlling account, the takeover
// descriptor surfaces.
function resolveScannerTakeOverDeliveryAction(result, context) {
    const shipment = result?.shipment;
    if (!shipment) return null;

    const account = context.account;
    const user = context.user;
    const userRoles = context.userRoles;
    const activeMembership = context.activeMembership;
    const locale = context.locale;

    if (activeMembership?.role !== 'driver') return null;
    if (!hasAccountStanding(shipment, account._id)) return null;
    if (!isTakeOverDeliveryEligible(shipment, account._id, user.user_id)) return null;
    if (!hasActiveDriverRoleInAccount(userRoles, user.user_id, String(account._id))) return null;

    const shipmentId = shipment._id ? String(shipment._id) : null;
    if (!shipmentId) return null;

    return {
        key: 'take_over_delivery',
        label: mapReadableMessage(messageKeys.shipmentAction.takeOverDelivery, locale),
        screen: 'confirm',
        method: 'POST',
        endpoint: `/shipments/${shipmentId}/actions/take-over-delivery`,
    };
}

async function performTakeOverDeliveryAction(shipmentId, payload, context = {}) {
    if (!shipmentId) {
        throw new Error('shipment_event_payload_invalid');
    }

    const account = context.account;
    const user = context.user;
    const userRoles = context.userRoles;
    const activeMembership = context.activeMembership;
    const initiated_by_user_id = context.initiated_by_user_id || user?.user_id;

    if (!account || !account._id) {
        throw new Error('shipment_event_no_standing');
    }
    if (!user || !user.user_id) {
        throw new Error('shipment_event_payload_invalid');
    }
    if (!initiated_by_user_id) {
        throw new Error('shipment_event_payload_invalid');
    }

    const role = activeMembership?.role;
    if (role !== 'driver') {
        throw new Error('shipment_take_over_delivery_role_invalid');
    }

    rejectIfActionPayloadHasFields(payload, 'shipment_action_field_not_allowed');

    const shipment = await shipmentsRepository.findById(shipmentId);
    if (!shipment) {
        throw new Error('shipment_not_found');
    }

    if (!hasAccountStanding(shipment, account._id)) {
        throw new Error('shipment_event_no_standing');
    }

    if (!isTakeOverDeliveryEligible(shipment, account._id, user.user_id)) {
        throw new Error('shipment_take_over_delivery_not_eligible');
    }

    const controllingAccountId = String(account._id);
    if (!hasActiveDriverRoleInAccount(userRoles, user.user_id, controllingAccountId)) {
        throw new Error('shipment_take_over_delivery_not_eligible');
    }

    // Build the v3 event command server-side. `from_holder` is the
    // current driver holder (the previous custodian); `to_holder` is
    // the authenticated driver (the new custodian).
    const fromHolder = buildHolderSnapshotOrThrow(
        shipment.current_holder,
        'shipment_take_over_delivery_not_eligible'
    );
    const toHolder = {
        holder_type: 'driver',
        user_id: String(user.user_id),
    };

    // `transferred` event with prev.current_status === 'out_for_delivery'
    // is preserved by projection's `applyTransferred` (see
    // PRESERVE_ON_TRANSFERRED) — status stays `out_for_delivery` and
    // only `current_holder` advances. `current_account_id` is
    // untouched (driver to_holder is non-account, so
    // applyAccountResponsibility is a no-op). No route_chain mutation;
    // no afterProjectionWrite hook is passed.
    return module.exports.recordShipmentEvent(
        shipmentId,
        {
            event_type: 'transferred',
            from_holder: fromHolder,
            to_holder: toHolder,
        },
        { account, user, initiated_by_user_id }
    );
}

// =====================================================================
// Slice 5 of the Delivery Run lifecycle correction —
//   origin_last_mile_handoff
// =====================================================================
//
// Origin-account final-mile reclaim. The shipment origin account takes
// custody back from a non-origin current controller through a
// scanner-only driver action. This is a supported lifecycle process,
// not an emergency override and not a generic any-account takeover.
//
// What this slice does NOT do:
//   - it is NOT same-account driver-to-driver takeover (Slice 4 owns
//     `take_over_delivery`); origin reclaim's mutual exclusion with
//     Slice 4 is enforced at the predicate level (Slice 4 requires
//     active account = current controller; Slice 5 requires active
//     account = origin AND origin ≠ current controller);
//   - it is NOT admin/ops portal override (driver scanner-only in v1);
//   - it is NOT exposed via `resolveShipmentNextAction` (no broad
//     detail-view surface; mirrors Slice 4's scanner-only pattern);
//   - it does NOT mutate route_chain for shapes the audit defers
//     (pending downstream hop, active+received_at-null hop,
//     collection-location). Those are rejected with the existing
//     `_not_eligible` key — cancel-with-reason / supersede /
//     revoke-standing design is deferred per the Slice 5 audit.
//
// The audit-approved safe v1 reclaim shapes are:
//   - empty `route_chain.hops`;
//   - all hops are completed/cancelled;
//   - prior controller has an `active` hop with `received_at` SET and
//     no pending downstream hop — the hop is completed by
//     `applyOriginReclaimRouteChain`, preserving `received_at` for
//     audit. No other hops are touched.
//
// Account-responsibility snap: projection's
// `applyAccountResponsibility` only acts on `account` to_holders. The
// `transferred` event here records `to_holder = { holder_type:
// 'driver', user_id: <origin driver> }`, so projection alone leaves
// `current_account_id` unchanged. The orchestrator runs the snap via
// `afterProjectionWrite` → `updateShipmentCurrentAccountId` inside the
// same Mongo session as the event append. The optional route_chain
// completion happens in the same hook.
//
// Slice 2 confirm-delivery run gate is NOT consulted here. Origin
// reclaim does NOT require an active delivery run; once custody
// returns to origin, the new (origin) holder still needs an active
// non-expired delivery run to confirm delivery — Slice 2's gate is
// driver-branch only on `performConfirmDeliveryAction` and remains
// untouched.
function isOriginLastMileHandoffEligible(shipment, accountId, userId) {
    if (!shipment || !accountId || !userId) return false;
    if (shipment.delivery_type !== 'to_address') return false;
    const status = String(shipment.current_status);
    if (status !== 'in_transit' && status !== 'out_for_delivery') return false;

    // Active account context MUST be the shipment origin. The actor's
    // active membership is the audit anchor: a multi-account driver
    // who is also a member of the current controller account must
    // pick the origin account before invoking this action.
    const originAccountId = shipment.origin_account_id ? String(shipment.origin_account_id) : null;
    if (!originAccountId) return false;
    if (String(accountId) !== originAccountId) return false;

    // Slice 5 v1 is cross-account reclaim only. When origin IS the
    // current controller, the right surface is whatever the
    // current-controller cascade already provides (Slice 4 takeover
    // for driver-to-driver inside the origin account, or the existing
    // confirm/dispatch/transfer surfaces). This guard preserves the
    // mutual-exclusion contract with Slice 4.
    const currentControllerId = shipment.current_account_id ? String(shipment.current_account_id) : null;
    if (currentControllerId && currentControllerId === originAccountId) return false;

    // No-op guard: the authenticated origin driver is already holding
    // the parcel.
    const holder = shipment.current_holder;
    if (holder && holder.holder_type === 'driver' && holder.user_id) {
        if (String(holder.user_id) === String(userId)) return false;
    }
    // Defensive: terminal `recipient` holder is impossible at the
    // allowed statuses (recipient appears with `delivered`), but the
    // explicit clause survives fixture drift.
    if (holder && holder.holder_type === 'recipient') return false;

    // Route-chain responsibility — Slice 5 v1 audit-approved shapes:
    //   - no pending downstream hop (cancel-with-reason design
    //     deferred);
    //   - NO active+received_at-null hop ANYWHERE in the chain
    //     (supersede design deferred). Fail-closed: even a malformed
    //     route_chain whose active-unresolved hop belongs to an
    //     account that is not `current_account_id` must defer. Slice 5
    //     does not handle stuck-receipt cleanup; route_chain repair
    //     is a deliberate follow-up slice.
    //   - empty hops, completed/cancelled-only hops, OR the previous
    //     controller's `active+received_at` hop with nothing pending
    //     downstream are all admitted.
    if (getExpectedRouteReceiverAccountId(shipment) !== null) return false;
    if (hasActiveUnresolvedHop(shipment)) return false;
    return true;
}

// Scanner driver-only resolver for `origin_last_mile_handoff`. Mirrors
// the Slice 4 takeover pattern: informational preflight; the action
// endpoint re-validates everything on submit. Surfaces only when the
// active membership role is driver, the actor has an active driver
// role on `origin_account_id`, and the predicate above is satisfied.
function resolveScannerOriginLastMileHandoffAction(result, context) {
    const shipment = result?.shipment;
    if (!shipment) return null;

    const account = context.account;
    const user = context.user;
    const userRoles = context.userRoles;
    const activeMembership = context.activeMembership;
    const locale = context.locale;

    if (activeMembership?.role !== 'driver') return null;
    if (!account || !account._id || !user || !user.user_id) return null;
    if (!hasAccountStanding(shipment, account._id)) return null;
    if (!isOriginLastMileHandoffEligible(shipment, account._id, user.user_id)) return null;
    // The active membership account IS the origin (predicate just
    // checked it equals shipment.origin_account_id), so the driver
    // role check is rooted on the same account_id.
    if (!hasActiveDriverRoleInAccount(userRoles, user.user_id, String(account._id))) return null;

    const shipmentId = shipment._id ? String(shipment._id) : null;
    if (!shipmentId) return null;

    return {
        key: 'origin_last_mile_handoff',
        label: mapReadableMessage(messageKeys.shipmentAction.acceptLastMileHandoff, locale),
        screen: 'confirm',
        method: 'POST',
        endpoint: `/shipments/${shipmentId}/actions/origin-last-mile-handoff`,
    };
}

async function performOriginLastMileHandoffAction(shipmentId, payload, context = {}) {
    if (!shipmentId) {
        throw new Error('shipment_event_payload_invalid');
    }

    const account = context.account;
    const user = context.user;
    const userRoles = context.userRoles;
    const activeMembership = context.activeMembership;
    const initiated_by_user_id = context.initiated_by_user_id || user?.user_id;

    if (!account || !account._id) {
        throw new Error('shipment_event_no_standing');
    }
    if (!user || !user.user_id) {
        throw new Error('shipment_event_payload_invalid');
    }
    if (!initiated_by_user_id) {
        throw new Error('shipment_event_payload_invalid');
    }

    const role = activeMembership?.role;
    if (role !== 'driver') {
        throw new Error('shipment_origin_last_mile_handoff_role_invalid');
    }

    rejectIfActionPayloadHasFields(payload, 'shipment_action_field_not_allowed');

    const shipment = await shipmentsRepository.findById(shipmentId);
    if (!shipment) {
        throw new Error('shipment_not_found');
    }

    if (!hasAccountStanding(shipment, account._id)) {
        throw new Error('shipment_event_no_standing');
    }

    if (!isOriginLastMileHandoffEligible(shipment, account._id, user.user_id)) {
        throw new Error('shipment_origin_last_mile_handoff_not_eligible');
    }

    const originAccountId = String(shipment.origin_account_id);
    if (!hasActiveDriverRoleInAccount(userRoles, user.user_id, originAccountId)) {
        throw new Error('shipment_origin_last_mile_handoff_not_eligible');
    }

    // Build the v3 event command server-side. `from_holder` is the
    // current holder snapshot (the previous custodian — partner,
    // account, location, or another driver). `to_holder` is the
    // authenticated origin driver.
    const fromHolder = buildHolderSnapshotOrThrow(
        shipment.current_holder,
        'shipment_origin_last_mile_handoff_not_eligible'
    );
    const toHolder = {
        holder_type: 'driver',
        user_id: String(user.user_id),
    };

    // Compute the optional route_chain mutation BEFORE recording so
    // the afterProjectionWrite hook is a pure write. The helper is a
    // no-op pass-through for empty hops / completed-or-cancelled-only
    // shapes; it only mutates when the previous controller has an
    // active+received_at hop.
    const previousControllerId = shipment.current_account_id
        ? String(shipment.current_account_id)
        : null;
    const reclaim = applyOriginReclaimRouteChain(shipment.route_chain, {
        previousControllerAccountId: previousControllerId,
    });

    const recorded = await module.exports.recordShipmentEvent(
        shipmentId,
        {
            event_type: 'transferred',
            from_holder: fromHolder,
            to_holder: toHolder,
        },
        {
            account,
            user,
            initiated_by_user_id,
            // The account-responsibility snap is the central
            // Slice 5 invariant: projection alone leaves
            // `current_account_id` unchanged for driver to_holders,
            // so the orchestrator must write it explicitly inside
            // the event-recording transaction.
            afterProjectionWrite: async ({ session }) => {
                if (reclaim.mutated) {
                    await shipmentsRepository.updateShipmentRouteChain(
                        shipmentId,
                        reclaim.hops,
                        { session }
                    );
                }
                await shipmentsRepository.updateShipmentCurrentAccountId(
                    shipmentId,
                    originAccountId,
                    { session }
                );
            },
        }
    );

    // `recordShipmentEvent` returns the projection it computed and
    // persisted via `updateShipmentProjection` — that pre-hook
    // projection still carries the previous controller because
    // projection's `applyAccountResponsibility` is a no-op for driver
    // `to_holder`s. The afterProjectionWrite hook above corrected the
    // persisted `current_account_id` to origin in the same Mongo
    // session, but the in-memory projection object the API returns
    // would otherwise be stale by exactly one field. Patch it here so
    // the action response reflects the final post-hook truth (route
    // chain plus account snap). No projection-engine change required.
    if (recorded && recorded.projection) {
        recorded.projection = {
            ...recorded.projection,
            current_account_id: originAccountId,
        };
    }
    return recorded;
}

// =====================================================================
// Slice 2 of the Delivery Run lifecycle correction — start_delivery_run
// =====================================================================
//
// Route-level driver action. Creates / reuses an active delivery run
// for the (active account, authenticated driver) pair, then fans out
// the existing `out_for_delivery` event to every eligible held
// shipment. Slice 2 deliberately keeps the run-model minimal: there is
// no per-shipment `delivery_run_id`, no shipment-run membership table,
// no manifest. The run state's only role is to gate Confirm Delivery
// (a driver who has not started a run cannot confirm).
//
// Per-shipment eligibility for the fan-out:
//   - shipment is `in_transit`;
//   - active account is `current_account_id` (no cross-account batch);
//   - shipment current_holder is the authenticated driver;
//   - shipment is `delivery_type === 'to_address'` (collection_location
//     uses `transfer_to_location` then `confirm_collection`, not the
//     last-mile run);
//   - no pending downstream account hop / partner-handoff / planned
//     location-dropoff (those would normally surface a different
//     action; the run must NOT silently override them — skip with an
//     explicit reason instead);
//   - no collection-location collection state.
//
// Slice 2 does NOT mutate `route_chain`, does NOT close/cancel/
// supersede route hops, and does NOT block the whole run because one
// shipment is skipped. Skipped shipments come back with a typed reason
// so the client can surface them per item.
const START_DELIVERY_RUN_SKIP_REASONS = Object.freeze({
    NOT_HELD_BY_ACTOR: 'not_held_by_actor',
    NOT_TO_ADDRESS: 'not_to_address',
    PENDING_ACCOUNT_HANDOFF: 'pending_account_handoff',
    PENDING_PARTNER_HANDOFF: 'pending_partner_handoff',
    PENDING_LOCATION_DROPOFF: 'pending_location_dropoff',
    COLLECTION_LOCATION_STATE: 'collection_location_state',
});

// True when the route_chain carries a non-cancelled `partner` hop —
// either pending (pre-handoff) or active (post-handoff, awaiting the
// outcome report). Single source for "this shipment is partner-routed"
// decisions in `isStartDeliveryRunShipmentEligible`,
// `classifyDriverWorkspaceTask`, and `buildDropOffTargetDisplay`. Typed
// partner hops are the only routing truth.
function hasNonCancelledPartnerHop(shipment) {
    const hops = (shipment && shipment.route_chain && Array.isArray(shipment.route_chain.hops))
        ? shipment.route_chain.hops
        : [];
    for (const hop of hops) {
        if (!hop || hop.type !== ROUTE_HOP_TYPE_PARTNER) continue;
        if (hop.status === 'cancelled') continue;
        return true;
    }
    return false;
}

// True when the supplied partner_id matches an `active` (post-handoff)
// `partner` hop on the route_chain. Used by the post-handoff partner
// outcome report path to confirm `current_holder.partner_id` is backed
// by the route plan, not an orphaned custody snapshot.
function isPartnerHolderBackedByActiveRouteHop(shipment, partnerId) {
    if (!shipment || !partnerId) return false;
    const hops = (shipment.route_chain && Array.isArray(shipment.route_chain.hops))
        ? shipment.route_chain.hops
        : [];
    for (const hop of hops) {
        if (!hop || hop.type !== ROUTE_HOP_TYPE_PARTNER) continue;
        if (hop.status !== 'active') continue;
        if (String(hop.partner_id) !== String(partnerId)) continue;
        return true;
    }
    return false;
}

// Returns `null` when the shipment is eligible to move to
// out_for_delivery, otherwise a typed skip reason from
// START_DELIVERY_RUN_SKIP_REASONS. The query in
// `listShipmentsHeldByDriver` already filters by status / account /
// holder, but we re-check those here so the predicate is callable
// against any shipment fixture in tests and so the skip-with-reason
// payload remains symmetric with the orchestrator's defensive guards.
function isStartDeliveryRunShipmentEligible(shipment, accountId, driverUserId) {
    if (!shipment) {
        return START_DELIVERY_RUN_SKIP_REASONS.NOT_HELD_BY_ACTOR;
    }
    const accountIdStr = String(accountId);
    const driverIdStr = String(driverUserId);

    const holderType = shipment.current_holder?.holder_type;
    const holderUserId = shipment.current_holder?.user_id
        ? String(shipment.current_holder.user_id)
        : null;
    if (
        shipment.current_status !== 'in_transit'
        || holderType !== 'driver'
        || holderUserId !== driverIdStr
        || String(shipment.current_account_id || '') !== accountIdStr
    ) {
        return START_DELIVERY_RUN_SKIP_REASONS.NOT_HELD_BY_ACTOR;
    }

    if (shipment.delivery_type !== 'to_address') {
        return START_DELIVERY_RUN_SKIP_REASONS.NOT_TO_ADDRESS;
    }

    // Collection-location collection state shadows any in_transit dispatch
    // surface — defense-in-depth even though delivery_type !==
    // 'collection_location' usually rules this out.
    if (isCollectionLocationState(shipment, accountId)) {
        return START_DELIVERY_RUN_SKIP_REASONS.COLLECTION_LOCATION_STATE;
    }

    // Pending downstream account hop means `transfer_to_account` /
    // `report_handover` / `receive_from_account` should still own the
    // route step. We must not override that with a fake
    // out_for_delivery.
    if (getExpectedRouteReceiverAccountId(shipment) !== null) {
        return START_DELIVERY_RUN_SKIP_REASONS.PENDING_ACCOUNT_HANDOFF;
    }

    // Off-platform partner handoff is owned by `transfer_to_partner`.
    // A shipment whose route_chain carries a non-cancelled `partner`
    // hop is expected to be carried to that partner, not to the
    // recipient. Account-only routing continues to the recipient.
    if (hasNonCancelledPartnerHop(shipment)) {
        return START_DELIVERY_RUN_SKIP_REASONS.PENDING_PARTNER_HANDOFF;
    }

    // Planned dropoff/handoff stop is owned by `transfer_to_location`.
    // Either:
    //   - the first pending non-cancelled route hop is a typed
    //     `location` hop (`getExpectedLocationReceiver` returns non-null),
    //   - or `collection_location_id` is set (driver carries the
    //     shipment to a planned own-location collection point).
    if (
        getExpectedLocationReceiver(shipment) !== null
        || shipment.collection_location_id
    ) {
        return START_DELIVERY_RUN_SKIP_REASONS.PENDING_LOCATION_DROPOFF;
    }

    // Defense-in-depth: any pending non-cancelled hop strictly
    // downstream of the current route position must skip rather than
    // fan out to `out_for_delivery`. The route-plan rules module's
    // `hasDownstreamPendingHop` is the canonical authority on physical
    // route position; admin receipt pending on the current active hop
    // (`received_at: null`) is NOT a downstream physical step — driver
    // no-reliance lets the driver carry the parcel forward without
    // waiting for the admin audit.
    if (hasDownstreamPendingHop(shipment) === true) {
        return START_DELIVERY_RUN_SKIP_REASONS.PENDING_LOCATION_DROPOFF;
    }

    return null;
}

// Driver-held pre-run confirm-delivery visibility shape. The shipment
// already sits in the driver's `in_custody` workspace bucket and is
// exactly one user step (Start Delivery Run) away from emitting an
// enabled Confirm Delivery action — Start Run's fanout would move it
// to `out_for_delivery` and the existing OFD confirm-delivery shape
// would take over.
//
// The predicate is `isStartDeliveryRunShipmentEligible` verbatim:
// reusing the Start Run fanout candidate ensures Scan/Track only emit
// the disabled descriptor for shapes Start Run can actually advance.
// Submit authority is unchanged — `performConfirmDeliveryAction`
// still rejects every non-OFD shipment with
// `shipment_confirm_delivery_not_eligible`.
function isDriverHeldPreRunConfirmDeliveryShape(shipment, accountId, userId) {
    if (!shipment || !accountId || !userId) return false;
    return isStartDeliveryRunShipmentEligible(shipment, accountId, userId) === null;
}

// Find or create the active delivery run for (account, driver). The
// active-slot uniqueness invariant ("at most one non-ended row per
// pair") is enforced by the partial unique index on
// `delivery_runs`. The service composes that durable invariant with a
// tiny retry loop so that:
//
//   1. concurrent starts converge on a single active row (loser
//      catches E11000 and re-reads to find the winner's row);
//   2. an expired-but-not-ended row is ended lazily before the new
//      insert (otherwise the partial unique index would block the
//      fresh row).
//
// Both transitions are race-safe: insert is mediated by the unique
// index; the lazy end is mediated by a narrow `{_id, ended_at: null}`
// filter so a competing caller that already ended the row produces a
// no-op. `MAX_ENSURE_RUN_RETRIES` is generous — realistic concurrency
// on a single (account, driver) pair never collides more than twice.
// Scan / Track Action Parity Slice 2 (corrected) — every emitted
// next-action descriptor (detail and scanner) carries `enabled` and
// `disabled_reason`. The wrapper applies actionable defaults to any
// descriptor that does not already opt in to a disabled variant.
//
// `enabled === true` ⇔ submission is expected to succeed for this
// actor on this shipment given backend authority. The orchestrator
// remains the sole authority and re-checks every condition on POST.
// `enabled === false` is reserved for narrow shapes where every
// resolver precondition holds except for one user-recoverable gate
// (today: driver `confirm_delivery` with a missing or expired
// delivery run). Mobile renders the descriptor verbatim and never
// re-derives availability from status / holder / run / account.
function withAvailabilityDefaults(descriptor) {
    if (!descriptor) return null;
    return {
        ...descriptor,
        enabled: descriptor.enabled !== undefined ? descriptor.enabled : true,
        disabled_reason: descriptor.disabled_reason !== undefined
            ? descriptor.disabled_reason
            : null,
    };
}

// Backend-owned copy for the disabled `confirm_delivery` descriptor
// emitted by Scan / Track Action Parity Slice 2 (corrected) is
// localized through the shared message-key dictionary, not held as
// service-local English constants. The two run-gate reasons reuse
// existing dictionary entries so the disabled descriptor speaks with
// one voice and Translation Ownership Law 2 holds:
//
//   `messageKeys.validation.shipmentConfirmDeliveryRunRequired` →
//     `validation.shipment_confirm_delivery_run_required`
//   `messageKeys.validation.shipmentConfirmDeliveryRunExpired` →
//     `validation.shipment_confirm_delivery_run_expired`
//
// Both keys also back the `performConfirmDeliveryAction` orchestrator
// errors, so the disabled-descriptor copy and the POST-rejection copy
// stay in sync by construction.

// Pure liveness check shared by every read surface that decides
// whether a `delivery_runs` row counts as the driver's active run:
// workspace endpoint, Scan / Track confirm-delivery visibility gate,
// and `ensureActiveDeliveryRun`. Live ⇔ row exists, has a stamped
// `expires_at`, and that timestamp is strictly in the future. The
// helper performs no I/O and never mutates the row.
function isLiveDeliveryRun(run, now) {
    if (!run) return false;
    if (!run.expires_at) return false;
    const cutoff = now instanceof Date ? now : new Date();
    const expiresAt = run.expires_at instanceof Date
        ? run.expires_at
        : new Date(run.expires_at);
    if (Number.isNaN(expiresAt.getTime())) return false;
    return expiresAt.getTime() > cutoff.getTime();
}

// Read-only confirm-delivery driver run gate. The gate is consulted by:
//   - `resolveScannerConfirmDeliveryAction` via `context.confirmDeliveryDriverRunGate`;
//   - `resolveConfirmDeliveryNextAction` driver branch via the
//     same key threaded through `resolveShipmentNextAction`.
// It is computed once per request by the controllers (passing the
// fetched shipment) and threaded through resolver context so the
// resolvers stay synchronous and pure.
//
// Two shapes admit a driver `confirm_delivery` descriptor (and hence a
// gate read):
//   - OFD shape — `current_status === 'out_for_delivery'`, the full
//     `isConfirmDeliveryEligible` predicate, and the driver is the
//     current holder. Gate state determines `enabled`: live → enabled,
//     missing/expired → disabled with the gate-supplied
//     `disabled_reason`.
//   - Driver-held pre-run shape —
//     `isStartDeliveryRunShipmentEligible(...) === null`
//     (in_transit, driver-held, current-controller, to_address, no
//     partner, no collection_location, no pending downstream account
//     hop). The descriptor is always disabled with the start-delivery-run
//     reason; the gate is still consulted so the visibility surfaces
//     share one repo-read site.
//
// Returns:
//   - `null` when the request shape cannot produce a driver
//     `confirm_delivery` descriptor. In that case the helper does
//     **not** read `deliveryRunsRepository`. The cheap-check skip set:
//       * actor is not a driver;
//       * shipment is missing or matches neither the OFD nor the
//         driver-held pre-run shape;
//       * `current_holder.user_id` does not match the authenticated
//         user (driver-branch holder-self requirement);
//       * authenticated user does not have an active driver role on
//         the active account.
//     Unrelated scanner/detail flows (pickup, transfer-to-location,
//     take-over-delivery, origin-last-mile-handoff, admin/ops detail,
//     partner shipments, collection-location delivery, pending downstream
//     hops, terminal states) never depend on a delivery-run read.
//   - `{ live: true, missing: false, expired: false, run_id }` when a
//     live (non-expired, non-ended) run exists.
//   - `{ live: false, missing: true,  expired: false, disabled_reason }`
//     when no non-ended row exists.
//   - `{ live: false, missing: false, expired: true,  disabled_reason }`
//     when the non-ended row's `expires_at <= now`.
//
// Strict invariants:
//   - This helper MUST NOT call `endRunIfNotEnded` or any other
//     mutator. Lazy ending of expired rows is owned by
//     `ensureActiveDeliveryRun` (Start Delivery Run).
//   - This helper MUST NOT throw on a missing/expired row. The shape
//     above is the wire contract for visibility callers.
//   - This helper MUST NOT widen visibility: a missing or expired row
//     produces a non-live verdict. The orchestrator
//     (`performConfirmDeliveryAction`) re-checks the run on submit
//     and is the sole authority for the distinct
//     `shipment_confirm_delivery_run_required` /
//     `shipment_confirm_delivery_run_expired` errors.
async function loadDriverConfirmDeliveryRunGate({
    account,
    user,
    activeMembership,
    userRoles,
    shipment,
    now,
    locale,
} = {}) {
    // Cheap actor checks. Admin/operations and unauthenticated callers
    // never see driver `confirm_delivery`; skip the repo read.
    if (!activeMembership || activeMembership.role !== 'driver') return null;
    if (!account || !account._id) return null;
    if (!user || !user.user_id) return null;

    // Cheap shape checks. The gate only matters when the resolver could
    // emit driver `confirm_delivery`; mirror its preconditions exactly
    // so we never read the run repo for shapes the resolver would
    // reject anyway.
    if (!shipment) return null;
    const isOfdEligible = isConfirmDeliveryEligible(shipment, account._id);
    const isPreRunEligible = isDriverHeldPreRunConfirmDeliveryShape(
        shipment,
        account._id,
        user.user_id,
    );
    if (!isOfdEligible && !isPreRunEligible) return null;

    const holderUserId = shipment.current_holder?.user_id
        ? String(shipment.current_holder.user_id)
        : null;
    if (!holderUserId || holderUserId !== String(user.user_id)) return null;

    if (!hasActiveDriverRoleInAccount(userRoles, user.user_id, String(account._id))) {
        return null;
    }

    // Only after every cheap check passes do we touch the
    // delivery_runs repository. The read is a single
    // `findCurrentRunByDriverAccount` call — no mutator, no lazy end.
    const cutoff = now instanceof Date ? now : new Date();
    const run = await deliveryRunsRepository.findCurrentRunByDriverAccount({
        account_id: String(account._id),
        driver_user_id: String(user.user_id),
    });

    if (!run) {
        return {
            live: false,
            missing: true,
            expired: false,
            disabled_reason: mapReadableMessage(
                messageKeys.validation.shipmentConfirmDeliveryRunRequired,
                locale,
            ),
        };
    }
    if (!isLiveDeliveryRun(run, cutoff)) {
        return {
            live: false,
            missing: false,
            expired: true,
            disabled_reason: mapReadableMessage(
                messageKeys.validation.shipmentConfirmDeliveryRunExpired,
                locale,
            ),
        };
    }
    return {
        live: true,
        missing: false,
        expired: false,
        run_id: run._id ? String(run._id) : null,
    };
}

const MAX_ENSURE_RUN_RETRIES = 5;
async function ensureActiveDeliveryRun({ account, user, now }) {
    const accountId = String(account._id);
    const driverUserId = String(user.user_id);
    const cutoff = now instanceof Date ? now : new Date();

    for (let attempt = 0; attempt < MAX_ENSURE_RUN_RETRIES; attempt += 1) {
        const existing = await deliveryRunsRepository.findCurrentRunByDriverAccount({
            account_id: accountId,
            driver_user_id: driverUserId,
        });

        if (isLiveDeliveryRun(existing, cutoff)) {
            // Live active run — reuse.
            return { run: existing, created: false };
        }

        if (existing) {
            // Expired-but-not-ended row blocks the partial unique
            // index. End it lazily so the new insert can succeed.
            const expiryStamp = existing.expires_at instanceof Date
                ? existing.expires_at
                : cutoff;
            await deliveryRunsRepository.endRunIfNotEnded(existing._id, expiryStamp);
        }

        try {
            const run = await deliveryRunsRepository.createRun({
                account_id: accountId,
                driver_user_id: driverUserId,
                started_at: cutoff,
            });
            return { run, created: true };
        } catch (err) {
            if (deliveryRunsRepository.isDuplicateKeyError(err)) {
                // A competing request inserted the active row first
                // (or our lazy-end raced with another caller's
                // lazy-end + insert). Retry: the next read converges
                // on whichever row currently occupies the slot.
                continue;
            }
            throw err;
        }
    }

    // Race exhausted only if MAX_ENSURE_RUN_RETRIES concurrent
    // requests collided on the same (account, driver) — practically
    // impossible for a single driver. The not-eligible key is the
    // safest mapping (the route's role gate already proves the
    // driver is allowed; the failure here is operational, not
    // authorization). The catch path lets the controller surface a
    // 403 with a clean validation message.
    throw new Error('shipment_start_delivery_run_not_eligible');
}

function formatDeliveryRunEnvelope(run) {
    if (!run) return null;
    return {
        id: run._id ? String(run._id) : null,
        account_id: run.account_id ? String(run.account_id) : null,
        driver_user_id: run.driver_user_id ? String(run.driver_user_id) : null,
        started_at: run.started_at || null,
        expires_at: run.expires_at || null,
        ended_at: run.ended_at || null,
    };
}

async function performStartDeliveryRunAction(payload, context = {}) {
    const account = context.account;
    const user = context.user;
    const userRoles = context.userRoles;
    const activeMembership = context.activeMembership;
    const initiated_by_user_id = context.initiated_by_user_id || user?.user_id;

    if (!account || !account._id) {
        throw new Error('shipment_event_no_standing');
    }
    if (!user || !user.user_id) {
        throw new Error('shipment_event_payload_invalid');
    }
    if (!initiated_by_user_id) {
        throw new Error('shipment_event_payload_invalid');
    }

    const role = activeMembership?.role;
    if (role !== 'driver') {
        throw new Error('shipment_start_delivery_run_role_invalid');
    }

    const accountIdStr = String(account._id);
    if (!hasActiveDriverRoleInAccount(userRoles, user.user_id, accountIdStr)) {
        throw new Error('shipment_start_delivery_run_not_eligible');
    }

    // Reject hostile body fields. The route validator already rejects
    // these at the wire, but direct service callers (internal flows /
    // tests) cannot smuggle anything past the action either.
    rejectIfActionPayloadHasFields(payload, 'shipment_action_field_not_allowed');

    const driverUserIdStr = String(user.user_id);
    const heldShipments = await shipmentsRepository.listShipmentsHeldByDriver({
        account_id: accountIdStr,
        driver_user_id: driverUserIdStr,
    });

    // Find or create the active run BEFORE fanning out events. Confirm
    // Delivery's run gate reads this row, so the run must exist by the
    // time the per-shipment events land.
    const { run, created: runCreated } = await ensureActiveDeliveryRun({ account, user });

    const results = [];
    for (const shipment of heldShipments) {
        const skipReason = isStartDeliveryRunShipmentEligible(
            shipment,
            accountIdStr,
            driverUserIdStr
        );
        const shipmentId = shipment._id ? String(shipment._id) : null;
        if (skipReason) {
            results.push({
                shipment_id: shipmentId,
                status: 'skipped',
                reason: skipReason,
            });
            continue;
        }
        const fromHolder = (() => {
            const ch = shipment.current_holder;
            const snap = { holder_type: ch.holder_type };
            if (ch.user_id) snap.user_id = String(ch.user_id);
            return snap;
        })();
        const toHolder = { holder_type: 'driver', user_id: driverUserIdStr };
        try {
            const { event } = await module.exports.recordShipmentEvent(
                shipmentId,
                {
                    event_type: 'out_for_delivery',
                    from_holder: fromHolder,
                    to_holder: toHolder,
                },
                { account, user, initiated_by_user_id }
            );
            results.push({
                shipment_id: shipmentId,
                status: 'started',
                event_id: event && event._id ? String(event._id) : null,
            });
        } catch (error) {
            // One bad shipment must not block the rest of the run. Log
            // through the error message so callers can correlate.
            results.push({
                shipment_id: shipmentId,
                status: 'error',
                reason: error?.message || 'shipment_event_failed',
            });
        }
    }

    return {
        run: formatDeliveryRunEnvelope(run),
        run_created: runCreated,
        results,
    };
}

// =====================================================================
// Driver workspace read model
// =====================================================================
//
// Backend-owned read model for the mobile Track screen. Returns:
//   - `active_run`: the driver's current non-ended delivery run for
//     the active account if it exists AND is not expired; otherwise
//     `null`. Read-only — this endpoint MUST NOT lazy-end expired
//     runs (Start Delivery Run owns that transition);
//   - `buckets.in_custody` / `buckets.on_route`: shipments currently
//     held by the authenticated driver in the active account, split
//     by whether the driver has an active run. The buckets are
//     workspace UX containers, NOT new lifecycle statuses. A
//     shipment's `current_status` (in_transit / out_for_delivery)
//     and `delivery_type` are unchanged by which bucket it appears
//     in.
//
// Bucket assignment rule:
//   - `active_run === null` → every held shipment goes to `in_custody`;
//   - `active_run !== null` → every held shipment goes to `on_route`.
//
// Per-shipment task descriptor (workspace UX hint, not a lifecycle
// permission grant):
//   - `task.type`:
//     - `deliver` for `delivery_type === 'to_address'` with no typed
//       partner hop on the route, no collection_location_id, and no
//       pending downstream account hop (the recipient-delivery shape
//       Start Run fans out to `out_for_delivery`);
//     - `drop_off` for any other lifecycle-recognised handoff shape
//       (partner pre-handoff, planned location dropoff, pending
//       account hop, collection_location delivery type);
//     - `unknown` only when the shipment shape cannot be classified
//       confidently — never invent lifecycle permission.
//   - `task.enabled`:
//     - `deliver`: enabled when `active_run !== null` AND status is
//       `out_for_delivery`. The actual confirm-delivery active-run
//       gate lives in `performConfirmDeliveryAction`'s driver branch
//       and is unchanged by this endpoint.
//     - `drop_off`: enabled when `active_run !== null` (mobile UX
//       gate). Backend handoff endpoints (transfer_to_partner /
//       transfer_to_location / etc.) are NOT run-gated by this read
//       endpoint; they keep their own eligibility predicates.
//   - `task.disabled_reason` is a short copy hint when `enabled`
//     is false; mobile renders it verbatim.
//
// Strict read-only contract: this method MUST NOT mutate shipments,
// delivery_runs, route_chain, current_holder, or current_account_id;
// MUST NOT record events; MUST NOT call `endRunIfNotEnded` /
// `createRun`; MUST NOT add shipment-level run membership.
function classifyDriverWorkspaceTask(shipment) {
    if (!shipment) return { type: 'unknown' };
    // Single source of truth: same canonical final-mile predicate the
    // driver pickup label resolver and start-run eligibility predicate
    // consume. Workspace must agree with scanner/detail; one rule, one
    // place.
    if (isDriverPickupForDeliveryShape(shipment)) {
        return { type: 'deliver' };
    }
    return { type: 'drop_off' };
}

function buildWorkspaceTaskDescriptor(shipment, hasActiveRun, locale) {
    const classification = classifyDriverWorkspaceTask(shipment);
    const deliverLabel = mapReadableMessage(messageKeys.shipmentWorkspace.taskDeliver, locale);
    const dropOffLabel = mapReadableMessage(messageKeys.shipmentWorkspace.taskDropOff, locale);
    if (classification.type === 'deliver') {
        const status = String(shipment.current_status);
        if (!hasActiveRun) {
            return {
                type: 'deliver',
                label: deliverLabel,
                enabled: false,
                disabled_reason: mapReadableMessage(
                    messageKeys.shipmentWorkspace.disabledRunRequiredToConfirm,
                    locale,
                ),
            };
        }
        if (status === 'out_for_delivery') {
            return {
                type: 'deliver',
                label: deliverLabel,
                enabled: true,
                disabled_reason: null,
            };
        }
        // Active run, but the shipment itself is still `in_transit`.
        // Start Run only fans out at run-create time, so a shipment
        // picked up after the run was created stays `in_transit` until
        // its own fanout fires.
        return {
            type: 'deliver',
            label: deliverLabel,
            enabled: false,
            disabled_reason: mapReadableMessage(
                messageKeys.shipmentWorkspace.disabledDeliveryNotStarted,
                locale,
            ),
        };
    }
    // Drop-off / handoff shape.
    if (!hasActiveRun) {
        return {
            type: 'drop_off',
            label: dropOffLabel,
            enabled: false,
            disabled_reason: mapReadableMessage(
                messageKeys.shipmentWorkspace.disabledRunRequiredToDropOff,
                locale,
            ),
        };
    }
    return {
        type: 'drop_off',
        label: dropOffLabel,
        enabled: true,
        disabled_reason: null,
    };
}

function buildCustomerDisplay(sender) {
    if (!sender) return { label: null, kind: null };
    const company = typeof sender.company_name === 'string' ? sender.company_name.trim() : '';
    if (company) return { label: company, kind: 'business' };
    const name = typeof sender.name === 'string' ? sender.name.trim() : '';
    if (name) return { label: name, kind: 'person' };
    return { label: null, kind: null };
}

function buildDestinationCityDisplay(city, locale) {
    if (!city || !city._id) return null;
    const name = city.name ?? null;
    const name_ar = city.name_ar ?? null;
    const label = locale === 'ar' ? (name_ar || name) : (name || name_ar);
    return { id: String(city._id), name, name_ar, label: label ?? null };
}

function normalizeCityIdField(value) {
    if (!value) return null;
    if (typeof value === 'object' && value._id) return String(value._id);
    return String(value);
}

function buildDropOffTargetDisplay(shipment, refs, locale) {
    if (classifyDriverWorkspaceTask(shipment).type !== 'drop_off') return null;

    // Route-chain authority comes first: a non-cancelled account hop is
    // an account-backed routing step. After exhausting account hops, a
    // typed partner hop on the route surfaces the partner target.
    const routeReceiverAccountId = getExpectedRouteReceiverAccountId(shipment);
    if (routeReceiverAccountId) {
        const account = refs.route_chain_accounts.get(routeReceiverAccountId);
        return {
            type: 'account',
            id: routeReceiverAccountId,
            label: account ? (account.name ?? null) : null,
        };
    }

    const partnerHopId = resolvePartnerIdForDisplay(shipment);
    if (partnerHopId && hasNonCancelledPartnerHop(shipment)) {
        return {
            type: 'partner',
            id: String(partnerHopId),
            label: refs.partner ? (refs.partner.name ?? null) : null,
        };
    }

    if (shipment.collection_location_id) {
        const pl = refs.collection_location;
        const label = pl
            ? (locale === 'ar' ? (pl.name_ar || pl.name) : (pl.name || pl.name_ar))
            : null;
        return {
            type: 'collection_location',
            id: String(shipment.collection_location_id),
            label: label ?? null,
        };
    }

    return null;
}

async function formatDriverWorkspaceShipment(shipment, hasActiveRun, refs, locale) {
    return {
        id: shipment._id ? String(shipment._id) : null,
        tracking_id: shipment.tracking_id || null,
        package_count: shipment.package_count ?? null,
        current_status: shipment.current_status || null,
        current_holder: shipment.current_holder || null,
        current_account_id: shipment.current_account_id ? String(shipment.current_account_id) : null,
        origin_account_id: shipment.origin_account_id ? String(shipment.origin_account_id) : null,
        delivery_type: shipment.delivery_type || null,
        collection_location_id: shipment.collection_location_id ? String(shipment.collection_location_id) : null,
        sender: shipment.sender || null,
        recipient: shipment.recipient || null,
        from_city_id: normalizeCityIdField(shipment.from_city_id),
        to_city_id: normalizeCityIdField(shipment.to_city_id),
        last_event_at: shipment.last_event_at || null,
        task: buildWorkspaceTaskDescriptor(shipment, hasActiveRun, locale),
        display: {
            customer: buildCustomerDisplay(shipment.sender),
            destination_city: buildDestinationCityDisplay(shipment.to_city_id, locale),
            drop_off_target: buildDropOffTargetDisplay(shipment, refs, locale),
        },
    };
}

async function getDriverWorkspace(context = {}) {
    const account = context.account;
    const user = context.user;
    const userRoles = context.userRoles;
    const activeMembership = context.activeMembership;
    const locale = context.locale || 'en';

    if (!account || !account._id) {
        throw new Error('shipment_driver_workspace_not_eligible');
    }
    if (!user || !user.user_id) {
        throw new Error('shipment_driver_workspace_not_eligible');
    }

    const role = activeMembership?.role;
    if (role !== 'driver') {
        throw new Error('shipment_driver_workspace_role_invalid');
    }

    const accountIdStr = String(account._id);
    const driverUserIdStr = String(user.user_id);
    if (!hasActiveDriverRoleInAccount(userRoles, driverUserIdStr, accountIdStr)) {
        throw new Error('shipment_driver_workspace_not_eligible');
    }

    // Active-run lookup mirrors the confirm-delivery gate exactly:
    // the repository returns the current non-ended row regardless of
    // expiry; this read surface then applies the `expires_at > now`
    // check itself via `isLiveDeliveryRun`. The same helper is used by
    // the Scan / Track Action Parity Slice 2 confirm-delivery
    // visibility gate (`loadDriverConfirmDeliveryRunGate`) so all
    // three read surfaces (workspace, scanner, detail) compute live
    // identically. This endpoint MUST NOT lazy-end an expired row —
    // Start Delivery Run owns that transition.
    const now = new Date();
    const currentRun = await deliveryRunsRepository.findCurrentRunByDriverAccount({
        account_id: accountIdStr,
        driver_user_id: driverUserIdStr,
    });
    const isLiveActiveRun = isLiveDeliveryRun(currentRun, now);
    const activeRun = isLiveActiveRun ? formatDeliveryRunEnvelope(currentRun) : null;

    const heldShipments = await shipmentsRepository.listDriverWorkspaceShipments({
        account_id: accountIdStr,
        driver_user_id: driverUserIdStr,
    });

    const formatted = await Promise.all(
        heldShipments.map(async (shipment) => {
            const refs = await loadShipmentRoutingRefs(shipment);
            return formatDriverWorkspaceShipment(shipment, isLiveActiveRun, refs, locale);
        })
    );
    const completed = await collectDriverWorkspaceCompletedBucket({
        account_id: accountIdStr,
        driver_user_id: driverUserIdStr,
        now,
        locale,
    });

    const buckets = isLiveActiveRun
        ? { in_custody: [], on_route: formatted, completed }
        : { in_custody: formatted, on_route: [], completed };

    return {
        active_run: activeRun,
        buckets,
    };
}

// Workspace `completed` bucket — recent driver-completed work, backed
// by shipment events. The driver is considered to have completed work
// on a shipment when:
//   - the active account reported a `delivered` or `transferred` event
//     within the retention window;
//   - the event's `from_holder` was this driver (`holder_type: 'driver'`
//     + `user_id` match);
//   - the driver is no longer the current holder of the shipment
//     (otherwise the shipment is still active driver work and belongs
//     in `in_custody` / `on_route`).
// The bucket is read-only history/proof, not a lifecycle status. It is
// bounded by the retention window and the per-account cap so the
// workspace stays responsive on accounts with high throughput.
const DRIVER_WORKSPACE_COMPLETED_WINDOW_MS = 7 * 24 * 60 * 60 * 1000; // 7 days
const DRIVER_WORKSPACE_COMPLETED_LIMIT = 50;

async function collectDriverWorkspaceCompletedBucket({
    account_id,
    driver_user_id,
    now,
    locale,
}) {
    const since = new Date(now.getTime() - DRIVER_WORKSPACE_COMPLETED_WINDOW_MS);
    const eventRows = await shipmentEventsRepository.findRecentDriverCompletedShipmentIds({
        account_id,
        driver_user_id,
        since,
        limit: DRIVER_WORKSPACE_COMPLETED_LIMIT,
    });
    if (!eventRows || !eventRows.length) return [];

    const completedAtById = new Map(
        eventRows.map((row) => [String(row.shipment_id), row.completed_at]),
    );
    const shipments = await shipmentsRepository.listShipmentsByIds(
        eventRows.map((row) => row.shipment_id),
    );
    if (!shipments || !shipments.length) return [];

    // Re-confirm that the driver is no longer the current holder so a
    // shipment the driver still actively holds (and would already
    // appear in `in_custody` / `on_route`) cannot also land here.
    const driverUserIdStr = String(driver_user_id);
    const eligible = shipments.filter((shipment) => {
        const holder = shipment.current_holder;
        if (!holder) return true;
        if (holder.holder_type !== 'driver') return true;
        return String(holder.user_id || '') !== driverUserIdStr;
    });

    const formatted = await Promise.all(
        eligible.map(async (shipment) => {
            const refs = await loadShipmentRoutingRefs(shipment);
            return formatDriverWorkspaceCompletedShipment({
                shipment,
                refs,
                locale,
                completed_at: completedAtById.get(String(shipment._id)) || null,
            });
        }),
    );

    // Most-recent completion first.
    formatted.sort((a, b) => {
        const aTime = a.completed_at ? new Date(a.completed_at).getTime() : 0;
        const bTime = b.completed_at ? new Date(b.completed_at).getTime() : 0;
        return bTime - aTime;
    });

    return formatted;
}

function formatDriverWorkspaceCompletedShipment({ shipment, refs, locale, completed_at }) {
    return {
        id: shipment._id ? String(shipment._id) : null,
        tracking_id: shipment.tracking_id || null,
        package_count: shipment.package_count ?? null,
        current_status: shipment.current_status || null,
        current_holder: shipment.current_holder || null,
        current_account_id: shipment.current_account_id ? String(shipment.current_account_id) : null,
        origin_account_id: shipment.origin_account_id ? String(shipment.origin_account_id) : null,
        delivery_type: shipment.delivery_type || null,
        collection_location_id: shipment.collection_location_id ? String(shipment.collection_location_id) : null,
        sender: shipment.sender || null,
        recipient: shipment.recipient || null,
        from_city_id: normalizeCityIdField(shipment.from_city_id),
        to_city_id: normalizeCityIdField(shipment.to_city_id),
        last_event_at: shipment.last_event_at || null,
        completed_at: completed_at || null,
        display: {
            customer: buildCustomerDisplay(shipment.sender),
            destination_city: buildDestinationCityDisplay(shipment.to_city_id, locale),
            drop_off_target: buildDropOffTargetDisplay(shipment, refs, locale),
        },
    };
}

// Slice 1 own-network terminal action: confirm_delivery. Records a
// `delivered` event whose to_holder is the recipient. Confirmation
// derivation produces `'reported'` (Phase 2A delivered rule — recipient
// has no auth/proof in the current model). Projection still advances to
// current_status='delivered' and current_holder={holder_type:'recipient'}.
//
// Strict non-mutation rules (mirrors the dispatch action):
//   - route_chain is NOT touched (the to_address own-network terminal
//     step is not a route advancement).
//   - current_account_id is NOT moved (recipient holder is non-account,
//     so projection's applyAccountResponsibility is a no-op).
//
// Authority rules:
//   - admin/operations: empty body.
//   - driver: empty body AND driver must be the current holder
//     (shipment.current_holder.user_id === authenticated user). A driver
//     who is not the current holder cannot close someone else's
//     delivery.
async function performConfirmDeliveryAction(shipmentId, payload, context = {}) {
    if (!shipmentId) {
        throw new Error('shipment_event_payload_invalid');
    }

    const account = context.account;
    const user = context.user;
    const activeMembership = context.activeMembership;
    const initiated_by_user_id = context.initiated_by_user_id || user?.user_id;

    if (!account || !account._id) {
        throw new Error('shipment_event_no_standing');
    }
    if (!initiated_by_user_id) {
        throw new Error('shipment_event_payload_invalid');
    }

    const role = activeMembership?.role;
    if (role !== 'admin' && role !== 'operations' && role !== 'driver') {
        throw new Error('shipment_confirm_delivery_role_invalid');
    }

    rejectIfActionPayloadHasFields(payload, 'shipment_action_field_not_allowed');

    const shipment = await shipmentsRepository.findById(shipmentId);
    if (!shipment) {
        throw new Error('shipment_not_found');
    }

    if (!hasAccountStanding(shipment, account._id)) {
        throw new Error('shipment_event_no_standing');
    }

    if (!isConfirmDeliveryEligible(shipment, account._id)) {
        throw new Error('shipment_confirm_delivery_not_eligible');
    }

    if (role === 'driver') {
        // Re-check at the orchestrator: a crafted submit by a driver who
        // is not the current holder must not sneak past the resolver
        // gate. The resolver controls visibility only; the orchestrator
        // is the authoritative authority gate.
        const holderUserId = shipment.current_holder?.user_id
            ? String(shipment.current_holder.user_id)
            : null;
        if (!holderUserId || holderUserId !== String(user.user_id)) {
            throw new Error('shipment_confirm_delivery_role_invalid');
        }

        // Slice 2: a driver can confirm delivery only inside an active,
        // non-expired delivery run scoped to (active account, driver).
        // This is the run-gate that turns custody pickup
        // (`dispatch_to_driver` / `Pick Up For Delivery`) into a
        // recipient-facing close-out: the driver must have signaled
        // "I am now in delivery mode" via `start_delivery_run`.
        //
        // The repository returns the current non-ended row (if any),
        // regardless of expiry. The service distinguishes the two
        // production-reachable failure shapes:
        //   - no row at all → `_required` (driver never started a run);
        //   - row exists but `expires_at <= now` → `_expired` (driver
        //     started a run earlier; it timed out before they
        //     confirmed). The expired row will be lazily ended the
        //     next time the driver calls `start_delivery_run`.
        const now = new Date();
        const currentRun = await deliveryRunsRepository.findCurrentRunByDriverAccount({
            account_id: String(account._id),
            driver_user_id: String(user.user_id),
        });
        if (!currentRun) {
            throw new Error('shipment_confirm_delivery_run_required');
        }
        if (!currentRun.expires_at || currentRun.expires_at <= now) {
            throw new Error('shipment_confirm_delivery_run_expired');
        }
    }

    const fromHolder = buildHolderSnapshotOrThrow(
        shipment.current_holder,
        'shipment_confirm_delivery_not_eligible'
    );
    const toHolder = { holder_type: 'recipient' };

    return module.exports.recordShipmentEvent(
        shipmentId,
        {
            event_type: 'delivered',
            from_holder: fromHolder,
            to_holder: toHolder,
        },
        { account, user, initiated_by_user_id }
    );
}

// Slice 2 own-network terminal action: confirm_collection. Records a
// `delivered` event whose to_holder is the recipient. Confirmation
// derivation produces `'reported'` (Phase 2A delivered rule — recipient
// has no auth/proof in the current model). Projection still advances to
// current_status='delivered' and current_holder={holder_type:'recipient'}.
//
// Strict non-mutation rules (mirrors Slice 1):
//   - route_chain is NOT touched.
//   - current_account_id is NOT moved (recipient holder is non-account).
//
// Authority rules:
//   - admin/operations: empty body.
//   - driver: rejected. Slice 2 does not implement driver collection
//     confirmation. The role gate at the route handles the route layer;
//     the orchestrator re-checks for defense-in-depth.
//
// Defense-in-depth location ownership: when the shipment carries a
// collection_location_id, the location must belong to the active account
// and be active. When current_holder is a location holder, the holder
// location must also belong to the active account. Mirrors the create-
// time validateCreateCollectionLocation pattern. Client cannot supply a
// location id — there is no body field for it.
async function performConfirmCollectionAction(shipmentId, payload, context = {}) {
    if (!shipmentId) {
        throw new Error('shipment_event_payload_invalid');
    }

    const account = context.account;
    const user = context.user;
    const activeMembership = context.activeMembership;
    const initiated_by_user_id = context.initiated_by_user_id || user?.user_id;

    if (!account || !account._id) {
        throw new Error('shipment_event_no_standing');
    }
    if (!initiated_by_user_id) {
        throw new Error('shipment_event_payload_invalid');
    }

    const role = activeMembership?.role;
    if (role !== 'admin' && role !== 'operations') {
        throw new Error('shipment_confirm_collection_role_invalid');
    }

    rejectIfActionPayloadHasFields(payload, 'shipment_action_field_not_allowed');

    const shipment = await shipmentsRepository.findById(shipmentId);
    if (!shipment) {
        throw new Error('shipment_not_found');
    }

    if (!hasAccountStanding(shipment, account._id)) {
        throw new Error('shipment_event_no_standing');
    }

    if (!isConfirmCollectionEligible(shipment, account._id)) {
        throw new Error('shipment_confirm_collection_not_eligible');
    }

    const activeAccountId = String(account._id);

    // Defense-in-depth: collection_location_id must belong to the active
    // account and be active. The create-time path enforces this, so a
    // production shipment in ready_for_pickup with a stale or cross-
    // account collection_location_id is not expected — but the explicit
    // check makes the contract auditable and protects against test
    // fixtures or future create-flow regressions.
    if (shipment.collection_location_id) {
        const collectionLocation = await locationsRepository.findById(shipment.collection_location_id);
        if (!collectionLocation) {
            throw new Error('shipment_confirm_collection_location_invalid');
        }
        if (collectionLocation.is_active !== true) {
            throw new Error('shipment_confirm_collection_location_invalid');
        }
        const collectionLocationAccountId = collectionLocation.account_id ? String(collectionLocation.account_id) : null;
        if (!collectionLocationAccountId || collectionLocationAccountId !== activeAccountId) {
            throw new Error('shipment_confirm_collection_location_invalid');
        }
    }

    // Defense-in-depth: when current_holder is a location holder,
    // require the holder location to belong to the active account too.
    // Under V1 the ready_for_pickup auto-transition leaves
    // current_holder as an account holder (the final receiver), so this
    // branch is rarely hit; it covers any future projection refinement
    // that moves current_holder to a location once the parcel is in the
    // collection-location facility.
    if (shipment.current_holder?.holder_type === 'location' && shipment.current_holder.location_id) {
        const holderLocation = await locationsRepository.findById(shipment.current_holder.location_id);
        if (!holderLocation) {
            throw new Error('shipment_confirm_collection_location_invalid');
        }
        if (holderLocation.is_active !== true) {
            throw new Error('shipment_confirm_collection_location_invalid');
        }
        const holderLocationAccountId = holderLocation.account_id ? String(holderLocation.account_id) : null;
        if (!holderLocationAccountId || holderLocationAccountId !== activeAccountId) {
            throw new Error('shipment_confirm_collection_location_invalid');
        }
    }

    const fromHolder = buildHolderSnapshotOrThrow(
        shipment.current_holder,
        'shipment_confirm_collection_not_eligible'
    );
    const toHolder = { holder_type: 'recipient' };

    return module.exports.recordShipmentEvent(
        shipmentId,
        {
            event_type: 'delivered',
            from_holder: fromHolder,
            to_holder: toHolder,
        },
        { account, user, initiated_by_user_id }
    );
}

// Own-location custody action: transfer_to_location. Records a
// `transferred` event whose to_holder is the route's next typed
// `location` hop. Clients never select a location at action time —
// changing the planned location is a separate reroute/edit-location
// workflow.
//
// Route_chain advancement:
//   - The matching pending location hop is moved to `active`, and any
//     active sender hop on the chain is moved to `completed`. The
//     advancement is pre-computed and committed via
//     `afterProjectionWrite` so event / projection / route_chain land
//     in the same transaction.
//
// current_account_id rule:
//   - Not moved. The location holder is non-account, so the
//     projection's applyAccountResponsibility is a no-op for this
//     event. Account responsibility movement is exclusively an
//     account-hop concept.
//
// Authority rules:
//   - body must be empty (`{}`); any field is rejected.
//   - admin / operations / driver actor allowed.
//   - driver must be the current holder
//     (shipment.current_holder.user_id === auth user).
//
// Target derivation:
//   - target = the route's next typed `location` hop (the route-plan
//     rules module's `getExpectedLocationReceiver`).
//   - The eligibility guard already required a typed location hop to
//     be first-pending overall (no skipping past earlier hops).
//   - The shipment-level `collection_location_id` is the recipient-
//     collection field; it is NOT used for routing.
//
// Confirmation rule (action-local — does not change the global
// /events confirmation derivation):
//   - driver actor                                            → reported
//   - admin/ops with activeMembership.default_location_id     → confirmed
//     === derived target location id
//   - admin/ops with no/different default_location_id          → reported
//
// The trusted `confirmationStateOverride` context option on
// `recordShipmentEvent` lets this rule fire without affecting any
// other action's behavior.
//
// Defense-in-depth location ownership: the derived location must exist,
// be active, and its `account_id` must equal the route hop's
// `account_id` (the hop names the owner). The locations repository
// is the source of truth.
function readMembershipDefaultLocationId(activeMembership) {
    if (!activeMembership) return null;
    const raw = activeMembership.default_location_id;
    if (!raw) return null;
    if (typeof raw === 'string') return raw;
    if (isRawObjectIdLike(raw)) return String(raw);
    if (typeof raw === 'object' && raw._id) return String(raw._id);
    return null;
}

async function performTransferToLocationAction(shipmentId, payload, context = {}) {
    if (!shipmentId) {
        throw new Error('shipment_event_payload_invalid');
    }

    const account = context.account;
    const user = context.user;
    const userRoles = context.userRoles;
    const activeMembership = context.activeMembership;
    const initiated_by_user_id = context.initiated_by_user_id || user?.user_id;

    if (!account || !account._id) {
        throw new Error('shipment_event_no_standing');
    }
    if (!initiated_by_user_id) {
        throw new Error('shipment_event_payload_invalid');
    }

    const role = activeMembership?.role;
    if (role !== 'admin' && role !== 'operations' && role !== 'driver') {
        throw new Error('shipment_transfer_to_location_role_invalid');
    }

    // Body must be empty — the action executes the predetermined
    // location transfer; the client cannot pick a location at action
    // time.
    if (payload !== undefined && payload !== null) {
        if (typeof payload !== 'object' || Array.isArray(payload)) {
            throw new Error('shipment_action_payload_invalid');
        }
        if (Object.keys(payload).length > 0) {
            throw new Error('shipment_action_field_not_allowed');
        }
    }

    const shipment = await shipmentsRepository.findById(shipmentId);
    if (!shipment) {
        throw new Error('shipment_not_found');
    }

    if (!hasAccountStanding(shipment, account._id)) {
        throw new Error('shipment_event_no_standing');
    }

    if (!isTransferToLocationEligible(shipment, account._id)) {
        throw new Error('shipment_transfer_to_location_not_eligible');
    }

    if (role === 'driver') {
        // Re-check at the orchestrator: a crafted submit by a driver who
        // is not the current holder must not sneak past the resolver
        // gate.
        const holderUserId = shipment.current_holder?.user_id
            ? String(shipment.current_holder.user_id)
            : null;
        if (!holderUserId || holderUserId !== String(user.user_id)) {
            throw new Error('shipment_transfer_to_location_role_invalid');
        }
        if (!hasActiveDriverRoleInAccount(userRoles, user.user_id, String(account._id))) {
            throw new Error('shipment_transfer_to_location_role_invalid');
        }
    }

    // Derive the target from the route_chain's next typed `location`
    // hop. The eligibility predicate already enforced this exists;
    // re-deriving here keeps the contract local to readers of this
    // function and surfaces drift as a hard reject rather than a
    // silent fallback.
    const expectedLocationReceiver = getExpectedLocationReceiver(shipment);
    if (!expectedLocationReceiver || !expectedLocationReceiver.location_id) {
        throw new Error('shipment_transfer_to_location_not_eligible');
    }
    const targetLocationId = String(expectedLocationReceiver.location_id);
    const hopOwnerAccountId = expectedLocationReceiver.account_id
        ? String(expectedLocationReceiver.account_id)
        : null;

    // Server-resolve location ownership + active state. The target came
    // from the shipment's route plan; defense-in-depth verifies the
    // location still exists, is active, and is owned by the same
    // account the route_chain hop names. The location may belong to a
    // different account than the current controller (e.g. customer
    // route owned by A with a downstream location hop owned by B): the
    // hop names the owner, not the active account.
    const location = await locationsRepository.findById(targetLocationId);
    if (!location) {
        throw new Error('shipment_transfer_to_location_location_invalid');
    }
    if (location.is_active !== true) {
        throw new Error('shipment_transfer_to_location_location_invalid');
    }
    const locationAccountId = location.account_id ? String(location.account_id) : null;
    if (
        !locationAccountId
        || !hopOwnerAccountId
        || locationAccountId !== hopOwnerAccountId
    ) {
        throw new Error('shipment_transfer_to_location_location_invalid');
    }

    const fromHolder = buildHolderSnapshotOrThrow(
        shipment.current_holder,
        'shipment_transfer_to_location_not_eligible'
    );
    const toHolder = {
        holder_type: 'location',
        location_id: targetLocationId,
    };

    // Action-local confirmation derivation. Driver always reports;
    // admin/ops only confirm when the active member's default location
    // matches the derived target location.
    let confirmationStateOverride = 'reported';
    if (role === 'admin' || role === 'operations') {
        const defaultLocationId = readMembershipDefaultLocationId(activeMembership);
        if (defaultLocationId && defaultLocationId === targetLocationId) {
            confirmationStateOverride = 'confirmed';
        }
    }

    // Pre-compute the advanced route_chain so the event/projection/
    // route_chain write commit together inside the recordShipmentEvent
    // transaction. The advancement is idempotent — re-applying the
    // same args after a successful run is a no-op — so withTransaction
    // retries re-run safely.
    const advancedRouteChain = advanceTransferToLocation(shipment.route_chain, {
        locationId: targetLocationId,
    });

    return module.exports.recordShipmentEvent(
        shipmentId,
        {
            event_type: 'transferred',
            from_holder: fromHolder,
            to_holder: toHolder,
        },
        {
            account,
            user,
            initiated_by_user_id,
            confirmationStateOverride,
            afterProjectionWrite: async ({ session }) => {
                await shipmentsRepository.updateShipmentRouteChain(
                    shipmentId,
                    advancedRouteChain.hops,
                    { session }
                );
            },
        }
    );
}

// ------------------------------------------------------------------
// V3 Phase 2A — recordShipmentEvent
// ------------------------------------------------------------------
//
// Phase 2A is a thin command boundary. Per
// `docs/architecture/shipment-lifecycle-v3-phase-2a-event-command-plan.md`
// it appends exactly one `shipment_events` row per accepted command and
// does NOT compute or persist projection. It must not mutate
// `current_status`, `current_holder`, `current_account_id`, or `route_chain`.
//
// Account standing comes ONLY from origin / current / non-cancelled
// route_chain hop accounts (see `shipment_route_chain.helpers`). Sender /
// recipient custody, contact identity, partner_id, and company-name metadata
// never grant command authority.

const PHASE_2A_EVENT_TYPES_SET = new Set([
    'picked_up',
    'transferred',
    'out_for_delivery',
    'delivered',
]);

const PHASE_2A_CONFIRMATION_STATES_SET = new Set(['reported', 'confirmed']);

const PHASE_2A_HOLDER_TYPES_SET = new Set([
    'account',
    'driver',
    'location',
    'partner',
    'sender',
    'recipient',
]);

const MAX_EVENT_SEQUENCE_RETRIES = 5;

// Top-level command field allowlist. Mirrors the route validator so direct
// service callers (internal flows / tests) cannot smuggle fields like
// `status_before`, `occurred_at`, `action`, etc. into the event store.
const SHIPMENT_EVENT_COMMAND_FIELDS_SET = new Set([
    'event_type',
    'confirmation_state',
    'from_holder',
    'to_holder',
    'corrects_event_id',
]);

// Holder snapshot field allowlist. Mirrors the route validator. Unknown
// holder keys are rejected at the service layer too, so internal callers
// cannot bypass it.
const HOLDER_SNAPSHOT_ALLOWED_FIELDS_SET = new Set([
    'holder_type',
    'account_id',
    'location_id',
    'partner_id',
    'contact_id',
    'user_id',
    'acquired_at',
]);

// Allowed reference id fields per holder type. Mirrors the validator-level
// trust boundary so direct service callers (tests, internal flows) can't
// bypass it. account_id on a non-account holder, location_id on a
// non-location holder, etc. — all rejected. Sender/recipient authority
// fields collapse to the existing person-holder error key for backward
// compat.
const ALLOWED_HOLDER_REFS_BY_TYPE = {
    account: new Set(['account_id', 'contact_id']),
    driver: new Set(['user_id', 'contact_id']),
    location: new Set(['location_id', 'contact_id']),
    partner: new Set(['partner_id', 'contact_id']),
    sender: new Set(['contact_id']),
    recipient: new Set(['contact_id']),
};
const HOLDER_REF_FIELDS_LIST = ['account_id', 'location_id', 'partner_id', 'user_id', 'contact_id'];

function defensiveValidateHolder(holder, label) {
    if (!holder || typeof holder !== 'object') {
        throw new Error(`shipment_event_${label}_required`);
    }
    // Defensive holder-snapshot field allowlist. Mirrors the route
    // validator so direct service callers can't smuggle arbitrary keys
    // (e.g. `action`, `status`, `note`) into the holder snapshot.
    for (const key of Object.keys(holder)) {
        if (!HOLDER_SNAPSHOT_ALLOWED_FIELDS_SET.has(key)) {
            throw new Error(`shipment_event_${label}_unknown_field`);
        }
    }
    if (!PHASE_2A_HOLDER_TYPES_SET.has(holder.holder_type)) {
        throw new Error(`shipment_event_${label}_holder_type_invalid`);
    }
    if (holder.holder_type === 'account' && !holder.account_id) {
        throw new Error(`shipment_event_${label}_account_id_required`);
    }
    if (holder.holder_type === 'driver' && !holder.user_id) {
        throw new Error(`shipment_event_${label}_user_id_required`);
    }
    if (holder.holder_type === 'location' && !holder.location_id) {
        throw new Error(`shipment_event_${label}_location_id_required`);
    }
    if (holder.holder_type === 'partner' && !holder.partner_id) {
        throw new Error(`shipment_event_${label}_partner_id_required`);
    }

    // Phase 2A1 trust boundary: reject cross-refs. Defends against direct
    // callers / internal flows / tests that bypass the route validator —
    // a smuggled to_holder.account_id on a location/partner holder cannot
    // reach derivation, and the location/partner ownership check stays
    // server-side.
    const allowedRefs = ALLOWED_HOLDER_REFS_BY_TYPE[holder.holder_type];
    for (const refField of HOLDER_REF_FIELDS_LIST) {
        if (allowedRefs.has(refField)) continue;
        if (holder[refField] == null) continue;

        if (holder.holder_type === 'sender' || holder.holder_type === 'recipient') {
            throw new Error(`shipment_event_${label}_person_holder_authority_forbidden`);
        }
        throw new Error(`shipment_event_${label}_holder_ref_not_allowed`);
    }
}

function buildHolderSnapshot(holder) {
    const snapshot = { holder_type: holder.holder_type };
    if (holder.account_id) snapshot.account_id = holder.account_id;
    if (holder.location_id) snapshot.location_id = holder.location_id;
    if (holder.partner_id) snapshot.partner_id = holder.partner_id;
    if (holder.contact_id) snapshot.contact_id = holder.contact_id;
    if (holder.user_id) snapshot.user_id = holder.user_id;
    return snapshot;
}

// Active account has standing iff it is the origin, the current responsible
// account, or appears as a non-cancelled hop in the route_chain. Delegates
// to the centralized helper so every gate uses the same predicate.
//
// Sender, recipient, contact, partner_id, and company-name references are
// intentionally not standing sources.
function hasAccountStanding(shipment, accountId) {
    return hasShipmentStandingHelper(shipment, accountId);
}

// V3 Phase 2A1 confirmation-state derivation — RECEIVING-SIDE rule.
//
// `confirmed` is recorded ONLY when the backend can prove the active
// authenticated account/user is the side TAKING CUSTODY (the to_holder
// receiving side) for this event. Everything else is `reported`.
//
//   A reports handoff to B → reported
//   B records receipt from A → confirmed
//
// Account standing alone is NOT enough. Admin/operator role is NOT enough.
// from_holder match is NOT enough. Client-supplied confirmation_state is
// NOT enough. Client-supplied holder.account_id on location/partner is NOT
// enough — location ownership is resolved server-side; partner ownership
// is not provable in Phase 2A.
//
// Receiving-side proof, by to_holder.holder_type:
//   - account   → confirmed iff to_holder.account_id === active account
//   - location  → confirmed iff server-resolved location.account_id ===
//                 active account (client-supplied to_holder.account_id is
//                 ignored)
//   - partner   → reported (no authoritative partner-account receiving
//                 relationship exists in Phase 2A; Shanoo partners are
//                 typically not Shanoo accounts)
//   - driver    → confirmed iff authenticated user.user_id ===
//                 to_holder.user_id (admin/operator recording for someone
//                 else does NOT count)
//   - sender    → reported (no sender auth in Phase 2A)
//   - recipient → reported (no OTP/signature/proof/recipient-auth in
//                 Phase 2A)
//
// Per-event receiving-side anchor:
//   - picked_up        → to_holder
//   - transferred      → to_holder (B accepts from A)
//   - out_for_delivery → to_holder
//   - delivered        → ALWAYS reported (no recipient-side auth in
//                        Phase 2A; do NOT mark delivered confirmed just
//                        because driver/admin/account reports it)
//
// `actorMatchesHolder` remains as a thin sync helper for in-process
// matching that does NOT require I/O (account/driver/sender/recipient).
// Location resolution lives in `activeActorIsReceivingSide` because it
// requires a server-side lookup.
function actorMatchesHolder(holder, { user, account }) {
    if (!holder) return false;
    const holderType = holder.holder_type;

    if (holderType === 'driver') {
        const userId = user && user.user_id;
        return Boolean(userId && holder.user_id && String(holder.user_id) === String(userId));
    }

    if (holderType === 'account') {
        const activeAccountId = account && account._id;
        return Boolean(
            activeAccountId
            && holder.account_id
            && String(holder.account_id) === String(activeAccountId)
        );
    }

    // location, partner, sender, recipient — no in-process matching for
    // Phase 2A1. location ownership requires server-side resolution;
    // partner / sender / recipient never anchor confirmed.
    return false;
}

async function activeActorIsReceivingSide(to_holder, { user, account }, deps = {}) {
    if (!to_holder || typeof to_holder !== 'object') return false;
    const holderType = to_holder.holder_type;

    if (holderType === 'account' || holderType === 'driver') {
        return actorMatchesHolder(to_holder, { user, account });
    }

    if (holderType === 'location') {
        // Trust boundary: ignore any client-supplied to_holder.account_id.
        // Resolve the location server-side and check ownership.
        if (!to_holder.location_id || !account || !account._id) return false;
        const locationsRepo = deps.locationsRepository || locationsRepository;
        try {
            const location = await locationsRepo.findById(to_holder.location_id);
            return Boolean(
                location
                && location.account_id
                && String(location.account_id) === String(account._id)
            );
        } catch (_) {
            return false;
        }
    }

    // partner, sender, recipient — Phase 2A has no authoritative
    // receiving-side proof for these holder types. Always reported.
    return false;
}

async function deriveConfirmationState({ event_type, to_holder, user, account }, deps = {}) {
    // Phase 2A: delivered is always reported. There is no recipient-side
    // auth/proof system, and a driver/admin/account "I delivered it"
    // report is not receiving-side proof.
    if (event_type === 'delivered') {
        return 'reported';
    }

    if (!['picked_up', 'transferred', 'out_for_delivery'].includes(event_type)) {
        return 'reported';
    }

    const isReceivingSide = await activeActorIsReceivingSide(to_holder, { user, account }, deps);
    return isReceivingSide ? 'confirmed' : 'reported';
}

// Optional `afterProjectionWrite({ session, shipment, projection })` hook
// runs INSIDE the same `session.withTransaction(...)` as the event append
// and projection write. Action services (e.g. transfer_to_account /
// receive_from_account) use it to advance route_chain.hops atomically:
// any error thrown from the hook aborts the whole transaction so the
// event row, projection, and route_chain stay consistent.
async function recordShipmentEvent(shipmentId, payload, { account, user, initiated_by_user_id, afterProjectionWrite, confirmationStateOverride } = {}) {
    if (!shipmentId) {
        throw new Error('shipment_event_payload_invalid');
    }
    if (!payload || typeof payload !== 'object') {
        throw new Error('shipment_event_payload_invalid');
    }

    // Defensive top-level command field allowlist. Mirrors the route
    // validator. Direct service callers (internal flows / tests) cannot
    // smuggle fields like `status_before`, `occurred_at`, `action`, etc.
    for (const key of Object.keys(payload)) {
        if (!SHIPMENT_EVENT_COMMAND_FIELDS_SET.has(key)) {
            throw new Error('shipment_event_field_not_allowed');
        }
    }

    const { event_type, confirmation_state: clientConfirmationState, from_holder, to_holder, corrects_event_id } = payload;

    // Defensive command-shape validation. The route validator catches this
    // first, but the service must independently enforce v3 contract limits
    // because it can also be called from internal callers/tests.
    if (!PHASE_2A_EVENT_TYPES_SET.has(event_type)) {
        throw new Error('shipment_event_event_type_invalid');
    }
    // V3 Phase 2A1: client `confirmation_state` is ADVISORY only. The final
    // recorded value is always derived below. We still reject deferred /
    // unsupported values when the client *does* send something — so a
    // hostile client cannot smuggle `rejected` / `corrected` / `disputed`
    // through the service. Missing / null is allowed.
    if (
        clientConfirmationState !== undefined
        && clientConfirmationState !== null
        && !PHASE_2A_CONFIRMATION_STATES_SET.has(clientConfirmationState)
    ) {
        throw new Error('shipment_event_confirmation_state_invalid');
    }
    if (corrects_event_id !== undefined && corrects_event_id !== null) {
        throw new Error('shipment_event_corrects_event_id_forbidden');
    }
    defensiveValidateHolder(from_holder, 'from_holder');
    defensiveValidateHolder(to_holder, 'to_holder');

    if (!account || !account._id) {
        throw new Error('shipment_event_no_standing');
    }
    if (!initiated_by_user_id) {
        throw new Error('shipment_event_payload_invalid');
    }

    const shipment = await shipmentsRepository.findById(shipmentId);
    if (!shipment) {
        throw new Error('shipment_not_found');
    }

    if (!hasAccountStanding(shipment, account._id)) {
        throw new Error('shipment_event_no_standing');
    }

    const reportedByAccountId = String(account._id);

    // V3 Phase 2A1: derive the final confirmation_state from event_type +
    // to_holder + authenticated actor context. The client-supplied value
    // (if any) is intentionally NOT used. A "confirmed" claim from a
    // client whose actor context does not prove receiving-side custody is
    // silently downgraded to "reported". Location ownership is resolved
    // server-side via locationsRepository so a client cannot smuggle
    // confirmation through a fabricated `to_holder.account_id`.
    //
    // `confirmationStateOverride` is a TRUSTED service-only escape hatch
    // for action services that need an action-local confirmation rule
    // (e.g. Slice 3 transfer_to_location, where confirmed is anchored on
    // the actor's active-membership default_location_id rather than on
    // the generic location-ownership rule). It is NOT plumbed through
    // any HTTP route — only direct service callers can pass it. The
    // value still has to be a Phase 2A confirmation state.
    let derivedConfirmationState;
    if (confirmationStateOverride !== undefined && confirmationStateOverride !== null) {
        if (!PHASE_2A_CONFIRMATION_STATES_SET.has(confirmationStateOverride)) {
            throw new Error('shipment_event_confirmation_state_invalid');
        }
        derivedConfirmationState = confirmationStateOverride;
    } else {
        derivedConfirmationState = await deriveConfirmationState({
            event_type,
            to_holder,
            user: user || (initiated_by_user_id ? { user_id: initiated_by_user_id } : null),
            account,
        });
    }

    const session = await mongoose.startSession();
    let recordedEvent = null;
    let projection = null;

    try {
        for (let attempt = 0; attempt < MAX_EVENT_SEQUENCE_RETRIES; attempt += 1) {
            try {
                await session.withTransaction(async () => {
                    const sequenceNo = await shipmentEventsRepository.getNextSequenceNo(
                        shipment._id,
                        { session }
                    );

                    recordedEvent = await shipmentEventsRepository.createShipmentEvent(
                        {
                            shipment_id: shipment._id,
                            sequence_no: sequenceNo,
                            event_type,
                            from_holder: buildHolderSnapshot(from_holder),
                            to_holder: buildHolderSnapshot(to_holder),
                            confirmation_state: derivedConfirmationState,
                            corrects_event_id: null,
                            initiated_by_user_id,
                            reported_by_account_id: reportedByAccountId,
                        },
                        { session }
                    );

                    // V3 Phase 2B — recompute and persist the shipment
                    // projection inside the same transaction as the
                    // event append. The projection module is pure: we
                    // pass the current shipment baseline (for
                    // origin-routing-aware current_account_id) plus the
                    // full ordered event history. The repository's
                    // updateShipmentProjection enforces the
                    // four-field allowlist; nothing else can be
                    // smuggled through this write path.
                    const allEvents = await shipmentEventsRepository.findByShipmentId(
                        shipment._id,
                        { session }
                    );
                    projection = projectShipment({ shipment, events: allEvents });
                    await shipmentsRepository.updateShipmentProjection(
                        shipment._id,
                        projection,
                        { session }
                    );

                    // Atomic afterProjectionWrite hook. Action callers
                    // (account custody, etc.) use it to extend the same
                    // transaction with their own writes. Any thrown error
                    // here aborts the transaction along with the event
                    // append and projection write — projection drift
                    // (event committed but downstream state stale) is
                    // therefore impossible at the storage layer.
                    if (typeof afterProjectionWrite === 'function') {
                        await afterProjectionWrite({
                            session,
                            shipment,
                            projection,
                            event: recordedEvent,
                        });
                    }
                });
                break;
            } catch (error) {
                // Concurrent commands may race the unique
                // (shipment_id, sequence_no) index. Retry the whole
                // transaction a small bounded number of times. After the
                // final attempt, surface a stable sequence-conflict error
                // so the caller can map to 409. The projection write is
                // inside the transaction body, so a sequence-conflict
                // abort also rolls projection back automatically.
                if (
                    isDuplicateKeyError(error)
                    && error.keyPattern
                    && Object.prototype.hasOwnProperty.call(error.keyPattern, 'sequence_no')
                ) {
                    if (attempt + 1 >= MAX_EVENT_SEQUENCE_RETRIES) {
                        throw new Error('shipment_event_sequence_conflict');
                    }
                    recordedEvent = null;
                    projection = null;
                    continue;
                }
                throw error;
            }
        }
    } finally {
        await session.endSession();
    }

    if (!recordedEvent) {
        throw new Error('shipment_event_sequence_conflict');
    }

    return { event: recordedEvent, projection };
}

module.exports = {
    createShipment,
    generateLabels,
    getShipmentById,
    getShipmentByTrackingId,
    getShipmentViewById,
    assignShipment,
    unassignShipment,
    listShipments,
    resolveScannerAction,
    recordShipmentEvent,
    resolveShipmentNextAction,
    loadDriverConfirmDeliveryRunGate,
    performPickupAction,
    performTransferToAccountAction,
    performReceiveFromAccountAction,
    performReportDeliveredAction,
    performReportHandoverAction,
    performTransferToPartnerAction,
    performDispatchToDriverAction,
    performTakeOverDeliveryAction,
    performOriginLastMileHandoffAction,
    performStartDeliveryRunAction,
    getDriverWorkspace,
    performConfirmDeliveryAction,
    performConfirmCollectionAction,
    performTransferToLocationAction,
    // exposed for focused testing of Slice 2 fan-out predicate
    isStartDeliveryRunShipmentEligible,
    START_DELIVERY_RUN_SKIP_REASONS,
    // exposed for focused testing of v3 Phase 2A1 derivation rules
    deriveConfirmationState,
    actorMatchesHolder,
    activeActorIsReceivingSide,
    // exposed for focused testing of the pickup-from-sender / request_pickup
    // current-control rule (route_chain expected-receiver semantics).
    resolvePickupFromSenderControllingAccount,
    // Slice 1 of the customer-create plan: exposed as a foundation
    // helper so focused service tests can drive the customer-origin
    // location resolver before Slice 2 wires it into createShipment.
    resolveCustomerOriginLocationContext,
};
