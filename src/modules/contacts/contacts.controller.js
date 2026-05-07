const contactsService = require('./contacts.service');
const { messageKeys } = require('../../config/messageKeys');
const { mapReadableMessage } = require('../../utils/responseMessages');

const ERROR_MESSAGE_KEY_MAP = {
    contact_not_found: messageKeys.validation.contactNotFound,
    contact_account_required: messageKeys.validation.contactAccountRequired,
    contact_name_required: messageKeys.validation.contactNameRequired,
    contact_phone_invalid: messageKeys.validation.contactPhoneInvalid,
    contact_duplicate_phone: messageKeys.validation.contactDuplicatePhone,
    contact_duplicate_external_id: messageKeys.validation.contactDuplicateExternalId,
    contact_external_id_phone_conflict: messageKeys.validation.contactExternalIdPhoneConflict,
    contact_external_id_mismatch: messageKeys.validation.contactExternalIdMismatch,
    contact_payload_invalid: messageKeys.validation.contactPayloadInvalid,
    contact_phone_mismatch: messageKeys.validation.contactPhoneMismatch,
    contact_city_id_invalid: messageKeys.validation.contactCityIdInvalid,
};

function resolveErrorStatus(error) {
    if (error.message === 'contact_not_found') {
        return 404;
    }

    if (
        error.message === 'contact_duplicate_phone'
        || error.message === 'contact_duplicate_external_id'
        || error.message === 'contact_external_id_phone_conflict'
        || error.message === 'contact_external_id_mismatch'
    ) {
        return 409;
    }

    return 400;
}

function handleError(res, error) {
    const messageKey = ERROR_MESSAGE_KEY_MAP[error.message];

    if (messageKey) {
        return res.status(resolveErrorStatus(error)).json({
            message_key: messageKey,
            message: mapReadableMessage(messageKey),
        });
    }

    return res.status(400).json({
        message: error.message,
    });
}

function formatContact(contact) {
    if (!contact) {
        return null;
    }

    return {
        id: contact._id,
        account_id: contact.account_id,
        name: contact.name,
        phone_number: contact.phone_number,
        company_name: contact.company_name ?? null,
        external_id: contact.external_id ?? null,
        linked_user_id: contact.linked_user_id ?? null,
        city_id: contact.city_id ?? null,
        area: contact.area ?? null,
        address: contact.address ?? null,
        is_deleted: contact.is_deleted,
        created_at: contact.created_at,
        updated_at: contact.updated_at,
    };
}

async function createContact(req, res) {
    try {
        const account_id = req.account._id;
        const {
            name,
            phone_number,
            company_name,
            external_id,
            city_id,
            area,
            address,
        } = req.body;

        const contact = await contactsService.createContact({
            account_id,
            name,
            phone_number,
            company_name,
            external_id,
            city_id,
            area,
            address,
        });

        return res.status(201).json({
            message_key: messageKeys.success.contactCreated,
            message: mapReadableMessage(messageKeys.success.contactCreated),
            data: formatContact(contact),
        });
    } catch (error) {
        return handleError(res, error);
    }
}

async function listContacts(req, res) {
    try {
        const account_id = req.account._id;
        const { phone, name, external_id } = req.query;

        const contacts = await contactsService.listContacts({
            account_id,
            phone,
            name,
            external_id,
        });

        return res.status(200).json({
            message_key: messageKeys.success.contactsFetched,
            message: mapReadableMessage(messageKeys.success.contactsFetched),
            data: contacts.map(formatContact),
        });
    } catch (error) {
        return handleError(res, error);
    }
}

async function updateContact(req, res) {
    try {
        const account_id = req.account._id;
        const { id } = req.params;

        const contact = await contactsService.updateContact({
            id,
            account_id,
            update: req.body,
        });

        return res.status(200).json({
            message_key: messageKeys.success.contactUpdated,
            message: mapReadableMessage(messageKeys.success.contactUpdated),
            data: formatContact(contact),
        });
    } catch (error) {
        return handleError(res, error);
    }
}

async function deleteContact(req, res) {
    try {
        const account_id = req.account._id;
        const { id } = req.params;

        await contactsService.deleteContact({ id, account_id });

        return res.status(200).json({
            message_key: messageKeys.success.contactDeleted,
            message: mapReadableMessage(messageKeys.success.contactDeleted),
        });
    } catch (error) {
        return handleError(res, error);
    }
}

module.exports = {
    createContact,
    listContacts,
    updateContact,
    deleteContact,
};
