const mongoose = require('mongoose');
const partnersRepository = require('./partners.repository');
const accountsRepository = require('../accounts/accounts.repository');
const userRolesRepository = require('../user_roles/user_roles.repository');
const serviceRoutesService = require('../service_routes/service_routes.service');
const locationsService = require('../locations/locations.service');
const destinationsRepository = require('../destinations/destinations.repository');
const { normalizePhoneNumber, isValidPhoneNumber } = require('../../utils/phone');

// Normalizes the input through normalizePhoneNumber and validates the result.
// All persisted phones MUST go through this helper — never store a raw or
// pre-validation value in phone_number, since the (account_id, phone_number)
// unique index relies on every row being normalized identically.
function ensureValidPhone(phone) {
  const normalized = normalizePhoneNumber(phone);

  if (!normalized || !isValidPhoneNumber(normalized)) {
    throw new Error('partner_phone_invalid');
  }

  return normalized;
}

const { isDuplicateKeyError } = require('../../utils/mongoErrors');

// Maps an E11000 duplicate-key error from the partners collection to a typed
// error using error.keyPattern (NOT a post-error reread, which would be unsafe
// inside an active transaction — Mongo aborts a transaction on E11000 and any
// further reads on the same session are rejected).
function buildPartnerDuplicateKeyError(error) {
  const keyPattern = (error && error.keyPattern) || {};

  if (Object.prototype.hasOwnProperty.call(keyPattern, 'phone_number')) {
    return new Error('partner_duplicate_phone');
  }

  return error;
}

async function createPartner(payload, options = {}) {
  if (!payload || typeof payload !== 'object') {
    throw new Error('partner_payload_invalid');
  }

  const { account_id, name, phone_number, city_id, created_by } = payload;

  if (!account_id) {
    throw new Error('partner_payload_invalid');
  }

  if (!created_by) {
    throw new Error('partner_payload_invalid');
  }

  if (typeof name !== 'string' || !name.trim()) {
    throw new Error('partner_name_required');
  }

  const trimmedName = name.trim();
  // phone_number is the required identity anchor for a partner. Always
  // normalize + validate here in the service — the validation layer is
  // not trusted to have normalized the persisted value.
  const normalizedPhone = ensureValidPhone(phone_number);

  const existingByPhone = await partnersRepository.findByAccountAndPhone(
    { account_id, phone_number: normalizedPhone },
    options,
  );

  if (existingByPhone && !existingByPhone.is_deleted) {
    throw new Error('partner_duplicate_phone');
  }

  if (existingByPhone && existingByPhone.is_deleted) {
    const set = {
      name: trimmedName,
      phone_number: normalizedPhone,
      is_deleted: false,
      is_active: true,
    };

    if (city_id !== undefined) {
      set.city_id = city_id === null ? null : city_id;
    }

    try {
      return await partnersRepository.updateById(existingByPhone._id, { $set: set }, options);
    } catch (error) {
      if (isDuplicateKeyError(error)) {
        throw buildPartnerDuplicateKeyError(error);
      }
      throw error;
    }
  }

  const data = {
    account_id,
    name: trimmedName,
    phone_number: normalizedPhone,
    created_by,
    is_active: true,
    is_deleted: false,
  };

  if (city_id !== undefined && city_id !== null) {
    data.city_id = city_id;
  }

  try {
    return await partnersRepository.createPartner(data, options);
  } catch (error) {
    if (isDuplicateKeyError(error)) {
      throw buildPartnerDuplicateKeyError(error);
    }
    throw error;
  }
}

async function listPartners(
  { account_id, phone, name, city_id, linked_account_id, include_inactive } = {},
  options = {},
) {
  if (!account_id) {
    throw new Error('partner_payload_invalid');
  }

  let phone_number;

  if (phone !== undefined && phone !== null && String(phone).trim() !== '') {
    phone_number = ensureValidPhone(phone);
  }

  const trimmedName = typeof name === 'string' && name.trim() ? name.trim() : undefined;
  const normalizedIncludeInactive = include_inactive === true || include_inactive === 'true';

  return await partnersRepository.findActiveByAccount(
    {
      account_id,
      phone_number,
      name: trimmedName,
      city_id: city_id || undefined,
      linked_account_id: linked_account_id || undefined,
      include_inactive: normalizedIncludeInactive,
    },
    options,
  );
}

async function getPartnerById({ id, account_id }, options = {}) {
  if (!id) {
    throw new Error('partner_not_found');
  }

  const partner = await partnersRepository.findById(id, options);

  if (!partner || partner.is_deleted) {
    throw new Error('partner_not_found');
  }

  if (account_id && String(partner.account_id) !== String(account_id)) {
    throw new Error('partner_not_found');
  }

  return partner;
}

async function updatePartner({ id, account_id, update }, options = {}) {
  if (!update || typeof update !== 'object' || Array.isArray(update)) {
    throw new Error('partner_payload_invalid');
  }

  const existing = await partnersRepository.findById(id, options);

  if (!existing || existing.is_deleted) {
    throw new Error('partner_not_found');
  }

  if (String(existing.account_id) !== String(account_id)) {
    throw new Error('partner_not_found');
  }

  const isLinked = Boolean(existing.linked_account_id);
  const set = {};

  if (update.name !== undefined) {
    // Linked partner: `name` is an optional, clearable local nickname — the
    // official identity comes from the linked account, never this field. An
    // empty/null value clears the nickname. Off-platform partner: `name` is
    // the partner's only identity and stays required.
    if (isLinked) {
      const nextName = typeof update.name === 'string' ? update.name.trim() : '';
      if (nextName !== (existing.name || '')) {
        set.name = nextName;
      }
    } else {
      if (typeof update.name !== 'string' || !update.name.trim()) {
        throw new Error('partner_name_required');
      }
      const trimmed = update.name.trim();
      if (trimmed !== existing.name) {
        set.name = trimmed;
      }
    }
  }

  if (update.phone_number !== undefined) {
    // Phone is link-time match evidence only. Once a partner is linked it is
    // retired (projected null, never re-associated), so setting/editing it on
    // a linked partner is rejected fail-closed — not only at the route layer.
    if (isLinked) {
      throw new Error('partner_linked_phone_not_editable');
    }

    const normalizedPhone = ensureValidPhone(update.phone_number);

    if (normalizedPhone !== existing.phone_number) {
      const conflict = await partnersRepository.findByAccountAndPhone(
        { account_id, phone_number: normalizedPhone },
        options,
      );

      if (conflict && String(conflict._id) !== String(existing._id)) {
        throw new Error('partner_duplicate_phone');
      }

      set.phone_number = normalizedPhone;
    }
  }

  if (update.city_id !== undefined) {
    const nextCityId = update.city_id === null ? null : update.city_id;
    if (String(nextCityId) !== String(existing.city_id || null)) {
      set.city_id = nextCityId;
    }
  }

  // linked_account_id is intentionally NOT updatable through the generic
  // account-scoped PATCH /partners/:id route. Partner-account linking is
  // an operator-admin onboarding action handled by setPartnerLinkedAccount
  // below. The validator in partners.validation.js already rejects this
  // field on the generic surface; defensive guard here keeps the service
  // honest for direct callers / tests.

  if (update.is_active !== undefined) {
    if (typeof update.is_active !== 'boolean') {
      throw new Error('partner_payload_invalid');
    }
    if (update.is_active !== existing.is_active) {
      set.is_active = update.is_active;
    }
  }

  if (Object.keys(set).length === 0) {
    return existing;
  }

  try {
    return await partnersRepository.updateById(existing._id, { $set: set }, options);
  } catch (error) {
    if (isDuplicateKeyError(error)) {
      throw buildPartnerDuplicateKeyError(error);
    }
    throw error;
  }
}

// Builds the hydration context the controller's `formatPartner` serializer
// needs to project official identity + coverage, batched at the list layer so
// there is NO per-row query (no N+1). Mirrors how the service-routes display
// read model batches its lookups. For the supplied partner(s) it collects:
//   - linked-account ids → batch `accountsRepository.findByIds` (D2) for the
//     account-owned official name;
//   - per linked account, the served-city ids from the shared `locations`
//     helper (`getAccountServedCityIds`) — the SAME source route branch
//     resolution uses, so coverage and routes cannot drift;
//   - off-platform partners' single `city_id`;
// then batch-loads every referenced destination city in one query and resolves
// each partner's coverage cities. The serializer takes the pre-hydrated result
// and performs no data access of its own.
async function buildPartnersDisplayContext(partners, { locale } = {}) {
  const list = (Array.isArray(partners) ? partners : [partners]).filter(Boolean);

  const linkedAccountIds = new Set();
  const cityIds = new Set();
  for (const partner of list) {
    if (partner.linked_account_id) {
      linkedAccountIds.add(String(partner.linked_account_id));
    } else if (partner.city_id) {
      cityIds.add(String(partner.city_id));
    }
  }

  // Linked-account official names (D2) and per-account served-city ids (shared
  // locations helper) are independent, so resolve them together.
  const servedCityIdsByAccount = new Map();
  const [linkedAccounts] = await Promise.all([
    accountsRepository.findByIds([...linkedAccountIds]),
    Promise.all(
      [...linkedAccountIds].map(async (accountId) => {
        const servedCityIds = await locationsService.getAccountServedCityIds(accountId);
        servedCityIdsByAccount.set(accountId, servedCityIds);
        for (const id of servedCityIds) {
          cityIds.add(String(id));
        }
      }),
    ),
  ]);

  const accountsByLinkedAccountId = new Map(
    (linkedAccounts || []).map((account) => [String(account._id), account]),
  );

  const destinations = await destinationsRepository.findByIds([...cityIds]);
  const destinationsById = new Map(
    (destinations || []).map((destination) => [String(destination._id), destination]),
  );

  const toCity = (cityId) => {
    const destination = destinationsById.get(String(cityId));
    if (!destination) return null;
    return {
      id: String(destination._id),
      name: destination.name,
      name_ar: destination.name_ar ?? null,
    };
  };

  const coverageCitiesByPartnerId = new Map();
  for (const partner of list) {
    let cities = [];
    if (partner.linked_account_id) {
      const servedCityIds = servedCityIdsByAccount.get(String(partner.linked_account_id)) || [];
      cities = servedCityIds.map(toCity).filter(Boolean);
    } else if (partner.city_id) {
      const city = toCity(partner.city_id);
      cities = city ? [city] : [];
    }
    coverageCitiesByPartnerId.set(String(partner._id), cities);
  }

  return { accountsByLinkedAccountId, coverageCitiesByPartnerId, locale };
}

async function deletePartner({ id, account_id }, options = {}) {
  const existing = await partnersRepository.findById(id, options);

  if (!existing || existing.is_deleted) {
    throw new Error('partner_not_found');
  }

  if (String(existing.account_id) !== String(account_id)) {
    throw new Error('partner_not_found');
  }

  return await partnersRepository.updateById(existing._id, { is_deleted: true }, options);
}

// -----------------------------------------------------------------------
// Operator-admin partner-account linking
// -----------------------------------------------------------------------
//
// These helpers back the GET /operator/accounts/:accountId/partner-link-
// candidates and PATCH /operator/partners/:partnerId/link-account routes.
// They are operator-admin-only at the route layer (requireOperatorAdmin)
// and intentionally bypass the active-account constraint that gates the
// generic /partners surface, because the operator is acting on behalf of
// the platform during logistics-account onboarding.
//
// Linking semantics:
//   - Target accounts must be active and account_type === 'logistics'.
//   - Match anchor is the normalized phone_number on active, non-deleted
//     admin user_roles for the target account; operations / driver roles
//     are NOT match anchors.
//   - Candidate partners are active, non-deleted, scanned across ALL owner
//     accounts (the operator may surface partners owned by other accounts
//     to be linked to the target logistics account).
//   - linked_account_id is the only field mutated by the link/unlink flow.

async function findPartnerLinkCandidates({ accountId } = {}) {
  if (!accountId) {
    throw new Error('partner_link_target_account_not_found');
  }

  const account = await accountsRepository.findById(accountId);
  if (!account) {
    throw new Error('partner_link_target_account_not_found');
  }
  if (!account.is_active) {
    throw new Error('partner_link_target_account_inactive');
  }
  if (String(account.account_type) !== 'logistics') {
    throw new Error('partner_link_target_account_not_logistics');
  }

  const adminRoles = await userRolesRepository.findActiveAdminRolesForAccount(accountId);

  // Build a phone → admin-user index. Admin user_role rows always
  // populate user_id (verified by the repository helper). Skip rows
  // whose population resolved to null (defensive against orphaned rows).
  const phoneToAdmins = new Map();
  for (const role of adminRoles) {
    const user = role.user_id;
    if (!user || typeof user !== 'object') continue;
    const phone = normalizePhoneNumber(user.phone_number);
    if (!phone || !isValidPhoneNumber(phone)) continue;
    const list = phoneToAdmins.get(phone) || [];
    list.push(user);
    phoneToAdmins.set(phone, list);
  }

  const phoneNumbers = Array.from(phoneToAdmins.keys());
  if (phoneNumbers.length === 0) {
    return [];
  }

  const partners = await partnersRepository.findActiveByPhoneNumbersGlobal(phoneNumbers);

  // Backend contract: ONE candidate row per matched partner, not per
  // matched admin. The operator UI is single-select partner linking, so
  // when two admins on the target logistics account share the same
  // normalized phone number and a partner matches that phone, we MUST
  // NOT surface the same partner twice. A deterministic tie-breaker
  // picks the surfaced `matchedUser` for display:
  //   1. lowest `_id` (stringified) among matched admins; this is the
  //      Mongo-creation order and is stable across reads.
  //   2. fallback to `phone_number` (already normalized) if `_id`
  //      cannot be stringified.
  //   3. fallback to '' so the comparator is always total.
  // The repository helper also applies a `sort({ user_id: 1 })` so the
  // wire/log surface is predictable, but the service does not rely on
  // input ordering for correctness.
  const candidates = [];
  for (const partner of partners) {
    const matchedAdmins = phoneToAdmins.get(partner.phone_number) || [];
    // Defensive: a partner whose phone_number is in the $in list but
    // somehow has no matching admin index entry should not appear.
    if (matchedAdmins.length === 0) continue;

    candidates.push({
      partner,
      matchedUser: pickDeterministicMatchedAdmin(matchedAdmins),
    });
  }

  return candidates;
}

function adminStableKey(user) {
  if (user && user._id) {
    try {
      return String(user._id);
    } catch (_err) {
      // Fall through to phone fallback.
    }
  }
  if (user && typeof user.phone_number === 'string') {
    return user.phone_number;
  }
  return '';
}

function pickDeterministicMatchedAdmin(matchedAdmins) {
  if (!Array.isArray(matchedAdmins) || matchedAdmins.length === 0) return null;
  if (matchedAdmins.length === 1) return matchedAdmins[0];
  let best = matchedAdmins[0];
  let bestKey = adminStableKey(best);
  for (let i = 1; i < matchedAdmins.length; i += 1) {
    const candidate = matchedAdmins[i];
    const candidateKey = adminStableKey(candidate);
    if (candidateKey < bestKey) {
      best = candidate;
      bestKey = candidateKey;
    }
  }
  return best;
}

async function setPartnerLinkedAccount({ partnerId, linkedAccountId } = {}) {
  if (!partnerId) {
    throw new Error('partner_not_found');
  }

  const partner = await partnersRepository.findById(partnerId);
  if (!partner || partner.is_deleted) {
    throw new Error('partner_not_found');
  }

  // Unlink: clear the partner link and leave service-route templates
  // untouched. Route hops rewritten by an earlier link are not
  // reverse-converted — the rewritten hops carry no field that
  // records the original off-platform partner, so the conversion
  // layer cannot reliably tell which of today's hops once referenced
  // this partner.
  if (linkedAccountId === null) {
    return await partnersRepository.updateLinkedAccountById(partner._id, null);
  }

  const existingLinkedAccountId = partner.linked_account_id
    ? String(partner.linked_account_id)
    : null;
  const requestedLinkedAccountId = String(linkedAccountId);

  // Re-link to a different account is rejected. Once partner P has
  // been linked to account A, the service-route conversion layer
  // rewrites every matching template hop into the form required by
  // that target — without persisting any field that records the
  // original partner reference. Re-pointing those rewritten hops at
  // a different account B would require guessing which of today's
  // hops once came from P, so the operation refuses rather than
  // guess. Operators must unlink first if the intent really is to
  // drop the link; switching the target account is not a supported
  // operation.
  if (existingLinkedAccountId && existingLinkedAccountId !== requestedLinkedAccountId) {
    throw new Error('partner_relink_forbidden');
  }

  const account = await accountsRepository.findById(linkedAccountId);
  if (!account) {
    throw new Error('partner_linked_account_invalid');
  }
  if (!account.is_active) {
    throw new Error('partner_linked_account_inactive');
  }
  if (String(account.account_type) !== 'logistics') {
    throw new Error('partner_linked_account_not_logistics');
  }

  // Atomic link: every affected service-route template rewrite AND
  // the partner link-only repo write run inside one Mongo
  // transaction. The conversion helper still pre-validates every
  // affected route's resulting template and can throw
  // `partner_link_service_route_conversion_conflict` (or a specific
  // zero/multiple branch error) BEFORE any write runs. If any
  // individual route update fails after another route's update has
  // already executed in the same transaction, or if the partner-link
  // write itself fails, the transaction aborts and no service-route
  // template or partner record reflects a partial mutation.
  //
  // Idempotency on same-value relink: when the partner is already
  // linked to the same account, the template's matching partner hops
  // have already been converted in a prior link, the helper finds
  // zero matching partner hops left, and the link write is a no-op
  // overwrite. The transaction still runs (it is cheap) so the call
  // shape stays uniform.
  const session = await mongoose.startSession();
  try {
    let updatedPartner = null;
    await session.withTransaction(async () => {
      await serviceRoutesService.convertServiceRouteTemplatesForPartnerLink({
        partner_id: partner._id,
        partner_owner_account_id: partner.account_id,
        linked_account_id: linkedAccountId,
        session,
      });
      updatedPartner = await partnersRepository.updateLinkedAccountById(
        partner._id,
        linkedAccountId,
        { session },
      );
    });
    return updatedPartner;
  } finally {
    await session.endSession();
  }
}

module.exports = {
  createPartner,
  listPartners,
  getPartnerById,
  updatePartner,
  deletePartner,
  buildPartnersDisplayContext,
  findPartnerLinkCandidates,
  setPartnerLinkedAccount,
};
