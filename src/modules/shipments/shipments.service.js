const shipmentsRepository = require('./shipments.repository');
const shipmentPackagesRepository = require('../shipment_packages/shipment_packages.repository');
const userRolesRepository = require('../user_roles/user_roles.repository');
const shipmentsLabelsService = require('./shipments.service.labels');
const shipmentsReadService = require('./shipments.service.read');
const shipmentsCreateService = require('./shipments.service.create');
const shipmentsLifecycleEligibility = require('./lifecycle/shipments.service.lifecycle.eligibility');
const shipmentsLifecycleNextAction = require('./lifecycle/shipments.service.lifecycle.next_action');
const shipmentsLifecycleScanner = require('./lifecycle/shipments.service.lifecycle.scanner');
const shipmentsLifecycleDeliveryRuns = require('./lifecycle/shipments.service.lifecycle.delivery_runs');
const shipmentsLifecycleWorkspace = require('./lifecycle/shipments.service.lifecycle.workspace');
const shipmentsWorkspaceLogistics = require('./workspace/shipments.workspace.logistics');
const shipmentsLifecycleActions = require('./lifecycle/shipments.service.lifecycle.actions');
const shipmentsLifecycleEvents = require('./lifecycle/shipments.service.lifecycle.events');
const {
    recordShipmentEvent,
    deriveConfirmationState,
    actorMatchesHolder,
    activeActorIsReceivingSide,
} = shipmentsLifecycleEvents;
const {
    loadDriverConfirmDeliveryRunGate,
    loadPostCustodyConfirmDeliveryDriverRunGate,
    performStartDeliveryRunAction,
} = shipmentsLifecycleDeliveryRuns;
const { getDriverWorkspace } = shipmentsLifecycleWorkspace;
const { getLogisticsWorkspace } = shipmentsWorkspaceLogistics;
const {
    rejectIfActionPayloadHasFields,
    performPickupAction,
    performReceiveFromAccountAction,
    performTransferToAccountAction,
    performTransferToPartnerAction,
    performTransferToLocationAction,
    performReportDeliveredAction,
    performReportHandoverAction,
    performDispatchToDriverAction,
    performTakeCustodyAction,
    performOriginLastMileHandoffAction,
    performConfirmDeliveryAction,
    performConfirmCollectionAction,
} = shipmentsLifecycleActions;
const {
    isStartDeliveryRunShipmentEligible,
    resolvePickupFromSenderControllingAccount,
    START_DELIVERY_RUN_SKIP_REASONS,
} = shipmentsLifecycleEligibility;
const { resolveShipmentNextAction } = shipmentsLifecycleNextAction;
const { resolveScannerAction } = shipmentsLifecycleScanner;
const TERMINAL_ASSIGNMENT_STATUSES = new Set(['delivered', 'returned', 'cancelled']);

function requireAssignableShipment(shipment) {
    if (!shipment) {
        throw new Error('shipment_not_found');
    }

    if (!shipment.current_status || !shipment.current_holder) {
        throw new Error('shipment_lifecycle_field_missing');
    }
}

function requireControllingAccountMatch(shipment, account) {
    const holderAccountId = shipment.current_holder?.account_id ? String(shipment.current_holder.account_id) : null;

    if (!account?._id || !holderAccountId || holderAccountId !== String(account._id)) {
        throw new Error('shipment_holder_account_mismatch');
    }

    return holderAccountId;
}

// Receive-at-location controlling-account resolution.
//
// Default rule: current holder driver's account must equal active account.
//
// Narrow claim exception: an unrelated active operator/logistics account may
// take first ownership of a network + request_pickup shipment when the package
// is currently with a driver. This supports the real-world flow where a
// customer-side driver delivers the package to a logistics/operator facility
// that was not previously linked to the shipment.
function resolveReceiveAtLocationControllingAccount(shipment, account) {
    const activeAccountId = account?._id ? String(account._id) : null;
    const holderAccountId = shipment.current_holder?.account_id ? String(shipment.current_holder.account_id) : null;

    if (activeAccountId && holderAccountId && holderAccountId === activeAccountId) {
        return holderAccountId;
    }

    const accountType = account?.account_type ? String(account.account_type) : '';
    const isClaimEligibleAccount = accountType === 'operator' || accountType === 'logistics';
    const isClaimEligibleShipment =
        String(shipment.fulfillment_type) === 'network'
        && String(shipment.handover_method) === 'request_pickup'
        && shipment.current_status === 'in_transit'
        && shipment.current_holder?.holder_type === 'driver';

    if (activeAccountId && isClaimEligibleAccount && isClaimEligibleShipment) {
        return activeAccountId;
    }

    throw new Error('shipment_holder_account_mismatch');
}

async function assignShipment(shipmentId, { driver_user_id, assignment_type, assigned_by, account }) {
    const shipment = await shipmentsRepository.findById(shipmentId);

    requireAssignableShipment(shipment);

    if (TERMINAL_ASSIGNMENT_STATUSES.has(shipment.current_status)) {
        throw new Error('shipment_terminal_not_assignable');
    }

    const controllingAccountId = requireControllingAccountMatch(shipment, account);

    const driverMembership = await userRolesRepository.findUserRole({
        user_id: driver_user_id,
        account_id: controllingAccountId,
        role: 'driver',
    });

    if (!driverMembership) {
        throw new Error('shipment_assignment_driver_invalid');
    }

    if (
        shipment.current_holder.holder_type === 'driver'
        && String(shipment.current_holder.user_id || '') !== String(driver_user_id)
    ) {
        throw new Error('shipment_driver_holder_mismatch');
    }

    const updatedShipment = await shipmentsRepository.updateShipmentAssignment(shipmentId, {
        driver_user_id,
        account_id: controllingAccountId,
        assignment_type,
        assigned_by,
        assigned_at: new Date(),
    });

    if (!updatedShipment) {
        throw new Error('shipment_not_found');
    }

    const packages = await shipmentPackagesRepository.findByShipmentId(updatedShipment._id);

    return { shipment: updatedShipment, packages };
}

async function unassignShipment(shipmentId, { account }) {
    const shipment = await shipmentsRepository.findById(shipmentId);

    requireAssignableShipment(shipment);
    requireControllingAccountMatch(shipment, account);

    const updatedShipment = await shipmentsRepository.updateShipmentAssignment(shipmentId, null);

    if (!updatedShipment) {
        throw new Error('shipment_not_found');
    }

    const packages = await shipmentPackagesRepository.findByShipmentId(updatedShipment._id);

    return { shipment: updatedShipment, packages };
}


module.exports = {
    createShipment: shipmentsCreateService.createShipment,
    generateLabels: shipmentsLabelsService.generateLabels,
    getShipmentById: shipmentsReadService.getShipmentById,
    getShipmentByTrackingId: shipmentsReadService.getShipmentByTrackingId,
    getShipmentViewById: shipmentsReadService.getShipmentViewById,
    // Shared routing-ref loader. Public so `shipments.service.labels.js`
    // can resolve it through the facade at call time without capturing a
    // partial export during the circular require created by the facade's
    // re-export of `generateLabels`.
    loadShipmentRoutingRefs: shipmentsReadService.loadShipmentRoutingRefs,
    assignShipment,
    unassignShipment,
    listShipments: shipmentsReadService.listShipments,
    resolveScannerAction,
    recordShipmentEvent,
    resolveShipmentNextAction,
    loadDriverConfirmDeliveryRunGate,
    loadPostCustodyConfirmDeliveryDriverRunGate,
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
    // Re-exported so the lifecycle delivery-runs module can reuse the
    // action-body guard through the facade. The helper itself lives with
    // the action handlers in `lifecycle/shipments.service.lifecycle.actions`.
    rejectIfActionPayloadHasFields,
    // Exposed for focused testing of the start-delivery-run fanout predicate.
    isStartDeliveryRunShipmentEligible,
    START_DELIVERY_RUN_SKIP_REASONS,
    // Exposed so focused tests can exercise the event-boundary
    // confirmation-state derivation rules directly. The functions
    // themselves live in `lifecycle/shipments.service.lifecycle.events`.
    deriveConfirmationState,
    actorMatchesHolder,
    activeActorIsReceivingSide,
    // exposed for focused testing of the pickup-from-sender / request_pickup
    // current-control rule (route_chain expected-receiver semantics).
    resolvePickupFromSenderControllingAccount,
    resolveCustomerOriginLocationContext: shipmentsCreateService.resolveCustomerOriginLocationContext,
};
