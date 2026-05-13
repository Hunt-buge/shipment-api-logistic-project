const serviceRoutesRepository = require('./service_routes.repository');
const locationsRepository = require('../locations/locations.repository');
const destinationsRepository = require('../destinations/destinations.repository');
const accountsRepository = require('../accounts/accounts.repository');
const partnersRepository = require('../partners/partners.repository');
const userRolesRepository = require('../user_roles/user_roles.repository');
const {
    ROUTE_HOP_TYPE_ACCOUNT,
    ROUTE_HOP_TYPE_LOCATION,
    ROUTE_HOP_TYPE_PARTNER,
    ROUTE_HOP_TYPES,
} = require('./service_routes.constants');
const {
    SHIPMENT_ROUTE_CHAIN_MAX_HOPS,
} = require('../shipments/shipment_lifecycle.constants');

const TEMPLATE_HOP_MAX = SHIPMENT_ROUTE_CHAIN_MAX_HOPS;

// Per-type allow-lists for template hops. Anything outside these sets —
// including runtime-only fields like `status`, `received_at`, `holder`,
// or `current_holder` — must reject at validation time. The schema's
// strict mode would otherwise silently drop unknown keys; the service
// layer is the only place where the caller's misuse can be surfaced as
// a clear contract error.
const HOP_ALLOWED_KEYS = {
    account: new Set(['index', 'type', 'account_id']),
    location: new Set(['index', 'type', 'account_id', 'location_id']),
    partner: new Set(['index', 'type', 'partner_id']),
};

function isPlainObject(value) {
    return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function isNonEmptyString(value) {
    return typeof value === 'string' && value.trim().length > 0;
}

function isLogisticsAccount(account) {
    return Boolean(account) && account.is_active === true && account.account_type === 'logistics';
}

// Authority gate. Allows:
//   - operator-admin (any active admin role on an operator account); OR
//   - admin/operations role on `target_account_id`.
// Customer accounts and non-matching account memberships are rejected.
async function assertRouteAuthority({ user_id, target_account_id }) {
    if (!user_id || !target_account_id) {
        throw new Error('service_route_forbidden');
    }

    const userRoles = await userRolesRepository.findUserRolesByUserId(user_id);

    const isOperatorAdmin = userRoles.some(
        (ur) =>
            ur &&
            ur.account_id &&
            ur.account_id.account_type === 'operator' &&
            ur.role === 'admin'
    );
    if (isOperatorAdmin) return;

    const targetId = String(target_account_id);
    const hasAccountRole = userRoles.some((ur) => {
        if (!ur || !ur.account_id) return false;
        const accountId = String(ur.account_id._id || ur.account_id);
        if (accountId !== targetId) return false;
        return ur.role === 'admin' || ur.role === 'operations';
    });
    if (hasAccountRole) return;

    throw new Error('service_route_forbidden');
}

// Loads the origin location and verifies it is active and owned by a
// logistics account. Returns the location document.
async function loadAndAssertLogisticsOriginLocation(origin_location_id) {
    const location = await locationsRepository.findById(origin_location_id);
    if (!location) {
        throw new Error('service_route_origin_location_not_found');
    }
    if (location.is_active !== true) {
        throw new Error('service_route_origin_location_inactive');
    }
    const ownerAccount = await accountsRepository.findById(location.account_id);
    if (!isLogisticsAccount(ownerAccount)) {
        throw new Error('service_route_origin_location_not_logistics');
    }
    return { location, ownerAccount };
}

async function assertDestinationCity(destination_city_id) {
    const dest = await destinationsRepository.findById(destination_city_id);
    if (!dest) {
        throw new Error('service_route_destination_not_found');
    }
    if (dest.type !== 'city') {
        throw new Error('service_route_destination_not_city');
    }
    if (dest.is_active !== true) {
        throw new Error('service_route_destination_inactive');
    }
    return dest;
}

// Validates the template shape (indexes, allowed type+ref combos) and
// per-hop references. Throws typed errors on the first failure so the
// controller can map them to message keys.
async function validateRouteTemplate({ owner_account_id, hops }) {
    if (!Array.isArray(hops) || hops.length === 0) {
        throw new Error('service_route_template_empty');
    }
    if (hops.length > TEMPLATE_HOP_MAX) {
        throw new Error('service_route_template_too_long');
    }

    // Index check: stable, unique, ordered 0..N-1.
    const indexes = hops.map((hop, position) => {
        if (!isPlainObject(hop)) {
            throw new Error('service_route_template_hop_invalid');
        }
        const idx = hop.index;
        if (typeof idx !== 'number' || !Number.isInteger(idx) || idx < 0) {
            throw new Error('service_route_template_hop_index_invalid');
        }
        if (idx !== position) {
            throw new Error('service_route_template_hop_index_invalid');
        }
        return idx;
    });
    const uniqueIndexes = new Set(indexes);
    if (uniqueIndexes.size !== indexes.length) {
        throw new Error('service_route_template_hop_index_invalid');
    }

    const ownerId = String(owner_account_id);

    for (const hop of hops) {
        if (!ROUTE_HOP_TYPES.includes(hop.type)) {
            throw new Error('service_route_template_hop_type_invalid');
        }

        // Reject unknown keys before any per-type ref/target checks.
        // Mongoose strict mode would otherwise drop runtime-only fields
        // (`status`, `received_at`, `holder`, `current_holder`, …)
        // silently at persist time; the contract is that template hops
        // are pure plan and the caller must not send runtime state.
        const allowed = HOP_ALLOWED_KEYS[hop.type];
        for (const key of Object.keys(hop)) {
            if (!allowed.has(key)) {
                throw new Error('service_route_template_hop_unknown_field');
            }
        }

        if (hop.type === ROUTE_HOP_TYPE_ACCOUNT) {
            if (!hop.account_id) {
                throw new Error('service_route_template_hop_account_id_required');
            }
            if (hop.location_id || hop.partner_id) {
                throw new Error('service_route_template_hop_extraneous_ref');
            }
            if (String(hop.account_id) === ownerId) {
                throw new Error('service_route_template_owner_account_duplicate');
            }
            const account = await accountsRepository.findById(hop.account_id);
            if (!account) {
                throw new Error('service_route_template_hop_account_not_found');
            }
            if (!isLogisticsAccount(account)) {
                throw new Error('service_route_template_hop_account_not_logistics');
            }
            continue;
        }

        if (hop.type === ROUTE_HOP_TYPE_LOCATION) {
            if (!hop.account_id) {
                throw new Error('service_route_template_hop_account_id_required');
            }
            if (!hop.location_id) {
                throw new Error('service_route_template_hop_location_id_required');
            }
            // The route owner must not be duplicated inside the template
            // through any hop that carries account identity. Account
            // hops already enforce this; the location-hop branch is the
            // same rule for a hop that names an account by another
            // route-target shape.
            if (String(hop.account_id) === ownerId) {
                throw new Error('service_route_template_owner_account_duplicate');
            }
            const location = await locationsRepository.findById(hop.location_id);
            if (!location) {
                throw new Error('service_route_template_hop_location_not_found');
            }
            if (location.is_active !== true) {
                throw new Error('service_route_template_hop_location_inactive');
            }
            if (String(location.account_id) !== String(hop.account_id)) {
                throw new Error('service_route_template_hop_location_account_mismatch');
            }
            continue;
        }

        if (hop.type === ROUTE_HOP_TYPE_PARTNER) {
            if (!hop.partner_id) {
                throw new Error('service_route_template_hop_partner_id_required');
            }
            if (hop.account_id || hop.location_id) {
                throw new Error('service_route_template_hop_extraneous_ref');
            }
            const partner = await partnersRepository.findById(hop.partner_id);
            if (!partner) {
                throw new Error('service_route_template_hop_partner_not_found');
            }
            if (partner.is_active !== true || partner.is_deleted === true) {
                throw new Error('service_route_template_hop_partner_inactive');
            }
            if (String(partner.account_id) !== ownerId) {
                throw new Error('service_route_template_hop_partner_account_mismatch');
            }
            if (partner.linked_account_id) {
                throw new Error('service_route_template_hop_partner_linked_forbidden');
            }
            continue;
        }
    }
}

function normalizeTemplateHops(hops) {
    return hops.map((hop) => {
        const normalized = {
            index: hop.index,
            type: hop.type,
        };
        if (hop.type === ROUTE_HOP_TYPE_ACCOUNT) {
            normalized.account_id = hop.account_id;
        } else if (hop.type === ROUTE_HOP_TYPE_LOCATION) {
            normalized.account_id = hop.account_id;
            normalized.location_id = hop.location_id;
        } else if (hop.type === ROUTE_HOP_TYPE_PARTNER) {
            normalized.partner_id = hop.partner_id;
        }
        return normalized;
    });
}

async function createRoute(payload, { user_id } = {}) {
    if (!isPlainObject(payload)) {
        throw new Error('service_route_payload_invalid');
    }
    const { origin_location_id, destination_city_id, hops } = payload;

    if (!origin_location_id) {
        throw new Error('service_route_origin_location_id_required');
    }
    if (!destination_city_id) {
        throw new Error('service_route_destination_city_id_required');
    }
    if (!user_id) {
        throw new Error('service_route_forbidden');
    }

    const { location: originLocation, ownerAccount } =
        await loadAndAssertLogisticsOriginLocation(origin_location_id);
    await assertRouteAuthority({ user_id, target_account_id: ownerAccount._id });
    await assertDestinationCity(destination_city_id);
    await validateRouteTemplate({
        owner_account_id: ownerAccount._id,
        hops,
    });

    return await serviceRoutesRepository.createRoute({
        origin_location_id: originLocation._id,
        destination_city_id,
        hops: normalizeTemplateHops(hops),
        is_active: true,
        created_by: user_id,
    });
}

async function listRoutesForAccount({ account_id }, { user_id } = {}) {
    if (!account_id) {
        throw new Error('service_route_account_id_required');
    }
    if (!user_id) {
        throw new Error('service_route_forbidden');
    }
    await assertRouteAuthority({ user_id, target_account_id: account_id });

    // Locations owned by the account → routes anchored at those locations.
    const ownedLocations = await locationsRepository.findAll({ account_id });
    const ownedIds = ownedLocations.map((loc) => loc._id);
    if (ownedIds.length === 0) return [];

    // Find all routes (active + inactive) for those origin locations so the
    // setup view can show the full management list.
    const rows = await Promise.all(
        ownedIds.map((id) => serviceRoutesRepository.findByOriginLocation({ origin_location_id: id }))
    );
    return rows.flat();
}

async function getRouteById({ id }, { user_id } = {}) {
    if (!id) {
        throw new Error('service_route_id_required');
    }
    const route = await serviceRoutesRepository.findById(id);
    if (!route) {
        throw new Error('service_route_not_found');
    }
    const originLocation = await locationsRepository.findById(route.origin_location_id);
    if (!originLocation) {
        throw new Error('service_route_origin_location_not_found');
    }
    if (!user_id) {
        throw new Error('service_route_forbidden');
    }
    await assertRouteAuthority({ user_id, target_account_id: originLocation.account_id });
    return route;
}

const ALLOWED_UPDATE_FIELDS = new Set(['hops', 'is_active']);

async function updateRoute({ id, update }, { user_id } = {}) {
    if (!id) {
        throw new Error('service_route_id_required');
    }
    if (!isPlainObject(update)) {
        throw new Error('service_route_update_payload_invalid');
    }
    const updateKeys = Object.keys(update);
    if (updateKeys.length === 0) {
        throw new Error('service_route_update_payload_invalid');
    }
    const invalidField = updateKeys.find((k) => !ALLOWED_UPDATE_FIELDS.has(k));
    if (invalidField) {
        throw new Error('service_route_update_field_not_allowed');
    }

    const route = await serviceRoutesRepository.findById(id);
    if (!route) {
        throw new Error('service_route_not_found');
    }
    const originLocation = await locationsRepository.findById(route.origin_location_id);
    if (!originLocation) {
        throw new Error('service_route_origin_location_not_found');
    }
    if (!user_id) {
        throw new Error('service_route_forbidden');
    }
    await assertRouteAuthority({ user_id, target_account_id: originLocation.account_id });

    const persistedUpdate = {};
    if (Object.prototype.hasOwnProperty.call(update, 'hops')) {
        const ownerAccount = await accountsRepository.findById(originLocation.account_id);
        if (!isLogisticsAccount(ownerAccount)) {
            throw new Error('service_route_origin_location_not_logistics');
        }
        await validateRouteTemplate({
            owner_account_id: ownerAccount._id,
            hops: update.hops,
        });
        persistedUpdate.hops = normalizeTemplateHops(update.hops);
    }
    if (Object.prototype.hasOwnProperty.call(update, 'is_active')) {
        if (typeof update.is_active !== 'boolean') {
            throw new Error('service_route_update_payload_invalid');
        }
        persistedUpdate.is_active = update.is_active;
    }

    return await serviceRoutesRepository.updateById(id, persistedUpdate);
}

async function deactivateRoute({ id }, { user_id } = {}) {
    return await updateRoute({ id, update: { is_active: false } }, { user_id });
}

// Hydrates a service-route row into an availability option with origin
// location, destination city, and per-hop targets. Returns null when any
// target hydration fails or any referenced entity is inactive/deleted.
async function hydrateAvailabilityOption(route) {
    const [originLocation, destinationCity] = await Promise.all([
        locationsRepository.findById(route.origin_location_id),
        destinationsRepository.findById(route.destination_city_id),
    ]);
    if (!originLocation || originLocation.is_active !== true) return null;
    if (!destinationCity || destinationCity.is_active !== true) return null;

    const ownerAccount = await accountsRepository.findById(originLocation.account_id);
    if (!isLogisticsAccount(ownerAccount)) return null;

    const hydratedHops = [];
    for (const hop of route.hops || []) {
        if (hop.type === ROUTE_HOP_TYPE_ACCOUNT) {
            const acct = await accountsRepository.findById(hop.account_id);
            if (!isLogisticsAccount(acct)) return null;
            hydratedHops.push({
                index: hop.index,
                type: hop.type,
                account: { id: acct._id, name: acct.name },
            });
            continue;
        }
        if (hop.type === ROUTE_HOP_TYPE_LOCATION) {
            const loc = await locationsRepository.findById(hop.location_id);
            if (!loc || loc.is_active !== true) return null;
            if (String(loc.account_id) !== String(hop.account_id)) return null;
            const locOwner = await accountsRepository.findById(loc.account_id);
            if (!isLogisticsAccount(locOwner)) return null;
            hydratedHops.push({
                index: hop.index,
                type: hop.type,
                account: { id: locOwner._id, name: locOwner.name },
                location: { id: loc._id, name: loc.name, name_ar: loc.name_ar },
            });
            continue;
        }
        if (hop.type === ROUTE_HOP_TYPE_PARTNER) {
            const partner = await partnersRepository.findById(hop.partner_id);
            if (!partner) return null;
            if (partner.is_active !== true || partner.is_deleted === true) return null;
            if (partner.linked_account_id) return null;
            // Ownership defense against stale or malformed routes: never
            // surface another account's private partner name. Setup-time
            // validation enforces partner.account_id === owner; this
            // mirror at read time keeps availability honest even when a
            // partner's owner has since changed under a stored route.
            if (String(partner.account_id) !== String(ownerAccount._id)) return null;
            hydratedHops.push({
                index: hop.index,
                type: hop.type,
                partner: { id: partner._id, name: partner.name },
            });
            continue;
        }
        return null;
    }

    return {
        id: route._id,
        owner_account: { id: ownerAccount._id, name: ownerAccount.name },
        origin_location: {
            id: originLocation._id,
            name: originLocation.name,
            name_ar: originLocation.name_ar,
            destination_id: originLocation.destination_id,
        },
        destination_city: {
            id: destinationCity._id,
            name: destinationCity.name,
            name_ar: destinationCity.name_ar,
        },
        hops: hydratedHops,
    };
}

// Derives availability from active origin locations + active service
// routes. Never reads `account_coverage`. Never reads any account's
// private partner directory.
//
// Today's create-time compile only supports `account`-typed template
// hops; routes whose template includes `location` or `partner` hops
// are filtered out here so callers do not see options they cannot
// create yet. The full typed runtime ships in a later cut.
async function listAvailability({ from_city_id, to_city_id }) {
    if (!from_city_id) {
        throw new Error('service_route_from_city_id_required');
    }
    if (!to_city_id) {
        throw new Error('service_route_to_city_id_required');
    }
    const originLocations = await locationsRepository.findAll({
        destination_id: from_city_id,
        is_active: true,
    });
    if (originLocations.length === 0) return [];
    const originIds = originLocations.map((loc) => loc._id);
    const routes = await serviceRoutesRepository.findByOriginLocations({
        origin_location_ids: originIds,
        destination_city_id: to_city_id,
    });
    if (routes.length === 0) return [];

    const options = [];
    for (const route of routes) {
        const hopsList = Array.isArray(route.hops) ? route.hops : [];
        const hasUnsupportedHop = hopsList.some(
            (hop) => !hop || hop.type !== ROUTE_HOP_TYPE_ACCOUNT
        );
        if (hasUnsupportedHop) continue;
        const opt = await hydrateAvailabilityOption(route);
        if (opt) options.push(opt);
    }
    return options;
}

module.exports = {
    createRoute,
    listRoutesForAccount,
    getRouteById,
    updateRoute,
    deactivateRoute,
    listAvailability,
    // exposed for focused tests / future internal callers
    assertRouteAuthority,
    validateRouteTemplate,
    normalizeTemplateHops,
};
