const mongoose = require('mongoose');
const userRolesRepository = require('./user_roles.repository');
const { formatAccountTypeDisplayValue } = require('../accounts/accounts.display_values');
const { formatRoleDisplayValue } = require('./user_roles.display_values');

// Selection priority used when more than one non-deleted user_roles row exists
// for the same (user_id, account_id) pair. The contract is one membership per
// account: when the data layer holds dirty duplicates, the canonical
// membership is the highest-priority role here. Tie-break: oldest created_at,
// then smallest _id.
const ROLE_PRIORITY = { admin: 0, operations: 1, driver: 2 };

// Distinguishes a populated subdocument from an unpopulated Mongoose ObjectId
// ref. ObjectId instances expose `_bsontype === 'ObjectId'` and inherit from
// `mongoose.Types.ObjectId`; populated documents (Mongoose Documents or
// `.lean()` POJOs) do not. Falling back to `_id` presence alone is not
// sufficient — some ObjectId polyfills expose an `_id` self-reference.
function isPopulatedDocument(value) {
    if (!value || typeof value !== 'object') return false;
    if (value instanceof mongoose.Types.ObjectId) return false;
    if (value._bsontype === 'ObjectId') return false;
    return Boolean(value._id);
}

function isPopulatedAccount(value) {
    return (
        isPopulatedDocument(value)
        && value.name !== undefined
        && value.account_type !== undefined
    );
}

function isPopulatedLocation(value) {
    return isPopulatedDocument(value) && value.name !== undefined;
}

function isPopulatedDestination(value) {
    return (
        isPopulatedDocument(value)
        && value.name !== undefined
        && value.type !== undefined
    );
}

function rolePriorityValue(role) {
    if (Object.prototype.hasOwnProperty.call(ROLE_PRIORITY, role)) {
        return ROLE_PRIORITY[role];
    }
    return Number.MAX_SAFE_INTEGER;
}

function compareForSelection(a, b) {
    const priorityDiff = rolePriorityValue(a.role) - rolePriorityValue(b.role);
    if (priorityDiff !== 0) return priorityDiff;

    const aCreated = a.created_at ? new Date(a.created_at).getTime() : 0;
    const bCreated = b.created_at ? new Date(b.created_at).getTime() : 0;
    if (aCreated !== bCreated) return aCreated - bCreated;

    return String(a._id).localeCompare(String(b._id));
}

function buildDestination(destinationDoc) {
    if (!isPopulatedDestination(destinationDoc)) {
        return null;
    }
    return {
        id: destinationDoc._id,
        name: destinationDoc.name,
        name_ar: destinationDoc.name_ar,
        type: destinationDoc.type,
        is_active: destinationDoc.is_active,
    };
}

// The persisted bare default-location id authority: the userRole's
// default_location_id field, independent of the hydrated default_location
// alias. A populated location ref collapses to its _id; an unpopulated id
// passes through; absent resolves to null. Mirrors the account-context
// endpoint's id extraction so /auth/me and /accounts/context/current report
// the same authority for the same membership.
function buildDefaultLocationId(defaultLocationRef) {
    if (!defaultLocationRef) {
        return null;
    }
    if (typeof defaultLocationRef === 'object') {
        return defaultLocationRef._id || null;
    }
    return defaultLocationRef;
}

function buildDefaultLocation(locationDoc) {
    if (!isPopulatedLocation(locationDoc)) {
        return null;
    }

    const result = {
        id: locationDoc._id,
        name: locationDoc.name,
        name_ar: locationDoc.name_ar,
        is_active: locationDoc.is_active,
    };

    const destination = buildDestination(locationDoc.destination_id);
    if (destination) {
        result.destination = destination;
    }
    return result;
}

function buildMembership(userRoleDoc, locale) {
    const account = userRoleDoc.account_id;
    return {
        id: userRoleDoc._id,
        account: {
            id: account._id,
            name: account.name,
            account_type: account.account_type,
            account_type_display: formatAccountTypeDisplayValue(account.account_type, locale),
            is_active: account.is_active,
        },
        role: userRoleDoc.role,
        role_display: formatRoleDisplayValue(userRoleDoc.role, locale),
        is_active: userRoleDoc.is_active,
        default_location_id: buildDefaultLocationId(userRoleDoc.default_location_id),
        default_location: buildDefaultLocation(userRoleDoc.default_location_id),
    };
}

async function createUserRole({ user_id, account_id, role, default_location_id }) {
    const payload = { user_id, account_id, role };
    if (default_location_id !== undefined) {
        payload.default_location_id = default_location_id;
    }
    return userRolesRepository.createUserRole(payload);
}

async function getUserRolesByUserId(userId) {
    return userRolesRepository.findUserRolesByUserId(userId);
}

async function getUserAccountsWithRoles(userId) {
    const userRoles = await userRolesRepository.findUserRolesByUserId(userId);

    const accounts = userRoles.map((ur) => ({
        account: ur.account_id,
        role: ur.role,
    }));

    return accounts;
}

// Singleton-membership lookup used by member-create to enforce the
// one-membership-per-account invariant. Returns the single non-deleted row
// for (user_id, account_id), regardless of role or active flag — an
// inactive-but-non-deleted membership still occupies the slot.
async function findNonDeletedMembership({ user_id, account_id }) {
    return userRolesRepository.findNonDeletedMembership({ user_id, account_id });
}

// Canonical membership builder. Returns one membership per account for the
// given user, grouped by populated account id. When duplicate role rows exist
// for the same (user_id, account_id) pair, the row picked follows
// ROLE_PRIORITY (admin > operations > driver) with deterministic tie-break by
// created_at then _id. Rows whose account did not populate are skipped — the
// account is unreachable from this membership view.
async function getUserMemberships(userId, locale) {
    const userRoles = await userRolesRepository.findUserRolesByUserId(userId);

    const groups = new Map();
    for (const ur of userRoles) {
        const accountDoc = ur && ur.account_id;
        if (!isPopulatedAccount(accountDoc)) {
            continue;
        }
        const accountId = String(accountDoc._id);
        if (!groups.has(accountId)) {
            groups.set(accountId, []);
        }
        groups.get(accountId).push(ur);
    }

    const memberships = [];
    for (const rows of groups.values()) {
        const [selected] = rows.slice().sort(compareForSelection);
        memberships.push(buildMembership(selected, locale));
    }
    return memberships;
}

async function getMembersByAccountId(accountId, options = {}) {
    return userRolesRepository.findUserRolesByAccountId(accountId, options);
}

async function updateMemberRole(userRoleId, role) {
    return userRolesRepository.updateUserRoleById(userRoleId, { role });
}

async function getUserRoleById(userRoleId) {
    return userRolesRepository.findUserRoleById(userRoleId);
}

async function updateMemberById(userRoleId, updates) {
    return userRolesRepository.updateUserRoleById(userRoleId, updates);
}

module.exports = {
    createUserRole,
    getUserRolesByUserId,
    getUserAccountsWithRoles,
    findNonDeletedMembership,
    getUserMemberships,
    getMembersByAccountId,
    updateMemberRole,
    getUserRoleById,
    updateMemberById,
};
