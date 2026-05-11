const partnersService = require('./partners.service');
const { messageKeys } = require('../../config/messageKeys');
const { mapReadableMessage } = require('../../utils/responseMessages');

const ERROR_MESSAGE_KEY_MAP = {
    partner_not_found: messageKeys.validation.partnerNotFound,
    partner_duplicate_phone: messageKeys.validation.partnerDuplicatePhone,
    partner_phone_invalid: messageKeys.validation.partnerPhoneInvalid,
    partner_name_required: messageKeys.validation.partnerNameRequired,
    partner_payload_invalid: messageKeys.validation.partnerPayloadInvalid,
    partner_update_field_not_allowed: messageKeys.validation.partnerUpdateFieldNotAllowed,
    partner_linked_account_invalid: messageKeys.validation.partnerLinkedAccountInvalid,
    partner_linked_account_inactive: messageKeys.validation.partnerLinkedAccountInactive,
    partner_linked_account_not_logistics: messageKeys.validation.partnerLinkedAccountNotLogistics,
    partner_link_target_account_not_found: messageKeys.validation.partnerLinkTargetAccountNotFound,
    partner_link_target_account_inactive: messageKeys.validation.partnerLinkTargetAccountInactive,
    partner_link_target_account_not_logistics: messageKeys.validation.partnerLinkTargetAccountNotLogistics,
};

function resolveErrorStatus(error) {
    if (
        error.message === 'partner_not_found'
        || error.message === 'partner_link_target_account_not_found'
    ) {
        return 404;
    }

    if (error.message === 'partner_duplicate_phone') {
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

function formatPartner(partner) {
    if (!partner) {
        return null;
    }

    return {
        id: partner._id,
        account_id: partner.account_id,
        name: partner.name,
        phone_number: partner.phone_number ?? null,
        city_id: partner.city_id ?? null,
        linked_account_id: partner.linked_account_id ?? null,
        is_active: partner.is_active,
        is_deleted: partner.is_deleted,
        created_by: partner.created_by,
        created_at: partner.created_at,
        updated_at: partner.updated_at,
    };
}

async function createPartner(req, res) {
    try {
        const account_id = req.account._id;
        const created_by = req.user.user_id;
        const { name, phone_number, city_id } = req.body;

        const partner = await partnersService.createPartner({
            account_id,
            name,
            phone_number,
            city_id,
            created_by,
        });

        return res.status(201).json({
            message_key: messageKeys.success.partnerCreated,
            message: mapReadableMessage(messageKeys.success.partnerCreated),
            data: formatPartner(partner),
        });
    } catch (error) {
        return handleError(res, error);
    }
}

async function listPartners(req, res) {
    try {
        const account_id = req.account._id;
        const { phone, name, city_id, linked_account_id, include_inactive } = req.query;

        const partners = await partnersService.listPartners({
            account_id,
            phone,
            name,
            city_id,
            linked_account_id,
            include_inactive: include_inactive === 'true',
        });

        return res.status(200).json({
            message_key: messageKeys.success.partnersFetched,
            message: mapReadableMessage(messageKeys.success.partnersFetched),
            data: partners.map(formatPartner),
        });
    } catch (error) {
        return handleError(res, error);
    }
}

async function getPartnerById(req, res) {
    try {
        const account_id = req.account._id;
        const { id } = req.params;

        const partner = await partnersService.getPartnerById({ id, account_id });

        return res.status(200).json({
            message_key: messageKeys.success.partnerFetched,
            message: mapReadableMessage(messageKeys.success.partnerFetched),
            data: formatPartner(partner),
        });
    } catch (error) {
        return handleError(res, error);
    }
}

async function updatePartner(req, res) {
    try {
        const account_id = req.account._id;
        const { id } = req.params;

        const partner = await partnersService.updatePartner({
            id,
            account_id,
            update: req.body,
        });

        return res.status(200).json({
            message_key: messageKeys.success.partnerUpdated,
            message: mapReadableMessage(messageKeys.success.partnerUpdated),
            data: formatPartner(partner),
        });
    } catch (error) {
        return handleError(res, error);
    }
}

async function listCustomerShipmentCandidates(req, res) {
    try {
        const account_id = req.account._id;
        const { from_city_id, to_city_id } = req.query;

        const partners = await partnersService.findCustomerShipmentCandidates({
            account_id,
            from_city_id,
            to_city_id,
        });

        return res.status(200).json({
            message_key: messageKeys.success.partnersFetched,
            message: mapReadableMessage(messageKeys.success.partnersFetched),
            data: partners.map(formatPartner),
        });
    } catch (error) {
        return handleError(res, error);
    }
}

async function deletePartner(req, res) {
    try {
        const account_id = req.account._id;
        const { id } = req.params;

        await partnersService.deletePartner({ id, account_id });

        return res.status(200).json({
            message_key: messageKeys.success.partnerDeleted,
            message: mapReadableMessage(messageKeys.success.partnerDeleted),
        });
    } catch (error) {
        return handleError(res, error);
    }
}

// -----------------------------------------------------------------------
// Operator-admin partner-link surface
// -----------------------------------------------------------------------

function formatPartnerLinkCandidate({ partner, matchedUser }) {
    return {
        partner: formatPartner(partner),
        matched_user: matchedUser
            ? {
                id: matchedUser._id,
                phone_number: matchedUser.phone_number ?? null,
                first_name: matchedUser.first_name ?? null,
                last_name: matchedUser.last_name ?? null,
            }
            : null,
    };
}

async function getPartnerLinkCandidates(req, res) {
    try {
        const { accountId } = req.params;
        const candidates = await partnersService.findPartnerLinkCandidates({ accountId });
        return res.status(200).json({
            message_key: messageKeys.success.partnerLinkCandidatesFetched,
            message: mapReadableMessage(messageKeys.success.partnerLinkCandidatesFetched),
            data: candidates.map(formatPartnerLinkCandidate),
        });
    } catch (error) {
        return handleError(res, error);
    }
}

async function linkPartnerAccount(req, res) {
    try {
        const { partnerId } = req.params;
        const { linked_account_id: linkedAccountId } = req.body;

        const partner = await partnersService.setPartnerLinkedAccount({
            partnerId,
            linkedAccountId: linkedAccountId === null ? null : linkedAccountId,
        });

        return res.status(200).json({
            message_key: messageKeys.success.partnerAccountLinked,
            message: mapReadableMessage(messageKeys.success.partnerAccountLinked),
            data: formatPartner(partner),
        });
    } catch (error) {
        return handleError(res, error);
    }
}

module.exports = {
    createPartner,
    listPartners,
    getPartnerById,
    updatePartner,
    deletePartner,
    getPartnerLinkCandidates,
    linkPartnerAccount,
    listCustomerShipmentCandidates,
};
