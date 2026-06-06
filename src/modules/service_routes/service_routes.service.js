const serviceRoutesRepository = require('./service_routes.repository');
const locationsRepository = require('../locations/locations.repository');
const locationsService = require('../locations/locations.service');
const destinationsRepository = require('../destinations/destinations.repository');
const accountsRepository = require('../accounts/accounts.repository');
const partnersRepository = require('../partners/partners.repository');
const userRolesRepository = require('../user_roles/user_roles.repository');
const { isDuplicateKeyError } = require('../../utils/mongoErrors');
const {
  ROUTE_HOP_TYPE_ACCOUNT,
  ROUTE_HOP_TYPE_LOCATION,
  ROUTE_HOP_TYPE_PARTNER,
  ROUTE_HOP_TYPES,
} = require('./service_routes.constants');
const computeRouteSignature = require('./service_routes.signature');
const {
  formatHandlerTypeDisplayValue,
  formatOfficialDisplayValue,
  formatRouteStatusDisplayValue,
} = require('./service_routes.display_values');
const {
  SHIPMENT_ROUTE_CHAIN_MAX_HOPS,
} = require('../shipments/lifecycle/shipments.lifecycle.constants');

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

// Resolves the active destination-city branch count for an account.
// Returns an explicit shape:
//   { status: 'zero',        location: null }  — no eligible branch
//   { status: 'exactly_one', location: <doc> } — single eligible branch
//   { status: 'multiple',    location: null }  — caller must pick explicitly
//
// Branch resolution and a linked partner's served-city coverage are the same
// fact — the linked account's active locations — so this consumes the shared
// `locationsService.getActiveAccountLocations` primitive (name-ascending,
// is_active:true) rather than re-deriving the filter, then narrows to the
// destination city in memory. Behavior is preserved: the source order is the
// same name-ascending sort, so the `exactly_one` case still reads the single
// canonical branch and never a "first matching" pick; the `multiple` case
// intentionally returns `location: null` so callers cannot quietly select one.
async function resolveAccountDestinationBranches({ account_id, destination_city_id }) {
  if (!account_id || !destination_city_id) {
    return { status: 'zero', location: null };
  }
  const activeLocations = await locationsService.getActiveAccountLocations(account_id);
  const matches = (Array.isArray(activeLocations) ? activeLocations : []).filter(
    (location) => String(location.destination_id) === String(destination_city_id),
  );
  if (!Array.isArray(matches) || matches.length === 0) {
    return { status: 'zero', location: null };
  }
  if (matches.length === 1) {
    return { status: 'exactly_one', location: matches[0] };
  }
  return { status: 'multiple', location: null };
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
    (ur) => ur && ur.account_id && ur.account_id.account_type === 'operator' && ur.role === 'admin',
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
//
// Returns `{ hops }` — the resolved/normalized hop list ready for
// persistence. The list is identical to the input for `location` and
// `partner` hops; a terminal `account` hop is auto-promoted to a
// `location` hop when the target account has exactly one active
// destination-city branch (see resolveAccountDestinationBranches). Zero
// or multiple branches on a terminal account hop throws so the caller is
// forced to author an exact branch.
async function validateRouteTemplate({ owner_account_id, destination_city_id, hops }) {
  // Fail closed: the location-hop invariant compares each location's
  // destination against the route's destination city. If the route's
  // destination city is unresolvable at validation time, no location
  // hop can be proven valid, so the whole template is rejected.
  if (!destination_city_id) {
    throw new Error('service_route_destination_city_id_required');
  }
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
  // Indexes are sequential 0..N-1 (enforced above), so the terminal
  // hop is the one whose index === hops.length - 1.
  const terminalIndex = hops.length - 1;
  const resolvedHops = [];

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
      // Terminal account hop must resolve to an exact destination-city
      // branch. Non-terminal account hops describe transit standing
      // and are not subject to the destination-city branch rule.
      if (hop.index === terminalIndex) {
        const branch = await resolveAccountDestinationBranches({
          account_id: hop.account_id,
          destination_city_id,
        });
        if (branch.status === 'zero') {
          throw new Error('service_route_template_hop_account_zero_branches_in_destination');
        }
        if (branch.status === 'multiple') {
          throw new Error('service_route_template_hop_account_requires_exact_branch');
        }
        // exactly_one: auto-promote the terminal account hop into
        // a location hop carrying the resolved branch. Persisted
        // shape uses the existing `location` hop type; no new
        // field is introduced.
        resolvedHops.push({
          index: hop.index,
          type: ROUTE_HOP_TYPE_LOCATION,
          account_id: hop.account_id,
          location_id: branch.location._id,
        });
        continue;
      }
      resolvedHops.push({
        index: hop.index,
        type: ROUTE_HOP_TYPE_ACCOUNT,
        account_id: hop.account_id,
      });
      continue;
    }

    if (hop.type === ROUTE_HOP_TYPE_LOCATION) {
      if (!hop.account_id) {
        throw new Error('service_route_template_hop_account_id_required');
      }
      if (!hop.location_id) {
        throw new Error('service_route_template_hop_location_id_required');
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
      // City invariant: a location hop may only sit on a route
      // whose destination city matches the location's own
      // destination city. This keeps a route's plan internally
      // consistent — every named location must serve the route's
      // destination.
      if (String(location.destination_id) !== String(destination_city_id)) {
        throw new Error('service_route_template_hop_location_destination_mismatch');
      }
      resolvedHops.push({
        index: hop.index,
        type: ROUTE_HOP_TYPE_LOCATION,
        account_id: hop.account_id,
        location_id: hop.location_id,
      });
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
      resolvedHops.push({
        index: hop.index,
        type: ROUTE_HOP_TYPE_PARTNER,
        partner_id: hop.partner_id,
      });
      continue;
    }
  }

  return { hops: resolvedHops };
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

// Builds the typed duplicate-route error for a signature collision.
// An active match is a hard conflict. An inactive match carries the
// existing route id so the controller can return it and the UI can
// offer explicit reactivation instead of a silent second route.
function buildDuplicateError(existingRoute) {
  if (existingRoute && existingRoute.is_active === true) {
    return new Error('service_route_duplicate_active');
  }
  const error = new Error('service_route_duplicate_inactive');
  if (existingRoute && existingRoute._id) {
    error.existing_route_id = existingRoute._id;
  }
  return error;
}

// Fails closed when a route with the same canonical identity already
// exists. `excludeRouteId` lets `updateRoute` ignore the route being
// updated so a no-op or self-targeting rewrite is not flagged.
async function assertNoDuplicateRoute(route_signature, { excludeRouteId } = {}) {
  const existing = await serviceRoutesRepository.findBySignature(route_signature);
  if (!existing) return;
  if (excludeRouteId && String(existing._id) === String(excludeRouteId)) {
    return;
  }
  throw buildDuplicateError(existing);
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
  const { hops: resolvedHops } = await validateRouteTemplate({
    owner_account_id: ownerAccount._id,
    destination_city_id,
    hops,
  });

  // Identity is computed from the persisted canonical shape (resolved
  // hops, terminal account hops already promoted to location hops),
  // never the raw payload. A duplicate active route is a hard
  // conflict; a duplicate inactive route returns its id for explicit
  // reactivation.
  const route_signature = computeRouteSignature({
    origin_location_id: originLocation._id,
    destination_city_id,
    hops: resolvedHops,
  });
  await assertNoDuplicateRoute(route_signature);

  // The preflight read and the unique-index write are not atomic.
  // A concurrent writer that committed between the preflight and
  // this insert surfaces as a Mongo duplicate-key error on the
  // `route_signature` unique index. Translate it to the existing
  // typed active-duplicate domain error so direct service callers
  // and controllers both see one stable contract and no raw E11000
  // can escape this module.
  try {
    return await serviceRoutesRepository.createRoute({
      origin_location_id: originLocation._id,
      destination_city_id,
      hops: resolvedHops,
      route_signature,
      is_active: true,
      created_by: user_id,
    });
  } catch (error) {
    if (isDuplicateKeyError(error)) {
      throw new Error('service_route_duplicate_active');
    }
    throw error;
  }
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
    ownedIds.map((id) => serviceRoutesRepository.findByOriginLocation({ origin_location_id: id })),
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
    const { hops: resolvedHops } = await validateRouteTemplate({
      owner_account_id: ownerAccount._id,
      // Route destination city is immutable on update (only `hops`
      // and `is_active` are writable), so the persisted route's
      // value is the authority for the location-hop city invariant.
      destination_city_id: route.destination_city_id,
      hops: update.hops,
    });
    // Recompute identity from the immutable origin/destination plus
    // the new resolved hops, and reject a rewrite that would make
    // this route a duplicate of a different route. The route's own
    // id is excluded so a no-op rewrite is allowed.
    const route_signature = computeRouteSignature({
      origin_location_id: route.origin_location_id,
      destination_city_id: route.destination_city_id,
      hops: resolvedHops,
    });
    await assertNoDuplicateRoute(route_signature, { excludeRouteId: id });
    persistedUpdate.hops = resolvedHops;
    persistedUpdate.route_signature = route_signature;
  }
  if (Object.prototype.hasOwnProperty.call(update, 'is_active')) {
    if (typeof update.is_active !== 'boolean') {
      throw new Error('service_route_update_payload_invalid');
    }
    persistedUpdate.is_active = update.is_active;
  }

  // Same write-boundary translation as create: the `route_signature`
  // unique index can still throw if a concurrent writer commits a
  // route with the same identity between this update's preflight
  // (assertNoDuplicateRoute above) and the persist call. Translate
  // any duplicate-key error to the typed active-duplicate domain
  // error so raw Mongo text never reaches direct callers or the
  // controller.
  try {
    return await serviceRoutesRepository.updateById(id, persistedUpdate);
  } catch (error) {
    if (isDuplicateKeyError(error)) {
      throw new Error('service_route_duplicate_active');
    }
    throw error;
  }
}

async function deactivateRoute({ id }, { user_id } = {}) {
  return await updateRoute({ id, update: { is_active: false } }, { user_id });
}

// Resolves the display identity for the "Deliver Through" picker on a
// shipment create surface. The route's `owner_account` is the origin
// location's owner — i.e. the *shipper* for a logistics create flow.
// When a logistics member ships via their own route, that account is
// themselves; the picker must instead surface the downstream carrier
// the route hands off to.
//
// Walks the hydrated hop list in canonical index order (validated 0..N-1
// at setup time) and returns the first hop whose handoff target is NOT
// the route owner. Returns null when no such hop exists (e.g. a route
// that stays entirely inside the owner's own-branch network); callers
// decide how to render that case — this module does not guess a
// fallback identity from out-of-band data.
//
// Per-hop semantics:
//   - account: setup forbids the owner appearing as an account hop, so
//     any account hop is a downstream carrier; the equality check is
//     defensive against stored-route drift.
//   - location: a location hop whose owning account equals the route
//     owner is an own-network branch and is not a handoff to a
//     partner. A cross-account location hop (e.g. a linked-partner
//     converted hop) carries the carrier brand as `account` on the hop.
//   - partner: setup requires `partner.account_id === ownerAccount._id`
//     (the partner is catalogued by the owner), but the partner record
//     itself is a distinct off-platform shipping entity — so every
//     partner hop is a non-owner handoff.
function resolveDeliveryPartner(hydratedHops, ownerAccount) {
  const ownerId = String(ownerAccount._id);
  for (const hop of hydratedHops) {
    if (hop.type === ROUTE_HOP_TYPE_ACCOUNT) {
      if (String(hop.account.id) === ownerId) continue;
      return {
        type: 'account',
        name: hop.account.name,
        account: { id: hop.account.id, name: hop.account.name },
      };
    }
    if (hop.type === ROUTE_HOP_TYPE_LOCATION) {
      if (String(hop.account.id) === ownerId) continue;
      return {
        type: 'location',
        name: hop.account.name,
        location: {
          id: hop.location.id,
          name: hop.location.name,
          account_id: hop.account.id,
          account_name: hop.account.name,
        },
        account: { id: hop.account.id, name: hop.account.name },
      };
    }
    if (hop.type === ROUTE_HOP_TYPE_PARTNER) {
      return {
        type: 'partner',
        name: hop.partner.name,
        partner: { id: hop.partner.id, name: hop.partner.name },
      };
    }
  }
  return null;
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
    delivery_partner: resolveDeliveryPartner(hydratedHops, ownerAccount),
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
// When `origin_location_id` is supplied, scope to that exact origin
// location: callers that already know which location to ship from
// (a logistics member with a fixed default location) ask for routes
// anchored at exactly that location. An origin that is missing,
// inactive, or anchored at a different city returns an empty option
// list rather than silently widening to the city-wide set the caller
// did not ask for. When omitted, fall back to the city-wide set used
// by customer create.
//
// Compile supports `account`, `location`, and `partner` template hops.
// Hydration validates per-hop target activity, ownership, and (for
// partner hops) the not-linked-account invariant — any drift on a
// stored route is excluded here rather than surfaced to callers.
async function listAvailability({ from_city_id, to_city_id, origin_location_id }) {
  if (!from_city_id) {
    throw new Error('service_route_from_city_id_required');
  }
  if (!to_city_id) {
    throw new Error('service_route_to_city_id_required');
  }

  let originIds;
  if (origin_location_id) {
    const location = await locationsRepository.findById(origin_location_id);
    if (!location) return [];
    if (location.is_active !== true) return [];
    if (String(location.destination_id) !== String(from_city_id)) return [];
    originIds = [location._id];
  } else {
    const originLocations = await locationsRepository.findAll({
      destination_id: from_city_id,
      is_active: true,
    });
    if (originLocations.length === 0) return [];
    originIds = originLocations.map((loc) => loc._id);
  }

  const routes = await serviceRoutesRepository.findByOriginLocations({
    origin_location_ids: originIds,
    destination_city_id: to_city_id,
  });
  if (routes.length === 0) return [];

  const options = [];
  for (const route of routes) {
    const opt = await hydrateAvailabilityOption(route);
    if (opt) options.push(opt);
  }
  return options;
}

// The terminal is the route's last drop — the highest-`index` hop, where
// the create flow can collect. `index` is the canonical ordering (validated
// 0..N-1 unique at setup), so the terminal is selected by the largest index,
// never by array position (Law 1.8). Returns null for an empty hop list.
function terminalHop(hydratedHops) {
  if (!hydratedHops || hydratedHops.length === 0) return null;
  return hydratedHops.reduce((highest, hop) =>
    Number(hop.index) > Number(highest.index) ? hop : highest,
  );
}

// Projects the terminal hop into the collection target both create dialogs
// read. Replicates the portal's `availabilityTerminalCollectionTarget` +
// `composeTerminalLocationLabel` server-side:
//
//   - location terminal → collection at that location; `owning_account` is
//     the location hop's account ONLY when it differs from the route owner
//     (a linked / official-partner branch the portal renders as
//     "<owning_account.name> • <name>"); an own-network branch yields null.
//   - off-platform partner terminal → collection at that partner; never an
//     owning account.
//   - account hop / malformed / missing → null: an account-standing terminal
//     is transit-only, not a collection target (to-address-only). The route
//     is still returned by the caller; only the terminal is null.
//
// `kind` is the existing handler-type DisplayValue (location | partner) — no
// invented copy. Names pass through as data (Translation Ownership Law 6);
// accounts and partners carry no Arabic name, so their `name_ar` is null.
function projectTerminal(option, locale) {
  const terminal = terminalHop(option.hops);
  if (!terminal) return null;

  if (terminal.type === ROUTE_HOP_TYPE_LOCATION && terminal.location && terminal.location.id) {
    const ownerId = String(option.owner_account.id);
    const hopAccount = terminal.account;
    const owningAccount =
      hopAccount && String(hopAccount.id) !== ownerId
        ? { id: hopAccount.id, name: hopAccount.name, name_ar: hopAccount.name_ar ?? null }
        : null;
    return {
      kind: formatHandlerTypeDisplayValue(ROUTE_HOP_TYPE_LOCATION, locale),
      id: terminal.location.id,
      name: terminal.location.name ?? null,
      name_ar: terminal.location.name_ar ?? null,
      owning_account: owningAccount,
      collection_location_id: terminal.location.id,
    };
  }

  if (terminal.type === ROUTE_HOP_TYPE_PARTNER && terminal.partner && terminal.partner.id) {
    return {
      kind: formatHandlerTypeDisplayValue(ROUTE_HOP_TYPE_PARTNER, locale),
      id: terminal.partner.id,
      name: terminal.partner.name ?? null,
      name_ar: terminal.partner.name_ar ?? null,
      owning_account: null,
      collection_partner_id: terminal.partner.id,
    };
  }

  return null;
}

// Projects the resolved "Deliver Through" handoff into the DisplayValue shape
// the logistics dialog labels by `name` (never the owner's own name). `type`
// is the existing handler-type DisplayValue — null for an account handoff,
// whose type has no user-facing handler label (the formatter fails neutral
// rather than invent one). `id`/`name` identify the same entity: the
// downstream carrier account for account/location handoffs, the off-platform
// partner for a partner handoff. `name_ar` passes through as data (absent on
// accounts and partners → null).
function projectDeliveryPartner(deliveryPartner, locale) {
  if (!deliveryPartner) return null;
  const target =
    deliveryPartner.type === ROUTE_HOP_TYPE_PARTNER
      ? deliveryPartner.partner
      : deliveryPartner.account;
  return {
    type: formatHandlerTypeDisplayValue(deliveryPartner.type, locale),
    id: target ? target.id : null,
    name: deliveryPartner.name ?? null,
    name_ar: (target && target.name_ar) || null,
  };
}

// Grouped availability read model for GET /service-routes/availability,
// serving both create-shipment dialogs from one backend-owned projection.
// A pure post-pass over `listAvailability` — the eligibility query and the
// per-route hydration (`hydrateAvailabilityOption` / `resolveDeliveryPartner`)
// are reused unchanged; this layer only groups and projects (Law 1.9).
//
// Options arrive in canonical `created_at asc` order (the repository sorts
// `findByOriginLocations` by `created_at`), so grouping by owner while
// preserving arrival order keeps each group's routes oldest-active first —
// the deterministic canonical bind the customer dialog dedupes per terminal
// (Law 1.8). Collection-less (account-terminal) routes are kept with
// `terminal: null`; dropping them would break to-address create.
async function listGroupedAvailability({ from_city_id, to_city_id, origin_location_id, locale }) {
  const options = await listAvailability({ from_city_id, to_city_id, origin_location_id });

  const groups = [];
  const groupByOwner = new Map();
  for (const option of options) {
    const ownerId = String(option.owner_account.id);
    let group = groupByOwner.get(ownerId);
    if (!group) {
      group = {
        owner_account: { id: option.owner_account.id, name: option.owner_account.name },
        routes: [],
      };
      groupByOwner.set(ownerId, group);
      groups.push(group);
    }
    group.routes.push({
      service_route_id: option.id,
      delivery_partner: projectDeliveryPartner(option.delivery_partner, locale),
      terminal: projectTerminal(option, locale),
    });
  }

  return { groups };
}

// Converts every service-route template hop that references the given
// `partner_id` into an exact `location` hop for the linked account in
// the affected route's destination city. Scope:
//
//   - Only routes owned by the same account that owns the partner
//     (origin_location.account_id === partner.account_id).
//   - Only partner hops whose `partner_id` matches.
//   - Other hop types are untouched. Hop `index`, hop order, route
//     active state, route owner, origin location, and destination city
//     are preserved.
//
// Per-route destination-city branch resolution against the linked
// account:
//   - zero active branches → throw
//     `partner_link_service_route_conversion_zero_branches_in_destination`.
//   - exactly one active branch → rewrite to
//     `{ type: 'location', account_id: linked_account_id, location_id }`.
//   - multiple active branches → throw
//     `partner_link_service_route_conversion_requires_exact_branch`.
//
// Atomicity: pre-validates every affected route's converted template
// against the same template invariants that setup-time validation
// enforces (no owner duplication, no duplicate account-bearing hop in
// the same template). If any route cannot resolve OR any converted
// template would conflict, this throws BEFORE any write so the caller's
// partner_link write never lands on a partial mutation.
//
// Optional Mongo `session`: when supplied, the affected-routes read and
// every template-rewrite `updateById` call run on that session so the
// caller can pair the batch of route writes with its own partner-link
// write inside one transaction. A mid-batch failure aborts the whole
// transaction; no route persists a partial rewrite.
//
// Existing `route_chain.hops[]` on already-created shipments are never
// touched — those are a compiled snapshot owned by the shipments
// module and are out of scope here.
async function convertServiceRouteTemplatesForPartnerLink({
  partner_id,
  partner_owner_account_id,
  linked_account_id,
  session,
} = {}) {
  if (!partner_id || !partner_owner_account_id || !linked_account_id) {
    throw new Error('partner_link_service_route_conversion_invalid_args');
  }
  const ownerLocations = await locationsRepository.findAll({
    account_id: partner_owner_account_id,
  });
  if (ownerLocations.length === 0) {
    return { converted: [] };
  }
  const originLocationIds = ownerLocations.map((loc) => loc._id);
  const routes = await serviceRoutesRepository.findRoutesWithPartnerHop(
    {
      origin_location_ids: originLocationIds,
      partner_id,
    },
    { session },
  );
  if (routes.length === 0) {
    return { converted: [] };
  }

  const partnerIdStr = String(partner_id);
  const ownerIdStr = String(partner_owner_account_id);
  const linkedAccountIdStr = String(linked_account_id);

  // Pre-validate every route's converted template before any persist
  // call. Each matching partner hop is resolved against the route's
  // destination city; zero or multiple branches throws the specific
  // setup-guidance error. Surviving converted templates are then
  // checked for the two structural conflicts the partner-link
  // contract names: owner duplication and duplicate account-bearing
  // hops, and for duplicate route identity — a converted template
  // must not collide with another route, either inside this batch or
  // with a different persisted route. Any failure throws BEFORE any
  // persist call runs so the caller's partner_link write never lands
  // on a partial mutation.
  const affectedRouteIds = new Set(routes.map((route) => String(route._id)));
  const batchSignatures = new Set();
  const pendingUpdates = [];
  for (const route of routes) {
    const sourceHops = Array.isArray(route.hops) ? route.hops : [];
    const convertedHops = [];
    for (const hop of sourceHops) {
      if (
        hop &&
        hop.type === ROUTE_HOP_TYPE_PARTNER &&
        hop.partner_id &&
        String(hop.partner_id) === partnerIdStr
      ) {
        const branch = await resolveAccountDestinationBranches({
          account_id: linked_account_id,
          destination_city_id: route.destination_city_id,
        });
        if (branch.status === 'zero') {
          throw new Error('partner_link_service_route_conversion_zero_branches_in_destination');
        }
        if (branch.status === 'multiple') {
          throw new Error('partner_link_service_route_conversion_requires_exact_branch');
        }
        convertedHops.push({
          index: hop.index,
          type: ROUTE_HOP_TYPE_LOCATION,
          account_id: linked_account_id,
          location_id: branch.location._id,
        });
        continue;
      }
      convertedHops.push(cloneTemplateHopForConversion(hop));
    }
    assertConvertedTemplateInvariants({
      converted_hops: convertedHops,
      owner_account_id: ownerIdStr,
      linked_account_id: linkedAccountIdStr,
    });

    // Identity collision check. The converted template must not
    // duplicate another route. Two affected routes converging on
    // the same identity, or a converted template matching a route
    // outside this batch, both fail the link before any write.
    const route_signature = computeRouteSignature({
      origin_location_id: route.origin_location_id,
      destination_city_id: route.destination_city_id,
      hops: convertedHops,
    });
    if (batchSignatures.has(route_signature)) {
      throw new Error('partner_link_service_route_conversion_conflict');
    }
    const existing = await serviceRoutesRepository.findBySignature(route_signature, { session });
    if (existing && !affectedRouteIds.has(String(existing._id))) {
      throw new Error('partner_link_service_route_conversion_conflict');
    }
    batchSignatures.add(route_signature);
    pendingUpdates.push({ routeId: route._id, convertedHops, route_signature });
  }

  // Apply updates. All routes have already been pre-validated;
  // each persist call only normalizes the new hops through the
  // shared emit helper so the persisted shape matches what
  // `createRoute` and `updateRoute` write. Every write runs on the
  // caller-supplied `session` (when present) so a mid-batch failure
  // aborts the entire transaction.
  const converted = [];
  for (const { routeId, convertedHops, route_signature } of pendingUpdates) {
    const updated = await serviceRoutesRepository.updateById(
      routeId,
      {
        hops: normalizeTemplateHops(convertedHops),
        route_signature,
      },
      { session },
    );
    converted.push(updated);
  }
  return { converted };
}

function cloneTemplateHopForConversion(hop) {
  if (!hop) return hop;
  const source = typeof hop.toObject === 'function' ? hop.toObject() : hop;
  const out = { index: source.index, type: source.type };
  if (source.type === ROUTE_HOP_TYPE_ACCOUNT) {
    out.account_id = source.account_id;
  } else if (source.type === ROUTE_HOP_TYPE_LOCATION) {
    out.account_id = source.account_id;
    out.location_id = source.location_id;
  } else if (source.type === ROUTE_HOP_TYPE_PARTNER) {
    out.partner_id = source.partner_id;
  }
  return out;
}

function assertConvertedTemplateInvariants({
  converted_hops,
  owner_account_id,
  linked_account_id,
}) {
  // Both `account` and `location` hops carry `account_id` and
  // therefore name an account on the template. Treat them
  // symmetrically for owner-duplication and named-account
  // duplication checks.
  const seenAccountIds = new Set();
  for (const hop of converted_hops) {
    if (!hop) continue;
    const isAccountBearing =
      hop.type === ROUTE_HOP_TYPE_ACCOUNT || hop.type === ROUTE_HOP_TYPE_LOCATION;
    if (!isAccountBearing) continue;
    const accountIdStr = hop.account_id ? String(hop.account_id) : null;
    if (!accountIdStr) continue;
    if (accountIdStr === owner_account_id) {
      throw new Error('partner_link_service_route_conversion_conflict');
    }
    if (seenAccountIds.has(accountIdStr)) {
      throw new Error('partner_link_service_route_conversion_conflict');
    }
    seenAccountIds.add(accountIdStr);
  }
  // Defensive: every converted partner hop must surface as a
  // location hop carrying `account_id === linked_account_id`. Any
  // drift here means the caller built converted hops from stale
  // state and the link must not proceed.
  const hasConverted = converted_hops.some(
    (hop) =>
      hop &&
      hop.type === ROUTE_HOP_TYPE_LOCATION &&
      hop.account_id &&
      String(hop.account_id) === linked_account_id,
  );
  if (!hasConverted) {
    throw new Error('partner_link_service_route_conversion_conflict');
  }
}

// ---------------------------------------------------------------------------
// Display read model for GET /service-routes (list).
//
// Backend-owned, locale-resolved hydration so the portal renders verbatim
// instead of re-fetching /locations + /destinations + /partners and joining
// them client-side, and instead of translating handler/status enums itself
// (Translation Ownership §2.3, §1.3). Additive: the raw route doc is
// preserved untouched; a `display` block is attached alongside it.
//
// Dynamic names (origin/branch location names, city names) are data-owned and
// locale-selected here (Law 6). handler_type, the official-partner badge, and
// active/inactive status are enum/status DisplayValues resolved through the
// shared dictionary (Law 3) — never title-cased from a key.
// ---------------------------------------------------------------------------

// Selects the locale-appropriate dynamic name from a record. Arabic falls
// back to the canonical name when no `name_ar` is stored (e.g. cities, or any
// record without an Arabic variant). Never returns an id.
function selectLocaleName(doc, locale) {
  if (!doc) return null;
  if (locale === 'ar' && doc.name_ar) return doc.name_ar;
  return doc.name || null;
}

// The first hop by canonical index is the effective handler. Portal v1 (and
// the create contract today) treats a route as a single-handler route; raw
// `hops[]` is preserved on the row, but only this handler is hydrated.
function effectiveHop(route) {
  const hops = Array.isArray(route.hops) ? route.hops : [];
  if (hops.length === 0) return null;
  return [...hops].sort((a, b) => Number(a.index) - Number(b.index))[0] || null;
}

// Resolves the effective handler into the display contract. `linkedPartner`
// derivation mirrors the portal's resolveHandlerDisplay: a hop whose account
// matches an owner partner's `linked_account_id` is an official (on-platform)
// partner — surfaced as a `partner` handler carrying the official badge, with
// the converted branch as its `branch`. An off-platform `partner` hop is a
// plain partner handler (no badge). An own-network `location` hop is a
// `location` handler. An `account` hop that resolves to no linked partner is
// anomalous and fails neutral (null), never an invented `account` type.
function buildHandlerDisplay(hop, ctx, locale) {
  if (!hop) {
    return { handler_type: null, handler: null };
  }

  const officialBadge = () => formatOfficialDisplayValue(locale);
  const partnerType = () => formatHandlerTypeDisplayValue(ROUTE_HOP_TYPE_PARTNER, locale);
  const locationType = () => formatHandlerTypeDisplayValue(ROUTE_HOP_TYPE_LOCATION, locale);

  if (hop.type === ROUTE_HOP_TYPE_LOCATION) {
    // Own-network handler ONLY when the hop's account is the route
    // owner. A cross-account location hop is a converted linked-partner
    // branch — it must resolve to the owner's linked partner, never
    // masquerade as an own-location handler (§1.4: no fallback masking a
    // missing decision).
    const isOwnNetwork = String(hop.account_id) === String(ctx.owner_account_id);
    if (isOwnNetwork) {
      const loc = ctx.locationsById.get(String(hop.location_id));
      return {
        handler_type: locationType(),
        handler: {
          id: hop.location_id || null,
          label: selectLocaleName(loc, locale),
          official: null,
          branch: null,
        },
      };
    }
    const linkedPartner = ctx.partnersByLinkedAccount.get(String(hop.account_id));
    if (!linkedPartner) {
      // Cross-account hop whose linked partner can't be resolved
      // (deleted/unlinked): fail neutral. No `location` masquerade, no
      // ObjectId leaked.
      return { handler_type: null, handler: null };
    }
    // Official identity is account-owned: the label is the linked account's
    // name, NOT the owner's local partner nickname. Fail neutral (null) if the
    // account can't be hydrated rather than fall back to the local name.
    const linkedAccount = ctx.accountsByLinkedAccount.get(String(hop.account_id));
    const branchLoc = ctx.locationsById.get(String(hop.location_id));
    return {
      handler_type: partnerType(),
      handler: {
        id: linkedPartner._id,
        label: linkedAccount ? linkedAccount.name || null : null,
        official: officialBadge(),
        branch: branchLoc
          ? { id: branchLoc._id, label: selectLocaleName(branchLoc, locale) }
          : { id: hop.location_id || null, label: null },
      },
    };
  }

  if (hop.type === ROUTE_HOP_TYPE_PARTNER) {
    const partner = ctx.partnersById.get(String(hop.partner_id));
    return {
      handler_type: partnerType(),
      handler: {
        id: hop.partner_id || null,
        label: partner ? partner.name || null : null,
        official: null,
        branch: null,
      },
    };
  }

  if (hop.type === ROUTE_HOP_TYPE_ACCOUNT) {
    const linkedPartner = ctx.partnersByLinkedAccount.get(String(hop.account_id));
    if (linkedPartner) {
      // Account-owned official name, not the local partner nickname.
      const linkedAccount = ctx.accountsByLinkedAccount.get(String(hop.account_id));
      return {
        handler_type: partnerType(),
        handler: {
          id: linkedPartner._id,
          label: linkedAccount ? linkedAccount.name || null : null,
          official: officialBadge(),
          branch: null,
        },
      };
    }
  }

  // Anomalous / unresolvable hop: fail neutral rather than invent a type.
  return { handler_type: null, handler: null };
}

// Builds the lookup maps every row hydrates against in one batched pass —
// no per-row queries. Locations resolve first because each origin location's
// `destination_id` contributes a city id to resolve.
async function buildDisplayContext(routes, { owner_account_id, locale }) {
  const locationIds = new Set();
  for (const route of routes) {
    if (route.origin_location_id) locationIds.add(String(route.origin_location_id));
    for (const hop of route.hops || []) {
      if (hop && hop.type === ROUTE_HOP_TYPE_LOCATION && hop.location_id) {
        locationIds.add(String(hop.location_id));
      }
    }
  }

  // The owner's partner directory is independent of the location/city
  // chain, so fetch it concurrently. A converted linked-partner hop names
  // the owner's partner whose `linked_account_id` is the hop account, and a
  // `partner` hop names an owner partner by id. Inactive (non-deleted)
  // partners are included so an inactive ref still shows its real name.
  const ownerPartnersPromise = partnersRepository.findActiveByAccount({
    account_id: owner_account_id,
    include_inactive: true,
  });

  const locations = await locationsRepository.findByIds([...locationIds]);
  const locationsById = new Map(locations.map((loc) => [String(loc._id), loc]));

  const cityIds = new Set();
  for (const route of routes) {
    if (route.destination_city_id) cityIds.add(String(route.destination_city_id));
    const originLoc = locationsById.get(String(route.origin_location_id));
    if (originLoc && originLoc.destination_id) {
      cityIds.add(String(originLoc.destination_id));
    }
  }

  // Destinations depend on the resolved origin locations (city ids derive
  // from them); the partner directory does not, so await them together.
  const [destinations, ownerPartners] = await Promise.all([
    destinationsRepository.findByIds([...cityIds]),
    ownerPartnersPromise,
  ]);
  const destinationsById = new Map(destinations.map((d) => [String(d._id), d]));

  const partnersById = new Map();
  const partnersByLinkedAccount = new Map();
  const linkedAccountIds = new Set();
  for (const partner of ownerPartners || []) {
    partnersById.set(String(partner._id), partner);
    if (partner.linked_account_id) {
      partnersByLinkedAccount.set(String(partner.linked_account_id), partner);
      linkedAccountIds.add(String(partner.linked_account_id));
    }
  }

  // A linked partner's OFFICIAL identity is account-owned: the handler label
  // must be the linked account's name, never the owner's local partner
  // nickname. Batch-load those accounts (same primitive the partners list
  // uses, D2) so the display read model resolves the official name without a
  // per-row query.
  const linkedAccounts = await accountsRepository.findByIds([...linkedAccountIds]);
  const accountsByLinkedAccount = new Map(
    (linkedAccounts || []).map((account) => [String(account._id), account]),
  );

  return {
    owner_account_id,
    locationsById,
    destinationsById,
    partnersById,
    partnersByLinkedAccount,
    accountsByLinkedAccount,
    locale,
  };
}

function buildRouteDisplay(route, ctx, locale) {
  const originLoc = ctx.locationsById.get(String(route.origin_location_id));
  const originCity = originLoc ? ctx.destinationsById.get(String(originLoc.destination_id)) : null;
  const destinationCity = ctx.destinationsById.get(String(route.destination_city_id));
  const { handler_type, handler } = buildHandlerDisplay(effectiveHop(route), ctx, locale);
  const active = route.is_active !== false;

  return {
    origin: {
      id: route.origin_location_id || null,
      label: selectLocaleName(originLoc, locale),
      city: {
        id: originLoc && originLoc.destination_id ? originLoc.destination_id : null,
        label: selectLocaleName(originCity, locale),
      },
    },
    destination: {
      id: route.destination_city_id || null,
      label: selectLocaleName(destinationCity, locale),
    },
    handler_type,
    handler,
    is_active: formatRouteStatusDisplayValue(active, locale),
  };
}

// List read model for GET /service-routes. Authority + raw fetch reuse
// listRoutesForAccount; this layer adds locale-resolved DisplayValues and
// resolved names. Returns `{ route, display }` pairs — the controller emits
// the raw route via its serializer and attaches `display` verbatim.
async function listRoutesForDisplay({ account_id, locale }, { user_id } = {}) {
  const routes = await listRoutesForAccount({ account_id }, { user_id });
  if (routes.length === 0) return [];
  const ctx = await buildDisplayContext(routes, { owner_account_id: account_id, locale });
  return routes.map((route) => ({ route, display: buildRouteDisplay(route, ctx, locale) }));
}

module.exports = {
  createRoute,
  listRoutesForAccount,
  listRoutesForDisplay,
  getRouteById,
  updateRoute,
  deactivateRoute,
  listAvailability,
  listGroupedAvailability,
  convertServiceRouteTemplatesForPartnerLink,
  // exposed for focused tests / future internal callers
  assertRouteAuthority,
  validateRouteTemplate,
  normalizeTemplateHops,
  resolveAccountDestinationBranches,
};
