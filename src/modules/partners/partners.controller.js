const partnersService = require('./partners.service');
const { messageKeys } = require('../../config/messageKeys');
const { mapReadableMessage } = require('../../utils/responseMessages');
const { resolveLocale } = require('../../utils/locale');

const ERROR_MESSAGE_KEY_MAP = {
  partner_not_found: messageKeys.validation.partnerNotFound,
  partner_duplicate_phone: messageKeys.validation.partnerDuplicatePhone,
  partner_phone_invalid: messageKeys.validation.partnerPhoneInvalid,
  partner_name_required: messageKeys.validation.partnerNameRequired,
  partner_linked_phone_not_editable: messageKeys.validation.partnerLinkedPhoneNotEditable,
  partner_payload_invalid: messageKeys.validation.partnerPayloadInvalid,
  partner_update_field_not_allowed: messageKeys.validation.partnerUpdateFieldNotAllowed,
  partner_linked_account_invalid: messageKeys.validation.partnerLinkedAccountInvalid,
  partner_linked_account_inactive: messageKeys.validation.partnerLinkedAccountInactive,
  partner_linked_account_not_logistics: messageKeys.validation.partnerLinkedAccountNotLogistics,
  partner_link_target_account_not_found: messageKeys.validation.partnerLinkTargetAccountNotFound,
  partner_link_target_account_inactive: messageKeys.validation.partnerLinkTargetAccountInactive,
  partner_link_target_account_not_logistics:
    messageKeys.validation.partnerLinkTargetAccountNotLogistics,
  partner_relink_forbidden: messageKeys.validation.partnerRelinkForbidden,
  partner_link_service_route_conversion_conflict:
    messageKeys.validation.partnerLinkServiceRouteConversionConflict,
  partner_link_service_route_conversion_zero_branches_in_destination:
    messageKeys.validation.partnerLinkServiceRouteConversionZeroBranchesInDestination,
  partner_link_service_route_conversion_requires_exact_branch:
    messageKeys.validation.partnerLinkServiceRouteConversionRequiresExactBranch,
};

function resolveErrorStatus(error) {
  if (
    error.message === 'partner_not_found' ||
    error.message === 'partner_link_target_account_not_found'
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

// Single partner serializer — every partner surface (create, list, get-by-id,
// update echo, link-candidate nesting, link echo) goes through it. It is a
// dumb projector: all data access (linked account + coverage cities) is
// pre-hydrated in batch by `partnersService.buildPartnersDisplayContext` and
// passed in via `context`, so there is no per-row query here.
//
// Linked-vs-off-platform is inferred from `linked_account_id` (no partner-type
// field). For a linked partner: `name` stays the (optional) local nickname,
// `phone_number` is retired → null (soft-drop; the stored value is untouched),
// the official `linked_account` identity + `official` badge are projected, and
// coverage is the linked account's served cities. For an off-platform partner:
// `phone_number` is unchanged, `official`/`linked_account` are null, and
// coverage is the single local `city_id`.
function formatPartner(partner, context = {}) {
  if (!partner) {
    return null;
  }

  const linkedAccountId = partner.linked_account_id ?? null;
  const isLinked = Boolean(linkedAccountId);
  const { accountsByLinkedAccountId, coverageCitiesByPartnerId, locale } = context;

  const linkedAccount = isLinked
    ? (accountsByLinkedAccountId && accountsByLinkedAccountId.get(String(linkedAccountId))) || null
    : null;

  const coverageCities =
    (coverageCitiesByPartnerId && coverageCitiesByPartnerId.get(String(partner._id))) || [];

  // A cleared nickname is stored as '' (soft value); project it as null so a
  // missing nickname is unambiguous and clients show only the official name.
  // Projection only — the stored value is never mutated here. Off-platform
  // partners always have a non-empty required name, so they are unaffected.
  const projectedName = (partner.name ?? '').trim() === '' ? null : partner.name;

  return {
    id: partner._id,
    account_id: partner.account_id,
    name: projectedName,
    // Linked partners expose no phone (retired link-evidence); never leak the
    // soft-dropped stored value.
    phone_number: isLinked ? null : (partner.phone_number ?? null),
    city_id: partner.city_id ?? null,
    linked_account_id: linkedAccountId,
    is_active: partner.is_active,
    is_deleted: partner.is_deleted,
    created_by: partner.created_by,
    created_at: partner.created_at,
    updated_at: partner.updated_at,
    official: isLinked
      ? { key: 'official', label: mapReadableMessage(messageKeys.serviceRoute.official, locale) }
      : null,
    // Account-owned official identity, separate from the local nickname. Fails
    // neutral (null) when the linked account can't be hydrated rather than
    // fabricating an identity label.
    linked_account: linkedAccount
      ? { id: String(linkedAccount._id), name: linkedAccount.name }
      : null,
    coverage: { cities: coverageCities },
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

    const locale = resolveLocale(req);
    const context = await partnersService.buildPartnersDisplayContext([partner], { locale });

    return res.status(201).json({
      message_key: messageKeys.success.partnerCreated,
      message: mapReadableMessage(messageKeys.success.partnerCreated, locale),
      data: formatPartner(partner, context),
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

    const locale = resolveLocale(req);
    const context = await partnersService.buildPartnersDisplayContext(partners, { locale });

    return res.status(200).json({
      message_key: messageKeys.success.partnersFetched,
      message: mapReadableMessage(messageKeys.success.partnersFetched, locale),
      data: partners.map((partner) => formatPartner(partner, context)),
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

    const locale = resolveLocale(req);
    const context = await partnersService.buildPartnersDisplayContext([partner], { locale });

    return res.status(200).json({
      message_key: messageKeys.success.partnerFetched,
      message: mapReadableMessage(messageKeys.success.partnerFetched, locale),
      data: formatPartner(partner, context),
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

    const locale = resolveLocale(req);
    const context = await partnersService.buildPartnersDisplayContext([partner], { locale });

    return res.status(200).json({
      message_key: messageKeys.success.partnerUpdated,
      message: mapReadableMessage(messageKeys.success.partnerUpdated, locale),
      data: formatPartner(partner, context),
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

function formatPartnerLinkCandidate({ partner, matchedUser }, context) {
  return {
    // The candidate partner goes through the single serializer too: an
    // already-linked candidate therefore exposes no phone (retired). The
    // matched user's phone below is the account-admin match anchor, a
    // separate value, and is unaffected.
    partner: formatPartner(partner, context),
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
    const locale = resolveLocale(req);
    const context = await partnersService.buildPartnersDisplayContext(
      candidates.map((candidate) => candidate.partner),
      { locale },
    );
    return res.status(200).json({
      message_key: messageKeys.success.partnerLinkCandidatesFetched,
      message: mapReadableMessage(messageKeys.success.partnerLinkCandidatesFetched, locale),
      data: candidates.map((candidate) => formatPartnerLinkCandidate(candidate, context)),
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

    // Link echo goes through the serializer + batched hydration: a
    // just-linked partner returns phone_number:null (no leak) plus its new
    // official identity and coverage; an unlink echo returns to off-platform.
    const locale = resolveLocale(req);
    const context = await partnersService.buildPartnersDisplayContext([partner], { locale });

    return res.status(200).json({
      message_key: messageKeys.success.partnerAccountLinked,
      message: mapReadableMessage(messageKeys.success.partnerAccountLinked, locale),
      data: formatPartner(partner, context),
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
};
