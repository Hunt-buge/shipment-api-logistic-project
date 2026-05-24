const shipmentsService = require('./shipments.service');
const { messageKeys } = require('../../config/messageKeys');
const { mapReadableMessage } = require('../../utils/responseMessages');
const { resolveLocale } = require('../../utils/locale');
const { hasShipmentStanding } = require('./route_chain/shipments.route_chain.custody');
const { buildShipmentTimeline } = require('./shipments.service.timeline');
const { HOLDER_TYPES } = require('./lifecycle/shipments.lifecycle.constants');
const {
    normalizeActionDescriptor,
} = require('./lifecycle/shipments.service.lifecycle.action_descriptor');
const {
    formatShipmentStatus,
    formatHolderTypeDisplayValue,
    formatDeliveryType,
    formatListCurrentHolder,
} = require('./shipments.display_values');

// Strip Mongoose-populated subdocs / ObjectIds back to plain values for
// the response. Returned hops carry the per-type target identity:
//   - `account`  hops emit `account_id`.
//   - `location` hops emit `account_id` (owning account) + `location_id`.
//   - `partner`  hops emit `partner_id`.
// Wrong-type refs are never emitted (no account_id on partner hops, no
// partner_id on account/location hops, etc.). The route_chain hop limit
// (SHIPMENT_ROUTE_CHAIN_MAX_HOPS) is backend product policy and is
// intentionally NOT exposed.
function formatRouteChain(routeChain) {
    const hops = routeChain && Array.isArray(routeChain.hops) ? routeChain.hops : [];
    return {
        hops: hops.map((hop) => formatRouteChainHop(hop)),
    };
}

function formatRouteChainHop(hop) {
    const base = { index: hop.index, type: hop.type };
    if (hop.type === 'account') {
        base.account_id = hop.account_id ? String(hop.account_id) : null;
    } else if (hop.type === 'location') {
        base.account_id = hop.account_id ? String(hop.account_id) : null;
        base.location_id = hop.location_id ? String(hop.location_id) : null;
    } else if (hop.type === 'partner') {
        base.partner_id = hop.partner_id ? String(hop.partner_id) : null;
    }
    base.status = hop.status;
    return base;
}

function formatShipment(shipment) {
    return {
        id: shipment._id,
        tracking_id: shipment.tracking_id,
        sender: formatPersonSnapshot(shipment.sender),
        recipient: formatPersonSnapshot(shipment.recipient),
        from_city_id: shipment.from_city_id,
        from_city_name: shipment.from_city_name ?? null,
        from_city_name_ar: shipment.from_city_name_ar ?? null,
        to_city_id: shipment.to_city_id,
        to_city_name: shipment.to_city_name ?? null,
        to_city_name_ar: shipment.to_city_name_ar ?? null,
        delivery_type: shipment.delivery_type,
        handover_method: shipment.handover_method,
        collection_location_id: shipment.collection_location_id,
        collection_partner_id: shipment.collection_partner_id,
        area: shipment.area,
        address: shipment.address,
        package_type_id: shipment.package_type_id,
        package_count: shipment.package_count,
        is_cod: shipment.is_cod,
        cod_amount: shipment.cod_amount,
        unit_price: shipment.unit_price,
        total_amount: shipment.total_amount,
        fulfillment_type: shipment.fulfillment_type || null,
        origin_account_id: shipment.origin_account_id || null,
        current_account_id: shipment.current_account_id || null,
        // Typed route plan. Account / location / partner targets are
        // carried inside their respective hop types; partner hops emit
        // `partner_id` in the hop and grant no account standing.
        route_chain: formatRouteChain(shipment.route_chain),
        reference_number: shipment.reference_number,
        current_status: shipment.current_status || null,
        current_holder: shipment.current_holder || null,
        active_assignment: shipment.active_assignment || null,
        status_reason_code: shipment.status_reason_code || null,
        last_event_at: shipment.last_event_at || null,
        created_by: shipment.created_by,
        created_at: shipment.created_at,
        updated_at: shipment.updated_at,
    };
}

// V3 person snapshot output. Always returns the v3 sender/recipient shape
// (name, phone, contact_id, company_name, external_id) and intentionally
// drops any operational reference (account_id, location_id, partner_id) so
// the response can never imply that a sender/recipient grants account
// authority.
function formatPersonSnapshot(person) {
    if (!person) return null;
    const source = typeof person.toObject === 'function' ? person.toObject() : person;
    return {
        name: source.name ?? null,
        phone: source.phone ?? null,
        contact_id: source.contact_id || null,
        company_name: source.company_name || null,
        external_id: source.external_id || null,
    };
}

function formatPackages(packages) {
    return packages.map((pkg) => ({
        package_tracking_id: pkg.package_tracking_id,
        package_index: pkg.package_index,
    }));
}

function mapCreateErrors(error) {
    if (String(error?.message || '').startsWith('shipment_label_generation_failed:')) {
        return messageKeys.validation.shipmentLabelGenerationFailed;
    }

    const mapping = {
        shipment_not_found: messageKeys.validation.shipmentNotFound,
        shipment_created_by_invalid: messageKeys.validation.shipmentCreatedByInvalid,
        shipment_forbidden_field: messageKeys.validation.shipmentForbiddenField,
        shipment_sender_phone_invalid: messageKeys.validation.phoneNumberInvalid,
        shipment_recipient_phone_invalid: messageKeys.validation.phoneNumberInvalid,
        shipment_cod_amount_invalid: messageKeys.validation.shipmentCodAmountInvalid,
        shipment_origin_account_context_mismatch: messageKeys.validation.shipmentOriginAccountContextMismatch,
        // Route-chain hop and routing-partner service-level errors.
        shipment_route_chain_hop_account_not_found: messageKeys.validation.shipmentRouteChainHopAccountNotFound,
        shipment_route_chain_hop_account_inactive: messageKeys.validation.shipmentRouteChainHopAccountInactive,
        shipment_route_chain_hop_account_not_logistics: messageKeys.validation.shipmentRouteChainHopAccountNotLogistics,
        shipment_routing_partner_not_found: messageKeys.validation.shipmentRoutingPartnerNotFound,
        shipment_routing_partner_inactive: messageKeys.validation.shipmentRoutingPartnerInactive,
        shipment_partner_route_chain_conflict: messageKeys.validation.shipmentPartnerRouteChainConflict,
        // Customer + network requires service_route_id; create paths
        // never accept direct client-supplied route_chain or partner_id.
        shipment_routing_required: messageKeys.validation.shipmentRoutingRequired,
        // Service-route compile vocabulary used by `validateCreateRouting`.
        shipment_service_route_required: messageKeys.validation.shipmentServiceRouteRequired,
        shipment_service_route_not_found: messageKeys.validation.shipmentServiceRouteNotFound,
        shipment_service_route_inactive: messageKeys.validation.shipmentServiceRouteInactive,
        shipment_service_route_origin_city_mismatch: messageKeys.validation.shipmentServiceRouteOriginCityMismatch,
        shipment_service_route_origin_location_mismatch: messageKeys.validation.shipmentServiceRouteOriginLocationMismatch,
        shipment_service_route_cross_account: messageKeys.validation.shipmentServiceRouteCrossAccount,
        shipment_service_route_unsupported_template: messageKeys.validation.shipmentServiceRouteUnsupportedTemplate,
        shipment_service_route_forbidden_for_private: messageKeys.validation.shipmentServiceRouteForbiddenForPrivate,
        // Shipment-create derives `from_city_id` from the active
        // member's default location and rejects mismatches against an
        // explicit value. These mappings carry the location-named
        // vocabulary thrown at those rule sites plus the shared
        // member-default validator they compose with.
        member_default_location_required: messageKeys.validation.memberDefaultLocationRequired,
        member_default_location_invalid_or_inactive: messageKeys.validation.memberDefaultLocationInvalidOrInactive,
        member_default_location_account_mismatch: messageKeys.validation.memberDefaultLocationAccountMismatch,
        member_default_location_destination_invalid: messageKeys.validation.memberDefaultLocationDestinationInvalid,
        shipment_from_city_id_required: messageKeys.validation.shipmentFromCityIdRequired,
        shipment_from_city_id_member_default_location_mismatch: messageKeys.validation.shipmentFromCityIdMemberDefaultLocationMismatch,
        // Slice 1 of the customer-create plan introduces the neutral
        // origin-location vocabulary used by the customer-origin
        // resolver. The resolver is not wired into the create path yet,
        // but the controller mappings live alongside the existing
        // shipment-create error mappings so they translate uniformly
        // once Slice 2 wires the resolver in.
        shipment_origin_location_required: messageKeys.validation.shipmentOriginLocationRequired,
        shipment_origin_location_ambiguous: messageKeys.validation.shipmentOriginLocationAmbiguous,
        shipment_origin_location_destination_invalid: messageKeys.validation.shipmentOriginLocationDestinationInvalid,
        shipment_origin_location_phone_required: messageKeys.validation.shipmentOriginLocationPhoneRequired,
        shipment_from_city_id_origin_location_mismatch: messageKeys.validation.shipmentFromCityIdOriginLocationMismatch,
        shipment_sender_forbidden_for_account_origin: messageKeys.validation.shipmentSenderForbiddenForAccountOrigin,
        // Slice 6 P1 fix: customer creators must NOT submit
        // `current_account_id`. Backend derives lifecycle control from
        // the active customer account. Mirrors the sender-forbidden
        // contract — same shape, same wire vocabulary family.
        shipment_current_account_id_forbidden_for_account_origin: messageKeys.validation.shipmentCurrentAccountIdForbiddenForAccountOrigin,
        // Empty-string / unparsable `from_city_id` reaches the service
        // when a direct caller bypasses the route validator. Map it to
        // the same wire key the validator emits so the contract is
        // identical regardless of entry point.
        from_city_id_invalid: 'validation.from_city_id_invalid',
        shipment_from_city_not_found: messageKeys.validation.shipmentFromCityNotFound,
        shipment_from_city_not_city: messageKeys.validation.shipmentFromCityNotCity,
        shipment_from_city_not_active: messageKeys.validation.shipmentFromCityNotActive,
        shipment_to_city_not_found: messageKeys.validation.shipmentToCityNotFound,
        shipment_to_city_not_city: messageKeys.validation.shipmentToCityNotCity,
        shipment_to_city_not_active: messageKeys.validation.shipmentToCityNotActive,
        shipment_fulfillment_type_invalid: messageKeys.validation.shipmentFulfillmentTypeInvalid,
        shipment_legacy_lifecycle_unsupported: messageKeys.validation.shipmentLegacyLifecycleUnsupported,
        shipment_logistics_fulfillment_type_must_be_network: messageKeys.validation.shipmentLogisticsFulfillmentTypeMustBeNetwork,
        shipment_logistics_origin_account_mismatch: messageKeys.validation.shipmentLogisticsOriginAccountMismatch,
        shipment_logistics_origin_account_required: messageKeys.validation.shipmentLogisticsOriginAccountRequired,
        shipment_logistics_origin_account_not_found: messageKeys.validation.shipmentLogisticsOriginAccountNotFound,
        shipment_logistics_origin_account_not_customer: messageKeys.validation.shipmentLogisticsOriginAccountNotCustomer,
        shipment_current_status_invalid: messageKeys.validation.shipmentCurrentStatusInvalid,
        shipment_current_holder_invalid: messageKeys.validation.shipmentCurrentHolderInvalid,
        shipment_package_type_not_found: messageKeys.validation.shipmentPackageTypeNotFound,
        shipment_package_type_inactive: messageKeys.validation.shipmentPackageTypeInactive,
        shipment_collection_location_required: messageKeys.validation.shipmentCollectionLocationRequired,
        // delivery_type / handover_method service-level guards reuse the
        // existing validator-layer message keys. No new wire-facing keys
        // are introduced — the bare-string `validation.delivery_type_invalid`
        // already exists in responseMessages and the
        // shipmentHandoverMethodInvalid key is shared with the validator.
        shipment_delivery_type_required: 'validation.delivery_type_invalid',
        shipment_handover_method_required: messageKeys.validation.shipmentHandoverMethodInvalid,
        shipment_collection_location_not_found: messageKeys.validation.shipmentCollectionLocationNotFound,
        shipment_collection_location_account_mismatch: messageKeys.validation.shipmentCollectionLocationAccountMismatch,
        shipment_collection_location_inactive: messageKeys.validation.shipmentCollectionLocationInactive,
        shipment_collection_location_city_mismatch: messageKeys.validation.shipmentCollectionLocationCityMismatch,
        shipment_collection_location_local_partner_forbidden: messageKeys.validation.shipmentCollectionLocationLocalPartnerForbidden,
        shipment_collection_target_ambiguous: messageKeys.validation.shipmentCollectionTargetAmbiguous,
        shipment_collection_target_forbidden_for_to_address: messageKeys.validation.shipmentCollectionTargetForbiddenForToAddress,
        shipment_collection_partner_not_found: messageKeys.validation.shipmentCollectionPartnerNotFound,
        shipment_collection_partner_inactive: messageKeys.validation.shipmentCollectionPartnerInactive,
        shipment_collection_partner_deleted: messageKeys.validation.shipmentCollectionPartnerDeleted,
        shipment_collection_partner_linked_forbidden: messageKeys.validation.shipmentCollectionPartnerLinkedForbidden,
        shipment_collection_partner_not_route_target: messageKeys.validation.shipmentCollectionPartnerNotRouteTarget,
        // Sender account/location operational error mappings were retired
        // in v3 Phase 1 along with the sender-as-operational-actor model.
        // Sender is now a person snapshot only; the validator rejects
        // account/location/partner refs on sender directly via
        // shipmentSenderForbiddenField.
        shipment_sender_contact_not_found: messageKeys.validation.shipmentSenderContactNotFound,
        shipment_recipient_contact_not_found: messageKeys.validation.shipmentRecipientContactNotFound,
        shipment_sender_contact_phone_mismatch: messageKeys.validation.shipmentSenderContactPhoneMismatch,
        shipment_recipient_contact_phone_mismatch: messageKeys.validation.shipmentRecipientContactPhoneMismatch,
        shipment_sender_external_id_phone_conflict: messageKeys.validation.shipmentSenderExternalIdPhoneConflict,
        shipment_recipient_external_id_phone_conflict: messageKeys.validation.shipmentRecipientExternalIdPhoneConflict,
        shipment_sender_external_id_mismatch: messageKeys.validation.shipmentSenderExternalIdMismatch,
        shipment_recipient_external_id_mismatch: messageKeys.validation.shipmentRecipientExternalIdMismatch,
        shipment_sender_external_id_taken: messageKeys.validation.shipmentSenderExternalIdTaken,
        shipment_recipient_external_id_taken: messageKeys.validation.shipmentRecipientExternalIdTaken,
        shipment_sender_external_id_not_on_contact: messageKeys.validation.shipmentSenderExternalIdNotOnContact,
        shipment_recipient_external_id_not_on_contact: messageKeys.validation.shipmentRecipientExternalIdNotOnContact,
        shipment_sender_contact_persistence_conflict: messageKeys.validation.shipmentSenderContactPersistenceConflict,
        shipment_recipient_contact_persistence_conflict: messageKeys.validation.shipmentRecipientContactPersistenceConflict,
        shipment_contact_persistence_conflict: messageKeys.validation.shipmentContactPersistenceConflict,
        shipment_package_tracking_id_conflict: messageKeys.validation.shipmentPackageTrackingIdConflict,
        shipment_package_index_conflict: messageKeys.validation.shipmentPackageIndexConflict,
        shipment_tracking_generation_failed: messageKeys.validation.shipmentTrackingGenerationFailed,
        shipment_operation_failed: messageKeys.validation.shipmentOperationFailed,
        shipment_labels_generation_in_progress: messageKeys.validation.shipmentLabelsGenerationInProgress,
        shipment_labels_lock_lost: messageKeys.validation.shipmentLabelsLockLost,
        shipment_labels_partial_state: messageKeys.validation.shipmentLabelsPartialState,
        shipment_labels_not_found: messageKeys.validation.shipmentLabelsNotFound,
        shipment_label_render_timeout: messageKeys.validation.shipmentLabelRenderTimeout,
        shipment_label_template_failed: messageKeys.validation.shipmentLabelTemplateFailed,
        shipment_label_barcode_failed: messageKeys.validation.shipmentLabelBarcodeFailed,
        shipment_label_qrcode_failed: messageKeys.validation.shipmentLabelQrcodeFailed,
        shipment_label_storage_failed: messageKeys.validation.shipmentLabelStorageFailed,
        shipment_label_package_count_mismatch: messageKeys.validation.shipmentLabelPackageCountMismatch,
        shipment_label_generation_failed: messageKeys.validation.shipmentLabelGenerationFailed,
        shipment_labels_cancelled_not_allowed: messageKeys.validation.shipmentLabelsCancelledNotAllowed,
        shipment_labels_package_indices_not_supported: messageKeys.validation.shipmentLabelsPackageIndicesNotSupported,
        shipment_assignment_payload_invalid: messageKeys.validation.shipmentAssignmentPayloadInvalid,
        shipment_assignment_field_not_allowed: messageKeys.validation.shipmentAssignmentFieldNotAllowed,
        shipment_assignment_driver_user_id_required: messageKeys.validation.shipmentAssignmentDriverUserIdRequired,
        shipment_assignment_driver_user_id_invalid: messageKeys.validation.shipmentAssignmentDriverUserIdInvalid,
        shipment_assignment_type_required: messageKeys.validation.shipmentAssignmentTypeRequired,
        shipment_assignment_type_invalid: messageKeys.validation.shipmentAssignmentTypeInvalid,
        shipment_lifecycle_field_missing: messageKeys.validation.shipmentLifecycleFieldMissing,
        shipment_terminal_not_assignable: messageKeys.validation.shipmentTerminalNotAssignable,
        shipment_holder_account_mismatch: messageKeys.validation.shipmentHolderAccountMismatch,
        shipment_assignment_driver_invalid: messageKeys.validation.shipmentAssignmentDriverInvalid,
        shipment_driver_holder_mismatch: messageKeys.validation.shipmentDriverHolderMismatch,
        // Lifecycle action error mappings (shipment_pickup_from_sender_*,
        // shipment_receive_at_location_*, shipment_handover_to_account_*,
        // shipment_dispatch_to_driver_*, shipment_deliver_to_recipient_*)
        // were removed in v3 Phase 1 along with the corresponding routes
        // and service functions. v3 event commands will reintroduce their
        // own error vocabulary in a later phase.
    };

    return mapping[error.message];
}

function handleShipmentError(res, error, status = 400) {
    const mappedKey = mapCreateErrors(error) || messageKeys.validation.shipmentOperationFailed;

    return res.status(status).json({
        message_key: mappedKey,
        message: mapReadableMessage(mappedKey),
    });
}

async function createShipment(req, res) {
    try {
        const created_by = req.user.user_id;

        const { shipment, packages } = await shipmentsService.createShipment(req.body, {
            created_by,
            account: req.account,
            membership: req.activeMembership,
        });

        return res.status(201).json({
            message_key: messageKeys.success.shipmentCreated,
            message: mapReadableMessage(messageKeys.success.shipmentCreated),
            data: {
                ...formatShipment(shipment),
                packages: formatPackages(packages),
            },
        });
    } catch (error) {
        return handleShipmentError(res, error, 400);
    }
}

function resolveAssignmentErrorStatus(error) {
    if (error.message === 'shipment_not_found') {
        return 404;
    }

    if (error.message === 'shipment_holder_account_mismatch') {
        return 403;
    }

    if (
        error.message === 'shipment_lifecycle_field_missing'
        || error.message === 'shipment_terminal_not_assignable'
        || error.message === 'shipment_driver_holder_mismatch'
    ) {
        return 409;
    }

    return 400;
}

// Lifecycle action controller handlers (pickupFromSender, receiveAtLocation,
// handoverToAccount, dispatchToDriver, deliverToRecipient) and their
// resolve*ErrorStatus helpers were removed in v3 Phase 1 along with the
// corresponding routes. v3 event commands replace them in a later phase.

async function assignShipment(req, res) {
    try {
        const { id } = req.params;
        const { driver_user_id, assignment_type } = req.body;
        const assigned_by = req.user.user_id;

        const result = await shipmentsService.assignShipment(id, {
            driver_user_id,
            assignment_type,
            assigned_by,
            account: req.account,
        });

        return res.status(200).json({
            message_key: messageKeys.success.shipmentAssigned,
            message: mapReadableMessage(messageKeys.success.shipmentAssigned),
            data: {
                ...formatShipment(result.shipment),
                packages: formatPackages(result.packages),
            },
        });
    } catch (error) {
        return handleShipmentError(res, error, resolveAssignmentErrorStatus(error));
    }
}

async function unassignShipment(req, res) {
    try {
        const { id } = req.params;

        const result = await shipmentsService.unassignShipment(id, {
            account: req.account,
        });

        return res.status(200).json({
            message_key: messageKeys.success.shipmentUnassigned,
            message: mapReadableMessage(messageKeys.success.shipmentUnassigned),
            data: {
                ...formatShipment(result.shipment),
                packages: formatPackages(result.packages),
            },
        });
    } catch (error) {
        return handleShipmentError(res, error, resolveAssignmentErrorStatus(error));
    }
}

async function generateLabels(req, res) {
    try {
        const { id } = req.params;
        const regenerate = req.body?.regenerate === true;
        const package_indices = req.body?.package_indices;
        const generated_by = req.user.user_id;

        if (package_indices !== undefined) {
            return handleShipmentError(res, new Error('shipment_labels_package_indices_not_supported'), 400);
        }

        const result = await shipmentsService.generateLabels(id, {
            regenerate,
            generated_by,
            package_indices,
        });

        return res.status(200).json({
            message_key: messageKeys.success.shipmentLabelsGenerated,
            message: mapReadableMessage(messageKeys.success.shipmentLabelsGenerated),
            data: {
                shipment_id: result.shipment._id,
                tracking_id: result.shipment.tracking_id,
                version: result.version,
                shipment_label_url: result.shipment_label_url,
                shipment_label_preview_url: result.shipment_label_preview_url || null,
                labels: result.labels.map((label) => ({
                    package_index: label.package_index,
                    package_tracking_id: label.package_tracking_id,
                    label_url: label.label_url,
                    file_path: label.label_url && !String(label.label_url).startsWith('http') ? label.label_url : undefined,
                })),
            },
        });
    } catch (error) {
        console.error('[LABEL_GEN_RESPONSE]', {
            endpoint: 'POST /shipments/:id/generate-labels',
            error_message: error.message,
        });

        if (
            error.message === 'shipment_labels_generation_in_progress'
            || error.message === 'shipment_labels_lock_lost'
            || error.message === 'shipment_label_package_count_mismatch'
        ) {
            return handleShipmentError(res, error, 409);
        }

        if (error.message === 'shipment_label_qrcode_failed') {
            return handleShipmentError(res, error, 500);
        }

        return handleShipmentError(res, error, 400);
    }
}

async function getShipmentById(req, res) {
    try {
        const { id } = req.params;
        const result = await shipmentsService.getShipmentById(id);

        if (!result) {
            return res.status(404).json({
                message_key: messageKeys.validation.shipmentNotFound,
                message: mapReadableMessage(messageKeys.validation.shipmentNotFound),
            });
        }

        return res.status(200).json({
            message_key: messageKeys.success.shipmentFetched,
            message: mapReadableMessage(messageKeys.success.shipmentFetched),
            data: {
                ...formatShipment(result.shipment),
                packages: formatPackages(result.packages),
            },
        });
    } catch (error) {
        return handleShipmentError(res, error, 400);
    }
}

// Minimal viewer descriptor passed to the read-side and timeline builder.
// Carries only the active account id and type — never roles, user ids, or
// request internals. Timeline policy (which entries may carry context)
// stays in the timeline module; the controller only forwards what the
// request already knows.
function buildViewerScope(account) {
    if (!account || !account._id) return undefined;
    return {
        accountId: String(account._id),
        accountType: account.account_type || null,
    };
}

async function getShipmentByTrackingId(req, res) {
    try {
        const { tracking_id } = req.params;
        const locale = resolveLocale(req);
        const result = await shipmentsService.getShipmentByTrackingId(tracking_id, {
            locale,
            viewer: buildViewerScope(req.account),
        });

        if (!result) {
            return res.status(404).json({
                message_key: messageKeys.validation.shipmentNotFound,
                message: mapReadableMessage(messageKeys.validation.shipmentNotFound, locale),
            });
        }

        return res.status(200).json({
            message_key: messageKeys.success.shipmentFetched,
            message: mapReadableMessage(messageKeys.success.shipmentFetched, locale),
            data: formatShipmentView(result, req.account, locale),
        });
    } catch (error) {
        return handleShipmentError(res, error, 400);
    }
}

// Read-only product Shipment Detail handler. Account-scoped, capability-
// gated, strict standing-only access.
//
// Standing means the active account is the origin, the current responsible
// account, or a non-cancelled `account` route_chain hop. Partner hops
// never grant standing.
//
// Non-standing requests are rejected with 404 (same response as a missing
// shipment) so this endpoint does not become an existence/progress oracle:
// the public tracking endpoint is the only surface that returns a Base
// view, and it requires a tracking_id (not an internal id).
//
// current_holder.account_id is intentionally NOT a visibility source for
// this endpoint, and the tracking endpoint's network+request_pickup
// broad-read exception does NOT apply here.
async function getShipmentDetailView(req, res) {
    try {
        const { id } = req.params;
        const locale = resolveLocale(req);
        const result = await shipmentsService.getShipmentViewById(id, {
            locale,
            viewer: buildViewerScope(req.account),
        });

        if (!result || !isShipmentDetailContextVisible(result.shipment, req.account)) {
            // Same response shape whether the shipment is missing or the
            // active account simply has no standing. The portal cannot
            // tell the two cases apart, so it cannot probe for shipments.
            return res.status(404).json({
                message_key: messageKeys.validation.shipmentNotFound,
                message: mapReadableMessage(messageKeys.validation.shipmentNotFound, locale),
            });
        }

        // Scan / Track Action Parity Slice 2 — pre-fetch the driver
        // confirm-delivery run gate once per request and thread it
        // through the next-action cascade. The helper short-circuits
        // to `null` for any shape that cannot produce driver
        // `confirm_delivery` (admin/operations actor, non-OFD shipment,
        // non-holder-self driver, etc.) and skips the delivery-run
        // repository read entirely. Admin/operations visibility is
        // unchanged. Locale is threaded through so the helper can
        // localize `disabled_reason` via `mapReadableMessage`
        // (Translation Ownership Law 2).
        const confirmDeliveryDriverRunGate = await shipmentsService.loadDriverConfirmDeliveryRunGate({
            account: req.account,
            user: req.user,
            activeMembership: req.activeMembership,
            userRoles: req.userRoles,
            shipment: result.shipment,
            locale,
        });

        return res.status(200).json({
            message_key: messageKeys.success.shipmentFetched,
            message: mapReadableMessage(messageKeys.success.shipmentFetched, locale),
            data: formatShipmentDetailView(result, req.account, locale, {
                user: req.user,
                userRoles: req.userRoles,
                activeMembership: req.activeMembership,
                confirmDeliveryDriverRunGate,
            }),
        });
    } catch (error) {
        return handleShipmentError(res, error, 400);
    }
}

async function getShipmentScannerResultByTrackingId(req, res) {
    try {
        const { tracking_id } = req.params;
        const locale = resolveLocale(req);
        const result = await shipmentsService.getShipmentByTrackingId(tracking_id, {
            locale,
            viewer: buildViewerScope(req.account),
        });

        if (!result) {
            return res.status(404).json({
                message_key: messageKeys.validation.shipmentNotFound,
                message: mapReadableMessage(messageKeys.validation.shipmentNotFound, locale),
            });
        }

        // Pre-fetch the driver confirm-delivery run gate so the scanner
        // resolver can suppress a stale Confirm Delivery descriptor when
        // the run is missing or expired. The helper short-circuits to
        // `null` for any shape that cannot produce driver
        // `confirm_delivery` (non-driver actor, non-OFD shipment,
        // non-holder-self driver, etc.) and skips the delivery-run
        // repository read. Pickup, transfer-to-location, take-custody,
        // and origin-last-mile-handoff scanner flows therefore do not
        // depend on `deliveryRunsRepository.findCurrentRunByDriverAccount`.
        // Locale is threaded through so the helper can localize
        // `disabled_reason` via `mapReadableMessage` (Translation
        // Ownership Law 2).
        const confirmDeliveryDriverRunGate = await shipmentsService.loadDriverConfirmDeliveryRunGate({
            account: req.account,
            user: req.user,
            activeMembership: req.activeMembership,
            userRoles: req.userRoles,
            shipment: result.shipment,
            locale,
        });

        // The post-custody confirm-delivery driver run gate is the same
        // gate evaluated against an in-memory post-custody shipment copy
        // (current holder = scanning driver). The scanner's
        // `take_custody` resolver runs the direct cascade against that
        // copy; when the post-custody direct resolver could produce
        // `confirm_delivery`, the per-action resolver needs a gate keyed
        // on the scanning driver, not on the real (pre-custody) holder.
        // The helper short-circuits to `null` for non-`take_custody`
        // shapes so the repo read happens only when needed.
        const postCustodyConfirmDeliveryDriverRunGate =
            await shipmentsService.loadPostCustodyConfirmDeliveryDriverRunGate({
                account: req.account,
                user: req.user,
                activeMembership: req.activeMembership,
                userRoles: req.userRoles,
                shipment: result.shipment,
                locale,
            });

        const action = shipmentsService.resolveScannerAction(result, {
            account: req.account,
            user: req.user,
            userRoles: req.userRoles,
            activeMembership: req.activeMembership,
            confirmDeliveryDriverRunGate,
            postCustodyConfirmDeliveryDriverRunGate,
            // Request locale is threaded so backend-owned action labels
            // (e.g. the driver `dispatch_to_driver` pickup descriptor)
            // resolve through the shared message-key dictionary.
            locale,
        });

        const data = action
            ? {
                result_type: 'action',
                action: buildScannerActionEnvelope(action, locale),
                shipment: buildScannerActionShipment(result, locale),
            }
            : {
                result_type: 'shipment_view',
                shipment_view: formatShipmentView(result, req.account, locale),
            };

        return res.status(200).json({
            message_key: messageKeys.success.shipmentFetched,
            message: mapReadableMessage(messageKeys.success.shipmentFetched, locale),
            data,
        });
    } catch (error) {
        return handleShipmentError(res, error, 400);
    }
}

function buildScannerActionEnvelope(action, _locale) {
    // The scanner envelope and the detail-view `next_action` share one
    // normalization path so their wire shape cannot drift. The scanner
    // envelope additionally carries `screen` as scanner-routing
    // metadata (not action authority); detail does not. Scanner action
    // resolvers already localize backend-owned labels via
    // `mapReadableMessage` (Translation Ownership Law 2); the
    // normalizer passes the localized label through verbatim and never
    // invents one.
    return normalizeActionDescriptor(action, { includeScannerScreen: true });
}

function buildScannerActionShipment(result, locale) {
    const { shipment, packages, holder_display_name } = result;

    const payload = {
        id: String(shipment._id),
        tracking_id: shipment.tracking_id,
        from_city: resolveViewCityLabel(
            shipment.from_city_name,
            shipment.from_city_name_ar,
            locale,
            messageKeys.shipmentView.originUnavailable
        ),
        to_city: resolveViewCityLabel(
            shipment.to_city_name,
            shipment.to_city_name_ar,
            locale,
            messageKeys.shipmentView.destinationUnavailable
        ),
        package_count: shipment.package_count,
        package_type: resolveViewPackageType(
            shipment.package_type_name,
            shipment.package_type_name_ar,
            locale
        ),
    };

    if (shipment.current_status) {
        payload.current_status = formatShipmentStatus(shipment.current_status, locale);
    }

    const deliveryType = formatDeliveryType(shipment.delivery_type, locale);
    if (deliveryType) {
        payload.delivery_type = deliveryType;
    }

    const handoverMethod = formatHandoverMethod(shipment.handover_method, locale);
    if (handoverMethod) {
        payload.handover_method = handoverMethod;
    }

    if (shipment.recipient && (shipment.recipient.name || shipment.recipient.phone)) {
        payload.recipient = {};
        if (shipment.recipient.name) {
            payload.recipient.name = shipment.recipient.name;
        }
        if (shipment.recipient.phone) {
            payload.recipient.phone = shipment.recipient.phone;
        }
    }

    const addressParts = [];
    if (shipment.area) addressParts.push(shipment.area);
    if (shipment.address) addressParts.push(shipment.address);
    if (addressParts.length > 0) {
        payload.delivery_address = addressParts.join(', ');
    }

    const holder = formatCurrentHolder(shipment.current_holder, locale, holder_display_name);
    if (holder) {
        payload.current_holder = holder;
    }

    const requirements = buildDeliveryRequirements(shipment, locale);
    if (requirements.length > 0) {
        payload.delivery_requirements = requirements;
    }

    payload.is_cod = Boolean(shipment.is_cod);
    if (shipment.is_cod) {
        payload.cod_amount = shipment.cod_amount;
    }

    if (Array.isArray(packages) && packages.length > 0) {
        payload.packages = packages.map((pkg) => buildPackageEntry(pkg, locale));
    }

    return payload;
}

function isNetworkRequestPickupShipment(shipment) {
    return Boolean(shipment)
        && String(shipment.fulfillment_type) === 'network'
        && String(shipment.handover_method) === 'request_pickup';
}

function isOperatorOrLogisticsAccount(account) {
    if (!account || !account._id) {
        return false;
    }

    const accountType = String(account.account_type || '');
    return accountType === 'operator' || accountType === 'logistics';
}

function isShipmentContextVisibleToActiveAccount(shipment, account) {
    if (!shipment || !account || !account._id) {
        return false;
    }

    // Account standing (origin / current / non-cancelled `account`
    // route_chain hop) grants full context visibility. Partner hops
    // never grant visibility.
    if (hasShipmentStanding(shipment, account._id)) {
        return true;
    }

    // current_holder.account_id grants tracking-endpoint context visibility
    // for the account currently physically holding the shipment, even when
    // it is not a standing source.
    const activeAccountId = String(account._id);
    const holderAccountId = shipment.current_holder && shipment.current_holder.account_id;
    if (holderAccountId && String(holderAccountId) === activeAccountId) {
        return true;
    }

    // Narrow read exception: any active operator/logistics account can look up
    // a network + request_pickup shipment so a logistics/operator facility can
    // identify a package brought in by a customer driver. Read-only — does not
    // grant any lifecycle action authorization.
    if (isNetworkRequestPickupShipment(shipment) && isOperatorOrLogisticsAccount(account)) {
        return true;
    }

    return false;
}

const COMPLETED_STATUSES = new Set(['delivered', 'returned', 'cancelled']);

const HANDOVER_METHOD_KEYS = {
    request_pickup: { key: 'shipment.handover_method.request_pickup', messageKey: messageKeys.shipmentView.handoverMethodRequestPickup },
    drop_off: { key: 'shipment.handover_method.drop_off', messageKey: messageKeys.shipmentView.handoverMethodDropOff },
};

function formatHandoverMethod(value, locale) {
    const raw = value ? String(value) : '';
    const entry = HANDOVER_METHOD_KEYS[raw];
    if (!entry) {
        return undefined;
    }
    return { key: entry.key, label: mapReadableMessage(entry.messageKey, locale) };
}

function buildDeliveryRequirements(shipment, locale) {
    const requirements = [];
    if (shipment && shipment.is_cod) {
        requirements.push({
            key: 'shipment.requirement.cod_required',
            label: mapReadableMessage(messageKeys.shipmentView.deliveryRequirementCodRequired, locale),
        });
    }
    return requirements;
}

// Holder membership is checked against the canonical HOLDER_TYPES owner.
// Unknown / unsupported holder types are NOT silently downgraded to
// `account`; the response simply omits the holder block.
//
// The optional `options.entity` and `options.acquiredAt` extend the block
// with detail-view-only fields (resolved holder entity and acquired_at
// timestamp). Callers that do not want the structured entity (scanner,
// public tracking) omit them and get the lean shape.
function formatCurrentHolder(holder, locale, displayName, options = {}) {
    if (!holder) {
        return undefined;
    }

    const rawType = String(holder.holder_type || '');
    if (!HOLDER_TYPES.includes(rawType)) {
        return undefined;
    }

    const result = { type: formatHolderTypeDisplayValue(rawType, locale) };
    if (typeof displayName === 'string' && displayName.trim()) {
        result.display_name = displayName.trim();
    }
    if (options.entity !== undefined) {
        result.entity = formatHolderEntity(options.entity, locale);
    }
    if (options.acquiredAt !== undefined) {
        result.acquired_at = options.acquiredAt
            ? new Date(options.acquiredAt).toISOString()
            : null;
    }
    return result;
}

// Formats the resolved current-holder entity. Service-loaded entity refs
// already carry per-kind shapes; this serializer trims them to the wire
// contract (kind, id, name, phone, parent_account) and selects locale-
// sensitive name fields where the data has both (currently only the
// driver/account/partner/sender/recipient kinds carry a single name; the
// location kind keeps the data-owned default name supplied by the
// service-read layer).
function formatHolderEntity(entity, locale) {
    if (!entity) return null;
    return {
        kind: entity.kind,
        id: entity.id ?? null,
        name: pickHolderEntityName(entity, locale),
        phone: entity.phone ?? null,
        parent_account: entity.parent_account
            ? {
                id: entity.parent_account.id,
                name: entity.parent_account.name ?? null,
            }
            : null,
    };
}

function pickHolderEntityName(entity, locale) {
    if (entity.kind === 'location' && locale === 'ar' && entity.name_ar) {
        return entity.name_ar;
    }
    return entity.name ?? null;
}

function resolveReadOnlyReasonCode(shipment, account, visibility) {
    const status = String(shipment.current_status || '');

    if (COMPLETED_STATUSES.has(status)) {
        return 'shipment_completed';
    }

    if (visibility === 'context') {
        const holderAccountId = shipment.current_holder && shipment.current_holder.account_id;
        if (holderAccountId && account && account._id) {
            if (String(holderAccountId) !== String(account._id)) {
                return 'not_your_turn';
            }
        }
        return null;
    }

    return 'not_involved';
}

function resolveReadOnlyReasonMessageKey(code) {
    switch (code) {
        case 'shipment_completed':
            return messageKeys.shipmentView.readOnlyShipmentCompleted;
        case 'not_involved':
            return messageKeys.shipmentView.readOnlyNotInvolved;
        case 'not_your_turn':
            return messageKeys.shipmentView.readOnlyNotYourTurn;
        case 'wrong_location':
            return messageKeys.shipmentView.readOnlyWrongLocation;
        default:
            return null;
    }
}

function formatReadOnlyReason(code, locale) {
    const messageKey = resolveReadOnlyReasonMessageKey(code);
    if (!messageKey) {
        return undefined;
    }
    return {
        code,
        message_key: messageKey,
        message: mapReadableMessage(messageKey, locale),
    };
}

// Backend owns city label selection for view-facing strings. Arabic
// name wins when the request is Arabic and an Arabic name exists;
// otherwise the default name; otherwise the localized fallback message.
function resolveViewCityLabel(name, nameAr, locale, fallbackKey) {
    if (locale === 'ar' && nameAr) {
        return nameAr;
    }
    if (name) {
        return name;
    }
    return mapReadableMessage(fallbackKey, locale);
}

// Package type name is data-owned dynamic text (not a catalogue/enum),
// so it is rendered verbatim from the package_types document, never
// through a message key. Arabic name wins for Arabic requests; missing
// names yield null so the view omits the field.
function resolveViewPackageType(name, nameAr, locale) {
    if (locale === 'ar' && nameAr) {
        return { label: nameAr };
    }
    if (name) {
        return { label: name };
    }
    return null;
}

// Detail-view package_type contract. Emits the canonical key plus the
// locale-appropriate singular/plural display names so the frontend can
// drive icon selection, cargo summaries, and other key-keyed behaviour.
// Returns `null` when the package_type document is unresolved or missing
// the contract fields (key + plural display) — the frontend should fall
// back to package_summary alone in that case.
function formatDetailPackageType(packageTypeRef, locale) {
    if (!packageTypeRef) return null;
    if (!packageTypeRef.key) return null;
    const name = locale === 'ar' && packageTypeRef.name_ar
        ? packageTypeRef.name_ar
        : packageTypeRef.name;
    const namePlural = locale === 'ar' && packageTypeRef.name_plural_ar
        ? packageTypeRef.name_plural_ar
        : packageTypeRef.name_plural;
    if (!name || !namePlural) return null;
    return {
        id: packageTypeRef.id,
        key: packageTypeRef.key,
        name,
        name_plural: namePlural,
    };
}

// Detail-view count-aware cargo summary. Composes `${count} ${noun}` where
// the noun is the package type's locale-appropriate singular/plural display
// name. When the package_type contract is incomplete, falls back to a
// backend-owned generic noun resolved through `mapReadableMessage` so the
// generic copy is never assembled by the frontend.
function buildPackageSummary(packageCount, packageTypeRef, locale) {
    const count = Number(packageCount) || 0;
    const localizedNoun = resolvePackageSummaryNoun(packageTypeRef, count, locale);
    return {
        count,
        label: `${count} ${localizedNoun}`,
    };
}

function resolvePackageSummaryNoun(packageTypeRef, count, locale) {
    if (packageTypeRef && packageTypeRef.key) {
        if (count === 1) {
            const singular = locale === 'ar' && packageTypeRef.name_ar
                ? packageTypeRef.name_ar
                : packageTypeRef.name;
            if (singular) return singular;
        } else {
            const plural = locale === 'ar' && packageTypeRef.name_plural_ar
                ? packageTypeRef.name_plural_ar
                : packageTypeRef.name_plural;
            if (plural) return plural;
        }
    }
    const fallbackKey = count === 1
        ? messageKeys.shipmentView.packageSummaryGenericSingular
        : messageKeys.shipmentView.packageSummaryGenericPlural;
    return mapReadableMessage(fallbackKey, locale);
}

function buildBaseShipmentView(shipment, locale, {
    events, accountNames, driverNames, viewer,
} = {}) {
    return {
        tracking_id: shipment.tracking_id,
        current_status: formatShipmentStatus(shipment.current_status, locale),
        from_city: resolveViewCityLabel(
            shipment.from_city_name,
            shipment.from_city_name_ar,
            locale,
            messageKeys.shipmentView.originUnavailable
        ),
        to_city: resolveViewCityLabel(
            shipment.to_city_name,
            shipment.to_city_name_ar,
            locale,
            messageKeys.shipmentView.destinationUnavailable
        ),
        package_count: shipment.package_count,
        package_type: resolveViewPackageType(
            shipment.package_type_name,
            shipment.package_type_name_ar,
            locale
        ),
        timeline: buildShipmentTimeline({
            shipment, events, accountNames, driverNames, viewer,
        }, locale),
    };
}

// Package statuses are mirrored from shipment custody states. Anything
// outside this allowlist is omitted to avoid leaking raw system text as a
// user-facing label.
const PACKAGE_STATUS_KEYS = {
    created: messageKeys.shipmentView.statusCreated,
    ready_for_collection: messageKeys.shipmentView.statusReadyForCollection,
    in_transit: messageKeys.shipmentView.statusInTransit,
    out_for_delivery: messageKeys.shipmentView.statusOutForDelivery,
    delivery_failed: messageKeys.shipmentView.statusDeliveryFailed,
    delivered: messageKeys.shipmentView.statusDelivered,
    returning: messageKeys.shipmentView.statusReturning,
    returned: messageKeys.shipmentView.statusReturned,
    cancelled: messageKeys.shipmentView.statusCancelled,
};

function formatPackageStatusValue(status, locale) {
    if (!status) {
        return undefined;
    }
    const raw = String(status);
    const messageKey = PACKAGE_STATUS_KEYS[raw];
    if (!messageKey) {
        // Unknown package status: omit rather than leak the raw value.
        return undefined;
    }
    return {
        key: `shipment.package.status.${raw}`,
        label: mapReadableMessage(messageKey, locale),
    };
}

function buildPackageEntry(pkg, locale) {
    const entry = { tracking_id: pkg.package_tracking_id };
    if (pkg.package_index !== undefined && pkg.package_index !== null) {
        entry.package_index = pkg.package_index;
    }
    if (pkg.status) {
        const status = formatPackageStatusValue(pkg.status, locale);
        if (status) {
            entry.status = status;
        }
    }
    return entry;
}

function buildContextSection(shipment, packages, locale, holderDisplayName, currentHolderEntity) {
    const context = {};

    if (shipment.recipient && shipment.recipient.name) {
        context.recipient_name = shipment.recipient.name;
    }
    if (shipment.recipient && shipment.recipient.phone) {
        context.recipient_phone = shipment.recipient.phone;
    }

    const addressParts = [];
    if (shipment.area) addressParts.push(shipment.area);
    if (shipment.address) addressParts.push(shipment.address);
    if (addressParts.length > 0) {
        context.delivery_address = addressParts.join(', ');
    }

    if (Array.isArray(packages) && packages.length > 0) {
        context.packages = packages.map((pkg) => buildPackageEntry(pkg, locale));
    }

    const holder = formatCurrentHolder(
        shipment.current_holder,
        locale,
        holderDisplayName,
        currentHolderEntity !== undefined
            ? {
                entity: currentHolderEntity,
                acquiredAt: shipment.current_holder ? shipment.current_holder.acquired_at : null,
            }
            : {}
    );
    if (holder) {
        context.current_holder = holder;
    }

    const handoverMethod = formatHandoverMethod(shipment.handover_method, locale);
    if (handoverMethod) {
        context.handover_method = handoverMethod;
    }

    const deliveryType = formatDeliveryType(shipment.delivery_type, locale);
    if (deliveryType) {
        context.delivery_type = deliveryType;
    }

    const requirements = buildDeliveryRequirements(shipment, locale);
    if (requirements.length > 0) {
        context.delivery_requirements = requirements;
    }

    if (shipment.is_cod) {
        context.cod_amount = shipment.cod_amount;
    }

    return context;
}

// Strict standing-only visibility for the product Shipment Detail page.
// A shipment is in "context" only when the active account is a standing
// source: origin, current, or a non-cancelled `account` route_chain hop.
// Custody (current_holder.account_id), partner hops, and the
// network+request_pickup broad-read exception used by the public tracking
// endpoint do NOT apply here.
function isShipmentDetailContextVisible(shipment, account) {
    return hasShipmentStanding(shipment, account && account._id);
}

// Detail-page envelope. The controller already gates on
// isShipmentDetailContextVisible, so this builder always returns a
// Context view — there is no Base path on this endpoint. Non-standing
// accounts get a 404 from the controller, never partial detail data.
function formatShipmentDetailView(result, account, locale, actorContext = {}) {
    const {
        shipment, packages, holder_display_name, routing_refs, events, driver_names,
        current_holder_entity,
    } = result;
    const accountNames = routing_refs && routing_refs.route_chain_accounts instanceof Map
        ? routing_refs.route_chain_accounts
        : null;

    // The detail endpoint is strict standing-only; the controller has
    // already gated on isShipmentDetailContextVisible, so this is always a
    // context-visible response for the active account.
    const viewer = account && account._id
        ? {
            accountId: String(account._id),
            accountType: account.account_type || null,
            visibility: 'context',
        }
        : undefined;

    const base = buildBaseShipmentView(shipment, locale, {
        events,
        accountNames,
        driverNames: driver_names,
        viewer,
    });
    const reasonCode = resolveReadOnlyReasonCode(shipment, account, 'context');

    const packageTypeRef = routing_refs && routing_refs.package_type
        ? routing_refs.package_type
        : null;

    const response = {
        visibility: 'context',
        ...base,
        // Detail view replaces the lean base `package_type: { label }` with
        // the structured package contract (id, key, name, name_plural) and
        // adds a count-aware cargo summary. Both shapes are owned by the
        // package_types module; the frontend renders them verbatim.
        package_type: formatDetailPackageType(packageTypeRef, locale),
        package_summary: buildPackageSummary(shipment.package_count, packageTypeRef, locale),
        last_event_at: shipment.last_event_at || null,
    };

    const reason = formatReadOnlyReason(reasonCode, locale);
    if (reason) {
        response.read_only_reason = reason;
    }

    const context = buildContextSection(shipment, packages, locale, holder_display_name, current_holder_entity);
    // Detail page never exposes the per-package list — the list view
    // and the detail page both show package_count only.
    delete context.packages;
    // Sender snapshot for the Sender card. Only safe person-layer fields
    // are surfaced; account_id / location_id are intentionally omitted.
    if (shipment.sender) {
        const sender = {};
        if (shipment.sender.name) sender.name = shipment.sender.name;
        if (shipment.sender.phone) sender.phone = shipment.sender.phone;
        if (shipment.sender.company_name) sender.company_name = shipment.sender.company_name;
        if (Object.keys(sender).length > 0) context.sender = sender;
    }
    if (shipment.reference_number) {
        context.reference_number = shipment.reference_number;
    }
    // Detail-only `routing` block. Includes raw routing IDs plus optional
    // resolved refs (collection_location, partner, per-hop account). Only
    // attached on the strict-standing detail view; the public tracking
    // view (formatShipmentView) and the list (listShipments) intentionally
    // do NOT receive this block.
    context.routing = buildDetailRoutingSection(shipment, routing_refs);
    response.context = context;

    // Top-level normalized route_chain. Mirrors the typed hops with per-hop
    // entity refs (account/location/partner with city + parent_account)
    // resolved server-side so the redesigned detail page can render a clean
    // route strip without driving a per-hop lookup loop client-side. Lives
    // alongside `context.routing`; that block stays until a separate
    // cleanup confirms all consumers have moved off it.
    response.route_chain = formatDetailRouteChain(shipment, routing_refs);

    // Phase 1 — single backend-derived `next_action`. The portal renders
    // exactly what the backend says is currently actionable. `null` when
    // ineligible. No `available_actions` matrix is emitted.
    response.next_action = shipmentsService.resolveShipmentNextAction({
        shipment,
        account,
        user: actorContext.user,
        userRoles: actorContext.userRoles,
        activeMembership: actorContext.activeMembership,
        // Driver-branch confirm-delivery visibility gate. The
        // detail-view controller pre-fetches it via
        // `loadDriverConfirmDeliveryRunGate` and threads it through
        // here. Admin/operations branch ignores it.
        confirmDeliveryDriverRunGate: actorContext.confirmDeliveryDriverRunGate,
        // Request locale is threaded so backend-owned action labels
        // (e.g. the driver `dispatch_to_driver` pickup descriptor)
        // resolve through the shared message-key dictionary.
        locale,
    });

    return response;
}

// Detail-only `routing` block builder. Surfaces the raw routing IDs plus
// optional resolved refs from the service-loaded `routing_refs` bag. Each
// resolved ref is null when the underlying record could not be loaded so
// the detail page never breaks because a side reference went missing —
// the raw IDs stay visible in every case.
function buildDetailRoutingSection(shipment, routingRefs) {
    const refs = routingRefs || {};
    const routeChainAccounts = refs.route_chain_accounts instanceof Map
        ? refs.route_chain_accounts
        : new Map();

    const hops = shipment.route_chain && Array.isArray(shipment.route_chain.hops)
        ? shipment.route_chain.hops
        : [];

    return {
        collection_location_id: shipment.collection_location_id
            ? String(shipment.collection_location_id)
            : null,
        collection_location: refs.collection_location
            ? {
                id: refs.collection_location.id,
                name: refs.collection_location.name ?? null,
                name_ar: refs.collection_location.name_ar ?? null,
                destination_id: refs.collection_location.destination_id ?? null,
            }
            : null,
        // Partner ref resolved server-side from the typed partner hop on
        // `route_chain.hops[]`. The hop itself carries the raw partner_id
        // and is emitted under `route_chain.hops[]` below.
        partner: refs.partner
            ? {
                id: refs.partner.id,
                name: refs.partner.name ?? null,
            }
            : null,
        route_chain: {
            hops: hops.map((hop) => formatDetailRouteChainHop(hop, routeChainAccounts)),
        },
    };
}

// Detail-view per-hop emitter. Same per-type ref rules as the public
// formatter (`formatRouteChain`), with the addition that account hops
// may carry an optional resolved `account: { id, name }` block when the
// detail-view ref loader hydrated it. Location and partner hops do NOT
// receive a hydrated sub-record here — their raw typed refs are exposed
// directly and any name resolution belongs to a dedicated ref bag, not
// to this builder.
function formatDetailRouteChainHop(hop, routeChainAccounts) {
    const out = { index: hop.index, type: hop.type };
    if (hop.type === 'account') {
        const accountId = hop.account_id ? String(hop.account_id) : null;
        const resolvedAccount = accountId && routeChainAccounts.has(accountId)
            ? routeChainAccounts.get(accountId)
            : null;
        out.account_id = accountId;
        out.account = accountId && resolvedAccount
            ? { id: resolvedAccount.id, name: resolvedAccount.name ?? null }
            : null;
    } else if (hop.type === 'location') {
        out.account_id = hop.account_id ? String(hop.account_id) : null;
        out.location_id = hop.location_id ? String(hop.location_id) : null;
    } else if (hop.type === 'partner') {
        out.partner_id = hop.partner_id ? String(hop.partner_id) : null;
    }
    out.status = hop.status;
    return out;
}

// Top-level normalized route_chain[]. Each hop carries the typed entity
// resolved server-side: account hops get the account name (city is null
// because accounts have no base destination today); location hops get
// location name + parent_account + city; partner hops get partner name
// + city (the partner schema stores `city_id`, accounts do not).
// Unresolved refs collapse to `entity: null` while preserving the hop's
// index, type, status, and received_at.
function formatDetailRouteChain(shipment, routingRefs) {
    const refs = routingRefs || {};
    const accounts = refs.route_chain_accounts instanceof Map ? refs.route_chain_accounts : new Map();
    const locations = refs.route_chain_locations instanceof Map ? refs.route_chain_locations : new Map();
    const partners = refs.route_chain_partners instanceof Map ? refs.route_chain_partners : new Map();
    const cities = refs.route_chain_cities instanceof Map ? refs.route_chain_cities : new Map();

    const hops = shipment.route_chain && Array.isArray(shipment.route_chain.hops)
        ? shipment.route_chain.hops
        : [];

    return hops.map((hop) => formatDetailTopLevelRouteChainHop(hop, { accounts, locations, partners, cities }));
}

function formatDetailTopLevelRouteChainHop(hop, refsMaps) {
    const base = {
        index: hop.index,
        type: hop.type,
        status: hop.status,
        received_at: hop.received_at ? new Date(hop.received_at).toISOString() : null,
        entity: null,
    };
    if (hop.type === 'account') {
        base.entity = formatAccountHopEntity(hop, refsMaps);
    } else if (hop.type === 'location') {
        base.entity = formatLocationHopEntity(hop, refsMaps);
    } else if (hop.type === 'partner') {
        base.entity = formatPartnerHopEntity(hop, refsMaps);
    }
    return base;
}

function formatAccountHopEntity(hop, { accounts }) {
    if (!hop.account_id) return null;
    const accountId = String(hop.account_id);
    const accountRef = accounts.has(accountId) ? accounts.get(accountId) : null;
    if (!accountRef) return null;
    return {
        id: accountId,
        name: accountRef.name ?? null,
        kind: 'account',
        // Account schema does not carry a base destination today, so the
        // account-hop city is not resolvable. Emitting null avoids guessing.
        city: null,
        parent_account: null,
    };
}

function formatLocationHopEntity(hop, { accounts, locations, cities }) {
    if (!hop.location_id) return null;
    const locationId = String(hop.location_id);
    const locationRef = locations.has(locationId) ? locations.get(locationId) : null;
    if (!locationRef) return null;
    const city = locationRef.destination_id && cities.has(locationRef.destination_id)
        ? cities.get(locationRef.destination_id)
        : null;
    // The location's parent account is co-loaded under the accounts map
    // because every location hop carries hop.account_id (the owning
    // account). When the account doc is missing the entry is still kept
    // with name:null so the frontend gets a stable shape.
    const parentAccountId = locationRef.account_id || (hop.account_id ? String(hop.account_id) : null);
    const parentAccountRef = parentAccountId && accounts.has(parentAccountId)
        ? accounts.get(parentAccountId)
        : null;
    return {
        id: locationId,
        name: locationRef.name ?? null,
        kind: 'location',
        city: city
            ? { id: city.id, name: city.name ?? null }
            : null,
        parent_account: parentAccountId
            ? {
                id: parentAccountId,
                name: parentAccountRef ? (parentAccountRef.name ?? null) : null,
            }
            : null,
    };
}

function formatPartnerHopEntity(hop, { partners, cities }) {
    if (!hop.partner_id) return null;
    const partnerId = String(hop.partner_id);
    const partnerRef = partners.has(partnerId) ? partners.get(partnerId) : null;
    if (!partnerRef) return null;
    const city = partnerRef.city_id && cities.has(partnerRef.city_id)
        ? cities.get(partnerRef.city_id)
        : null;
    return {
        id: partnerId,
        name: partnerRef.name ?? null,
        kind: 'partner',
        city: city
            ? { id: city.id, name: city.name ?? null }
            : null,
        parent_account: null,
    };
}

function formatShipmentView(result, account, locale) {
    const {
        shipment, packages, holder_display_name, events, route_chain_accounts, driver_names,
    } = result;
    const visibility = isShipmentContextVisibleToActiveAccount(shipment, account)
        ? 'context'
        : 'base';

    const viewer = account && account._id
        ? {
            accountId: String(account._id),
            accountType: account.account_type || null,
            visibility,
        }
        : undefined;

    const base = buildBaseShipmentView(shipment, locale, {
        events,
        accountNames: route_chain_accounts,
        driverNames: driver_names,
        viewer,
    });
    const reasonCode = resolveReadOnlyReasonCode(shipment, account, visibility);

    const response = {
        visibility,
        ...base,
    };

    if (visibility === 'base') {
        response.restriction_message = mapReadableMessage(
            messageKeys.shipmentView.restrictionMessage,
            locale
        );
    }

    const reason = formatReadOnlyReason(reasonCode, locale);
    if (reason) {
        response.read_only_reason = reason;
    }

    if (visibility === 'context') {
        response.context = buildContextSection(shipment, packages, locale, holder_display_name);
    }

    return response;
}

// Build a {id,name,name_ar} ref from a populated city subdocument so the
// portal list does not need a per-row /shipments/:id round-trip just to
// resolve city names.
function buildCityRef(populatedCity) {
    if (!populatedCity) {
        return null;
    }
    if (typeof populatedCity === 'string') {
        return { id: populatedCity, name: null, name_ar: null };
    }
    if (populatedCity._id && (populatedCity.name || populatedCity.name_ar)) {
        return {
            id: String(populatedCity._id),
            name: populatedCity.name || null,
            name_ar: populatedCity.name_ar || null,
        };
    }
    return { id: String(populatedCity._id || populatedCity), name: null, name_ar: null };
}

function buildPersonSnapshot(person) {
    if (!person) {
        return null;
    }
    return {
        name: person.name || null,
        phone: person.phone || null,
        company_name: person.company_name || null,
    };
}

async function listShipments(req, res) {
    try {
        // Strip any client-supplied visibility_account_id and inject the
        // active account id from req.account._id. This is the only way for
        // the list endpoint to learn whose data to return — the client
        // never controls list visibility.
        const { visibility_account_id: _ignored, ...clientFilters } = req.query;
        const locale = resolveLocale(req);
        const result = await shipmentsService.listShipments({
            ...clientFilters,
            visibility_account_id: req.account._id,
        });

        return res.status(200).json({
            message_key: messageKeys.success.shipmentsFetched,
            message: mapReadableMessage(messageKeys.success.shipmentsFetched),
            data: result.items.map((shipment) => ({
                id: shipment._id,
                tracking_id: shipment.tracking_id,
                package_count: shipment.package_count,
                current_status: formatShipmentStatus(shipment.current_status, locale),
                current_holder: formatListCurrentHolder(
                    shipment.current_holder,
                    locale,
                    shipment.sender,
                    shipment.recipient
                ),
                active_assignment: shipment.active_assignment || null,
                fulfillment_type: shipment.fulfillment_type || null,
                origin_account_id: shipment.origin_account_id || null,
                current_account_id: shipment.current_account_id || null,
                route_chain: formatRouteChain(shipment.route_chain),
                collection_location_id: shipment.collection_location_id || null,
                status_reason_code: shipment.status_reason_code || null,
                last_event_at: shipment.last_event_at || null,
                // Display fields. Cities are returned as {id,name,name_ar}
                // refs so the portal list can render names without a per-row
                // detail fetch. sender/recipient include only the snapshot
                // fields the list view shows (no account_id/location_id).
                sender: buildPersonSnapshot(shipment.sender),
                recipient: buildPersonSnapshot(shipment.recipient),
                from_city: buildCityRef(shipment.from_city_id),
                to_city: buildCityRef(shipment.to_city_id),
                from_city_id: shipment.from_city_id?._id
                    ? String(shipment.from_city_id._id)
                    : (shipment.from_city_id ? String(shipment.from_city_id) : null),
                to_city_id: shipment.to_city_id?._id
                    ? String(shipment.to_city_id._id)
                    : (shipment.to_city_id ? String(shipment.to_city_id) : null),
                created_at: shipment.created_at,
            })),
            pagination: result.pagination,
        });
    } catch (error) {
        return handleShipmentError(res, error, 400);
    }
}

// ------------------------------------------------------------------
// V3 Phase 2A — POST /shipments/:id/events handler
// ------------------------------------------------------------------

const SHIPMENT_EVENT_ERROR_KEY_MAP = {
    shipment_event_payload_invalid: messageKeys.validation.shipmentEventPayloadInvalid,
    shipment_event_field_not_allowed: messageKeys.validation.shipmentEventFieldNotAllowed,
    shipment_event_from_holder_unknown_field: messageKeys.validation.shipmentEventFromHolderUnknownField,
    shipment_event_to_holder_unknown_field: messageKeys.validation.shipmentEventToHolderUnknownField,
    shipment_event_event_type_invalid: messageKeys.validation.shipmentEventTypeInvalid,
    shipment_event_confirmation_state_invalid: messageKeys.validation.shipmentEventConfirmationStateInvalid,
    shipment_event_corrects_event_id_forbidden: messageKeys.validation.shipmentEventCorrectsEventIdForbidden,
    shipment_event_from_holder_required: messageKeys.validation.shipmentEventFromHolderRequired,
    shipment_event_to_holder_required: messageKeys.validation.shipmentEventToHolderRequired,
    shipment_event_from_holder_holder_type_invalid: messageKeys.validation.shipmentEventFromHolderTypeInvalid,
    shipment_event_to_holder_holder_type_invalid: messageKeys.validation.shipmentEventToHolderTypeInvalid,
    shipment_event_from_holder_account_id_required: messageKeys.validation.shipmentEventFromHolderAccountIdRequired,
    shipment_event_to_holder_account_id_required: messageKeys.validation.shipmentEventToHolderAccountIdRequired,
    shipment_event_from_holder_user_id_required: messageKeys.validation.shipmentEventFromHolderUserIdRequired,
    shipment_event_to_holder_user_id_required: messageKeys.validation.shipmentEventToHolderUserIdRequired,
    shipment_event_from_holder_location_id_required: messageKeys.validation.shipmentEventFromHolderLocationIdRequired,
    shipment_event_to_holder_location_id_required: messageKeys.validation.shipmentEventToHolderLocationIdRequired,
    shipment_event_from_holder_partner_id_required: messageKeys.validation.shipmentEventFromHolderPartnerIdRequired,
    shipment_event_to_holder_partner_id_required: messageKeys.validation.shipmentEventToHolderPartnerIdRequired,
    shipment_event_from_holder_person_holder_authority_forbidden:
        messageKeys.validation.shipmentEventFromHolderPersonAuthorityForbidden,
    shipment_event_to_holder_person_holder_authority_forbidden:
        messageKeys.validation.shipmentEventToHolderPersonAuthorityForbidden,
    shipment_event_from_holder_holder_ref_not_allowed:
        messageKeys.validation.shipmentEventFromHolderRefNotAllowed,
    shipment_event_to_holder_holder_ref_not_allowed:
        messageKeys.validation.shipmentEventToHolderRefNotAllowed,
    shipment_event_no_standing: messageKeys.validation.shipmentEventNoStanding,
    shipment_event_sequence_conflict: messageKeys.validation.shipmentEventSequenceConflict,
    shipment_not_found: messageKeys.validation.shipmentNotFound,
};

function resolveRecordShipmentEventStatus(error) {
    if (error.message === 'shipment_not_found') {
        return 404;
    }
    if (error.message === 'shipment_event_no_standing') {
        return 403;
    }
    if (error.message === 'shipment_event_sequence_conflict') {
        return 409;
    }
    return 400;
}

function formatShipmentEventEnvelope(event) {
    if (!event) return null;
    const source = typeof event.toObject === 'function' ? event.toObject() : event;
    return {
        _id: source._id,
        shipment_id: source.shipment_id,
        sequence_no: source.sequence_no,
        event_type: source.event_type,
        from_holder: source.from_holder ?? null,
        to_holder: source.to_holder ?? null,
        confirmation_state: source.confirmation_state,
        corrects_event_id: source.corrects_event_id ?? null,
        initiated_by_user_id: source.initiated_by_user_id,
        reported_by_account_id: source.reported_by_account_id ?? null,
        created_at: source.created_at ?? null,
        updated_at: source.updated_at ?? null,
    };
}

// V3 Phase 2B — projection envelope. Only the four projection fields
// updated by recordShipmentEvent. The shipment as a whole is NOT
// returned here; clients fetch it from the read endpoints if they
// need full shipment context.
function formatShipmentProjectionEnvelope(projection) {
    if (!projection) return null;
    return {
        current_status: projection.current_status ?? null,
        current_holder: projection.current_holder ?? null,
        current_account_id: projection.current_account_id ?? null,
        last_event_at: projection.last_event_at ?? null,
    };
}

// POST /shipments/:id/actions/pickup
//
// Phase 1 single shipment action endpoint. Delegates straight to the
// service so all eligibility / driver / event-recording / confirmation-
// derivation logic stays in one place. The route never decides reported
// vs confirmed — that comes from recordShipmentEvent's deriveConfirmationState.
async function performPickupAction(req, res) {
    try {
        const { id } = req.params;
        const initiated_by_user_id = req.user?.user_id;

        const { event, projection } = await shipmentsService.performPickupAction(
            id,
            { driver_user_id: req.body?.driver_user_id },
            {
                account: req.account,
                user: req.user,
                userRoles: req.userRoles,
                activeMembership: req.activeMembership,
                initiated_by_user_id,
            }
        );

        return res.status(201).json({
            message_key: messageKeys.success.shipmentEventRecorded,
            message: mapReadableMessage(messageKeys.success.shipmentEventRecorded),
            data: {
                event: formatShipmentEventEnvelope(event),
                shipment_projection: formatShipmentProjectionEnvelope(projection),
            },
        });
    } catch (error) {
        const mappedKey = SHIPMENT_PICKUP_ACTION_ERROR_KEY_MAP[error.message]
            || SHIPMENT_EVENT_ERROR_KEY_MAP[error.message]
            || messageKeys.validation.shipmentOperationFailed;
        const status = resolvePickupActionStatus(error);
        return res.status(status).json({
            message_key: mappedKey,
            message: mapReadableMessage(mappedKey),
        });
    }
}

const SHIPMENT_PICKUP_ACTION_ERROR_KEY_MAP = {
    shipment_pickup_action_not_eligible: messageKeys.validation.shipmentPickupActionNotEligible,
    shipment_pickup_action_role_invalid: messageKeys.validation.shipmentPickupActionRoleInvalid,
    shipment_pickup_driver_user_id_required: messageKeys.validation.shipmentPickupDriverUserIdRequired,
    shipment_pickup_driver_invalid: messageKeys.validation.shipmentPickupDriverInvalid,
};

function resolvePickupActionStatus(error) {
    if (error.message === 'shipment_not_found') return 404;
    if (error.message === 'shipment_event_no_standing') return 403;
    if (error.message === 'shipment_pickup_action_role_invalid') return 403;
    if (error.message === 'shipment_event_sequence_conflict') return 409;
    return 400;
}

// ------------------------------------------------------------------
// V1 account-custody action handlers (transfer_to_account /
// receive_from_account). Both delegate to the service orchestrators and
// surface the same { event, shipment_projection } envelope as pickup so
// portal/mobile consumers stay on one shape.
// ------------------------------------------------------------------

const SHIPMENT_TRANSFER_TO_ACCOUNT_ERROR_KEY_MAP = {
    shipment_transfer_to_account_not_eligible: messageKeys.validation.shipmentTransferToAccountNotEligible,
    shipment_transfer_to_account_role_invalid: messageKeys.validation.shipmentTransferToAccountRoleInvalid,
    shipment_transfer_to_account_no_receiver: messageKeys.validation.shipmentTransferToAccountNoReceiver,
    shipment_action_payload_invalid: messageKeys.validation.shipmentActionPayloadInvalid,
    shipment_action_field_not_allowed: messageKeys.validation.shipmentActionFieldNotAllowed,
};

const SHIPMENT_RECEIVE_FROM_ACCOUNT_ERROR_KEY_MAP = {
    shipment_receive_from_account_not_eligible: messageKeys.validation.shipmentReceiveFromAccountNotEligible,
    shipment_receive_from_account_role_invalid: messageKeys.validation.shipmentReceiveFromAccountRoleInvalid,
    shipment_receive_from_account_not_expected_receiver: messageKeys.validation.shipmentReceiveFromAccountNotExpectedReceiver,
    shipment_action_payload_invalid: messageKeys.validation.shipmentActionPayloadInvalid,
    shipment_action_field_not_allowed: messageKeys.validation.shipmentActionFieldNotAllowed,
};

function resolveAccountCustodyActionStatus(error) {
    if (error.message === 'shipment_not_found') return 404;
    if (error.message === 'shipment_event_no_standing') return 403;
    if (
        error.message === 'shipment_transfer_to_account_role_invalid'
        || error.message === 'shipment_receive_from_account_role_invalid'
    ) {
        return 403;
    }
    if (error.message === 'shipment_event_sequence_conflict') return 409;
    return 400;
}

async function performTransferToAccountAction(req, res) {
    try {
        const { id } = req.params;
        const initiated_by_user_id = req.user?.user_id;

        const { event, projection } = await shipmentsService.performTransferToAccountAction(
            id,
            req.body || {},
            {
                account: req.account,
                user: req.user,
                userRoles: req.userRoles,
                activeMembership: req.activeMembership,
                initiated_by_user_id,
            }
        );

        return res.status(201).json({
            message_key: messageKeys.success.shipmentEventRecorded,
            message: mapReadableMessage(messageKeys.success.shipmentEventRecorded),
            data: {
                event: formatShipmentEventEnvelope(event),
                shipment_projection: formatShipmentProjectionEnvelope(projection),
            },
        });
    } catch (error) {
        const mappedKey = SHIPMENT_TRANSFER_TO_ACCOUNT_ERROR_KEY_MAP[error.message]
            || SHIPMENT_EVENT_ERROR_KEY_MAP[error.message]
            || messageKeys.validation.shipmentOperationFailed;
        const status = resolveAccountCustodyActionStatus(error);
        return res.status(status).json({
            message_key: mappedKey,
            message: mapReadableMessage(mappedKey),
        });
    }
}

async function performReceiveFromAccountAction(req, res) {
    try {
        const { id } = req.params;
        const initiated_by_user_id = req.user?.user_id;

        const { event, projection } = await shipmentsService.performReceiveFromAccountAction(
            id,
            req.body || {},
            {
                account: req.account,
                user: req.user,
                userRoles: req.userRoles,
                activeMembership: req.activeMembership,
                initiated_by_user_id,
            }
        );

        return res.status(201).json({
            message_key: messageKeys.success.shipmentEventRecorded,
            message: mapReadableMessage(messageKeys.success.shipmentEventRecorded),
            data: {
                event: formatShipmentEventEnvelope(event),
                shipment_projection: formatShipmentProjectionEnvelope(projection),
            },
        });
    } catch (error) {
        const mappedKey = SHIPMENT_RECEIVE_FROM_ACCOUNT_ERROR_KEY_MAP[error.message]
            || SHIPMENT_EVENT_ERROR_KEY_MAP[error.message]
            || messageKeys.validation.shipmentOperationFailed;
        const status = resolveAccountCustodyActionStatus(error);
        return res.status(status).json({
            message_key: mappedKey,
            message: mapReadableMessage(mappedKey),
        });
    }
}

// V1 escape-hatch handler. Server-derived event payload (delivered with
// recipient to_holder) and the same { event, shipment_projection }
// envelope as pickup / transfer / receive.
const SHIPMENT_REPORT_DELIVERED_ERROR_KEY_MAP = {
    shipment_report_delivered_not_eligible: messageKeys.validation.shipmentReportDeliveredNotEligible,
    shipment_report_delivered_role_invalid: messageKeys.validation.shipmentReportDeliveredRoleInvalid,
    shipment_action_payload_invalid: messageKeys.validation.shipmentActionPayloadInvalid,
    shipment_action_field_not_allowed: messageKeys.validation.shipmentActionFieldNotAllowed,
};

function resolveReportDeliveredActionStatus(error) {
    if (error.message === 'shipment_not_found') return 404;
    if (error.message === 'shipment_event_no_standing') return 403;
    if (error.message === 'shipment_report_delivered_role_invalid') return 403;
    if (error.message === 'shipment_event_sequence_conflict') return 409;
    return 400;
}

async function performReportDeliveredAction(req, res) {
    try {
        const { id } = req.params;
        const initiated_by_user_id = req.user?.user_id;

        const { event, projection } = await shipmentsService.performReportDeliveredAction(
            id,
            req.body || {},
            {
                account: req.account,
                user: req.user,
                userRoles: req.userRoles,
                activeMembership: req.activeMembership,
                initiated_by_user_id,
            }
        );

        return res.status(201).json({
            message_key: messageKeys.success.shipmentEventRecorded,
            message: mapReadableMessage(messageKeys.success.shipmentEventRecorded),
            data: {
                event: formatShipmentEventEnvelope(event),
                shipment_projection: formatShipmentProjectionEnvelope(projection),
            },
        });
    } catch (error) {
        const mappedKey = SHIPMENT_REPORT_DELIVERED_ERROR_KEY_MAP[error.message]
            || SHIPMENT_EVENT_ERROR_KEY_MAP[error.message]
            || messageKeys.validation.shipmentOperationFailed;
        const status = resolveReportDeliveredActionStatus(error);
        return res.status(status).json({
            message_key: mappedKey,
            message: mapReadableMessage(mappedKey),
        });
    }
}

// V1 multi-hop escape-hatch handler. Server-derived event payload
// (transferred to the next pending hop) and the same
// { event, shipment_projection } envelope as the other action endpoints.
const SHIPMENT_REPORT_HANDOVER_ERROR_KEY_MAP = {
    shipment_report_handover_not_eligible: messageKeys.validation.shipmentReportHandoverNotEligible,
    shipment_report_handover_role_invalid: messageKeys.validation.shipmentReportHandoverRoleInvalid,
    shipment_action_payload_invalid: messageKeys.validation.shipmentActionPayloadInvalid,
    shipment_action_field_not_allowed: messageKeys.validation.shipmentActionFieldNotAllowed,
};

function resolveReportHandoverActionStatus(error) {
    if (error.message === 'shipment_not_found') return 404;
    if (error.message === 'shipment_event_no_standing') return 403;
    if (error.message === 'shipment_report_handover_role_invalid') return 403;
    if (error.message === 'shipment_event_sequence_conflict') return 409;
    return 400;
}

async function performReportHandoverAction(req, res) {
    try {
        const { id } = req.params;
        const initiated_by_user_id = req.user?.user_id;

        const { event, projection } = await shipmentsService.performReportHandoverAction(
            id,
            req.body || {},
            {
                account: req.account,
                user: req.user,
                userRoles: req.userRoles,
                activeMembership: req.activeMembership,
                initiated_by_user_id,
            }
        );

        return res.status(201).json({
            message_key: messageKeys.success.shipmentEventRecorded,
            message: mapReadableMessage(messageKeys.success.shipmentEventRecorded),
            data: {
                event: formatShipmentEventEnvelope(event),
                shipment_projection: formatShipmentProjectionEnvelope(projection),
            },
        });
    } catch (error) {
        const mappedKey = SHIPMENT_REPORT_HANDOVER_ERROR_KEY_MAP[error.message]
            || SHIPMENT_EVENT_ERROR_KEY_MAP[error.message]
            || messageKeys.validation.shipmentOperationFailed;
        const status = resolveReportHandoverActionStatus(error);
        return res.status(status).json({
            message_key: mappedKey,
            message: mapReadableMessage(mappedKey),
        });
    }
}

// V1 regular/off-platform partner handoff handler. Server-derived event
// payload (transferred to the regular partner) and the same
// { event, shipment_projection } envelope as the other action endpoints.
const SHIPMENT_TRANSFER_TO_PARTNER_ERROR_KEY_MAP = {
    shipment_transfer_to_partner_not_eligible: messageKeys.validation.shipmentTransferToPartnerNotEligible,
    shipment_transfer_to_partner_role_invalid: messageKeys.validation.shipmentTransferToPartnerRoleInvalid,
    shipment_action_payload_invalid: messageKeys.validation.shipmentActionPayloadInvalid,
    shipment_action_field_not_allowed: messageKeys.validation.shipmentActionFieldNotAllowed,
};

function resolveTransferToPartnerActionStatus(error) {
    if (error.message === 'shipment_not_found') return 404;
    if (error.message === 'shipment_event_no_standing') return 403;
    if (error.message === 'shipment_transfer_to_partner_role_invalid') return 403;
    if (error.message === 'shipment_event_sequence_conflict') return 409;
    return 400;
}

async function performTransferToPartnerAction(req, res) {
    try {
        const { id } = req.params;
        const initiated_by_user_id = req.user?.user_id;

        const { event, projection } = await shipmentsService.performTransferToPartnerAction(
            id,
            req.body || {},
            {
                account: req.account,
                user: req.user,
                userRoles: req.userRoles,
                activeMembership: req.activeMembership,
                initiated_by_user_id,
            }
        );

        return res.status(201).json({
            message_key: messageKeys.success.shipmentEventRecorded,
            message: mapReadableMessage(messageKeys.success.shipmentEventRecorded),
            data: {
                event: formatShipmentEventEnvelope(event),
                shipment_projection: formatShipmentProjectionEnvelope(projection),
            },
        });
    } catch (error) {
        const mappedKey = SHIPMENT_TRANSFER_TO_PARTNER_ERROR_KEY_MAP[error.message]
            || SHIPMENT_EVENT_ERROR_KEY_MAP[error.message]
            || messageKeys.validation.shipmentOperationFailed;
        const status = resolveTransferToPartnerActionStatus(error);
        return res.status(status).json({
            message_key: mappedKey,
            message: mapReadableMessage(mappedKey),
        });
    }
}

// Custody-handoff dispatch handler. Server-derived event payload
// (`transferred` to the dispatched driver, preserving `in_transit`) and
// the same { event, shipment_projection } envelope as the other action
// endpoints. Two branches share the underlying service action:
// admin/ops dispatch a selected active driver via `driver_user_id`; a
// driver picks up custody for themselves with an empty body or a
// `driver_user_id` equal to the authenticated user.
const SHIPMENT_DISPATCH_TO_DRIVER_ERROR_KEY_MAP = {
    shipment_dispatch_to_driver_not_eligible: messageKeys.validation.shipmentDispatchToDriverNotEligible,
    shipment_dispatch_to_driver_role_invalid: messageKeys.validation.shipmentDispatchToDriverRoleInvalid,
    shipment_dispatch_driver_user_id_required: messageKeys.validation.shipmentDispatchDriverUserIdRequired,
    shipment_dispatch_driver_invalid: messageKeys.validation.shipmentDispatchDriverInvalid,
};

function resolveDispatchToDriverActionStatus(error) {
    if (error.message === 'shipment_not_found') return 404;
    if (error.message === 'shipment_event_no_standing') return 403;
    if (error.message === 'shipment_dispatch_to_driver_role_invalid') return 403;
    if (error.message === 'shipment_event_sequence_conflict') return 409;
    return 400;
}

async function performDispatchToDriverAction(req, res) {
    try {
        const { id } = req.params;
        const initiated_by_user_id = req.user?.user_id;

        const { event, projection } = await shipmentsService.performDispatchToDriverAction(
            id,
            { driver_user_id: req.body?.driver_user_id },
            {
                account: req.account,
                user: req.user,
                userRoles: req.userRoles,
                activeMembership: req.activeMembership,
                initiated_by_user_id,
            }
        );

        return res.status(201).json({
            message_key: messageKeys.success.shipmentEventRecorded,
            message: mapReadableMessage(messageKeys.success.shipmentEventRecorded),
            data: {
                event: formatShipmentEventEnvelope(event),
                shipment_projection: formatShipmentProjectionEnvelope(projection),
            },
        });
    } catch (error) {
        const mappedKey = SHIPMENT_DISPATCH_TO_DRIVER_ERROR_KEY_MAP[error.message]
            || SHIPMENT_EVENT_ERROR_KEY_MAP[error.message]
            || messageKeys.validation.shipmentOperationFailed;
        const status = resolveDispatchToDriverActionStatus(error);
        return res.status(status).json({
            message_key: mappedKey,
            message: mapReadableMessage(mappedKey),
        });
    }
}

// take_custody handler. Scanner-only same-account driver-to-driver
// custody substitution: the scanning driver records a `transferred`
// event whose `to_holder` is themselves. Status is preserved by
// projection's `PRESERVE_ON_TRANSFERRED` for `out_for_delivery` and by
// `applyTransferred`'s base case for `in_transit`. Surfaces only via
// scanner; no broad portal/detail `next_action` exposure.
const SHIPMENT_TAKE_CUSTODY_ERROR_KEY_MAP = {
    shipment_take_custody_not_eligible: messageKeys.validation.shipmentTakeCustodyNotEligible,
    shipment_take_custody_role_invalid: messageKeys.validation.shipmentTakeCustodyRoleInvalid,
    shipment_action_payload_invalid: messageKeys.validation.shipmentActionPayloadInvalid,
    shipment_action_field_not_allowed: messageKeys.validation.shipmentActionFieldNotAllowed,
};

function resolveTakeCustodyActionStatus(error) {
    if (error.message === 'shipment_not_found') return 404;
    if (error.message === 'shipment_event_no_standing') return 403;
    if (error.message === 'shipment_take_custody_role_invalid') return 403;
    if (error.message === 'shipment_event_sequence_conflict') return 409;
    return 400;
}

async function performTakeCustodyAction(req, res) {
    try {
        const { id } = req.params;
        const initiated_by_user_id = req.user?.user_id;
        const { event, projection } = await shipmentsService.performTakeCustodyAction(
            id,
            req.body || {},
            {
                account: req.account,
                user: req.user,
                userRoles: req.userRoles,
                activeMembership: req.activeMembership,
                initiated_by_user_id,
            }
        );

        return res.status(201).json({
            message_key: messageKeys.success.shipmentCustodyTaken,
            message: mapReadableMessage(messageKeys.success.shipmentCustodyTaken),
            data: {
                event: formatShipmentEventEnvelope(event),
                shipment_projection: formatShipmentProjectionEnvelope(projection),
            },
        });
    } catch (error) {
        const mappedKey = SHIPMENT_TAKE_CUSTODY_ERROR_KEY_MAP[error.message]
            || SHIPMENT_EVENT_ERROR_KEY_MAP[error.message]
            || messageKeys.validation.shipmentOperationFailed;
        const status = resolveTakeCustodyActionStatus(error);
        return res.status(status).json({
            message_key: mappedKey,
            message: mapReadableMessage(mappedKey),
        });
    }
}

// Slice 5 — origin_last_mile_handoff handler. Origin-account final-mile
// reclaim: the authenticated driver of `shipment.origin_account_id`
// records a `transferred` event whose `to_holder` is themselves.
// Status is preserved (`in_transit` / `out_for_delivery`); the
// account snap to origin and the optional route_chain mutation
// happen atomically inside the event-recording transaction via the
// service's `afterProjectionWrite` hook. Surfaces only via scanner.
const SHIPMENT_ORIGIN_LAST_MILE_HANDOFF_ERROR_KEY_MAP = {
    shipment_origin_last_mile_handoff_not_eligible: messageKeys.validation.shipmentOriginLastMileHandoffNotEligible,
    shipment_origin_last_mile_handoff_role_invalid: messageKeys.validation.shipmentOriginLastMileHandoffRoleInvalid,
    shipment_action_payload_invalid: messageKeys.validation.shipmentActionPayloadInvalid,
    shipment_action_field_not_allowed: messageKeys.validation.shipmentActionFieldNotAllowed,
};

function resolveOriginLastMileHandoffActionStatus(error) {
    if (error.message === 'shipment_not_found') return 404;
    if (error.message === 'shipment_event_no_standing') return 403;
    if (error.message === 'shipment_origin_last_mile_handoff_role_invalid') return 403;
    if (error.message === 'shipment_event_sequence_conflict') return 409;
    return 400;
}

async function performOriginLastMileHandoffAction(req, res) {
    try {
        const { id } = req.params;
        const initiated_by_user_id = req.user?.user_id;
        const { event, projection } = await shipmentsService.performOriginLastMileHandoffAction(
            id,
            req.body || {},
            {
                account: req.account,
                user: req.user,
                userRoles: req.userRoles,
                activeMembership: req.activeMembership,
                initiated_by_user_id,
            }
        );

        return res.status(201).json({
            message_key: messageKeys.success.shipmentOriginLastMileHandoffAccepted,
            message: mapReadableMessage(messageKeys.success.shipmentOriginLastMileHandoffAccepted),
            data: {
                event: formatShipmentEventEnvelope(event),
                shipment_projection: formatShipmentProjectionEnvelope(projection),
            },
        });
    } catch (error) {
        const mappedKey = SHIPMENT_ORIGIN_LAST_MILE_HANDOFF_ERROR_KEY_MAP[error.message]
            || SHIPMENT_EVENT_ERROR_KEY_MAP[error.message]
            || messageKeys.validation.shipmentOperationFailed;
        const status = resolveOriginLastMileHandoffActionStatus(error);
        return res.status(status).json({
            message_key: mappedKey,
            message: mapReadableMessage(mappedKey),
        });
    }
}

// Slice 2 — start_delivery_run handler. Route-level driver action: the
// request has no shipment id; the response carries the active run state
// plus per-shipment fan-out results (`started` / `skipped` / `error`).
const SHIPMENT_START_DELIVERY_RUN_ERROR_KEY_MAP = {
    shipment_start_delivery_run_role_invalid: messageKeys.validation.shipmentStartDeliveryRunRoleInvalid,
    shipment_start_delivery_run_not_eligible: messageKeys.validation.shipmentStartDeliveryRunNotEligible,
    shipment_action_payload_invalid: messageKeys.validation.shipmentActionPayloadInvalid,
    shipment_action_field_not_allowed: messageKeys.validation.shipmentActionFieldNotAllowed,
};

function resolveStartDeliveryRunActionStatus(error) {
    if (error.message === 'shipment_event_no_standing') return 403;
    if (error.message === 'shipment_start_delivery_run_role_invalid') return 403;
    if (error.message === 'shipment_start_delivery_run_not_eligible') return 403;
    return 400;
}

async function performStartDeliveryRunAction(req, res) {
    const locale = resolveLocale(req);
    try {
        const initiated_by_user_id = req.user?.user_id;
        const result = await shipmentsService.performStartDeliveryRunAction(
            req.body || {},
            {
                account: req.account,
                user: req.user,
                userRoles: req.userRoles,
                activeMembership: req.activeMembership,
                initiated_by_user_id,
            }
        );

        return res.status(201).json({
            message_key: messageKeys.success.shipmentDeliveryRunStarted,
            message: mapReadableMessage(messageKeys.success.shipmentDeliveryRunStarted, locale),
            data: {
                delivery_run: result.run,
                run_created: result.run_created,
                results: result.results,
            },
        });
    } catch (error) {
        const mappedKey = SHIPMENT_START_DELIVERY_RUN_ERROR_KEY_MAP[error.message]
            || SHIPMENT_EVENT_ERROR_KEY_MAP[error.message]
            || messageKeys.validation.shipmentOperationFailed;
        const status = resolveStartDeliveryRunActionStatus(error);
        return res.status(status).json({
            message_key: mappedKey,
            message: mapReadableMessage(mappedKey, locale),
        });
    }
}

// Pre-Slice 6 — driver workspace read model. Single GET that returns
// the active run state plus the driver's currently held shipments,
// pre-bucketed into `in_custody` (no active run) and `on_route`
// (active run). Read-only: never lazy-ends an expired run, never
// records events, never mutates route_chain. Driver role is enforced
// at the route layer; the service additionally re-validates standing
// and rejects non-driver actors so the contract is the same whether
// the request is rejected at the gate or by the handler.
const SHIPMENT_DRIVER_WORKSPACE_ERROR_KEY_MAP = {
    shipment_driver_workspace_not_eligible: messageKeys.validation.shipmentDriverWorkspaceNotEligible,
    shipment_driver_workspace_role_invalid: messageKeys.validation.shipmentDriverWorkspaceRoleInvalid,
};

function resolveDriverWorkspaceStatus(error) {
    if (error.message === 'shipment_driver_workspace_role_invalid') return 403;
    if (error.message === 'shipment_driver_workspace_not_eligible') return 403;
    return 400;
}

async function getDriverWorkspace(req, res) {
    try {
        const result = await shipmentsService.getDriverWorkspace({
            account: req.account,
            user: req.user,
            userRoles: req.userRoles,
            activeMembership: req.activeMembership,
            locale: resolveLocale(req),
        });

        return res.status(200).json({
            message_key: messageKeys.success.shipmentsDriverWorkspaceFetched,
            message: mapReadableMessage(messageKeys.success.shipmentsDriverWorkspaceFetched),
            data: result,
        });
    } catch (error) {
        const mappedKey = SHIPMENT_DRIVER_WORKSPACE_ERROR_KEY_MAP[error.message]
            || messageKeys.validation.shipmentOperationFailed;
        const status = resolveDriverWorkspaceStatus(error);
        return res.status(status).json({
            message_key: mappedKey,
            message: mapReadableMessage(mappedKey),
        });
    }
}

// Logistics workspace read model. Single GET that returns the stable
// bucket/count envelope for the active logistics account's shipments,
// scoped to list-standing visibility. Read-only: never records events,
// never mutates route_chain. Admin/operations role is enforced at the
// route layer; the service additionally re-validates active account and
// role so the contract is the same whether the request is rejected at
// the gate or by the handler.
const SHIPMENT_LOGISTICS_WORKSPACE_ERROR_KEY_MAP = {
    shipment_logistics_workspace_not_eligible: messageKeys.validation.shipmentLogisticsWorkspaceNotEligible,
    shipment_logistics_workspace_role_invalid: messageKeys.validation.shipmentLogisticsWorkspaceRoleInvalid,
};

function resolveLogisticsWorkspaceStatus(error) {
    if (error.message === 'shipment_logistics_workspace_role_invalid') return 403;
    if (error.message === 'shipment_logistics_workspace_not_eligible') return 403;
    return 400;
}

async function getLogisticsWorkspace(req, res) {
    const locale = resolveLocale(req);
    try {
        const result = await shipmentsService.getLogisticsWorkspace({
            account: req.account,
            user: req.user,
            userRoles: req.userRoles,
            activeMembership: req.activeMembership,
            locale,
        });

        return res.status(200).json({
            message_key: messageKeys.success.shipmentsLogisticsWorkspaceFetched,
            message: mapReadableMessage(messageKeys.success.shipmentsLogisticsWorkspaceFetched, locale),
            data: result,
        });
    } catch (error) {
        const mappedKey = SHIPMENT_LOGISTICS_WORKSPACE_ERROR_KEY_MAP[error.message]
            || messageKeys.validation.shipmentOperationFailed;
        const status = resolveLogisticsWorkspaceStatus(error);
        return res.status(status).json({
            message_key: mappedKey,
            message: mapReadableMessage(mappedKey, locale),
        });
    }
}

// Slice 1 own-network terminal action handler. Server-derived event
// payload (`delivered` to a recipient to_holder) and the same
// { event, shipment_projection } envelope as the other action endpoints.
const SHIPMENT_CONFIRM_DELIVERY_ERROR_KEY_MAP = {
    shipment_confirm_delivery_not_eligible: messageKeys.validation.shipmentConfirmDeliveryNotEligible,
    shipment_confirm_delivery_role_invalid: messageKeys.validation.shipmentConfirmDeliveryRoleInvalid,
    shipment_confirm_delivery_run_required: messageKeys.validation.shipmentConfirmDeliveryRunRequired,
    shipment_confirm_delivery_run_expired: messageKeys.validation.shipmentConfirmDeliveryRunExpired,
    shipment_action_payload_invalid: messageKeys.validation.shipmentActionPayloadInvalid,
    shipment_action_field_not_allowed: messageKeys.validation.shipmentActionFieldNotAllowed,
};

function resolveConfirmDeliveryActionStatus(error) {
    if (error.message === 'shipment_not_found') return 404;
    if (error.message === 'shipment_event_no_standing') return 403;
    if (error.message === 'shipment_confirm_delivery_role_invalid') return 403;
    if (error.message === 'shipment_event_sequence_conflict') return 409;
    return 400;
}

async function performConfirmDeliveryAction(req, res) {
    try {
        const { id } = req.params;
        const initiated_by_user_id = req.user?.user_id;

        const { event, projection } = await shipmentsService.performConfirmDeliveryAction(
            id,
            req.body || {},
            {
                account: req.account,
                user: req.user,
                userRoles: req.userRoles,
                activeMembership: req.activeMembership,
                initiated_by_user_id,
            }
        );

        return res.status(201).json({
            message_key: messageKeys.success.shipmentEventRecorded,
            message: mapReadableMessage(messageKeys.success.shipmentEventRecorded),
            data: {
                event: formatShipmentEventEnvelope(event),
                shipment_projection: formatShipmentProjectionEnvelope(projection),
            },
        });
    } catch (error) {
        const mappedKey = SHIPMENT_CONFIRM_DELIVERY_ERROR_KEY_MAP[error.message]
            || SHIPMENT_EVENT_ERROR_KEY_MAP[error.message]
            || messageKeys.validation.shipmentOperationFailed;
        const status = resolveConfirmDeliveryActionStatus(error);
        return res.status(status).json({
            message_key: mappedKey,
            message: mapReadableMessage(mappedKey),
        });
    }
}

// Slice 2 own-network terminal action handler. Server-derived event
// payload (`delivered` to a recipient to_holder) and the same
// { event, shipment_projection } envelope as the other action endpoints.
//
// Status mapping for shipment_confirm_collection_location_invalid is
// 400, mirroring the create-time
// shipment_collection_location_account_mismatch /
// shipment_collection_location_inactive precedent — these are
// client-visible shipment-state issues, not authorization failures.
const SHIPMENT_CONFIRM_COLLECTION_ERROR_KEY_MAP = {
    shipment_confirm_collection_not_eligible: messageKeys.validation.shipmentConfirmCollectionNotEligible,
    shipment_confirm_collection_role_invalid: messageKeys.validation.shipmentConfirmCollectionRoleInvalid,
    shipment_confirm_collection_location_invalid: messageKeys.validation.shipmentConfirmCollectionLocationInvalid,
    shipment_action_payload_invalid: messageKeys.validation.shipmentActionPayloadInvalid,
    shipment_action_field_not_allowed: messageKeys.validation.shipmentActionFieldNotAllowed,
};

function resolveConfirmCollectionActionStatus(error) {
    if (error.message === 'shipment_not_found') return 404;
    if (error.message === 'shipment_event_no_standing') return 403;
    if (error.message === 'shipment_confirm_collection_role_invalid') return 403;
    if (error.message === 'shipment_event_sequence_conflict') return 409;
    return 400;
}

async function performConfirmCollectionAction(req, res) {
    try {
        const { id } = req.params;
        const initiated_by_user_id = req.user?.user_id;

        const { event, projection } = await shipmentsService.performConfirmCollectionAction(
            id,
            req.body || {},
            {
                account: req.account,
                user: req.user,
                userRoles: req.userRoles,
                activeMembership: req.activeMembership,
                initiated_by_user_id,
            }
        );

        return res.status(201).json({
            message_key: messageKeys.success.shipmentEventRecorded,
            message: mapReadableMessage(messageKeys.success.shipmentEventRecorded),
            data: {
                event: formatShipmentEventEnvelope(event),
                shipment_projection: formatShipmentProjectionEnvelope(projection),
            },
        });
    } catch (error) {
        const mappedKey = SHIPMENT_CONFIRM_COLLECTION_ERROR_KEY_MAP[error.message]
            || SHIPMENT_EVENT_ERROR_KEY_MAP[error.message]
            || messageKeys.validation.shipmentOperationFailed;
        const status = resolveConfirmCollectionActionStatus(error);
        return res.status(status).json({
            message_key: mappedKey,
            message: mapReadableMessage(mappedKey),
        });
    }
}

// Slice 3 own-location custody action handler. Server-derived event
// payload (`transferred` to a location to_holder) and the same
// { event, shipment_projection } envelope as the other action endpoints.
//
// Status mapping for shipment_transfer_to_location_location_invalid is
// 400, mirroring the create-time
// shipment_collection_location_account_mismatch /
// shipment_collection_location_inactive precedent (and the
// confirm_collection_location_invalid choice).
const SHIPMENT_TRANSFER_TO_LOCATION_ERROR_KEY_MAP = {
    shipment_transfer_to_location_not_eligible: messageKeys.validation.shipmentTransferToLocationNotEligible,
    shipment_transfer_to_location_role_invalid: messageKeys.validation.shipmentTransferToLocationRoleInvalid,
    shipment_transfer_to_location_location_invalid: messageKeys.validation.shipmentTransferToLocationLocationInvalid,
    shipment_action_payload_invalid: messageKeys.validation.shipmentActionPayloadInvalid,
    shipment_action_field_not_allowed: messageKeys.validation.shipmentActionFieldNotAllowed,
};

function resolveTransferToLocationActionStatus(error) {
    if (error.message === 'shipment_not_found') return 404;
    if (error.message === 'shipment_event_no_standing') return 403;
    if (error.message === 'shipment_transfer_to_location_role_invalid') return 403;
    if (error.message === 'shipment_event_sequence_conflict') return 409;
    return 400;
}

async function performTransferToLocationAction(req, res) {
    try {
        const { id } = req.params;
        const initiated_by_user_id = req.user?.user_id;

        const { event, projection } = await shipmentsService.performTransferToLocationAction(
            id,
            req.body,
            {
                account: req.account,
                user: req.user,
                userRoles: req.userRoles,
                activeMembership: req.activeMembership,
                initiated_by_user_id,
            }
        );

        return res.status(201).json({
            message_key: messageKeys.success.shipmentEventRecorded,
            message: mapReadableMessage(messageKeys.success.shipmentEventRecorded),
            data: {
                event: formatShipmentEventEnvelope(event),
                shipment_projection: formatShipmentProjectionEnvelope(projection),
            },
        });
    } catch (error) {
        const mappedKey = SHIPMENT_TRANSFER_TO_LOCATION_ERROR_KEY_MAP[error.message]
            || SHIPMENT_EVENT_ERROR_KEY_MAP[error.message]
            || messageKeys.validation.shipmentOperationFailed;
        const status = resolveTransferToLocationActionStatus(error);
        return res.status(status).json({
            message_key: mappedKey,
            message: mapReadableMessage(mappedKey),
        });
    }
}

async function recordShipmentEvent(req, res) {
    try {
        const { id } = req.params;
        const initiated_by_user_id = req.user?.user_id;

        const { event, projection } = await shipmentsService.recordShipmentEvent(
            id,
            {
                event_type: req.body?.event_type,
                confirmation_state: req.body?.confirmation_state,
                from_holder: req.body?.from_holder,
                to_holder: req.body?.to_holder,
                corrects_event_id: req.body?.corrects_event_id,
            },
            {
                account: req.account,
                user: req.user,
                initiated_by_user_id,
            }
        );

        return res.status(201).json({
            message_key: messageKeys.success.shipmentEventRecorded,
            message: mapReadableMessage(messageKeys.success.shipmentEventRecorded),
            data: {
                event: formatShipmentEventEnvelope(event),
                // V3 Phase 2B: every accepted event command also
                // recomputes/persists the shipment projection. Surface
                // the updated projection fields so clients don't need a
                // second round-trip just to see the new
                // current_status / current_holder.
                shipment_projection: formatShipmentProjectionEnvelope(projection),
            },
        });
    } catch (error) {
        const mappedKey = SHIPMENT_EVENT_ERROR_KEY_MAP[error.message]
            || messageKeys.validation.shipmentOperationFailed;
        const status = resolveRecordShipmentEventStatus(error);
        return res.status(status).json({
            message_key: mappedKey,
            message: mapReadableMessage(mappedKey),
        });
    }
}

module.exports = {
    createShipment,
    assignShipment,
    unassignShipment,
    generateLabels,
    getShipmentById,
    getShipmentByTrackingId,
    getShipmentDetailView,
    getShipmentScannerResultByTrackingId,
    listShipments,
    performPickupAction,
    performTransferToAccountAction,
    performReceiveFromAccountAction,
    performReportDeliveredAction,
    performReportHandoverAction,
    performTransferToPartnerAction,
    performDispatchToDriverAction,
    performTakeCustodyAction,
    performOriginLastMileHandoffAction,
    performStartDeliveryRunAction,
    getDriverWorkspace,
    getLogisticsWorkspace,
    performConfirmDeliveryAction,
    performConfirmCollectionAction,
    performTransferToLocationAction,
    recordShipmentEvent,
};
