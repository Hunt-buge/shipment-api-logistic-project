const mongoose = require('mongoose');
const usersRepository = require('./users.repository');
const sessionsService = require('../sessions/sessions.service');
const userRolesService = require('../user_roles/user_roles.service');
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

// Operator-admin deactivation. Sets `users.is_active = false` and
// then revokes every live session for that user. The two steps are
// sequenced — not transacted — so a revoke failure leaves the user
// already deactivated; the refresh-time `assertSessionUserActive`
// gate then blocks any surviving refresh token until the operator
// retries, which is idempotent (`markAllUserSessionsRevoked` filters
// `revoked_at: null`). A partial failure can never leave a
// deactivated user with usable sessions; the worst case is
// bookkeeping that the next retry cleans up.
//
// Authorization is rechecked at the service layer (implementation-laws
// §12): the actor's `user_id` is required and must resolve to an
// active operator-admin membership before either write. The route
// middleware `requireOperatorAdmin` provides the first gate; this
// recheck protects any future direct caller from bypassing it.
async function deactivateUserAndRevokeSessions({ user_id, actor_user_id }) {
    // Missing or malformed actor context collapses into the same
    // forbidden response as a non-operator-admin caller. Surfaces
    // before any target lookup so an unauthorized caller cannot
    // probe target existence by error code.
    if (!mongoose.isValidObjectId(actor_user_id)) {
        throw new Error('forbidden_operator_admin');
    }

    const actorRoles = await userRolesService.getUserRolesByUserId(actor_user_id);
    // `accounts.is_active`, `user_roles.is_active`, and `users.is_active`
    // are three distinct boundaries. The role-row filter inside
    // `findUserRolesByUserId` only checks the membership row, so an
    // active operator-admin role on a deactivated operator account
    // would otherwise still authorize a global user deactivation here.
    // Require the populated account itself to be active so a suspended
    // or offboarded operator cannot keep wielding admin privileges.
    const isOperatorAdmin = Array.isArray(actorRoles) && actorRoles.some(
        (ur) =>
            ur
            && ur.account_id
            && ur.account_id.account_type === 'operator'
            && ur.account_id.is_active === true
            && ur.role === 'admin'
    );
    if (!isOperatorAdmin) {
        throw new Error('forbidden_operator_admin');
    }

    if (!mongoose.isValidObjectId(user_id)) {
        throw new Error('invalid_user_id');
    }

    // An operator admin must not be able to deactivate themselves —
    // a self-target would revoke the actor's own sessions and lock
    // them out mid-session. Compared by canonical ObjectId equality
    // so hex-casing variants of the same id (Mongo accepts both
    // `507f…` and `507F…` for the same `_id`) cannot bypass the
    // guard. Both ids passed `isValidObjectId` above, so neither
    // constructor will throw.
    const actorObjectId = new mongoose.Types.ObjectId(actor_user_id);
    const targetObjectId = new mongoose.Types.ObjectId(user_id);
    if (actorObjectId.equals(targetObjectId)) {
        throw new Error('cannot_deactivate_self');
    }

    const user = await usersRepository.updateById(user_id, { is_active: false });
    if (!user) {
        throw new Error('user_not_found');
    }

    const { revokedCount, revokedAt } = await sessionsService.revokeAllSessionsForUser(user._id);

    return { user, revokedCount, revokedAt };
}

module.exports = {
    findOrCreateUserByPhoneNumber,
    getUserById,
    markPhoneAsVerified,
    getUserByPhoneNumber,
    updateUserById,
    deactivateUserAndRevokeSessions,
};
