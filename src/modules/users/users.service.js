const usersRepository = require('./users.repository');
const { isDuplicateKeyError, hasDuplicateKeyForField } = require('../../utils/mongoErrors');

// Build the optional-fields update applied when a user with this phone
// already exists. The same shape is reused after a phone duplicate-key
// race-converge re-read so the converged caller fills the missing
// fields exactly as the cooperative caller would.
function buildOptionalUserUpdates(user, { first_name, last_name, email }) {
    const updates = {};
    if (first_name && !user.first_name) updates.first_name = first_name;
    if (last_name && !user.last_name) updates.last_name = last_name;
    if (email && !user.email) updates.email = email;
    return updates;
}

async function applyOptionalUserUpdates(user, payload) {
    const updates = buildOptionalUserUpdates(user, payload);
    if (Object.keys(updates).length === 0) {
        return user;
    }

    try {
        return await usersRepository.updateById(user._id, updates);
    } catch (error) {
        if (hasDuplicateKeyForField(error, 'email')) {
            throw new Error('user_email_already_in_use');
        }
        throw error;
    }
}

async function findOrCreateUserByPhoneNumber({ phone_number, first_name, last_name, email }) {
    const existing = await usersRepository.findByPhoneNumber(phone_number);

    if (existing) {
        return applyOptionalUserUpdates(existing, { first_name, last_name, email });
    }

    // The find-then-create pair is not atomic. Two concurrent callers
    // for the same phone can both pass the pre-check; the loser hits
    // the unique `phone_number` index. Translate that case by
    // converging on the winner's row — re-read by phone and apply the
    // same missing-field update the existing-user branch would. An
    // `email` duplicate during create is a different conflict and
    // surfaces as a typed domain error.
    try {
        return await usersRepository.createUser({
            phone_number,
            is_phone_verified: false,
            first_name,
            last_name,
            email,
        });
    } catch (error) {
        if (hasDuplicateKeyForField(error, 'email')) {
            throw new Error('user_email_already_in_use');
        }
        if (hasDuplicateKeyForField(error, 'phone_number')) {
            const converged = await usersRepository.findByPhoneNumber(phone_number);
            if (!converged) {
                throw new Error('user_phone_duplicate_conflict');
            }
            return applyOptionalUserUpdates(converged, { first_name, last_name, email });
        }
        if (isDuplicateKeyError(error)) {
            // A duplicate-key error on a user-collection index that is
            // neither phone_number nor email means a contract we do not
            // own here. Surface a typed key so the controller never
            // returns raw Mongo text.
            throw new Error('user_phone_duplicate_conflict');
        }
        throw error;
    }
}

async function getUserById(id) {
    return usersRepository.findById(id);
}

async function markPhoneAsVerified(userId) {
    return usersRepository.markPhoneAsVerified(userId);
}

async function getUserByPhoneNumber(phone_number) {
    const { normalizePhoneNumber } = require('../../utils/phone');
    const normalised = normalizePhoneNumber(phone_number) || phone_number;
    return usersRepository.findByPhoneNumber(normalised);
}

async function updateUserById(userId, updates) {
    try {
        return await usersRepository.updateById(userId, updates);
    } catch (error) {
        if (hasDuplicateKeyForField(error, 'email')) {
            throw new Error('user_email_already_in_use');
        }
        throw error;
    }
}

module.exports = {
    findOrCreateUserByPhoneNumber,
    getUserById,
    markPhoneAsVerified,
    getUserByPhoneNumber,
    updateUserById,
};
