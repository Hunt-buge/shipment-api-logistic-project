const shipmentsService = require('./shipments.service');
const { messageKeys } = require('../../config/messageKeys');
const { mapReadableMessage } = require('../../utils/responseMessages');

function formatShipment(shipment) {
    return {
        id: shipment._id,
        tracking_id: shipment.tracking_id,
        sender: shipment.sender,
        recipient: shipment.recipient,
        from_city_id: shipment.from_city_id,
        to_city_id: shipment.to_city_id,
        delivery_type: shipment.delivery_type,
        handover_method: shipment.handover_method,
        branch_location_id: shipment.branch_location_id,
        area: shipment.area,
        address: shipment.address,
        package_type_id: shipment.package_type_id,
        package_count: shipment.package_count,
        is_cod: shipment.is_cod,
        cod_amount: shipment.cod_amount,
        unit_price: shipment.unit_price,
        total_amount: shipment.total_amount,
        logistics_account_id: shipment.logistics_account_id,
        reference_number: shipment.reference_number,
        status: shipment.status,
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
    const mapping = {
        shipment_created_by_invalid: messageKeys.validation.shipmentCreatedByInvalid,
        shipment_sender_phone_invalid: messageKeys.validation.phoneNumberInvalid,
        shipment_recipient_phone_invalid: messageKeys.validation.phoneNumberInvalid,
        shipment_cod_amount_invalid: messageKeys.validation.shipmentCodAmountInvalid,
        shipment_logistics_account_not_found: messageKeys.validation.shipmentLogisticsAccountNotFound,
        shipment_logistics_account_not_logistics: messageKeys.validation.shipmentLogisticsAccountNotLogistics,
        shipment_from_city_not_found: messageKeys.validation.shipmentFromCityNotFound,
        shipment_from_city_not_city: messageKeys.validation.shipmentFromCityNotCity,
        shipment_from_city_not_active: messageKeys.validation.shipmentFromCityNotActive,
        shipment_to_city_not_found: messageKeys.validation.shipmentToCityNotFound,
        shipment_to_city_not_city: messageKeys.validation.shipmentToCityNotCity,
        shipment_to_city_not_active: messageKeys.validation.shipmentToCityNotActive,
        shipment_coverage_ship_from_not_allowed: messageKeys.validation.shipmentCoverageShipFromNotAllowed,
        shipment_coverage_deliver_to_not_allowed: messageKeys.validation.shipmentCoverageDeliverToNotAllowed,
        shipment_package_type_not_found: messageKeys.validation.shipmentPackageTypeNotFound,
        shipment_package_type_inactive: messageKeys.validation.shipmentPackageTypeInactive,
        shipment_branch_location_not_found: messageKeys.validation.shipmentBranchLocationNotFound,
        shipment_branch_location_account_mismatch: messageKeys.validation.shipmentBranchLocationAccountMismatch,
        shipment_branch_location_inactive: messageKeys.validation.shipmentBranchLocationInactive,
        shipment_branch_location_city_mismatch: messageKeys.validation.shipmentBranchLocationCityMismatch,
        shipment_sender_account_not_found: messageKeys.validation.shipmentSenderAccountNotFound,
        shipment_sender_account_required_for_location: messageKeys.validation.shipmentSenderAccountRequiredForLocation,
        shipment_sender_location_not_found: messageKeys.validation.shipmentSenderLocationNotFound,
        shipment_sender_location_inactive: messageKeys.validation.shipmentSenderLocationInactive,
        shipment_sender_location_account_mismatch: messageKeys.validation.shipmentSenderLocationAccountMismatch,
        shipment_tracking_generation_failed: messageKeys.validation.shipmentTrackingGenerationFailed,
        shipment_operation_failed: messageKeys.validation.shipmentOperationFailed,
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

        const { shipment, packages } = await shipmentsService.createShipment(req.body, { created_by });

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
        const result = await shipmentsService.getShipmentByTrackingId(tracking_id);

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
                status: shipment.status,
                logistics_account_id: shipment.logistics_account_id,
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
    getShipmentById,
    getShipmentByTrackingId,
    listShipments,
};
