const partnersRepository = require('./partners.repository');
const accountsRepository = require('../accounts/accounts.repository');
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

async function ensureLinkedAccountExists(linked_account_id) {
    const account = await accountsRepository.findById(linked_account_id);
    if (!account) {
        throw new Error('partner_linked_account_invalid');
    }
    return account;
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
    // Strict normalization: any non-null/non-undefined phone_number is run
    // through ensureValidPhone (normalize + validate) here in the service.
    // The validation layer is not trusted to have normalized — phone_number
    // is persisted only after this step.
    const hasPhone = phone_number !== undefined && phone_number !== null;
    const normalizedPhone = hasPhone ? ensureValidPhone(phone_number) : null;

    if (hasPhone) {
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
    }

    const data = {
        account_id,
        name: trimmedName,
        created_by,
        is_active: true,
        is_deleted: false,
    };

    if (hasPhone) {
        data.phone_number = normalizedPhone;
    }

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
    const unset = {};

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
        if (update.phone_number === null) {
            if (existing.phone_number) {
                unset.phone_number = '';
            }
        } else {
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
    }

    if (update.city_id !== undefined) {
        const nextCityId = update.city_id === null ? null : update.city_id;
        if (String(nextCityId) !== String(existing.city_id || null)) {
            set.city_id = nextCityId;
        }
    }

    if (update.linked_account_id !== undefined) {
        if (update.linked_account_id === null) {
            if (existing.linked_account_id) {
                set.linked_account_id = null;
            }
        } else {
            if (String(update.linked_account_id) !== String(existing.linked_account_id || '')) {
                await ensureLinkedAccountExists(update.linked_account_id);
                set.linked_account_id = update.linked_account_id;
            }
        }
    }

    if (update.is_active !== undefined) {
        if (typeof update.is_active !== 'boolean') {
            throw new Error('partner_payload_invalid');
        }
        if (update.is_active !== existing.is_active) {
            set.is_active = update.is_active;
        }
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
        return await partnersRepository.updateById(existing._id, mongoUpdate, options);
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

module.exports = {
    createPartner,
    listPartners,
    getPartnerById,
    updatePartner,
    deletePartner,
};
