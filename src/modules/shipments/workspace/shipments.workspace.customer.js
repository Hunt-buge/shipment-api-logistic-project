// Customer workspace read model. Backend-owned, read-only derived view
// for a customer account's shipments. This module owns the customer
// workspace envelope: the four stage buckets, the faceted counts, the
// paginated active-bucket page, and the locked row contract (mode,
// status, recipient, route, current_holder, verbatim task).
//
// Visibility is the canonical `buildListQuery` standing reused through
// the repository: a customer is a pure originator, so every visible
// shipment is one they own as `origin_account_id` (the shared query
// also admits `current_account_id` / non-cancelled account hops, which
// a customer never holds). Client input cannot widen this scope — the
// caller's active account id is the only visibility input.
//
// Counts are faceted: one `countDocuments(buildListQuery(...))` per
// bucket honoring the active `mode` + `q`, so a count never fetches or
// discards documents. The active bucket's page is the only `find` that
// materializes rows. Holder line 1 is the resolved `current_account_id`
// account name (batched via `accountsRepository.findByIds`); the shared
// list query is never `.populate`d for it. This module mutates nothing.

const shipmentsRepository = require('../shipments.repository');
const accountsRepository = require('../../accounts/accounts.repository');
const messageKeys = require('../../../config/messageKeys.shared.json');
const { mapReadableMessage } = require('../../../utils/responseMessages');
const {
  formatShipmentStatus,
  formatHolderTypeDisplayValue,
} = require('../shipments.display_values');
const {
  resolveShipmentNextAction,
} = require('../lifecycle/shipments.service.lifecycle.next_action');

const CUSTOMER_WORKSPACE_ROLES = new Set(['admin', 'operations']);

// Stage buckets are the customer workspace row contract. The four keys
// are valid shipment status keys, so their DisplayValues come straight
// from `formatShipmentStatus` (no workspace-local bucket copy). Each
// bucket maps to the status group passed to `buildListQuery` as a comma
// list (the repository expands a multi-value list into `$in`).
const BUCKET_KEYS = Object.freeze([
  'awaiting_pickup',
  'in_transit',
  'out_for_delivery',
  'delivered',
]);

const BUCKET_STATUS_GROUP = Object.freeze({
  awaiting_pickup: 'awaiting_pickup',
  in_transit: 'in_transit,ready_for_collection',
  out_for_delivery: 'out_for_delivery',
  delivered: 'delivered',
});

// `mode` is a customer-facing DisplayValue whose key is the fulfillment
// dimension (`private` = own fleet, `network` = a carrier). Carrier
// identity is not in `mode`; it lives in `current_holder`.
const MODE_BY_FULFILLMENT_TYPE = Object.freeze({
  private: { key: 'private', messageKey: messageKeys.shipmentCustomerWorkspace.modePrivateFleet },
  network: { key: 'network', messageKey: messageKeys.shipmentCustomerWorkspace.modeCarrier },
});

function buildBucketOptions(locale) {
  return BUCKET_KEYS.map((key) => formatShipmentStatus(key, locale));
}

// `mode` ↔ `fulfillment_type` filter mapping. `all` omits the filter;
// `private` / `network` narrow to the matching fulfillment type (the
// filter already exists in `buildListQuery`).
function resolveFulfillmentTypeFilter(mode) {
  if (mode === 'private') return 'private';
  if (mode === 'network') return 'network';
  return undefined;
}

function buildBucketFilters({ visibilityAccountId, bucketKey, fulfillmentType, q }) {
  const filters = {
    visibility_account_id: visibilityAccountId,
    current_status: BUCKET_STATUS_GROUP[bucketKey],
  };
  if (fulfillmentType) filters.fulfillment_type = fulfillmentType;
  if (q) filters.q = q;
  return filters;
}

function buildModeDisplay(fulfillmentType, locale) {
  const entry = MODE_BY_FULFILLMENT_TYPE[fulfillmentType];
  if (!entry) return null;
  return { key: entry.key, label: mapReadableMessage(entry.messageKey, locale) };
}

// City ref carries `id` (allowed for client-side filtering) plus one
// resolved label. City names are dynamic data; the locale only selects
// which stored name to surface — it does not translate a catalogue.
function buildCityRef(populatedCity, locale) {
  if (!populatedCity) return null;
  if (typeof populatedCity !== 'object') {
    return { id: String(populatedCity), label: null };
  }
  const id = populatedCity._id != null ? String(populatedCity._id) : null;
  const name = populatedCity.name || null;
  const nameAr = populatedCity.name_ar || null;
  const label = locale === 'ar' ? nameAr || name || null : name || null;
  return { id, label };
}

function toIdString(value) {
  if (value == null) return null;
  if (typeof value === 'object' && value._id != null) return String(value._id);
  return String(value);
}

// Line 2 of the holder display: the holder-type label. Reuses the
// canonical `formatHolderTypeDisplayValue` for driver / partner; the
// `location` holder is shown to customers as "At facility" (the
// product-decided customer-facing label, distinct from the operator
// "Location"). account / sender / recipient carry no line-2 type.
function buildHolderType(holderType, locale) {
  if (holderType === 'location') {
    return {
      key: 'holder.at_facility',
      label: mapReadableMessage(messageKeys.shipmentCustomerWorkspace.holderAtFacility, locale),
    };
  }
  if (holderType === 'driver' || holderType === 'partner') {
    return formatHolderTypeDisplayValue(holderType, locale);
  }
  return null;
}

// Line-2 detail name for driver / location / partner holders, resolved
// from refs the shared list query already populates. account / sender /
// recipient holders have no detail line.
function buildHolderDetailName(holder) {
  switch (holder.holder_type) {
    case 'driver': {
      const user = holder.user_id;
      if (!user || typeof user !== 'object') return null;
      const parts = [user.first_name, user.last_name].filter(Boolean);
      return parts.length > 0 ? { label: parts.join(' ') } : null;
    }
    case 'location': {
      const location = holder.location_id;
      if (!location || typeof location !== 'object') return null;
      const name = location.name || location.name_ar || location.contact_name || null;
      return name ? { label: name } : null;
    }
    case 'partner': {
      const partner = holder.partner_id;
      const name = partner && typeof partner === 'object' ? partner.name || null : null;
      return name ? { label: name } : null;
    }
    default:
      return null;
  }
}

// Locked current_holder shape:
//   { account: {label}|null, type: {key,label}|null, detail_name: {label}|null } | null
// Line 1 (`account`) is ALWAYS the resolved `current_account_id` name,
// for every holder type. `accountNameById` is the batched name map; the
// fallback is the customer's own account name (they are the origin),
// then null — never a fabricated identity.
function buildCurrentHolder(shipment, locale, accountNameById, ownAccountName) {
  const holder = shipment.current_holder;
  if (!holder || !holder.holder_type) return null;

  const currentAccountId = toIdString(shipment.current_account_id);
  const resolvedName = currentAccountId ? accountNameById.get(currentAccountId) || null : null;
  const accountLabel = resolvedName || ownAccountName || null;

  return {
    account: accountLabel ? { label: accountLabel } : null,
    type: buildHolderType(holder.holder_type, locale),
    detail_name: buildHolderDetailName(holder),
  };
}

function buildRecipientDisplay(recipient) {
  return {
    company: recipient && recipient.company_name ? { label: recipient.company_name } : null,
    name: recipient && recipient.name ? { label: recipient.name } : null,
  };
}

function buildRow(
  shipment,
  { locale, account, user, userRoles, activeMembership },
  accountNameById,
) {
  const ownAccountName = account && account.name ? account.name : null;

  // The single backend-owned action descriptor for the active actor on
  // this shipment, emitted verbatim. The resolver owns the cascade,
  // eligibility, and the localized label / disabled_reason; this module
  // never re-derives, suppresses, or relabels it (escape-hatch tasks
  // included). Customer admin/operations are never the driver branch,
  // so no delivery-run gate is threaded.
  const task = resolveShipmentNextAction({
    shipment,
    account,
    user,
    userRoles,
    activeMembership,
    locale,
  });

  return {
    id: String(shipment._id),
    tracking_id: shipment.tracking_id || null,
    reference_number: shipment.reference_number || null,
    package_count: typeof shipment.package_count === 'number' ? shipment.package_count : 0,
    mode: buildModeDisplay(shipment.fulfillment_type, locale),
    status: formatShipmentStatus(shipment.current_status, locale),
    recipient: buildRecipientDisplay(shipment.recipient),
    route: {
      from_city: buildCityRef(shipment.from_city_id, locale),
      to_city: buildCityRef(shipment.to_city_id, locale),
    },
    current_holder: buildCurrentHolder(shipment, locale, accountNameById, ownAccountName),
    task: task || null,
    last_event_at: shipment.last_event_at || null,
  };
}

// Resolve the distinct `current_account_id`s on the page to their
// account names in one batched read. Missing ids are simply absent from
// the map; the row builder falls back (own account name, then null)
// rather than echoing a raw id.
async function resolveAccountNames(items) {
  const distinctIds = [
    ...new Set(items.map((shipment) => toIdString(shipment.current_account_id)).filter(Boolean)),
  ];
  const map = new Map();
  if (distinctIds.length === 0) return map;
  const accounts = await accountsRepository.findByIds(distinctIds);
  for (const acct of accounts) {
    if (acct && acct._id != null) {
      map.set(String(acct._id), acct.name || null);
    }
  }
  return map;
}

async function getCustomerWorkspace(context = {}) {
  const account = context.account;
  const user = context.user;
  const activeMembership = context.activeMembership;
  const locale = context.locale || 'en';

  // Fail closed. The route middleware gates this, but the service must
  // be safe if called directly: no active account or user means no
  // standing input, so there is nothing this account may see.
  if (!account || !account._id) {
    throw new Error('shipment_customer_workspace_not_eligible');
  }
  if (!user || !user.user_id) {
    throw new Error('shipment_customer_workspace_not_eligible');
  }

  // Customer-account scoped. An inactive account or any non-customer
  // account type has no access here.
  if (account.account_type !== 'customer' || account.is_active !== true) {
    throw new Error('shipment_customer_workspace_not_eligible');
  }

  const role = activeMembership?.role;
  if (!CUSTOMER_WORKSPACE_ROLES.has(role)) {
    throw new Error('shipment_customer_workspace_role_invalid');
  }

  const visibilityAccountId = account._id;
  const fulfillmentType = resolveFulfillmentTypeFilter(context.mode);
  const q = typeof context.q === 'string' && context.q.trim() ? context.q.trim() : undefined;

  // Faceted counts: one count per bucket, honoring the active mode + q.
  const countList = await Promise.all(
    BUCKET_KEYS.map((bucketKey) =>
      shipmentsRepository.countShipments({
        filters: buildBucketFilters({ visibilityAccountId, bucketKey, fulfillmentType, q }),
      }),
    ),
  );
  const counts = BUCKET_KEYS.reduce((acc, bucketKey, index) => {
    acc[bucketKey] = countList[index];
    return acc;
  }, {});

  // Active bucket: the requested one, else the first non-empty in
  // canonical order, else the first bucket (stable when all are empty).
  const requestedBucket = BUCKET_KEYS.includes(context.bucket) ? context.bucket : null;
  const firstNonEmpty = BUCKET_KEYS.find((bucketKey) => counts[bucketKey] > 0);
  const activeBucket = requestedBucket || firstNonEmpty || BUCKET_KEYS[0];

  const page = Number(context.page) > 0 ? Math.floor(Number(context.page)) : 1;
  const limit = Number(context.limit) > 0 ? Math.floor(Number(context.limit)) : 20;

  const { items, total } = await shipmentsRepository.listShipments({
    filters: buildBucketFilters({
      visibilityAccountId,
      bucketKey: activeBucket,
      fulfillmentType,
      q,
    }),
    limit,
    skip: (page - 1) * limit,
  });

  const accountNameById = await resolveAccountNames(items);
  const taskActor = { locale, account, user, userRoles: context.userRoles, activeMembership };
  const rows = items.map((shipment) => buildRow(shipment, taskActor, accountNameById));

  return {
    bucket_options: buildBucketOptions(locale),
    counts,
    page_info: {
      page,
      limit,
      total,
      has_next: page * limit < total,
      has_prev: page > 1,
    },
    rows,
  };
}

module.exports = {
  getCustomerWorkspace,
};
