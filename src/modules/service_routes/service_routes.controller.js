const serviceRoutesService = require('./service_routes.service');
const { messageKeys } = require('../../config/messageKeys');
const { mapReadableMessage } = require('../../utils/responseMessages');
const { resolveLocale } = require('../../utils/locale');

const SERVICE_ROUTE_ERROR_MAP = {
  service_route_forbidden: { status: 403, key: messageKeys.auth.forbidden },
  service_route_payload_invalid: {
    status: 400,
    key: messageKeys.validation.serviceRoutePayloadInvalid,
  },
  service_route_id_required: { status: 400, key: messageKeys.validation.serviceRouteIdInvalid },
  service_route_account_id_required: { status: 400, key: messageKeys.validation.accountIdInvalid },
  service_route_not_found: { status: 404, key: messageKeys.validation.serviceRouteNotFound },
  service_route_origin_location_id_required: {
    status: 400,
    key: messageKeys.validation.serviceRouteOriginLocationIdInvalid,
  },
  service_route_destination_city_id_required: {
    status: 400,
    key: messageKeys.validation.serviceRouteDestinationCityIdInvalid,
  },
  service_route_origin_location_not_found: {
    status: 400,
    key: messageKeys.validation.serviceRouteOriginLocationNotFound,
  },
  service_route_origin_location_inactive: {
    status: 400,
    key: messageKeys.validation.serviceRouteOriginLocationInactive,
  },
  service_route_origin_location_not_logistics: {
    status: 400,
    key: messageKeys.validation.serviceRouteOriginLocationNotLogistics,
  },
  service_route_destination_not_found: {
    status: 400,
    key: messageKeys.validation.serviceRouteDestinationNotFound,
  },
  service_route_destination_not_city: {
    status: 400,
    key: messageKeys.validation.serviceRouteDestinationNotCity,
  },
  service_route_destination_inactive: {
    status: 400,
    key: messageKeys.validation.serviceRouteDestinationInactive,
  },
  service_route_template_empty: {
    status: 400,
    key: messageKeys.validation.serviceRouteTemplateEmpty,
  },
  service_route_template_too_long: {
    status: 400,
    key: messageKeys.validation.serviceRouteTemplateTooLong,
  },
  service_route_template_hop_invalid: {
    status: 400,
    key: messageKeys.validation.serviceRouteTemplateHopInvalid,
  },
  service_route_template_hop_index_invalid: {
    status: 400,
    key: messageKeys.validation.serviceRouteTemplateHopIndexInvalid,
  },
  service_route_template_hop_type_invalid: {
    status: 400,
    key: messageKeys.validation.serviceRouteTemplateHopTypeInvalid,
  },
  service_route_template_hop_account_id_required: {
    status: 400,
    key: messageKeys.validation.serviceRouteTemplateHopAccountIdRequired,
  },
  service_route_template_hop_location_id_required: {
    status: 400,
    key: messageKeys.validation.serviceRouteTemplateHopLocationIdRequired,
  },
  service_route_template_hop_partner_id_required: {
    status: 400,
    key: messageKeys.validation.serviceRouteTemplateHopPartnerIdRequired,
  },
  service_route_template_hop_extraneous_ref: {
    status: 400,
    key: messageKeys.validation.serviceRouteTemplateHopExtraneousRef,
  },
  service_route_template_hop_unknown_field: {
    status: 400,
    key: messageKeys.validation.serviceRouteTemplateHopUnknownField,
  },
  service_route_template_owner_account_duplicate: {
    status: 400,
    key: messageKeys.validation.serviceRouteTemplateOwnerAccountDuplicate,
  },
  service_route_template_hop_account_not_found: {
    status: 400,
    key: messageKeys.validation.serviceRouteTemplateHopAccountNotFound,
  },
  service_route_template_hop_account_not_logistics: {
    status: 400,
    key: messageKeys.validation.serviceRouteTemplateHopAccountNotLogistics,
  },
  service_route_template_hop_location_not_found: {
    status: 400,
    key: messageKeys.validation.serviceRouteTemplateHopLocationNotFound,
  },
  service_route_template_hop_location_inactive: {
    status: 400,
    key: messageKeys.validation.serviceRouteTemplateHopLocationInactive,
  },
  service_route_template_hop_location_account_mismatch: {
    status: 400,
    key: messageKeys.validation.serviceRouteTemplateHopLocationAccountMismatch,
  },
  service_route_template_hop_location_destination_mismatch: {
    status: 400,
    key: messageKeys.validation.serviceRouteTemplateHopLocationDestinationMismatch,
  },
  service_route_template_hop_partner_not_found: {
    status: 400,
    key: messageKeys.validation.serviceRouteTemplateHopPartnerNotFound,
  },
  service_route_template_hop_partner_inactive: {
    status: 400,
    key: messageKeys.validation.serviceRouteTemplateHopPartnerInactive,
  },
  service_route_template_hop_partner_account_mismatch: {
    status: 400,
    key: messageKeys.validation.serviceRouteTemplateHopPartnerAccountMismatch,
  },
  service_route_template_hop_partner_linked_forbidden: {
    status: 400,
    key: messageKeys.validation.serviceRouteTemplateHopPartnerLinkedForbidden,
  },
  service_route_template_hop_account_zero_branches_in_destination: {
    status: 400,
    key: messageKeys.validation.serviceRouteTemplateHopAccountZeroBranchesInDestination,
  },
  service_route_template_hop_account_requires_exact_branch: {
    status: 400,
    key: messageKeys.validation.serviceRouteTemplateHopAccountRequiresExactBranch,
  },
  service_route_update_payload_invalid: {
    status: 400,
    key: messageKeys.validation.serviceRouteUpdatePayloadInvalid,
  },
  service_route_update_field_not_allowed: {
    status: 400,
    key: messageKeys.validation.serviceRouteUpdateFieldNotAllowed,
  },
  service_route_from_city_id_required: {
    status: 400,
    key: messageKeys.validation.serviceRouteFromCityIdRequired,
  },
  service_route_to_city_id_required: {
    status: 400,
    key: messageKeys.validation.serviceRouteToCityIdRequired,
  },
  service_route_duplicate_active: {
    status: 409,
    key: messageKeys.validation.serviceRouteDuplicateActive,
  },
  service_route_duplicate_inactive: {
    status: 409,
    key: messageKeys.validation.serviceRouteDuplicateInactive,
  },
};

function mapHop(hop) {
  return {
    index: hop.index,
    type: hop.type,
    account_id: hop.account_id || null,
    location_id: hop.location_id || null,
    partner_id: hop.partner_id || null,
  };
}

function mapRoute(route) {
  return {
    id: route._id,
    origin_location_id: route.origin_location_id,
    destination_city_id: route.destination_city_id,
    hops: (route.hops || []).map(mapHop),
    is_active: route.is_active,
    created_by: route.created_by,
    created_at: route.created_at,
    updated_at: route.updated_at,
  };
}

function handleError(req, res, error) {
  const locale = resolveLocale(req);

  // The service owns duplicate-key translation at its write
  // boundary, so a Mongo unique-index violation on `route_signature`
  // never reaches this layer as a raw driver error — it arrives as
  // the typed `service_route_duplicate_active` domain error and
  // resolves through the map below.
  const mapped = SERVICE_ROUTE_ERROR_MAP[error && error.message];
  if (mapped) {
    const body = {
      message_key: mapped.key,
      message: mapReadableMessage(mapped.key, locale),
    };
    // The duplicate-inactive conflict carries the existing route id
    // so the client can offer explicit reactivation rather than a
    // silent second route.
    if (error.message === 'service_route_duplicate_inactive' && error.existing_route_id) {
      body.data = { existing_route_id: error.existing_route_id };
    }
    return res.status(mapped.status).json(body);
  }
  return res.status(400).json({
    message: (error && error.message) || 'service_route_operation_failed',
  });
}

async function createServiceRoute(req, res) {
  try {
    const user_id = req.user && req.user.user_id;
    const route = await serviceRoutesService.createRoute(req.body, { user_id });
    return res.status(201).json({
      message_key: messageKeys.success.serviceRouteCreated,
      message: mapReadableMessage(messageKeys.success.serviceRouteCreated),
      data: mapRoute(route),
    });
  } catch (error) {
    return handleError(req, res, error);
  }
}

async function listServiceRoutes(req, res) {
  try {
    const user_id = req.user && req.user.user_id;
    const { account_id } = req.query;
    // List rows are display-hydrated server-side (Translation Ownership
    // §2.3): the service resolves locale-owned labels + DisplayValues and
    // returns `{ route, display }`. The controller stays a dumb serializer
    // (§1.3) — it emits the raw route via mapRoute and attaches `display`
    // verbatim. Other endpoints keep the raw-only shape.
    const locale = resolveLocale(req);
    const rows = await serviceRoutesService.listRoutesForDisplay(
      { account_id, locale },
      { user_id },
    );
    return res.status(200).json({
      message_key: messageKeys.success.serviceRoutesFetched,
      message: mapReadableMessage(messageKeys.success.serviceRoutesFetched, locale),
      data: rows.map(({ route, display }) => ({ ...mapRoute(route), display })),
    });
  } catch (error) {
    return handleError(req, res, error);
  }
}

async function getServiceRouteById(req, res) {
  try {
    const user_id = req.user && req.user.user_id;
    const { id } = req.params;
    const route = await serviceRoutesService.getRouteById({ id }, { user_id });
    return res.status(200).json({
      message_key: messageKeys.success.serviceRouteFetched,
      message: mapReadableMessage(messageKeys.success.serviceRouteFetched),
      data: mapRoute(route),
    });
  } catch (error) {
    return handleError(req, res, error);
  }
}

async function updateServiceRoute(req, res) {
  try {
    const user_id = req.user && req.user.user_id;
    const { id } = req.params;
    const route = await serviceRoutesService.updateRoute({ id, update: req.body }, { user_id });
    return res.status(200).json({
      message_key: messageKeys.success.serviceRouteUpdated,
      message: mapReadableMessage(messageKeys.success.serviceRouteUpdated),
      data: mapRoute(route),
    });
  } catch (error) {
    return handleError(req, res, error);
  }
}

async function deactivateServiceRoute(req, res) {
  try {
    const user_id = req.user && req.user.user_id;
    const { id } = req.params;
    const route = await serviceRoutesService.deactivateRoute({ id }, { user_id });
    return res.status(200).json({
      message_key: messageKeys.success.serviceRouteDeactivated,
      message: mapReadableMessage(messageKeys.success.serviceRouteDeactivated),
      data: mapRoute(route),
    });
  } catch (error) {
    return handleError(req, res, error);
  }
}

async function listAvailability(req, res) {
  try {
    const { from_city_id, to_city_id, origin_location_id } = req.query;
    // Grouped availability is display-hydrated server-side: the service
    // resolves the locale-owned DisplayValues (terminal/handler kind) and the
    // controller stays a dumb serializer that emits the grouped `data`
    // verbatim (Translation Ownership §2.3, §1.3).
    const locale = resolveLocale(req);
    const data = await serviceRoutesService.listGroupedAvailability({
      from_city_id,
      to_city_id,
      origin_location_id,
      locale,
    });
    return res.status(200).json({
      message_key: messageKeys.success.serviceRouteAvailabilityFetched,
      message: mapReadableMessage(messageKeys.success.serviceRouteAvailabilityFetched, locale),
      data,
    });
  } catch (error) {
    return handleError(req, res, error);
  }
}

module.exports = {
  createServiceRoute,
  listServiceRoutes,
  getServiceRouteById,
  updateServiceRoute,
  deactivateServiceRoute,
  listAvailability,
};
