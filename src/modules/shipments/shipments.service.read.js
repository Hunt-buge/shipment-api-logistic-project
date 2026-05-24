const shipmentsRepository = require('./shipments.repository');
const shipmentPackagesRepository = require('../shipment_packages/shipment_packages.repository');
const shipmentEventsRepository = require('./events/shipments.events.repository');
const accountsRepository = require('../accounts/accounts.repository');
const destinationsRepository = require('../destinations/destinations.repository');
const packageTypesRepository = require('../package_types/package_types.repository');
const locationsRepository = require('../locations/locations.repository');
const usersRepository = require('../users/users.repository');
const partnersService = require('../partners/partners.service');
const {
    ROUTE_HOP_TYPE_PARTNER,
} = require('../service_routes/service_routes.constants');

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

// Resolves the data-owned package type name onto the shipment for
// view-facing responses. Mirrors attachCityNames: both the default and
// Arabic data names are attached; the controller selects by request
// locale. Missing id / unresolved type leaves both null so the view
// omits the field rather than failing.
async function attachPackageTypeName(shipment) {
    const packageType = shipment.package_type_id
        ? await packageTypesRepository.findById(shipment.package_type_id)
        : null;

    shipment.package_type_name = packageType?.name ?? null;
    shipment.package_type_name_ar = packageType?.name_ar ?? null;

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

    const [packages, , , holder_display_name, events, route_chain_accounts] = await Promise.all([
        shipmentPackagesRepository.findByShipmentId(shipment._id),
        attachCityNames(shipment),
        attachPackageTypeName(shipment),
        resolveHolderDisplayName(shipment.current_holder, options.locale, shipment),
        shipmentEventsRepository.findByShipmentId(shipment._id),
        loadDetailRouteChainAccounts(shipment.route_chain),
    ]);

    const driver_names = await loadViewerOwnedDriverNames(events, options.viewer);

    return { shipment, packages, holder_display_name, events, route_chain_accounts, driver_names };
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

    const [packages, , , holder_display_name, routing_refs, events] = await Promise.all([
        shipmentPackagesRepository.findByShipmentId(shipment._id),
        attachCityNames(shipment),
        attachPackageTypeName(shipment),
        resolveHolderDisplayName(shipment.current_holder, options.locale, shipment),
        loadShipmentRoutingRefs(shipment),
        shipmentEventsRepository.findByShipmentId(shipment._id),
    ]);

    const driver_names = await loadViewerOwnedDriverNames(events, options.viewer);

    return { shipment, packages, holder_display_name, routing_refs, events, driver_names };
}

// Read-side driver-name loader, scoped to the active viewer's OWN logistics
// account. A driver event is viewer-owned only when its
// `reported_by_account_id` matches the active viewer account id. Other
// accounts' driver names are never loaded here, so they cannot leak into a
// timeline context downstream. Non-logistics viewers and public/base
// tracking pass no viewer (or a non-logistics one) and get an empty map.
async function loadViewerOwnedDriverNames(events, viewer) {
    const empty = new Map();
    if (!viewer || viewer.accountType !== 'logistics' || !viewer.accountId) {
        return empty;
    }
    if (!Array.isArray(events) || events.length === 0) {
        return empty;
    }

    const viewerAccountId = String(viewer.accountId);
    const userIds = new Set();
    for (const event of events) {
        if (!event) continue;
        if (String(event.reported_by_account_id || '') !== viewerAccountId) continue;
        const to = event.to_holder;
        if (to && to.holder_type === 'driver' && to.user_id) {
            userIds.add(String(to.user_id));
        }
        const from = event.from_holder;
        if (from && from.holder_type === 'driver' && from.user_id) {
            userIds.add(String(from.user_id));
        }
    }
    if (userIds.size === 0) return empty;

    const map = new Map();
    await Promise.all([...userIds].map(async (userId) => {
        try {
            const user = await usersRepository.findById(userId);
            if (!user) return;
            const fullName = [user.first_name, user.last_name]
                .filter(Boolean)
                .map((part) => String(part).trim())
                .filter(Boolean)
                .join(' ');
            if (fullName) map.set(userId, fullName);
        } catch (_) {
            // A failed user lookup must not break the read path; the entry
            // is simply absent and the timeline omits driver_name.
        }
    }));
    return map;
}

// Internal shipment routing-ref loader. Resolves the optional pickup
// location, optional local routing partner, and per-hop route_chain
// accounts into a small read-only ref bag. Used by:
//   * formatShipmentDetailView (controller) — attaches `context.routing`
//     to the GET /shipments/:id/view response.
//   * generateLabels in `shipments.service.labels.js` — feeds `routing`
//     into label template data so label layout consumes the same shape
//     the detail-view response carries.
//   * driver workspace shaping — formats drop-off targets and completed
//     bucket cards from the same routing refs.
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
                address_line: collectionLocationDoc.address_line ?? null,
                contact_name: collectionLocationDoc.contact_name ?? null,
                phone_number: collectionLocationDoc.phone_number ?? null,
                latitude: collectionLocationDoc.latitude ?? null,
                longitude: collectionLocationDoc.longitude ?? null,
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
// omitted by an older caller, sender/recipient holders return undefined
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
            // No current action moves current_holder to a sender snapshot,
            // but the resolver covers the type for consistency; behavior
            // degrades to undefined when the shipment snapshot is unavailable.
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

module.exports = {
    getShipmentById,
    getShipmentByTrackingId,
    getShipmentViewById,
    loadShipmentRoutingRefs,
    listShipments,
    // Exposed for the driver-workspace dropoff display helper in
    // `shipments.service.js`, which needs the route-chain typed-partner
    // hop id to format drop-off targets.
    resolvePartnerIdForDisplay,
};
