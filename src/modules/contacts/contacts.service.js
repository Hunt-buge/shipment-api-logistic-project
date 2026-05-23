const contactsRepository = require('./contacts.repository');
const usersRepository = require('../users/users.repository');
const destinationsRepository = require('../destinations/destinations.repository');
const { normalizePhoneNumber, isValidPhoneNumber } = require('../../utils/phone');

// Returns the normalized phone (already validated) or throws contact_phone_invalid.
// All persisted phones (contacts.phone_number and the value compared against
// users.phone_number) MUST be passed through this helper first.
function ensureValidPhone(phone) {
    const normalized = normalizePhoneNumber(phone);

    if (!normalized || !isValidPhoneNumber(normalized)) {
        throw new Error('contact_phone_invalid');
    }

    return normalized;
}

// Normalize external_id input. Returns:
// - undefined: caller did not specify external_id (no-op for that field)
// - null:      caller explicitly cleared external_id (will $unset on update,
//              omitted from create payload)
// - string:    trimmed, non-empty external_id to apply
function normalizeExternalIdInput(value) {
    if (value === undefined) {
        return undefined;
    }

    if (value === null) {
        return null;
    }

    const trimmed = typeof value === 'string' ? value.trim() : String(value).trim();
    return trimmed === '' ? null : trimmed;
}

// Normalize a free-text address-memory string (`area` / `address`). Returns:
// - undefined: caller did not specify the field (no-op)
// - null:      caller explicitly cleared the field
// - string:    trimmed value (may be empty string — both empty and null are
//              valid representations of "no value", and the model stores them
//              as given for round-trippability)
function normalizeAddressTextInput(value) {
    if (value === undefined) {
        return undefined;
    }

    if (value === null) {
        return null;
    }

    return typeof value === 'string' ? value.trim() : String(value).trim();
}

// Resolve a city_id input. Returns undefined when caller did not specify the
// field, null when caller explicitly cleared it, or the validated city id
// (string) when present. Throws contact_city_id_invalid if the id does not
// resolve to an active destination of type 'city' — the same source of truth
// shipment create uses for from/to city ids (see shipments.service.validateCity).
async function resolveAndValidateCityId(value, options = {}) {
    if (value === undefined) {
        return undefined;
    }

    if (value === null) {
        return null;
    }

    const cityId = String(value);
    const destination = await destinationsRepository.findById(cityId);

    if (!destination || destination.type !== 'city' || !destination.is_active) {
        throw new Error('contact_city_id_invalid');
    }

    return cityId;
}

// Resolves the verified user id (if any) for a (already-normalized) phone.
// Forwards options.session so the lookup runs on the caller's transaction
// and stays consistent with the contact write that uses the result.
async function resolveLinkedUserIdForPhone(normalizedPhone, options = {}) {
    const user = await usersRepository.findByPhoneNumber(normalizedPhone, options);

    if (!user || !user.is_phone_verified) {
        return null;
    }

    return user._id;
}

function isDuplicateKeyError(error) {
    return Boolean(error && error.code === 11000);
}

// Maps an E11000 duplicate-key error from the contacts collection to a typed
// error using error.keyPattern (NOT a post-error reread, which would be unsafe
// inside an active transaction — Mongo aborts a transaction on E11000 and any
// further reads on the same session are rejected).
//
// Returns the typed Error to throw, or the original error if the index isn't
// recognized.
function buildContactDuplicateKeyError(error) {
    const keyPattern = (error && error.keyPattern) || {};

    if (Object.prototype.hasOwnProperty.call(keyPattern, 'external_id')) {
        return new Error('contact_duplicate_external_id');
    }

    if (Object.prototype.hasOwnProperty.call(keyPattern, 'phone_number')) {
        return new Error('contact_duplicate_phone');
    }

    return error;
}

async function ensureExternalIdAvailableInAccount({ account_id, external_id, excludeId }, options) {
    if (!external_id) {
        return null;
    }

    const conflict = await contactsRepository.findByAccountAndExternalId(
        { account_id, external_id },
        options
    );

    if (conflict && (!excludeId || String(conflict._id) !== String(excludeId))) {
        throw new Error('contact_duplicate_external_id');
    }

    return conflict;
}

async function createContact(payload, options = {}) {
    if (!payload || typeof payload !== 'object') {
        throw new Error('contact_payload_invalid');
    }

    const {
        account_id,
        name,
        phone_number,
        company_name,
        external_id,
        city_id,
        area,
        address,
    } = payload;

    if (!account_id) {
        throw new Error('contact_account_required');
    }

    if (typeof name !== 'string' || !name.trim()) {
        throw new Error('contact_name_required');
    }

    const normalizedPhone = ensureValidPhone(phone_number);
    const normalizedExternalId = normalizeExternalIdInput(external_id);

    // Address-memory inputs. city_id is validated against the destinations
    // collection (must exist, be type 'city', and active) — same rule shipment
    // create applies to from/to city ids. Skipped when the field is absent.
    const resolvedCityId = await resolveAndValidateCityId(city_id, options);
    const normalizedArea = normalizeAddressTextInput(area);
    const normalizedAddress = normalizeAddressTextInput(address);

    const existingByPhone = await contactsRepository.findByAccountAndPhone(
        { account_id, phone_number: normalizedPhone },
        options
    );

    let existingByExternalId = null;
    if (normalizedExternalId) {
        existingByExternalId = await contactsRepository.findByAccountAndExternalId(
            { account_id, external_id: normalizedExternalId },
            options
        );
    }

    // Cross-conflict: external_id already used by a different contact than the
    // one resolved by phone in the same account. Phone is the identity anchor;
    // we cannot silently move external_id from one row to another.
    if (
        existingByExternalId
        && existingByPhone
        && String(existingByExternalId._id) !== String(existingByPhone._id)
    ) {
        throw new Error('contact_external_id_phone_conflict');
    }

    if (existingByExternalId && !existingByPhone) {
        throw new Error('contact_duplicate_external_id');
    }

    if (existingByPhone && !existingByPhone.is_deleted) {
        throw new Error('contact_duplicate_phone');
    }

    const linked_user_id = await resolveLinkedUserIdForPhone(normalizedPhone, options);

    const trimmedName = name.trim();
    const normalizedCompanyName = company_name === undefined
        ? undefined
        : (company_name === null
            ? null
            : (typeof company_name === 'string' ? company_name.trim() : company_name));

    if (existingByPhone && existingByPhone.is_deleted) {
        const set = {
            name: trimmedName,
            phone_number: normalizedPhone,
            linked_user_id,
            is_deleted: false,
        };

        if (normalizedCompanyName !== undefined) {
            set.company_name = normalizedCompanyName;
        }

        if (resolvedCityId !== undefined) {
            set.city_id = resolvedCityId;
        }

        if (normalizedArea !== undefined) {
            set.area = normalizedArea;
        }

        if (normalizedAddress !== undefined) {
            set.address = normalizedAddress;
        }

        const unset = {};

        if (normalizedExternalId === null) {
            unset.external_id = '';
        } else if (normalizedExternalId !== undefined) {
            set.external_id = normalizedExternalId;
        }

        const restoreUpdate = { $set: set };
        if (Object.keys(unset).length > 0) {
            restoreUpdate.$unset = unset;
        }

        try {
            return await contactsRepository.updateById(existingByPhone._id, restoreUpdate, options);
        } catch (error) {
            if (isDuplicateKeyError(error)) {
                throw buildContactDuplicateKeyError(error);
            }
            throw error;
        }
    }

    const data = {
        account_id,
        name: trimmedName,
        phone_number: normalizedPhone,
        linked_user_id,
        is_deleted: false,
    };

    if (normalizedCompanyName !== undefined) {
        data.company_name = normalizedCompanyName;
    }

    if (normalizedExternalId) {
        data.external_id = normalizedExternalId;
    }

    if (resolvedCityId !== undefined) {
        data.city_id = resolvedCityId;
    }

    if (normalizedArea !== undefined) {
        data.area = normalizedArea;
    }

    if (normalizedAddress !== undefined) {
        data.address = normalizedAddress;
    }

    try {
        return await contactsRepository.createContact(data, options);
    } catch (error) {
        if (isDuplicateKeyError(error)) {
            throw buildContactDuplicateKeyError(error);
        }
        throw error;
    }
}

async function listContacts({ account_id, phone, name, external_id } = {}, options = {}) {
    if (!account_id) {
        throw new Error('contact_account_required');
    }

    let phone_number;

    if (phone !== undefined && phone !== null && String(phone).trim() !== '') {
        phone_number = ensureValidPhone(phone);
    }

    const trimmedName = typeof name === 'string' && name.trim() ? name.trim() : undefined;
    const trimmedExternalId = typeof external_id === 'string' && external_id.trim()
        ? external_id.trim()
        : undefined;

    return await contactsRepository.findActiveByAccount(
        {
            account_id,
            phone_number,
            name: trimmedName,
            external_id: trimmedExternalId,
        },
        options
    );
}

async function getContactById({ id, account_id }, options = {}) {
    if (!id) {
        throw new Error('contact_not_found');
    }

    const contact = await contactsRepository.findById(id, options);

    if (!contact || contact.is_deleted) {
        throw new Error('contact_not_found');
    }

    if (account_id && String(contact.account_id) !== String(account_id)) {
        throw new Error('contact_not_found');
    }

    return contact;
}

async function updateContact({ id, account_id, update }, options = {}) {
    if (!update || typeof update !== 'object' || Array.isArray(update)) {
        throw new Error('contact_payload_invalid');
    }

    const existing = await contactsRepository.findById(id, options);

    if (!existing || existing.is_deleted) {
        throw new Error('contact_not_found');
    }

    if (String(existing.account_id) !== String(account_id)) {
        throw new Error('contact_not_found');
    }

    const set = {};
    const unset = {};

    if (update.name !== undefined) {
        if (typeof update.name !== 'string' || !update.name.trim()) {
            throw new Error('contact_name_required');
        }
        set.name = update.name.trim();
    }

    if (update.company_name !== undefined) {
        set.company_name = update.company_name === null
            ? null
            : (typeof update.company_name === 'string' ? update.company_name.trim() : update.company_name);
    }

    if (update.external_id !== undefined) {
        const normalizedExternalId = normalizeExternalIdInput(update.external_id);

        if (normalizedExternalId === null) {
            unset.external_id = '';
        } else if (normalizedExternalId !== (existing.external_id || null)) {
            await ensureExternalIdAvailableInAccount(
                {
                    account_id,
                    external_id: normalizedExternalId,
                    excludeId: existing._id,
                },
                options
            );
            set.external_id = normalizedExternalId;
        }
    }

    if (update.phone_number !== undefined) {
        const normalizedPhone = ensureValidPhone(update.phone_number);

        if (normalizedPhone !== existing.phone_number) {
            const conflict = await contactsRepository.findByAccountAndPhone(
                {
                    account_id,
                    phone_number: normalizedPhone,
                },
                options
            );

            if (conflict && String(conflict._id) !== String(existing._id)) {
                throw new Error('contact_duplicate_phone');
            }

            set.phone_number = normalizedPhone;
            set.linked_user_id = await resolveLinkedUserIdForPhone(normalizedPhone, options);
        }
    }

    if (update.city_id !== undefined) {
        set.city_id = await resolveAndValidateCityId(update.city_id, options);
    }

    if (update.area !== undefined) {
        set.area = normalizeAddressTextInput(update.area);
    }

    if (update.address !== undefined) {
        set.address = normalizeAddressTextInput(update.address);
    }

    const hasSet = Object.keys(set).length > 0;
    const hasUnset = Object.keys(unset).length > 0;

    if (!hasSet && !hasUnset) {
        return existing;
    }

    const mongoUpdate = {};
    if (hasSet) mongoUpdate.$set = set;
    if (hasUnset) mongoUpdate.$unset = unset;

    try {
        return await contactsRepository.updateById(existing._id, mongoUpdate, options);
    } catch (error) {
        if (isDuplicateKeyError(error)) {
            throw buildContactDuplicateKeyError(error);
        }
        throw error;
    }
}

async function deleteContact({ id, account_id }, options = {}) {
    const existing = await contactsRepository.findById(id, options);

    if (!existing || existing.is_deleted) {
        throw new Error('contact_not_found');
    }

    if (String(existing.account_id) !== String(account_id)) {
        throw new Error('contact_not_found');
    }

    return await contactsRepository.updateById(
        existing._id,
        { is_deleted: true },
        options
    );
}

// Resolve a single sender/recipient contact during shipment create. Runs inside
// the caller's transaction (options.session). Returns { contact_id } so callers
// can continue to write the immutable shipment snapshot from the
// (already-normalized) submitted values.
//
// Identity rules:
// - Phone is the identity anchor.
// - external_id (when provided) must agree with the phone-resolved contact in
//   the same account; if they resolve to different contacts, fail.
// - shipment create never silently backfills external_id onto an existing
//   active contact. If the caller submits external_id and the matched contact
//   has no stored external_id, fail explicitly with
//   contact_external_id_not_set_on_contact. (Use the contact API to set
//   external_id explicitly.)
// - Restore from soft-deleted unsets any stale external_id when no external_id
//   is submitted on the shipment.
// - explicit contact_id (when provided) must match phone and external_id.
// - Duplicate-key errors observed during write are NEVER recovered via
//   in-transaction reread; they are translated to a typed error so the caller
//   (or the transaction) can decide what to do.
async function resolveShipmentContact(
    { account_id, contact_id, name, phone_number, external_id },
    options = {}
) {
    if (!account_id) {
        throw new Error('contact_account_required');
    }

    const normalizedPhone = ensureValidPhone(phone_number);
    const submittedName = typeof name === 'string' ? name.trim() : '';

    if (!submittedName) {
        throw new Error('contact_name_required');
    }

    const normalizedExternalId = normalizeExternalIdInput(external_id);
    const submittedExternalId = normalizedExternalId || null;

    if (contact_id) {
        const existing = await contactsRepository.findById(contact_id, options);

        if (!existing || existing.is_deleted) {
            throw new Error('contact_not_found');
        }

        if (String(existing.account_id) !== String(account_id)) {
            throw new Error('contact_not_found');
        }

        if (existing.phone_number !== normalizedPhone) {
            throw new Error('contact_phone_mismatch');
        }

        const storedExternalId = existing.external_id || null;
        if (submittedExternalId && submittedExternalId !== storedExternalId) {
            throw new Error('contact_external_id_mismatch');
        }

        if (existing.name !== submittedName) {
            try {
                await contactsRepository.updateById(
                    existing._id,
                    { name: submittedName },
                    options
                );
            } catch (error) {
                if (isDuplicateKeyError(error)) {
                    throw buildContactDuplicateKeyError(error);
                }
                throw error;
            }
        }

        return { contact_id: existing._id };
    }

    const existingByPhone = await contactsRepository.findByAccountAndPhone(
        { account_id, phone_number: normalizedPhone },
        options
    );

    let existingByExternalId = null;
    if (submittedExternalId) {
        existingByExternalId = await contactsRepository.findByAccountAndExternalId(
            { account_id, external_id: submittedExternalId },
            options
        );
    }

    if (
        existingByExternalId
        && existingByPhone
        && String(existingByExternalId._id) !== String(existingByPhone._id)
    ) {
        throw new Error('contact_external_id_phone_conflict');
    }

    if (existingByExternalId && !existingByPhone) {
        // external_id is "stuck" on a contact whose phone differs from the
        // submitted phone. Phone is the identity anchor — fail.
        throw new Error('contact_external_id_phone_conflict');
    }

    if (existingByPhone && !existingByPhone.is_deleted) {
        const storedExternalId = existingByPhone.external_id || null;

        if (submittedExternalId && submittedExternalId !== storedExternalId) {
            // Two failure modes share the active-reuse path:
            //   1. contact has a different stored external_id  → mismatch
            //   2. contact has no stored external_id           → not-on-contact
            // Shipment create must not silently backfill the contact's
            // external_id from shipment input, so case (2) is also a
            // hard fail.
            if (storedExternalId === null) {
                throw new Error('contact_external_id_not_set_on_contact');
            }

            throw new Error('contact_external_id_mismatch');
        }

        if (existingByPhone.name !== submittedName) {
            try {
                await contactsRepository.updateById(
                    existingByPhone._id,
                    { name: submittedName },
                    options
                );
            } catch (error) {
                if (isDuplicateKeyError(error)) {
                    throw buildContactDuplicateKeyError(error);
                }
                throw error;
            }
        }

        return { contact_id: existingByPhone._id };
    }

    const linked_user_id = await resolveLinkedUserIdForPhone(normalizedPhone, options);

    if (existingByPhone && existingByPhone.is_deleted) {
        const set = {
            name: submittedName,
            phone_number: normalizedPhone,
            linked_user_id,
            is_deleted: false,
        };
        const unset = {};

        if (submittedExternalId) {
            set.external_id = submittedExternalId;
        } else {
            // No external_id submitted on the shipment: any external_id left
            // on the soft-deleted row is stale metadata from the previous
            // incarnation. Unset it before restoring so it does not silently
            // re-attach to the restored contact.
            unset.external_id = '';
        }

        const update = { $set: set };
        if (Object.keys(unset).length > 0) {
            update.$unset = unset;
        }

        try {
            const restored = await contactsRepository.updateById(
                existingByPhone._id,
                update,
                options
            );
            return { contact_id: restored._id };
        } catch (error) {
            if (isDuplicateKeyError(error)) {
                throw buildContactDuplicateKeyError(error);
            }
            throw error;
        }
    }

    const data = {
        account_id,
        name: submittedName,
        phone_number: normalizedPhone,
        linked_user_id,
        is_deleted: false,
    };

    if (submittedExternalId) {
        data.external_id = submittedExternalId;
    }

    try {
        const created = await contactsRepository.createContact(data, options);
        return { contact_id: created._id };
    } catch (error) {
        if (isDuplicateKeyError(error)) {
            // Critical: do NOT re-read on the same session here. If we are
            // inside a transaction it is already aborted by the E11000 and any
            // further read on this session will fail. Translate to a typed
            // error so the caller (shipments.service.createShipment) can
            // decide whether to retry the whole transaction or surface the
            // conflict to the client.
            throw buildContactDuplicateKeyError(error);
        }
        throw error;
    }
}

// Resolve the recipient contact for a customer-origin shipment create AND
// refresh the contact record with the latest submitted quick-fill values
// (name, company_name, external_id, city_id, area, address) so the next
// customer create form can prefill from the saved values. Phone remains
// the identity anchor; external_id is mutable account-local metadata
// (per-account uniqueness still enforced — a submitted external_id that
// belongs to a different contact is rejected).
//
// Differs from `resolveShipmentContact` (which preserves the strict
// shipment cross-check rules used by the logistics path):
//   * accepts company_name / city_id / area / address;
//   * always writes the submitted quick-fill fields onto the resolved
//     contact (active, soft-deleted-restore, or new);
//   * an external_id submitted while the phone-matched contact already
//     stores a different value updates the contact instead of throwing
//     `contact_external_id_mismatch` (subject to per-account
//     uniqueness — if another active row owns the new external_id,
//     surface `contact_duplicate_external_id` so the caller maps it to
//     the existing recipient_external_id_taken wire key);
//   * the phone-matched contact with no stored external_id + a
//     submitted external_id sets it (no longer rejected as
//     `contact_external_id_not_set_on_contact`);
//   * an external_id that resolves to a different contact than the
//     phone match still rejects with the existing
//     `contact_external_id_phone_conflict` (phone-as-identity anchor
//     is preserved).
//
// `undefined` quick-fill inputs preserve existing contact values; an
// explicit `null` clears the field. `area` is always submitted on
// to_address customer create, so the value is always written; `address`
// is optional and is preserved when omitted.
async function resolveShipmentContactWithQuickFill(
    {
        account_id,
        contact_id,
        name,
        phone_number,
        external_id,
        company_name,
        city_id,
        area,
        address,
    },
    options = {}
) {
    if (!account_id) {
        throw new Error('contact_account_required');
    }

    const normalizedPhone = ensureValidPhone(phone_number);
    const submittedName = typeof name === 'string' ? name.trim() : '';

    if (!submittedName) {
        throw new Error('contact_name_required');
    }

    const submittedExternalId = normalizeExternalIdInput(external_id);
    const submittedCompanyName = (() => {
        if (company_name === undefined) return undefined;
        if (company_name === null) return null;
        const trimmed = String(company_name).trim();
        return trimmed === '' ? null : trimmed;
    })();
    const submittedArea = normalizeAddressTextInput(area);
    const submittedAddress = normalizeAddressTextInput(address);
    const validatedCityId = await resolveAndValidateCityId(city_id, options);

    // Build a Mongoose-style update body that only touches fields the
    // caller actually supplied. `undefined` skips a field; `null`
    // clears it via $unset / $set: null per the existing contacts model
    // conventions (city_id uses $set: null because the schema accepts
    // null as a stored value; external_id uses $unset to keep the
    // partial unique index off the row, mirroring updateContact).
    function buildQuickFillUpdate({ overrideName }) {
        const set = {};
        const unset = {};

        if (overrideName !== undefined) set.name = overrideName;

        if (submittedExternalId === null) unset.external_id = '';
        else if (submittedExternalId !== undefined) set.external_id = submittedExternalId;

        if (submittedCompanyName === null) set.company_name = null;
        else if (submittedCompanyName !== undefined) set.company_name = submittedCompanyName;

        if (validatedCityId === null) set.city_id = null;
        else if (validatedCityId !== undefined) set.city_id = validatedCityId;

        if (submittedArea === null) set.area = null;
        else if (submittedArea !== undefined) set.area = submittedArea;

        if (submittedAddress === null) set.address = null;
        else if (submittedAddress !== undefined) set.address = submittedAddress;

        const update = {};
        if (Object.keys(set).length > 0) update.$set = set;
        if (Object.keys(unset).length > 0) update.$unset = unset;
        return update;
    }

    if (contact_id) {
        const existing = await contactsRepository.findById(contact_id, options);

        if (!existing || existing.is_deleted) {
            throw new Error('contact_not_found');
        }

        if (String(existing.account_id) !== String(account_id)) {
            throw new Error('contact_not_found');
        }

        if (existing.phone_number !== normalizedPhone) {
            throw new Error('contact_phone_mismatch');
        }

        // Quick-fill external_id is mutable. Per-account uniqueness is
        // still enforced — if another active row already owns the
        // submitted external_id, the phone (identity anchor) and the
        // submitted external_id resolve to two different contacts in
        // this account. That's a phone-vs-external_id conflict, not a
        // partial-index uniqueness collision, so it must surface as
        // `contact_external_id_phone_conflict` (→
        // `shipment_recipient_external_id_phone_conflict`) — matching
        // the phone-anchor branch below and the contract documented
        // in `docs/architecture/contacts.md`. The original
        // `ensureExternalIdAvailableInAccount` helper threw
        // `contact_duplicate_external_id` (→
        // `shipment_recipient_external_id_taken`); that error key
        // remains reserved for genuine partial-index collisions
        // surfaced by the E11000 backstop on write.
        if (typeof submittedExternalId === 'string') {
            const conflict = await contactsRepository.findByAccountAndExternalId(
                { account_id, external_id: submittedExternalId },
                options
            );
            if (conflict && String(conflict._id) !== String(existing._id)) {
                throw new Error('contact_external_id_phone_conflict');
            }
        }

        const update = buildQuickFillUpdate({
            overrideName: existing.name !== submittedName ? submittedName : undefined,
        });

        if (update.$set || update.$unset) {
            try {
                await contactsRepository.updateById(existing._id, update, options);
            } catch (error) {
                if (isDuplicateKeyError(error)) {
                    throw buildContactDuplicateKeyError(error);
                }
                throw error;
            }
        }

        return { contact_id: existing._id };
    }

    const existingByPhone = await contactsRepository.findByAccountAndPhone(
        { account_id, phone_number: normalizedPhone },
        options
    );

    let existingByExternalId = null;
    if (typeof submittedExternalId === 'string') {
        existingByExternalId = await contactsRepository.findByAccountAndExternalId(
            { account_id, external_id: submittedExternalId },
            options
        );
    }

    if (
        existingByExternalId
        && existingByPhone
        && String(existingByExternalId._id) !== String(existingByPhone._id)
    ) {
        // Submitted external_id is taken by a different active row in
        // this account. Per the customer recipient quick-fill contract,
        // this is a hard reject (do not silently move an external_id
        // from another contact).
        throw new Error('contact_external_id_phone_conflict');
    }

    if (existingByExternalId && !existingByPhone) {
        // External_id is owned by a contact whose phone differs from
        // the submitted phone. Phone is the identity anchor → reject.
        throw new Error('contact_external_id_phone_conflict');
    }

    if (existingByPhone && !existingByPhone.is_deleted) {
        const update = buildQuickFillUpdate({
            overrideName: existingByPhone.name !== submittedName ? submittedName : undefined,
        });

        if (update.$set || update.$unset) {
            try {
                await contactsRepository.updateById(existingByPhone._id, update, options);
            } catch (error) {
                if (isDuplicateKeyError(error)) {
                    throw buildContactDuplicateKeyError(error);
                }
                throw error;
            }
        }

        return { contact_id: existingByPhone._id };
    }

    const linked_user_id = await resolveLinkedUserIdForPhone(normalizedPhone, options);

    if (existingByPhone && existingByPhone.is_deleted) {
        const set = {
            name: submittedName,
            phone_number: normalizedPhone,
            linked_user_id,
            is_deleted: false,
        };
        const unset = {};

        // Customer-origin recipient refresh preserves omitted optional
        // fields. Only an explicit null clears external_id; omitted
        // external_id leaves the restored contact's existing value alone.
        if (typeof submittedExternalId === 'string') {
            set.external_id = submittedExternalId;
        } else if (submittedExternalId === null) {
            unset.external_id = '';
        }

        if (submittedCompanyName === null) set.company_name = null;
        else if (submittedCompanyName !== undefined) set.company_name = submittedCompanyName;

        if (validatedCityId === null) set.city_id = null;
        else if (validatedCityId !== undefined) set.city_id = validatedCityId;

        if (submittedArea === null) set.area = null;
        else if (submittedArea !== undefined) set.area = submittedArea;

        if (submittedAddress === null) set.address = null;
        else if (submittedAddress !== undefined) set.address = submittedAddress;

        const update = { $set: set };
        if (Object.keys(unset).length > 0) update.$unset = unset;

        try {
            const restored = await contactsRepository.updateById(
                existingByPhone._id,
                update,
                options
            );
            return { contact_id: restored._id };
        } catch (error) {
            if (isDuplicateKeyError(error)) {
                throw buildContactDuplicateKeyError(error);
            }
            throw error;
        }
    }

    const data = {
        account_id,
        name: submittedName,
        phone_number: normalizedPhone,
        linked_user_id,
        is_deleted: false,
    };

    if (typeof submittedExternalId === 'string') {
        data.external_id = submittedExternalId;
    }
    if (submittedCompanyName !== undefined) {
        data.company_name = submittedCompanyName;
    }
    if (validatedCityId !== undefined) {
        data.city_id = validatedCityId;
    }
    if (submittedArea !== undefined) {
        data.area = submittedArea;
    }
    if (submittedAddress !== undefined) {
        data.address = submittedAddress;
    }

    try {
        const created = await contactsRepository.createContact(data, options);
        return { contact_id: created._id };
    } catch (error) {
        if (isDuplicateKeyError(error)) {
            throw buildContactDuplicateKeyError(error);
        }
        throw error;
    }
}

// Refresh the saved address-memory fields (`city_id`, `area`, `address`) on
// a contact owned by `account_id`. Used by the logistics shipment-create
// flow after the strict shipment-side resolver has produced a
// recipient `contact_id`: a to-address logistics shipment refreshes the
// recipient contact's saved current address so the next logistics
// create dialog can autoload it.
//
// Scope: only address-memory fields. Never touches `name`,
// `phone_number`, `company_name`, `external_id`, or `linked_user_id`.
// Per-account scope is enforced at the write site via
// `updateByIdAndAccountId` so a direct service caller cannot mutate a
// contact in a different account by passing the wrong id (per
// implementation-laws §12).
//
// `city_id` is validated via `resolveAndValidateCityId` (must be an
// active destination of type 'city' — same rule shipment create
// applies to its from/to city ids); `area` / `address` are normalized
// via `normalizeAddressTextInput`. Omitted fields are not written.
//
// Fails closed: throws `contact_not_found` when the id+account
// combination does not match an active contact, mirroring
// `updateContact` semantics so callers can map the error consistently.
async function refreshContactAddressMemory(
    { id, account_id, city_id, area, address },
    options = {}
) {
    if (!id) {
        throw new Error('contact_not_found');
    }
    if (!account_id) {
        throw new Error('contact_account_required');
    }

    const validatedCityId = await resolveAndValidateCityId(city_id, options);
    const normalizedArea = normalizeAddressTextInput(area);
    const normalizedAddress = normalizeAddressTextInput(address);

    const set = {};
    if (validatedCityId === null) set.city_id = null;
    else if (validatedCityId !== undefined) set.city_id = validatedCityId;

    if (normalizedArea === null) set.area = null;
    else if (normalizedArea !== undefined) set.area = normalizedArea;

    if (normalizedAddress === null) set.address = null;
    else if (normalizedAddress !== undefined) set.address = normalizedAddress;

    if (Object.keys(set).length === 0) {
        return null;
    }

    let updated;
    try {
        updated = await contactsRepository.updateByIdAndAccountId(
            id,
            account_id,
            { $set: set },
            options
        );
    } catch (error) {
        if (isDuplicateKeyError(error)) {
            throw buildContactDuplicateKeyError(error);
        }
        throw error;
    }

    if (!updated) {
        throw new Error('contact_not_found');
    }

    return updated;
}

// Called after successful OTP verification. Best-effort: never throws back into
// the auth flow. Links contacts whose phone_number matches the verified user's
// phone_number (both stored as normalized) and whose linked_user_id is null.
// Never overwrites an existing different linked_user_id. Never touches
// user_roles.
async function linkVerifiedUserToContactsByPhone(user) {
    if (!user || !user._id || !user.phone_number) {
        return { matched_count: 0, modified_count: 0 };
    }

    // user.phone_number is stored already-normalized in the auth flow, but we
    // re-normalize defensively so a raw phone never reaches the repo.
    const normalizedPhone = normalizePhoneNumber(user.phone_number);

    if (!normalizedPhone || !isValidPhoneNumber(normalizedPhone)) {
        return { matched_count: 0, modified_count: 0 };
    }

    const result = await contactsRepository.linkUnlinkedContactsByPhone({
        phone_number: normalizedPhone,
        user_id: user._id,
    });

    return {
        matched_count: result?.matchedCount ?? 0,
        modified_count: result?.modifiedCount ?? 0,
    };
}

module.exports = {
    createContact,
    listContacts,
    getContactById,
    updateContact,
    deleteContact,
    resolveShipmentContact,
    resolveShipmentContactWithQuickFill,
    refreshContactAddressMemory,
    linkVerifiedUserToContactsByPhone,
};
