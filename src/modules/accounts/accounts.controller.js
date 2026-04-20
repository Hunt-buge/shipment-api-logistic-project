const accountsService = require('./accounts.service');
const { messageKeys } = require('../../config/messageKeys');
const { mapReadableMessage } = require('../../utils/responseMessages');
const { normalizePhoneNumber, isValidPhoneNumber } = require('../../utils/phone');

function toAccountResponse(account) {
    return {
        id: account._id,
        name: account.name,
        account_type: account.account_type,
        account_profile: account.account_profile,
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
        const { name, account_type, account_profile } = req.body;

        const account = await accountsService.createAccount({
            name,
            account_type,
            account_profile,
        });

        return res.status(201).json({
            message_key: messageKeys.success.accountCreated,
            message: mapReadableMessage(messageKeys.success.accountCreated),
            data: {
                id: account._id,
                name: account.name,
                account_type: account.account_type,
                account_profile: account.account_profile,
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

        if (error.message === 'invalid_account_profile') {
            return res.status(400).json({
                message_key: messageKeys.validation.accountProfileInvalid,
                message: mapReadableMessage(messageKeys.validation.accountProfileInvalid),
            });
        }

        if (error.message === 'validation.account_profile_not_allowed_for_account_type') {
            return res.status(400).json({
                message_key: messageKeys.validation.accountProfileNotAllowedForAccountType,
                message: mapReadableMessage(messageKeys.validation.accountProfileNotAllowedForAccountType),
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
        const { phone_number, role } = req.body;

        const result = await accountsService.addUserToAccount({
            account_id: accountId,
            phone_number,
            role,
        });

        return res.status(201).json({
            message_key: messageKeys.success.userAddedToAccount,
            message: mapReadableMessage(messageKeys.success.userAddedToAccount),
            data: {
                user: {
                    id: result.user._id,
                    phone_number: result.user.phone_number,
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
        return res.status(400).json({
            message: error.message,
        });
    }
}

async function addUserToCurrentAccount(req, res) {
    try {
        const { phone_number, role } = req.body;

        const result = await accountsService.addUserToAccount({
            account_id: req.account._id,
            phone_number,
            role,
        });

        return res.status(201).json({
            message_key: messageKeys.success.userAddedToAccount,
            message: mapReadableMessage(messageKeys.success.userAddedToAccount),
            data: {
                user: {
                    id: result.user._id,
                    phone_number: result.user.phone_number,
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

        return res.status(400).json({
            message: error.message,
        });
    }
}

async function getAccountContext(req, res) {
    return res.status(200).json({
        message_key: messageKeys.success.accountContextLoaded,
        message: mapReadableMessage(messageKeys.success.accountContextLoaded),
        data: {
            account: {
                id: req.account._id,
                name: req.account.name,
                account_type: req.account.account_type,
                account_profile: req.account.account_profile,
                is_active: req.account.is_active,
            },
        },
    });
}
module.exports = {
    listAccounts,
    getAccountById,
    createAccount,
    updateAccount,
    addUserToAccount,
    getAccountContext,
    addUserToCurrentAccount,
};