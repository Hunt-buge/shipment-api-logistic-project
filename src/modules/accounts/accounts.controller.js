const accountsService = require('./accounts.service');
const { resolveCapabilities } = require('../capabilities/capabilities.service');
const { messageKeys } = require('../../config/messageKeys');
const { mapReadableMessage } = require('../../utils/responseMessages');
const { normalizePhoneNumber, isValidPhoneNumber } = require('../../utils/phone');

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
async function addUserToAccount(req, res) {
    try {
        const { accountId } = req.params;
        const {
            phone_number,
            first_name,
            last_name,
            email,
            role,
            default_ship_from_city_id,
        } = req.body;

        const result = await accountsService.addUserToAccount({
            account_id: accountId,
            phone_number,
            first_name,
            last_name,
            email,
            role,
            default_ship_from_city_id,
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

        if (error.message === 'user_already_has_role_in_account') {
            return res.status(400).json({
                message_key: messageKeys.accounts.userAlreadyHasRole,
                message: mapReadableMessage(messageKeys.accounts.userAlreadyHasRole),
            });
        }

        if (error.message === 'shipment_member_default_ship_from_city_invalid_or_inactive') {
            return res.status(400).json({
                message_key: messageKeys.validation.shipmentMemberDefaultShipFromCityInvalidOrInactive,
                message: mapReadableMessage(messageKeys.validation.shipmentMemberDefaultShipFromCityInvalidOrInactive),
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
            default_ship_from_city_id,
        } = req.body;

        const result = await accountsService.addUserToAccount({
            account_id: req.account._id,
            phone_number,
            first_name,
            last_name,
            email,
            role,
            default_ship_from_city_id,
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

        if (error.message === 'user_already_has_role_in_account') {
            return res.status(400).json({
                message_key: messageKeys.accounts.userAlreadyHasRole,
                message: mapReadableMessage(messageKeys.accounts.userAlreadyHasRole),
            });
        }

        if (error.message === 'shipment_member_default_ship_from_city_invalid_or_inactive') {
            return res.status(400).json({
                message_key: messageKeys.validation.shipmentMemberDefaultShipFromCityInvalidOrInactive,
                message: mapReadableMessage(messageKeys.validation.shipmentMemberDefaultShipFromCityInvalidOrInactive),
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

async function getAccountMembers(req, res) {
    try {
        const { accountId } = req.params;
        const members = await accountsService.getAccountMembers(accountId);

        return res.status(200).json({
            message_key: messageKeys.success.membersFetched,
            message: mapReadableMessage(messageKeys.success.membersFetched),
            data: {
                members: members.map((ur) => ({
                    user_role_id: ur._id,
                    role: ur.role,
                    is_active: ur.is_active,
                    default_ship_from_city_id: ur.default_ship_from_city_id
                        ? (ur.default_ship_from_city_id._id || ur.default_ship_from_city_id)
                        : null,
                    default_ship_from_city: ur.default_ship_from_city_id && ur.default_ship_from_city_id._id
                        ? {
                            id: ur.default_ship_from_city_id._id,
                            name: ur.default_ship_from_city_id.name,
                            name_ar: ur.default_ship_from_city_id.name_ar,
                            is_active: ur.default_ship_from_city_id.is_active,
                        }
                        : null,
                    user: {
                        id: ur.user_id._id,
                        first_name: ur.user_id.first_name,
                        last_name: ur.user_id.last_name,
                        phone_number: ur.user_id.phone_number,
                        email: ur.user_id.email,
                        is_phone_verified: ur.user_id.is_phone_verified,
                    },
                })),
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

        return res.status(200).json({
            message_key: messageKeys.success.membersFetched,
            message: mapReadableMessage(messageKeys.success.membersFetched),
            data: {
                members: members.map((ur) => ({
                    user_role_id: ur._id,
                    role: ur.role,
                    is_active: ur.is_active,
                    default_ship_from_city_id: ur.default_ship_from_city_id
                        ? (ur.default_ship_from_city_id._id || ur.default_ship_from_city_id)
                        : null,
                    default_ship_from_city: ur.default_ship_from_city_id && ur.default_ship_from_city_id._id
                        ? {
                            id: ur.default_ship_from_city_id._id,
                            name: ur.default_ship_from_city_id.name,
                            name_ar: ur.default_ship_from_city_id.name_ar,
                            is_active: ur.default_ship_from_city_id.is_active,
                        }
                        : null,
                    user: {
                        id: ur.user_id._id,
                        first_name: ur.user_id.first_name,
                        last_name: ur.user_id.last_name,
                        phone_number: ur.user_id.phone_number,
                        email: ur.user_id.email,
                        is_phone_verified: ur.user_id.is_phone_verified,
                    },
                })),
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
    const defaultShipFromCity = membership?.default_ship_from_city_id || null;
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
                is_active: req.account.is_active,
            },
            membership: {
                membership_id: membership?._id || null,
                role: membership?.role || null,
                default_ship_from_city_id: defaultShipFromCity ? (defaultShipFromCity._id || defaultShipFromCity) : null,
                default_ship_from_city: defaultShipFromCity
                    ? {
                        id: defaultShipFromCity._id,
                        name: defaultShipFromCity.name,
                        name_ar: defaultShipFromCity.name_ar,
                        is_active: defaultShipFromCity.is_active,
                    }
                    : null,
            },
            capabilities,
        },
    });
}

async function editAccountMember(req, res) {
    try {
        const { accountId, userRoleId } = req.params;
        const { first_name, last_name, phone_number, email, role, default_ship_from_city_id } = req.body;

        await accountsService.editAccountMember({
            account_id: accountId,
            user_role_id: userRoleId,
            first_name,
            last_name,
            phone_number,
            email,
            role,
            default_ship_from_city_id,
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
        const { first_name, last_name, phone_number, email, role, default_ship_from_city_id } = req.body;

        await accountsService.editAccountMember({
            account_id: req.account._id,
            user_role_id: userRoleId,
            first_name,
            last_name,
            phone_number,
            email,
            role,
            default_ship_from_city_id,
        });

        return res.status(200).json({ message: 'Member updated successfully' });
    } catch (error) {
        if (error.message === 'invalid_phone_number') {
            return res.status(400).json({
                message_key: messageKeys.validation.phoneNumberInvalid,
                message: mapReadableMessage(messageKeys.validation.phoneNumberInvalid),
            });
        }
        if (error.message === 'shipment_member_default_ship_from_city_invalid_or_inactive') {
            return res.status(400).json({
                message_key: messageKeys.validation.shipmentMemberDefaultShipFromCityInvalidOrInactive,
                message: mapReadableMessage(messageKeys.validation.shipmentMemberDefaultShipFromCityInvalidOrInactive),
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
