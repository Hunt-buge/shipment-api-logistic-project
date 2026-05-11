const partnersRepository = require('./partners.repository');
const accountsRepository = require('../accounts/accounts.repository');
const accountCoverageRepository = require('../account_coverage/account_coverage.repository');
const userRolesRepository = require('../user_roles/user_roles.repository');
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

function isDuplicateKeyError(error) {
    return Boolean(error && error.code === 11000);
}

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
        options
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
            return await partnersRepository.updateById(
                existingByPhone._id,
                { $set: set },
                options
            );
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
    options = {}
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
        options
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

    const set = {};

    if (update.name !== undefined) {
        if (typeof update.name !== 'string' || !update.name.trim()) {
            throw new Error('partner_name_required');
        }
        const trimmed = update.name.trim();
        if (trimmed !== existing.name) {
            set.name = trimmed;
        }
    }

    if (update.phone_number !== undefined) {
        const normalizedPhone = ensureValidPhone(update.phone_number);

        if (normalizedPhone !== existing.phone_number) {
            const conflict = await partnersRepository.findByAccountAndPhone(
                { account_id, phone_number: normalizedPhone },
                options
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

async function deletePartner({ id, account_id }, options = {}) {
    const existing = await partnersRepository.findById(id, options);

    if (!existing || existing.is_deleted) {
        throw new Error('partner_not_found');
    }

    if (String(existing.account_id) !== String(account_id)) {
        throw new Error('partner_not_found');
    }

    return await partnersRepository.updateById(
        existing._id,
        { is_deleted: true },
        options
    );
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

    if (linkedAccountId === null) {
        return await partnersRepository.updateLinkedAccountById(partner._id, null);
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

    return await partnersRepository.updateLinkedAccountById(partner._id, linkedAccountId);
}

// -----------------------------------------------------------------------
// Customer-create partner candidate read path
// -----------------------------------------------------------------------
//
// Backs GET /partners/customer-shipment-candidates. Returns the active,
// non-deleted partners of the active account that can carry a
// customer-origin shipment from `from_city_id` to `to_city_id`:
//
//   * unlinked / off-platform partners are always included — the system
//     cannot verify their serviceability, so the customer must keep the
//     option to pick them.
//   * linked partners (linked_account_id set) are included only when the
//     linked logistics account has an active coverage row marking
//     `from_city_id` as `can_ship_from` AND an active coverage row
//     marking `to_city_id` as `can_deliver_to`. Raw coverage rows are
//     never returned to the caller.
//
// `partner.city_id` is intentionally NOT used as shipment serviceability;
// it is only the partner's stored city tag. Serviceability is owned by
// account_coverage of the linked logistics account.
async function findCustomerShipmentCandidates(
    { account_id, from_city_id, to_city_id } = {},
    options = {}
) {
    if (!account_id) {
        throw new Error('partner_payload_invalid');
    }
    if (!from_city_id || !to_city_id) {
        throw new Error('partner_payload_invalid');
    }

    const partners = await partnersRepository.findActiveByAccount(
        { account_id, include_inactive: false },
        options
    );

    const linkedAccountIds = Array.from(
        new Set(
            partners
                .filter((partner) => partner && partner.linked_account_id)
                .map((partner) => String(partner.linked_account_id))
        )
    );

    if (linkedAccountIds.length === 0) {
        return partners;
    }

    const coverageRows = await accountCoverageRepository.findActiveByAccountIdsAndDestinations(
        {
            account_ids: linkedAccountIds,
            destination_ids: [String(from_city_id), String(to_city_id)],
        },
        options
    );

    const eligibility = new Map();
    for (const row of coverageRows) {
        const acct = String(row.account_id);
        const destination = String(row.destination_id);
        const entry = eligibility.get(acct) || { ship_from: false, deliver_to: false };
        if (destination === String(from_city_id) && row.can_ship_from === true) {
            entry.ship_from = true;
        }
        if (destination === String(to_city_id) && row.can_deliver_to === true) {
            entry.deliver_to = true;
        }
        eligibility.set(acct, entry);
    }

    return partners.filter((partner) => {
        if (!partner.linked_account_id) return true;
        const status = eligibility.get(String(partner.linked_account_id));
        return Boolean(status && status.ship_from && status.deliver_to);
    });
}

// Customer-create write-time coverage gate. Given a list of linked
// logistics account_ids that will participate in the shipment route
// (a linked partner's linked_account_id, the account_id of each
// non-cancelled route_chain hop, or both), verify each account has
// active coverage marking the origin city as `can_ship_from` and the
// destination city as `can_deliver_to`. Throws the existing
// shipment_coverage_* errors used by the shipment controller mapper so
// the wire vocabulary matches the shipment-create error family.
//
// Skips quietly when `linked_account_ids` is empty — callers (the
// shipment service) use that signal for unlinked / off-platform partner
// routing where the system cannot verify coverage and must not invent
// an answer.
async function assertCustomerShipmentCoverage(
    { linked_account_ids, from_city_id, to_city_id } = {},
    options = {}
) {
    if (!Array.isArray(linked_account_ids) || linked_account_ids.length === 0) {
        return;
    }
    if (!from_city_id || !to_city_id) {
        throw new Error('partner_payload_invalid');
    }

    const accountIds = Array.from(new Set(linked_account_ids.map(String)));

    const rows = await accountCoverageRepository.findActiveByAccountIdsAndDestinations(
        {
            account_ids: accountIds,
            destination_ids: [String(from_city_id), String(to_city_id)],
        },
        options
    );

    const eligibility = new Map();
    for (const row of rows) {
        const acct = String(row.account_id);
        const destination = String(row.destination_id);
        const entry = eligibility.get(acct) || { ship_from: false, deliver_to: false };
        if (destination === String(from_city_id) && row.can_ship_from === true) {
            entry.ship_from = true;
        }
        if (destination === String(to_city_id) && row.can_deliver_to === true) {
            entry.deliver_to = true;
        }
        eligibility.set(acct, entry);
    }

    for (const acct of accountIds) {
        const status = eligibility.get(acct);
        if (!status || !status.ship_from) {
            throw new Error('shipment_coverage_ship_from_not_allowed');
        }
        if (!status.deliver_to) {
            throw new Error('shipment_coverage_deliver_to_not_allowed');
        }
    }
}

module.exports = {
    createPartner,
    listPartners,
    getPartnerById,
    updatePartner,
    deletePartner,
    findPartnerLinkCandidates,
    setPartnerLinkedAccount,
    findCustomerShipmentCandidates,
    assertCustomerShipmentCoverage,
};
