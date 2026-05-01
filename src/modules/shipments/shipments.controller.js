const shipmentsService = require('./shipments.service');
const { messageKeys } = require('../../config/messageKeys');
const { mapReadableMessage } = require('../../utils/responseMessages');
const { resolveLocale } = require('../../utils/locale');

function formatShipment(shipment) {
    return {
        id: shipment._id,
        tracking_id: shipment.tracking_id,
        sender: shipment.sender,
        recipient: shipment.recipient,
        sender_contact_id: shipment.sender_contact_id || null,
        recipient_contact_id: shipment.recipient_contact_id || null,
        from_city_id: shipment.from_city_id,
        from_city_name: shipment.from_city_name ?? null,
        from_city_name_ar: shipment.from_city_name_ar ?? null,
        to_city_id: shipment.to_city_id,
        to_city_name: shipment.to_city_name ?? null,
        to_city_name_ar: shipment.to_city_name_ar ?? null,
        delivery_type: shipment.delivery_type,
        handover_method: shipment.handover_method,
        pickup_location_id: shipment.pickup_location_id,
        area: shipment.area,
        address: shipment.address,
        package_type_id: shipment.package_type_id,
        package_count: shipment.package_count,
        is_cod: shipment.is_cod,
        cod_amount: shipment.cod_amount,
        unit_price: shipment.unit_price,
        total_amount: shipment.total_amount,
        fulfillment_type: shipment.fulfillment_type || null,
        owner_account_id: shipment.owner_account_id || null,
        operator_account_id: shipment.operator_account_id || null,
        fulfillment_account_id: shipment.fulfillment_account_id || null,
        reference_number: shipment.reference_number,
        current_status: shipment.current_status || null,
        current_holder: shipment.current_holder || null,
        active_assignment: shipment.active_assignment || null,
        status_reason_code: shipment.status_reason_code || null,
        last_transfer_at: shipment.last_transfer_at || null,
        created_by: shipment.created_by,
        created_at: shipment.created_at,
        updated_at: shipment.updated_at,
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
        shipment_sender_phone_invalid: messageKeys.validation.phoneNumberInvalid,
        shipment_recipient_phone_invalid: messageKeys.validation.phoneNumberInvalid,
        shipment_cod_amount_invalid: messageKeys.validation.shipmentCodAmountInvalid,
        shipment_owner_account_context_mismatch: messageKeys.validation.shipmentFulfillmentAccountContextMismatch,
        shipment_fulfillment_private_mismatch: messageKeys.validation.shipmentFulfillmentAccountContextMismatch,
        shipment_fulfillment_account_not_found: messageKeys.validation.shipmentFulfillmentAccountNotFound,
        shipment_fulfillment_account_not_logistics: messageKeys.validation.shipmentFulfillmentAccountNotLogistics,
        shipment_fulfillment_account_context_mismatch: messageKeys.validation.shipmentFulfillmentAccountContextMismatch,
        shipment_member_default_ship_from_city_required: messageKeys.validation.shipmentMemberDefaultShipFromCityRequired,
        shipment_member_default_ship_from_city_invalid_or_inactive: messageKeys.validation.shipmentMemberDefaultShipFromCityInvalidOrInactive,
        shipment_from_city_context_mismatch: messageKeys.validation.shipmentFromCityContextMismatch,
        shipment_from_city_not_found: messageKeys.validation.shipmentFromCityNotFound,
        shipment_from_city_not_city: messageKeys.validation.shipmentFromCityNotCity,
        shipment_from_city_not_active: messageKeys.validation.shipmentFromCityNotActive,
        shipment_to_city_not_found: messageKeys.validation.shipmentToCityNotFound,
        shipment_to_city_not_city: messageKeys.validation.shipmentToCityNotCity,
        shipment_to_city_not_active: messageKeys.validation.shipmentToCityNotActive,
        shipment_coverage_ship_from_not_allowed: messageKeys.validation.shipmentCoverageShipFromNotAllowed,
        shipment_coverage_deliver_to_not_allowed: messageKeys.validation.shipmentCoverageDeliverToNotAllowed,
        shipment_fulfillment_type_invalid: messageKeys.validation.shipmentFulfillmentTypeInvalid,
        shipment_legacy_lifecycle_unsupported: messageKeys.validation.shipmentLegacyLifecycleUnsupported,
        shipment_logistics_fulfillment_type_must_be_network: messageKeys.validation.shipmentLogisticsFulfillmentTypeMustBeNetwork,
        shipment_logistics_fulfillment_account_mismatch: messageKeys.validation.shipmentLogisticsFulfillmentAccountMismatch,
        shipment_logistics_owner_account_mismatch: messageKeys.validation.shipmentLogisticsOwnerAccountMismatch,
        shipment_logistics_owner_account_required: messageKeys.validation.shipmentLogisticsOwnerAccountRequired,
        shipment_logistics_owner_account_not_found: messageKeys.validation.shipmentLogisticsOwnerAccountNotFound,
        shipment_logistics_owner_account_not_customer: messageKeys.validation.shipmentLogisticsOwnerAccountNotCustomer,
        shipment_fulfillment_account_required: messageKeys.validation.shipmentFulfillmentAccountRequired,
        shipment_operator_account_not_configured: messageKeys.validation.shipmentOperatorAccountNotConfigured,
        shipment_customer_fulfillment_account_not_allowed: messageKeys.validation.shipmentCustomerFulfillmentAccountNotAllowed,
        operator_settings_not_configured: messageKeys.validation.operatorSettingsNotConfigured,
        operator_settings_inactive: messageKeys.validation.operatorSettingsInactive,
        operator_settings_operator_account_invalid: messageKeys.validation.operatorSettingsOperatorAccountInvalid,
        operator_settings_preferred_logistics_partner_invalid: messageKeys.validation.operatorSettingsPreferredLogisticsPartnerInvalid,
        operator_settings_preferred_logistics_partner_inactive: messageKeys.validation.operatorSettingsPreferredLogisticsPartnerInactive,
        shipment_current_status_invalid: messageKeys.validation.shipmentCurrentStatusInvalid,
        shipment_current_holder_invalid: messageKeys.validation.shipmentCurrentHolderInvalid,
        shipment_package_type_not_found: messageKeys.validation.shipmentPackageTypeNotFound,
        shipment_package_type_inactive: messageKeys.validation.shipmentPackageTypeInactive,
        shipment_pickup_location_required: messageKeys.validation.shipmentPickupLocationRequired,
        shipment_pickup_location_not_found: messageKeys.validation.shipmentPickupLocationNotFound,
        shipment_pickup_location_account_mismatch: messageKeys.validation.shipmentPickupLocationAccountMismatch,
        shipment_pickup_location_inactive: messageKeys.validation.shipmentPickupLocationInactive,
        shipment_pickup_location_city_mismatch: messageKeys.validation.shipmentPickupLocationCityMismatch,
        shipment_sender_account_not_found: messageKeys.validation.shipmentSenderAccountNotFound,
        shipment_sender_account_required_for_location: messageKeys.validation.shipmentSenderAccountRequiredForLocation,
        shipment_sender_location_not_found: messageKeys.validation.shipmentSenderLocationNotFound,
        shipment_sender_location_inactive: messageKeys.validation.shipmentSenderLocationInactive,
        shipment_sender_location_account_mismatch: messageKeys.validation.shipmentSenderLocationAccountMismatch,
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
        shipment_tracking_generation_failed: messageKeys.validation.shipmentTrackingGenerationFailed,
        shipment_operation_failed: messageKeys.validation.shipmentOperationFailed,
        shipment_transfer_confirmation_method_invalid: messageKeys.validation.shipmentTransferConfirmationMethodInvalid,
        shipment_transfer_current_holder_mismatch: messageKeys.validation.shipmentTransferCurrentHolderMismatch,
        shipment_transfer_from_holder_mismatch: messageKeys.validation.shipmentTransferFromHolderMismatch,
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
        shipment_pickup_from_sender_location_not_found: messageKeys.validation.shipmentPickupFromSenderLocationNotFound,
        shipment_pickup_from_sender_location_inactive: messageKeys.validation.shipmentPickupFromSenderLocationInactive,
        shipment_pickup_from_sender_location_account_mismatch: messageKeys.validation.shipmentPickupFromSenderLocationAccountMismatch,
        shipment_pickup_from_sender_driver_not_found: messageKeys.validation.shipmentPickupFromSenderDriverNotFound,
        shipment_pickup_from_sender_not_in_created_status: messageKeys.validation.shipmentPickupFromSenderNotInCreatedStatus,
        shipment_receive_at_location_not_in_transit: messageKeys.validation.shipmentReceiveAtLocationNotInTransit,
        shipment_receive_at_location_holder_not_driver: messageKeys.validation.shipmentReceiveAtLocationHolderNotDriver,
        shipment_receive_at_location_location_not_found: messageKeys.validation.shipmentReceiveAtLocationLocationNotFound,
        shipment_receive_at_location_location_inactive: messageKeys.validation.shipmentReceiveAtLocationLocationInactive,
        shipment_receive_at_location_location_account_mismatch: messageKeys.validation.shipmentReceiveAtLocationLocationAccountMismatch,
        shipment_handover_to_account_not_in_transit: messageKeys.validation.shipmentHandoverToAccountNotInTransit,
        shipment_handover_to_account_holder_not_location: messageKeys.validation.shipmentHandoverToAccountHolderNotLocation,
        shipment_handover_to_account_receiver_not_found: messageKeys.validation.shipmentHandoverToAccountReceiverNotFound,
        shipment_handover_to_account_receiver_inactive: messageKeys.validation.shipmentHandoverToAccountReceiverInactive,
        shipment_handover_to_account_receiver_same_as_holder: messageKeys.validation.shipmentHandoverToAccountReceiverSameAsHolder,
        shipment_handover_to_account_receiver_not_linked: messageKeys.validation.shipmentHandoverToAccountReceiverNotLinked,
        shipment_dispatch_to_driver_not_in_in_transit_status: messageKeys.validation.shipmentDispatchToDriverNotInInTransitStatus,
        shipment_dispatch_to_driver_holder_not_location: messageKeys.validation.shipmentDispatchToDriverHolderNotLocation,
        shipment_dispatch_to_driver_confirmation_method_required: messageKeys.validation.shipmentDispatchToDriverConfirmationMethodRequired,
        shipment_dispatch_to_driver_override_reason_required: messageKeys.validation.shipmentDispatchToDriverOverrideReasonRequired,
        shipment_dispatch_to_driver_driver_not_found: messageKeys.validation.shipmentDispatchToDriverDriverNotFound,
        shipment_deliver_to_recipient_not_in_in_transit_status: messageKeys.validation.shipmentDeliverToRecipientNotInInTransitStatus,
        shipment_deliver_to_recipient_holder_not_driver: messageKeys.validation.shipmentDeliverToRecipientHolderNotDriver,
        shipment_deliver_to_recipient_delivery_type_not_to_address: messageKeys.validation.shipmentDeliverToRecipientDeliveryTypeNotToAddress,
        shipment_deliver_to_recipient_override_reason_required: messageKeys.validation.shipmentDeliverToRecipientOverrideReasonRequired,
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

function resolvePickupFromSenderErrorStatus(error) {
    if (error.message === 'shipment_not_found') {
        return 404;
    }

    if (
        error.message === 'shipment_holder_account_mismatch'
        || error.message === 'shipment_pickup_from_sender_location_account_mismatch'
    ) {
        return 403;
    }

    if (
        error.message === 'shipment_lifecycle_field_missing'
        || error.message === 'shipment_pickup_from_sender_not_in_created_status'
    ) {
        return 409;
    }

    return 400;
}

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

async function pickupFromSender(req, res) {
    try {
        const { id } = req.params;
        const { to_holder_type, to_location_id, to_user_id, confirmation_method, override_reason } = req.body;
        const initiated_by_user_id = req.user.user_id;

        const result = await shipmentsService.pickupFromSender(id, {
            to_holder_type,
            to_location_id,
            to_user_id,
            confirmation_method,
            override_reason,
            account: req.account,
            initiated_by_user_id,
        });

        return res.status(200).json({
            message_key: messageKeys.success.shipmentPickedUpFromSender,
            message: mapReadableMessage(messageKeys.success.shipmentPickedUpFromSender),
            data: {
                ...formatShipment(result.shipment),
                packages: formatPackages(result.packages),
            },
        });
    } catch (error) {
        return handleShipmentError(res, error, resolvePickupFromSenderErrorStatus(error));
    }
}

function resolveReceiveAtLocationErrorStatus(error) {
    if (error.message === 'shipment_not_found') {
        return 404;
    }

    if (
        error.message === 'shipment_holder_account_mismatch'
        || error.message === 'shipment_receive_at_location_location_account_mismatch'
    ) {
        return 403;
    }

    if (
        error.message === 'shipment_lifecycle_field_missing'
        || error.message === 'shipment_receive_at_location_not_in_transit'
        || error.message === 'shipment_receive_at_location_holder_not_driver'
    ) {
        return 409;
    }

    return 400;
}

async function receiveAtLocation(req, res) {
    try {
        const { id } = req.params;
        const { to_location_id, confirmation_method, override_reason } = req.body;
        const initiated_by_user_id = req.user.user_id;

        const result = await shipmentsService.receiveAtLocation(id, {
            to_location_id,
            confirmation_method,
            override_reason,
            account: req.account,
            initiated_by_user_id,
        });

        return res.status(200).json({
            message_key: messageKeys.success.shipmentReceivedAtLocation,
            message: mapReadableMessage(messageKeys.success.shipmentReceivedAtLocation),
            data: {
                ...formatShipment(result.shipment),
                packages: formatPackages(result.packages),
            },
        });
    } catch (error) {
        return handleShipmentError(res, error, resolveReceiveAtLocationErrorStatus(error));
    }
}

function resolveHandoverToAccountErrorStatus(error) {
    if (error.message === 'shipment_not_found') {
        return 404;
    }

    if (
        error.message === 'shipment_holder_account_mismatch'
        || error.message === 'shipment_handover_to_account_receiver_same_as_holder'
        || error.message === 'shipment_handover_to_account_receiver_not_linked'
    ) {
        return 403;
    }

    if (
        error.message === 'shipment_lifecycle_field_missing'
        || error.message === 'shipment_handover_to_account_not_in_transit'
        || error.message === 'shipment_handover_to_account_holder_not_location'
    ) {
        return 409;
    }

    return 400;
}

async function handoverToAccount(req, res) {
    try {
        const { id } = req.params;
        const { to_account_id, confirmation_method, override_reason } = req.body;
        const initiated_by_user_id = req.user.user_id;

        const result = await shipmentsService.handoverToAccount(id, {
            to_account_id,
            confirmation_method,
            override_reason,
            account: req.account,
            initiated_by_user_id,
        });

        return res.status(200).json({
            message_key: messageKeys.success.shipmentHandedOverToAccount,
            message: mapReadableMessage(messageKeys.success.shipmentHandedOverToAccount),
            data: {
                ...formatShipment(result.shipment),
                packages: formatPackages(result.packages),
            },
        });
    } catch (error) {
        return handleShipmentError(res, error, resolveHandoverToAccountErrorStatus(error));
    }
}

function resolveDispatchToDriverErrorStatus(error) {
    if (error.message === 'shipment_not_found') {
        return 404;
    }

    if (error.message === 'shipment_holder_account_mismatch') {
        return 403;
    }

    if (
        error.message === 'shipment_lifecycle_field_missing'
        || error.message === 'shipment_dispatch_to_driver_not_in_in_transit_status'
        || error.message === 'shipment_dispatch_to_driver_holder_not_location'
    ) {
        return 409;
    }

    return 400;
}

async function dispatchToDriver(req, res) {
    try {
        const { id } = req.params;
        const { to_user_id, confirmation_method, override_reason } = req.body;
        const initiated_by_user_id = req.user.user_id;

        const result = await shipmentsService.dispatchToDriver(id, {
            to_user_id,
            confirmation_method,
            override_reason,
            account: req.account,
            initiated_by_user_id,
        });

        return res.status(200).json({
            message_key: messageKeys.success.shipmentDispatchedToDriver,
            message: mapReadableMessage(messageKeys.success.shipmentDispatchedToDriver),
            data: {
                ...formatShipment(result.shipment),
                packages: formatPackages(result.packages),
            },
        });
    } catch (error) {
        return handleShipmentError(res, error, resolveDispatchToDriverErrorStatus(error));
    }
}

function resolveDeliverToRecipientErrorStatus(error) {
    if (error.message === 'shipment_not_found') {
        return 404;
    }

    if (error.message === 'shipment_holder_account_mismatch') {
        return 403;
    }

    if (
        error.message === 'shipment_lifecycle_field_missing'
        || error.message === 'shipment_deliver_to_recipient_not_in_in_transit_status'
        || error.message === 'shipment_deliver_to_recipient_holder_not_driver'
        || error.message === 'shipment_deliver_to_recipient_delivery_type_not_to_address'
    ) {
        return 409;
    }

    return 400;
}

async function deliverToRecipient(req, res) {
    try {
        const { id } = req.params;
        const { confirmation_method, proof_ref, override_reason } = req.body;
        const initiated_by_user_id = req.user.user_id;

        const result = await shipmentsService.deliverToRecipient(id, {
            confirmation_method,
            proof_ref,
            override_reason,
            account: req.account,
            initiated_by_user_id,
        });

        return res.status(200).json({
            message_key: messageKeys.success.shipmentDeliveredToRecipient,
            message: mapReadableMessage(messageKeys.success.shipmentDeliveredToRecipient),
            data: {
                ...formatShipment(result.shipment),
                packages: formatPackages(result.packages),
            },
        });
    } catch (error) {
        return handleShipmentError(res, error, resolveDeliverToRecipientErrorStatus(error));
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

        if (error.message === 'shipment_fulfillment_account_context_mismatch') {
            return handleShipmentError(res, error, 403);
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

async function getShipmentByTrackingId(req, res) {
    try {
        const { tracking_id } = req.params;
        const locale = resolveLocale(req);
        const result = await shipmentsService.getShipmentByTrackingId(tracking_id, { locale });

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

async function getShipmentScannerResultByTrackingId(req, res) {
    try {
        const { tracking_id } = req.params;
        const locale = resolveLocale(req);
        const result = await shipmentsService.getShipmentByTrackingId(tracking_id, { locale });

        if (!result) {
            return res.status(404).json({
                message_key: messageKeys.validation.shipmentNotFound,
                message: mapReadableMessage(messageKeys.validation.shipmentNotFound, locale),
            });
        }

        const action = shipmentsService.resolveScannerAction(result, {
            account: req.account,
            user: req.user,
            userRoles: req.userRoles,
            activeMembership: req.activeMembership,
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

const SCANNER_ACTION_LABEL_KEYS = {
    'shipment.pickup_from_sender': {
        labelKey: messageKeys.scannerAction.pickupFromSenderLabel,
    },
};

function buildScannerActionEnvelope(action, locale) {
    const labels = SCANNER_ACTION_LABEL_KEYS[action.key] || {};

    return {
        key: action.key,
        label: labels.labelKey ? mapReadableMessage(labels.labelKey, locale) : '',
        screen: action.screen,
        method: action.method,
        endpoint: action.endpoint,
    };
}

function buildScannerActionShipment(result, locale) {
    const { shipment, packages, holder_display_name } = result;

    const payload = {
        id: String(shipment._id),
        tracking_id: shipment.tracking_id,
        from_city: shipment.from_city_name
            || mapReadableMessage(messageKeys.shipmentView.originUnavailable, locale),
        to_city: shipment.to_city_name
            || mapReadableMessage(messageKeys.shipmentView.destinationUnavailable, locale),
        package_count: shipment.package_count,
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

    const activeAccountId = String(account._id);
    const candidates = [
        shipment.owner_account_id,
        shipment.fulfillment_account_id,
        shipment.operator_account_id,
        shipment.current_holder && shipment.current_holder.account_id,
    ];

    const linked = candidates.some((value) => {
        if (value === null || value === undefined) {
            return false;
        }

        return String(value) === activeAccountId;
    });

    if (linked) {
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

const SHIPMENT_STATUS_KEYS = {
    created: { key: 'shipment.status.created', messageKey: messageKeys.shipmentView.statusCreated },
    ready_for_pickup: { key: 'shipment.status.ready_for_pickup', messageKey: messageKeys.shipmentView.statusReadyForPickup },
    in_transit: { key: 'shipment.status.in_transit', messageKey: messageKeys.shipmentView.statusInTransit },
    out_for_delivery: { key: 'shipment.status.out_for_delivery', messageKey: messageKeys.shipmentView.statusOutForDelivery },
    delivery_failed: { key: 'shipment.status.delivery_failed', messageKey: messageKeys.shipmentView.statusDeliveryFailed },
    delivered: { key: 'shipment.status.delivered', messageKey: messageKeys.shipmentView.statusDelivered },
    returning: { key: 'shipment.status.returning', messageKey: messageKeys.shipmentView.statusReturning },
    returned: { key: 'shipment.status.returned', messageKey: messageKeys.shipmentView.statusReturned },
    cancelled: { key: 'shipment.status.cancelled', messageKey: messageKeys.shipmentView.statusCancelled },
};

const COMPLETED_STATUSES = new Set(['delivered', 'returned', 'cancelled']);

function formatShipmentStatus(status, locale) {
    const raw = status ? String(status) : '';
    const entry = SHIPMENT_STATUS_KEYS[raw];
    if (entry) {
        return { key: entry.key, label: mapReadableMessage(entry.messageKey, locale) };
    }
    return {
        key: 'shipment.status.unavailable',
        label: mapReadableMessage(messageKeys.shipmentView.statusUnavailable, locale),
    };
}

const HOLDER_TYPE_KEYS = {
    account: { key: 'holder.account', messageKey: messageKeys.shipmentView.holderAccount },
    location: { key: 'holder.location', messageKey: messageKeys.shipmentView.holderLocation },
    driver: { key: 'holder.driver', messageKey: messageKeys.shipmentView.holderDriver },
    branch: { key: 'holder.branch', messageKey: messageKeys.shipmentView.holderBranch },
    operations: { key: 'holder.operations', messageKey: messageKeys.shipmentView.holderOperations },
    recipient: { key: 'holder.recipient', messageKey: messageKeys.shipmentView.holderRecipient },
};

function formatHolderTypeDisplayValue(rawType, locale) {
    const value = HOLDER_TYPE_KEYS[rawType] || HOLDER_TYPE_KEYS.account;
    return { key: value.key, label: mapReadableMessage(value.messageKey, locale) };
}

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

const DELIVERY_TYPE_KEYS = {
    to_address: { key: 'shipment.delivery_type.to_address', messageKey: messageKeys.shipmentView.deliveryTypeToAddress },
    pickup_location: { key: 'shipment.delivery_type.pickup_location', messageKey: messageKeys.shipmentView.deliveryTypePickupLocation },
};

function formatDeliveryType(value, locale) {
    const raw = value ? String(value) : '';
    const entry = DELIVERY_TYPE_KEYS[raw];
    if (!entry) {
        return undefined;
    }
    return { key: entry.key, label: mapReadableMessage(entry.messageKey, locale) };
}

const TIMELINE_MILESTONES = [
    { key: 'created', messageKey: messageKeys.shipmentView.timelineCreated },
    { key: 'picked_up_or_received', messageKey: messageKeys.shipmentView.timelinePickedUpOrReceived },
    { key: 'in_transit', messageKey: messageKeys.shipmentView.timelineInTransit },
    { key: 'out_for_delivery', messageKey: messageKeys.shipmentView.timelineOutForDelivery },
    { key: 'delivered', messageKey: messageKeys.shipmentView.timelineDelivered },
];

const STATUS_TO_TIMELINE_INDEX = {
    created: 0,
    ready_for_pickup: 1,
    in_transit: 2,
    out_for_delivery: 3,
    delivery_failed: 3,
    returning: 2,
    delivered: 4,
    returned: 4,
    cancelled: -1,
};

function buildShipmentTimeline(shipment, locale) {
    const status = String(shipment.current_status || '');
    const currentIdx = Object.prototype.hasOwnProperty.call(STATUS_TO_TIMELINE_INDEX, status)
        ? STATUS_TO_TIMELINE_INDEX[status]
        : -1;

    const createdAt = shipment.created_at ? new Date(shipment.created_at).toISOString() : undefined;
    const lastTransferAt = shipment.last_transfer_at
        ? new Date(shipment.last_transfer_at).toISOString()
        : undefined;

    return TIMELINE_MILESTONES.map((milestone, index) => {
        let entryStatus;
        if (status === 'cancelled') {
            // Cancelled: only the creation milestone is truthful; do not mark
            // a current step. Remaining milestones are pending.
            entryStatus = index === 0 ? 'completed' : 'pending';
        } else if (currentIdx === -1) {
            entryStatus = 'pending';
        } else if (index < currentIdx) {
            entryStatus = 'completed';
        } else if (index === currentIdx) {
            entryStatus = 'current';
        } else {
            entryStatus = 'pending';
        }

        const entry = {
            key: milestone.key,
            label: mapReadableMessage(milestone.messageKey, locale),
            status: entryStatus,
        };

        if (milestone.key === 'created' && createdAt) {
            entry.timestamp = createdAt;
        } else if (entryStatus === 'current' && lastTransferAt) {
            entry.timestamp = lastTransferAt;
        }

        return entry;
    });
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

function formatCurrentHolder(holder, locale, displayName) {
    if (!holder) {
        return undefined;
    }

    const allowedTypes = new Set(['driver', 'branch', 'operations', 'account', 'location', 'recipient']);
    const rawType = String(holder.holder_type || '');
    const normalized = allowedTypes.has(rawType) ? rawType : 'account';

    const result = { type: formatHolderTypeDisplayValue(normalized, locale) };
    if (typeof displayName === 'string' && displayName.trim()) {
        result.display_name = displayName.trim();
    }
    return result;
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

function buildBaseShipmentView(shipment, locale) {
    return {
        tracking_id: shipment.tracking_id,
        current_status: formatShipmentStatus(shipment.current_status, locale),
        from_city: shipment.from_city_name
            || mapReadableMessage(messageKeys.shipmentView.originUnavailable, locale),
        to_city: shipment.to_city_name
            || mapReadableMessage(messageKeys.shipmentView.destinationUnavailable, locale),
        package_count: shipment.package_count,
        timeline: buildShipmentTimeline(shipment, locale),
    };
}

// Package statuses are mirrored from shipment custody states. Anything
// outside this allowlist is omitted to avoid leaking raw system text as a
// user-facing label.
const PACKAGE_STATUS_KEYS = {
    created: messageKeys.shipmentView.statusCreated,
    ready_for_pickup: messageKeys.shipmentView.statusReadyForPickup,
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

function buildContextSection(shipment, packages, locale, holderDisplayName) {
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

    const holder = formatCurrentHolder(shipment.current_holder, locale, holderDisplayName);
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

function formatShipmentView(result, account, locale) {
    const { shipment, packages, holder_display_name } = result;
    const visibility = isShipmentContextVisibleToActiveAccount(shipment, account)
        ? 'context'
        : 'base';

    const base = buildBaseShipmentView(shipment, locale);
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

async function listShipments(req, res) {
    try {
        const result = await shipmentsService.listShipments(req.query);

        return res.status(200).json({
            message_key: messageKeys.success.shipmentsFetched,
            message: mapReadableMessage(messageKeys.success.shipmentsFetched),
            data: result.items.map((shipment) => ({
                id: shipment._id,
                tracking_id: shipment.tracking_id,
                package_count: shipment.package_count,
                current_status: shipment.current_status || null,
                current_holder: shipment.current_holder || null,
                active_assignment: shipment.active_assignment || null,
                fulfillment_type: shipment.fulfillment_type || null,
                fulfillment_account_id: shipment.fulfillment_account_id || null,
                owner_account_id: shipment.owner_account_id || null,
                operator_account_id: shipment.operator_account_id || null,
                pickup_location_id: shipment.pickup_location_id || null,
                status_reason_code: shipment.status_reason_code || null,
                last_transfer_at: shipment.last_transfer_at || null,
                from_city_id: shipment.from_city_id,
                to_city_id: shipment.to_city_id,
                created_at: shipment.created_at,
            })),
            pagination: result.pagination,
        });
    } catch (error) {
        return handleShipmentError(res, error, 400);
    }
}

module.exports = {
    createShipment,
    assignShipment,
    unassignShipment,
    pickupFromSender,
    receiveAtLocation,
    handoverToAccount,
    dispatchToDriver,
    deliverToRecipient,
    generateLabels,
    getShipmentById,
    getShipmentByTrackingId,
    getShipmentScannerResultByTrackingId,
    listShipments,
};
