const accountsService = require('./accounts.service');
const { resolveCapabilities } = require('../capabilities/capabilities.service');
const { formatRoleDisplayValue, getRoleDisplayOptions } = require('../user_roles/user_roles.display_values');
const { messageKeys } = require('../../config/messageKeys');
const { mapReadableMessage } = require('../../utils/responseMessages');
const { resolveLocale } = require('../../utils/locale');
const { normalizePhoneNumber, isValidPhoneNumber } = require('../../utils/phone');
const { formatAccountTypeDisplayValue } = require('./accounts.display_values');

function toAccountResponse(account) {
    return {
        id: account._id,
        name: account.name,
        account_type: account.account_type,
        is_active: account.is_active,
        created_at: account.created_at,
        updated_at: account.updated_at,
        members_count: account.members_count || 0,
    };
}

// Build the public destination shape used inside default_location.destination.
// Returns null when the destination is not populated (raw ObjectId or missing).
function toDestinationRef(destination) {
    if (!destination || typeof destination !== 'object' || !destination._id) {
        return null;
    }
    return {
        id: destination._id,
        name: destination.name,
        name_ar: destination.name_ar,
        type: destination.type,
        is_active: destination.is_active,
    };
}

// Build the public default_location shape returned by member-list responses
// and the account-context endpoint. Accepts either a populated location
// document (with optional populated destination_id) or a raw ObjectId. Only
// emits a hydrated object when the populate produced a real location row;
// otherwise null. Callers should also report the bare id alongside this.
function toDefaultLocationRef(location) {
    if (!location || typeof location !== 'object' || !location._id) {
        return null;
    }
    return {
        id: location._id,
        name: location.name,
        name_ar: location.name_ar,
        is_active: location.is_active,
        destination_id: location.destination_id && typeof location.destination_id === 'object' && location.destination_id._id
            ? location.destination_id._id
            : (location.destination_id || null),
        destination: toDestinationRef(location.destination_id),
    };
}

function toDefaultLocationId(location) {
    if (!location) {
        return null;
    }
    if (typeof location === 'object') {
        return location._id || null;
    }
    return location;
}

async function listAccounts(req, res) {
    try {
        const accounts = await accountsService.listAccounts(req.query);

        return res.status(200).json({
            message_key: messageKeys.success.accountsFetched,
            message: mapReadableMessage(messageKeys.success.accountsFetched),
            data: {
                accounts: accounts.map(toAccountResponse),
            },
        });
    } catch (error) {
        return res.status(400).json({
            message: error.message,
        });
    }
}

async function getAccountById(req, res) {
    try {
        const account = await accountsService.getAccountDetails(req.params.accountId);

        return res.status(200).json({
            message_key: messageKeys.success.accountFetched,
            message: mapReadableMessage(messageKeys.success.accountFetched),
            data: {
                account: toAccountResponse(account),
            },
        });
    } catch (error) {
        if (error.message === 'invalid_account_id') {
            return res.status(400).json({
                message_key: messageKeys.validation.accountIdInvalid,
                message: mapReadableMessage(messageKeys.validation.accountIdInvalid),
            });
        }

        if (error.message === 'account_not_found') {
            return res.status(404).json({
                message_key: messageKeys.validation.accountNotFound,
                message: mapReadableMessage(messageKeys.validation.accountNotFound),
            });
        }

        return res.status(400).json({
            message: error.message,
        });
    }
}

async function createAccount(req, res) {
    try {
        const { name, account_type } = req.body;

        const account = await accountsService.createAccount({
            name,
            account_type,
        });

        return res.status(201).json({
            message_key: messageKeys.success.accountCreated,
            message: mapReadableMessage(messageKeys.success.accountCreated),
            data: {
                id: account._id,
                name: account.name,
                account_type: account.account_type,
                is_active: account.is_active,
            },
        });
    } catch (error) {
        return res.status(400).json({
            message: error.message,
        });
    }
}

async function updateAccount(req, res) {
    try {
        const account = await accountsService.updateAccount(req.params.accountId, req.body);

        return res.status(200).json({
            message_key: messageKeys.success.accountUpdated,
            message: mapReadableMessage(messageKeys.success.accountUpdated),
            data: {
                account: toAccountResponse(account),
            },
        });
    } catch (error) {
        if (error.message === 'invalid_account_id') {
            return res.status(400).json({
                message_key: messageKeys.validation.accountIdInvalid,
                message: mapReadableMessage(messageKeys.validation.accountIdInvalid),
            });
        }

        if (error.message === 'account_not_found') {
            return res.status(404).json({
                message_key: messageKeys.validation.accountNotFound,
                message: mapReadableMessage(messageKeys.validation.accountNotFound),
            });
        }

        return res.status(400).json({
            message: error.message,
        });
    }
}

// Map service-thrown member-default-location errors to wire keys. Used by
// both add and edit endpoints. Returns null when the error is not a
// default-location error so callers can fall through to their own mapping.
function mapMemberDefaultLocationError(error) {
    switch (error && error.message) {
        case 'member_default_location_required':
            return messageKeys.validation.memberDefaultLocationRequired;
        case 'member_default_location_invalid_or_inactive':
            return messageKeys.validation.memberDefaultLocationInvalidOrInactive;
        case 'member_default_location_account_mismatch':
            return messageKeys.validation.memberDefaultLocationAccountMismatch;
        case 'member_default_location_destination_invalid':
            return messageKeys.validation.memberDefaultLocationDestinationInvalid;
        default:
            return null;
    }
}

async function addUserToAccount(req, res) {
    try {
        const { accountId } = req.params;
        const {
            phone_number,
            first_name,
            last_name,
            email,
            role,
            default_location_id,
        } = req.body;

        const result = await accountsService.addUserToAccount({
            account_id: accountId,
            phone_number,
            first_name,
            last_name,
            email,
            role,
            default_location_id,
        });

        return res.status(201).json({
            message_key: messageKeys.success.userAddedToAccount,
            message: mapReadableMessage(messageKeys.success.userAddedToAccount),
            data: {
                user: {
                    id: result.user._id,
                    first_name: result.user.first_name,
                    last_name: result.user.last_name,
                    phone_number: result.user.phone_number,
                    email: result.user.email,
                    is_phone_verified: result.user.is_phone_verified,
                },
                user_role: {
                    id: result.user_role._id,
                    user_id: result.user_role.user_id,
                    account_id: result.user_role.account_id,
                    role: result.user_role.role,
                    is_active: result.user_role.is_active,
                },
            },
        });
    } catch (error) {
        if (error.message === 'invalid_phone_number') {
            return res.status(400).json({
                message_key: messageKeys.validation.phoneNumberInvalid,
                message: mapReadableMessage(messageKeys.validation.phoneNumberInvalid),
            });
        }

        if (error.message === 'user_already_member_of_account') {
            return res.status(400).json({
                message_key: messageKeys.accounts.userAlreadyMemberOfAccount,
                message: mapReadableMessage(messageKeys.accounts.userAlreadyMemberOfAccount),
            });
        }

        if (error.message === 'user_email_already_in_use') {
            return res.status(400).json({
                message_key: messageKeys.validation.userEmailAlreadyInUse,
                message: mapReadableMessage(messageKeys.validation.userEmailAlreadyInUse),
            });
        }

        if (error.message === 'user_phone_duplicate_conflict') {
            return res.status(409).json({
                message_key: messageKeys.validation.userPhoneDuplicateConflict,
                message: mapReadableMessage(messageKeys.validation.userPhoneDuplicateConflict),
            });
        }

        const memberDefaultLocationKey = mapMemberDefaultLocationError(error);
        if (memberDefaultLocationKey) {
            return res.status(400).json({
                message_key: memberDefaultLocationKey,
                message: mapReadableMessage(memberDefaultLocationKey),
            });
        }

        if (error.message === 'validation.role_invalid') {
            return res.status(400).json({
                message_key: messageKeys.validation.roleInvalid,
                message: mapReadableMessage(messageKeys.validation.roleInvalid),
            });
        }

        if (error.message === 'account_not_found') {
            return res.status(404).json({
                message_key: messageKeys.validation.accountNotFound,
                message: mapReadableMessage(messageKeys.validation.accountNotFound),
            });
        }

        return res.status(400).json({
            message: error.message,
        });
    }
}

async function addUserToCurrentAccount(req, res) {
    try {
        const {
            phone_number,
            first_name,
            last_name,
            email,
            role,
            default_location_id,
        } = req.body;

        const result = await accountsService.addUserToAccount({
            account_id: req.account._id,
            phone_number,
            first_name,
            last_name,
            email,
            role,
            default_location_id,
        });

        return res.status(201).json({
            message_key: messageKeys.success.userAddedToAccount,
            message: mapReadableMessage(messageKeys.success.userAddedToAccount),
            data: {
                user: {
                    id: result.user._id,
                    first_name: result.user.first_name,
                    last_name: result.user.last_name,
                    phone_number: result.user.phone_number,
                    email: result.user.email,
                    is_phone_verified: result.user.is_phone_verified,
                },
                user_role: {
                    id: result.user_role._id,
                    user_id: result.user_role.user_id,
                    account_id: result.user_role.account_id,
                    role: result.user_role.role,
                    is_active: result.user_role.is_active,
                },
            },
        });
    } catch (error) {
        if (error.message === 'invalid_phone_number') {
            return res.status(400).json({
                message_key: messageKeys.validation.phoneNumberInvalid,
                message: mapReadableMessage(messageKeys.validation.phoneNumberInvalid),
            });
        }

        if (error.message === 'user_already_member_of_account') {
            return res.status(400).json({
                message_key: messageKeys.accounts.userAlreadyMemberOfAccount,
                message: mapReadableMessage(messageKeys.accounts.userAlreadyMemberOfAccount),
            });
        }

        if (error.message === 'user_email_already_in_use') {
            return res.status(400).json({
                message_key: messageKeys.validation.userEmailAlreadyInUse,
                message: mapReadableMessage(messageKeys.validation.userEmailAlreadyInUse),
            });
        }

        if (error.message === 'user_phone_duplicate_conflict') {
            return res.status(409).json({
                message_key: messageKeys.validation.userPhoneDuplicateConflict,
                message: mapReadableMessage(messageKeys.validation.userPhoneDuplicateConflict),
            });
        }

        const memberDefaultLocationKey = mapMemberDefaultLocationError(error);
        if (memberDefaultLocationKey) {
            return res.status(400).json({
                message_key: memberDefaultLocationKey,
                message: mapReadableMessage(memberDefaultLocationKey),
            });
        }

        if (error.message === 'validation.role_invalid') {
            return res.status(400).json({
                message_key: messageKeys.validation.roleInvalid,
                message: mapReadableMessage(messageKeys.validation.roleInvalid),
            });
        }

        return res.status(400).json({
            message: error.message,
        });
    }
}

function toMemberResponse(ur, locale) {
    return {
        user_role_id: ur._id,
        role: ur.role,
        role_display: formatRoleDisplayValue(ur.role, locale),
        is_active: ur.is_active,
        default_location_id: toDefaultLocationId(ur.default_location_id),
        default_location: toDefaultLocationRef(ur.default_location_id),
        user: {
            id: ur.user_id._id,
            first_name: ur.user_id.first_name,
            last_name: ur.user_id.last_name,
            phone_number: ur.user_id.phone_number,
            email: ur.user_id.email,
            is_phone_verified: ur.user_id.is_phone_verified,
        },
    };
}

async function getAccountMembers(req, res) {
    try {
        const { accountId } = req.params;
        const members = await accountsService.getAccountMembers(accountId);
        const locale = resolveLocale(req);

        return res.status(200).json({
            message_key: messageKeys.success.membersFetched,
            message: mapReadableMessage(messageKeys.success.membersFetched),
            data: {
                members: members.map((ur) => toMemberResponse(ur, locale)),
                role_options: getRoleDisplayOptions(locale),
            },
        });
    } catch (error) {
        return res.status(400).json({
            message: error.message,
        });
    }
}

async function getCurrentAccountMembers(req, res) {
    try {
        const members = await accountsService.getAccountMembers(req.account._id);
        const locale = resolveLocale(req);

        return res.status(200).json({
            message_key: messageKeys.success.membersFetched,
            message: mapReadableMessage(messageKeys.success.membersFetched),
            data: {
                members: members.map((ur) => toMemberResponse(ur, locale)),
                role_options: getRoleDisplayOptions(locale),
            },
        });
    } catch (error) {
        return res.status(400).json({
            message: error.message,
        });
    }
}

async function getAccountContext(req, res) {
    const membership = req.activeMembership;
    const defaultLocationRaw = membership?.default_location_id || null;
    const locale = resolveLocale(req);
    const capabilities = resolveCapabilities({
        account: req.account,
        membership,
    });

    return res.status(200).json({
        message_key: messageKeys.success.accountContextLoaded,
        message: mapReadableMessage(messageKeys.success.accountContextLoaded),
        data: {
            account: {
                id: req.account._id,
                name: req.account.name,
                account_type: req.account.account_type,
                account_type_display: formatAccountTypeDisplayValue(req.account.account_type, locale),
                is_active: req.account.is_active,
            },
            membership: {
                membership_id: membership?._id || null,
                role: membership?.role || null,
                default_location_id: toDefaultLocationId(defaultLocationRaw),
                default_location: toDefaultLocationRef(defaultLocationRaw),
            },
            capabilities,
        },
    });
}

async function editAccountMember(req, res) {
    try {
        const { accountId, userRoleId } = req.params;
        const { first_name, last_name, phone_number, email, role, default_location_id, is_active } = req.body;

        await accountsService.editAccountMember({
            account_id: accountId,
            user_role_id: userRoleId,
            first_name,
            last_name,
            phone_number,
            email,
            role,
            default_location_id,
            is_active,
        });

        return res.status(200).json({
            message: 'Member updated successfully',
        });
    } catch (error) {
        if (error.message === 'last_active_admin_required') {
            return res.status(400).json({
                message_key: messageKeys.accounts.lastActiveAdminRequired,
                message: mapReadableMessage(messageKeys.accounts.lastActiveAdminRequired),
            });
        }

        const memberDefaultLocationKey = mapMemberDefaultLocationError(error);
        if (memberDefaultLocationKey) {
            return res.status(400).json({
                message_key: memberDefaultLocationKey,
                message: mapReadableMessage(memberDefaultLocationKey),
            });
        }

        return res.status(400).json({
            message: error.message,
        });
    }
}

async function inactivateAccountMember(req, res) {
    try {
        const { accountId, userRoleId } = req.params;

        await accountsService.inactivateAccountMember({
            account_id: accountId,
            user_role_id: userRoleId,
        });

        return res.status(200).json({
            message: 'Member inactivated successfully',
        });
    } catch (error) {
        if (error.message === 'last_active_admin_required') {
            return res.status(400).json({
                message_key: messageKeys.accounts.lastActiveAdminRequired,
                message: mapReadableMessage(messageKeys.accounts.lastActiveAdminRequired),
            });
        }

        return res.status(400).json({
            message: error.message,
        });
    }
}

async function activateAccountMember(req, res) {
    try {
        const { accountId, userRoleId } = req.params;

        await accountsService.activateAccountMember({
            account_id: accountId,
            user_role_id: userRoleId,
        });

        return res.status(200).json({
            message: 'Member activated successfully',
        });
    } catch (error) {
        return res.status(400).json({
            message: error.message,
        });
    }
}

async function removeAccountMember(req, res) {
    try {
        const { accountId, userRoleId } = req.params;

        await accountsService.removeAccountMember({
            account_id: accountId,
            user_role_id: userRoleId,
        });

        return res.status(200).json({
            message: 'Member removed successfully',
        });
    } catch (error) {
        if (error.message === 'last_active_admin_required') {
            return res.status(400).json({
                message_key: messageKeys.accounts.lastActiveAdminRequired,
                message: mapReadableMessage(messageKeys.accounts.lastActiveAdminRequired),
            });
        }

        return res.status(400).json({
            message: error.message,
        });
    }
}

// Active-account-scoped wrappers — admin-gated at the route layer. They
// resolve account_id from req.account and forward to the existing service
// methods so the service stays a single source of validation truth.
async function editCurrentAccountMember(req, res) {
    try {
        const { userRoleId } = req.params;
        const { first_name, last_name, phone_number, email, role, default_location_id, is_active } = req.body;

        await accountsService.editAccountMember({
            account_id: req.account._id,
            user_role_id: userRoleId,
            first_name,
            last_name,
            phone_number,
            email,
            role,
            default_location_id,
            is_active,
        });

        return res.status(200).json({ message: 'Member updated successfully' });
    } catch (error) {
        if (error.message === 'invalid_phone_number') {
            return res.status(400).json({
                message_key: messageKeys.validation.phoneNumberInvalid,
                message: mapReadableMessage(messageKeys.validation.phoneNumberInvalid),
            });
        }

        const memberDefaultLocationKey = mapMemberDefaultLocationError(error);
        if (memberDefaultLocationKey) {
            return res.status(400).json({
                message_key: memberDefaultLocationKey,
                message: mapReadableMessage(memberDefaultLocationKey),
            });
        }

        if (error.message === 'last_active_admin_required') {
            return res.status(400).json({
                message_key: messageKeys.accounts.lastActiveAdminRequired,
                message: mapReadableMessage(messageKeys.accounts.lastActiveAdminRequired),
            });
        }
        if (error.message === 'member_not_found') {
            return res.status(404).json({ message: 'Member not found' });
        }
        return res.status(400).json({ message: error.message });
    }
}

async function activateCurrentAccountMember(req, res) {
    try {
        const { userRoleId } = req.params;
        await accountsService.activateAccountMember({
            account_id: req.account._id,
            user_role_id: userRoleId,
        });
        return res.status(200).json({ message: 'Member activated successfully' });
    } catch (error) {
        if (error.message === 'member_not_found') {
            return res.status(404).json({ message: 'Member not found' });
        }
        return res.status(400).json({ message: error.message });
    }
}

async function inactivateCurrentAccountMember(req, res) {
    try {
        const { userRoleId } = req.params;
        await accountsService.inactivateAccountMember({
            account_id: req.account._id,
            user_role_id: userRoleId,
        });
        return res.status(200).json({ message: 'Member inactivated successfully' });
    } catch (error) {
        if (error.message === 'last_active_admin_required') {
            return res.status(400).json({
                message_key: messageKeys.accounts.lastActiveAdminRequired,
                message: mapReadableMessage(messageKeys.accounts.lastActiveAdminRequired),
            });
        }
        if (error.message === 'member_not_found') {
            return res.status(404).json({ message: 'Member not found' });
        }
        return res.status(400).json({ message: error.message });
    }
}

async function removeCurrentAccountMember(req, res) {
    try {
        const { userRoleId } = req.params;
        await accountsService.removeAccountMember({
            account_id: req.account._id,
            user_role_id: userRoleId,
        });
        return res.status(200).json({ message: 'Member removed successfully' });
    } catch (error) {
        if (error.message === 'last_active_admin_required') {
            return res.status(400).json({
                message_key: messageKeys.accounts.lastActiveAdminRequired,
                message: mapReadableMessage(messageKeys.accounts.lastActiveAdminRequired),
            });
        }
        if (error.message === 'member_not_found') {
            return res.status(404).json({ message: 'Member not found' });
        }
        return res.status(400).json({ message: error.message });
    }
}

module.exports = {
    listAccounts,
    getAccountById,
    createAccount,
    updateAccount,
    addUserToAccount,
    getAccountContext,
    addUserToCurrentAccount,
    getAccountMembers,
    getCurrentAccountMembers,
    editAccountMember,
    inactivateAccountMember,
    activateAccountMember,
    removeAccountMember,
    editCurrentAccountMember,
    activateCurrentAccountMember,
    inactivateCurrentAccountMember,
    removeCurrentAccountMember,
};
