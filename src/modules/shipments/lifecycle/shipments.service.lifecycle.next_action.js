// Shipment detail-view next-action resolver.
//
// `resolveShipmentNextAction` returns at most one backend-derived
// action descriptor for the active actor on the active shipment.
// Per-action eligibility predicates live in
// `shipments.service.lifecycle.eligibility`; this module owns the
// cascade order and the descriptor shape only.

const { mapReadableMessage } = require('../../../utils/responseMessages');
const messageKeys = require('../../../config/messageKeys.shared.json');
const {
    normalizeActionDescriptor,
} = require('./shipments.service.lifecycle.action_descriptor');
const {
    hasShipmentStanding: hasAccountStanding,
} = require('../route_chain/shipments.route_chain.custody');
const {
    hasActiveDriverRoleInAccount,
    isDriverSelfHolder,
    isAwaitingPickupStatus,
    resolvePickupFromSenderControllingAccount,
    isReceiveFromAccountEligible,
    isReportDeliveredEligible,
    isRegularPartnerOutcomeReportEligible,
    isCurrentControllerReportDeliveredEligible,
    isReportHandoverEligible,
    isTransferToAccountEligible,
    isTransferToPartnerEligible,
    isDispatchToDriverEligibleAdmin,
    isDispatchToDriverEligibleDriver,
    resolveDriverPickupLabelKey,
    isTransferToLocationEligible,
    isConfirmDeliveryEligible,
    isConfirmCollectionEligible,
    isDriverHeldPreRunConfirmDeliveryShape,
} = require('./shipments.service.lifecycle.eligibility');

// =====================================================================
// Descriptor availability wrapper
// =====================================================================

// Detail `next_action` shares the canonical descriptor shape and
// availability defaults with the scanner envelope through the
// lifecycle-owned normalizer. Detail emits no scanner-routing
// metadata, so `screen` is not requested here. Mobile/portal render
// the descriptor verbatim and never re-derive availability from
// status / holder / run / account.
function withAvailabilityDefaults(descriptor) {
    return normalizeActionDescriptor(descriptor);
}

// =====================================================================
// Cascade
// =====================================================================

// Cascade order (the first per-step resolver to return a descriptor
// wins; `null` means none of the 10 steps applied):
//
//    1. pickup
//    2. receive_from_account
//    3. report_handover            (prior custodian advances a stuck chain)
//    4. report_delivered           (Path A / Path B / Path C — disjoint)
//    5. transfer_to_account
//    6. transfer_to_partner
//    7. transfer_to_location
//    8. dispatch_to_driver
//    9. confirm_delivery
//   10. confirm_collection
//
// Key disjointness invariants the order depends on:
//   - `receive_from_account` ranks above the report actions: the
//     receiver's preferred path is to confirm, not for a prior
//     custodian to escape-hatch.
//   - `report_handover` and `report_delivered` Path A both require
//     `!isCurrentControllingAccount`, and they are mutually exclusive
//     on the pending-downstream-hop clause (handover needs one;
//     report_delivered Path A needs none).
//   - The report-delivered cascade (Paths A/B/C) ranks above
//     `dispatch_to_driver` and `confirm_delivery` so admin/ops see
//     `Report Delivered` for current-controller shapes instead of the
//     driver-facing close vocabulary.
//   - `transfer_to_account` ranks above `transfer_to_partner` /
//     `transfer_to_location` / `dispatch_to_driver` only for valid
//     outbound handoff custody. A pending downstream account hop is
//     honored by `transfer_to_account` after driver pickup; account-
//     and location-held pickup-origin states intentionally fall
//     through to `dispatch_to_driver`.
//   - `dispatch_to_driver` is gated by `isDispatchPickupHolderState`
//     (account or location holder only), so it never collides with
//     the partner-handed or driver-held shapes upstream cascade steps
//     own.
//   - `confirm_delivery` and `confirm_collection` are status- AND
//     delivery_type-disjoint.
function resolveShipmentNextAction(args = {}) {
    return withAvailabilityDefaults(_resolveShipmentNextAction(args));
}

function _resolveShipmentNextAction({
    shipment,
    account,
    user,
    userRoles,
    activeMembership,
    // Pre-fetched read-only delivery-run gate for the driver-branch
    // confirm-delivery visibility rule. Computed by the controller via
    // `loadDriverConfirmDeliveryRunGate` when
    // `activeMembership.role === 'driver'`; otherwise undefined.
    confirmDeliveryDriverRunGate,
    // Request locale threaded through so backend-owned action labels
    // resolve via the shared message-key dictionary (Translation
    // Ownership Law 2). Defaults to English at the controller layer.
    locale,
} = {}) {
    if (!shipment || !account || !account._id) return null;
    if (!hasAccountStanding(shipment, account._id)) return null;

    const shipmentId = shipment._id ? String(shipment._id) : null;
    if (!shipmentId) return null;

    const role = activeMembership?.role;

    const pickup = resolvePickupNextAction({
        shipment, account, user, userRoles, role, shipmentId, locale,
    });
    if (pickup) return pickup;

    const receive = resolveReceiveFromAccountNextAction({ shipment, account, role, shipmentId, locale });
    if (receive) return receive;

    const handover = resolveReportHandoverNextAction({ shipment, account, role, shipmentId, locale });
    if (handover) return handover;

    const report = resolveReportDeliveredNextAction({ shipment, account, role, shipmentId, locale });
    if (report) return report;

    const transfer = resolveTransferToAccountNextAction({
        shipment, account, user, userRoles, role, shipmentId, locale,
    });
    if (transfer) return transfer;

    const partnerHandoff = resolveTransferToPartnerNextAction({
        shipment, account, user, userRoles, role, shipmentId, locale,
    });
    if (partnerHandoff) return partnerHandoff;

    const transferToLocation = resolveTransferToLocationNextAction({
        shipment, account, user, userRoles, role, shipmentId, locale,
    });
    if (transferToLocation) return transferToLocation;

    const dispatch = resolveDispatchToDriverNextAction({
        shipment, account, user, userRoles, role, shipmentId, locale,
    });
    if (dispatch) return dispatch;

    const confirmDelivery = resolveConfirmDeliveryNextAction({
        shipment,
        account,
        user,
        userRoles,
        role,
        shipmentId,
        confirmDeliveryDriverRunGate,
        locale,
    });
    if (confirmDelivery) return confirmDelivery;

    const confirmCollection = resolveConfirmCollectionNextAction({
        shipment, account, role, shipmentId, locale,
    });
    if (confirmCollection) return confirmCollection;

    return null;
}

// =====================================================================
// Per-action resolvers (in cascade order)
// =====================================================================

// 1. pickup
function resolvePickupNextAction({ shipment, account, user, userRoles, role, shipmentId, locale }) {
    if (!isAwaitingPickupStatus(shipment)) return null;

    let controllingAccountId;
    try {
        controllingAccountId = resolvePickupFromSenderControllingAccount(shipment, account);
    } catch (_) {
        return null;
    }
    if (!controllingAccountId) return null;

    const endpoint = `/shipments/${shipmentId}/actions/pickup`;

    if (role === 'admin' || role === 'operations') {
        return {
            key: 'pickup',
            label: mapReadableMessage(messageKeys.shipmentAction.recordPickup, locale),
            endpoint,
            method: 'POST',
            requires: [
                {
                    key: 'driver_user_id',
                    type: 'driver_select',
                    label: mapReadableMessage(messageKeys.shipmentAction.pickedUpBy, locale),
                    required: true,
                },
            ],
        };
    }

    if (role === 'driver') {
        if (!user || !user.user_id) return null;
        if (!hasActiveDriverRoleInAccount(userRoles, user.user_id, controllingAccountId)) {
            return null;
        }
        return {
            key: 'pickup',
            label: mapReadableMessage(messageKeys.shipmentAction.confirmPickup, locale),
            endpoint,
            method: 'POST',
            requires: [],
        };
    }

    return null;
}

// 2. receive_from_account — admin/operations only (driver receive
// flow is deferred; driver physical actions remain backend-authorized).
function resolveReceiveFromAccountNextAction({ shipment, account, role, shipmentId, locale }) {
    if (role !== 'admin' && role !== 'operations') return null;
    if (!isReceiveFromAccountEligible(shipment, account._id)) return null;

    return {
        key: 'receive_from_account',
        label: mapReadableMessage(messageKeys.shipmentAction.confirmReceipt, locale),
        endpoint: `/shipments/${shipmentId}/actions/receive-from-account`,
        method: 'POST',
        requires: [],
    };
}

// 3. report_handover — admin/operations only. Prior accepted custodian
// advances the chain past a stuck receiver.
function resolveReportHandoverNextAction({ shipment, account, role, shipmentId, locale }) {
    if (role !== 'admin' && role !== 'operations') return null;
    if (!isReportHandoverEligible(shipment, account._id)) return null;

    return {
        key: 'report_handover',
        label: mapReadableMessage(messageKeys.shipmentAction.reportHandover, locale),
        endpoint: `/shipments/${shipmentId}/actions/report-handover`,
        method: 'POST',
        requires: [],
    };
}

// 4. report_delivered — admin/operations only. Three structurally
// disjoint paths share the same key/endpoint:
//   - Path A: prior-custodian escape hatch after a stuck route.
//   - Path B: current controller reports an off-platform partner
//     outcome; label flips to `Report Collected` for
//     `collection_location`.
//   - Path C: current-controller to-address close-out from
//     `in_transit` or `out_for_delivery`.
// Mutual exclusion lives in the predicates themselves (see the
// comment blocks on `isRegularPartnerOutcomeReportEligible` and
// `isCurrentControllerReportDeliveredEligible`).
function resolveReportDeliveredNextAction({ shipment, account, role, shipmentId, locale }) {
    if (role !== 'admin' && role !== 'operations') return null;

    if (isReportDeliveredEligible(shipment, account._id)) {
        return {
            key: 'report_delivered',
            label: mapReadableMessage(messageKeys.shipmentAction.reportDelivered, locale),
            endpoint: `/shipments/${shipmentId}/actions/report-delivered`,
            method: 'POST',
            requires: [],
        };
    }

    if (isRegularPartnerOutcomeReportEligible(shipment, account._id)) {
        const labelKey = shipment.delivery_type === 'collection_location'
            ? messageKeys.shipmentAction.reportCollected
            : messageKeys.shipmentAction.reportDelivered;
        return {
            key: 'report_delivered',
            label: mapReadableMessage(labelKey, locale),
            endpoint: `/shipments/${shipmentId}/actions/report-delivered`,
            method: 'POST',
            requires: [],
        };
    }

    if (isCurrentControllerReportDeliveredEligible(shipment, account._id)) {
        return {
            key: 'report_delivered',
            label: mapReadableMessage(messageKeys.shipmentAction.reportDelivered, locale),
            endpoint: `/shipments/${shipmentId}/actions/report-delivered`,
            method: 'POST',
            requires: [],
        };
    }

    return null;
}

// 5. transfer_to_account — admin/ops always; driver only when current
// holder. Same label (`Report Handover` / `Confirm Handover`) and same
// key/endpoint as `transfer_to_partner` from the user's perspective.
function resolveTransferToAccountNextAction({ shipment, account, user, userRoles, role, shipmentId, locale }) {
    if (!isTransferToAccountEligible(shipment, account._id, { role })) return null;

    const endpoint = `/shipments/${shipmentId}/actions/transfer-to-account`;

    if (role === 'admin' || role === 'operations') {
        return {
            key: 'transfer_to_account',
            label: mapReadableMessage(messageKeys.shipmentAction.reportHandover, locale),
            endpoint,
            method: 'POST',
            requires: [],
        };
    }

    if (role === 'driver') {
        if (!isDriverSelfHolder(shipment, user, userRoles, account._id)) return null;
        return {
            key: 'transfer_to_account',
            label: mapReadableMessage(messageKeys.shipmentAction.confirmHandover, locale),
            endpoint,
            method: 'POST',
            requires: [],
        };
    }

    return null;
}

// 6. transfer_to_partner — off-platform partner handoff. Driver gate
// matches the scanner resolver so Scan and Track expose the same
// descriptor for the same actor + state (parity invariant).
function resolveTransferToPartnerNextAction({ shipment, account, user, userRoles, role, shipmentId, locale }) {
    if (!isTransferToPartnerEligible(shipment, account._id)) return null;

    const endpoint = `/shipments/${shipmentId}/actions/transfer-to-partner`;

    if (role === 'admin' || role === 'operations') {
        return {
            key: 'transfer_to_partner',
            label: mapReadableMessage(messageKeys.shipmentAction.reportHandover, locale),
            endpoint,
            method: 'POST',
            requires: [],
        };
    }

    if (role === 'driver') {
        if (!isDriverSelfHolder(shipment, user, userRoles, account._id)) return null;
        return {
            key: 'transfer_to_partner',
            label: mapReadableMessage(messageKeys.shipmentAction.confirmHandover, locale),
            endpoint,
            method: 'POST',
            requires: [],
        };
    }

    return null;
}

// 7. transfer_to_location — own-network warehouse / hub stop. Clients
// do not select a location at action time; the orchestrator derives
// `to_holder.location_id` from the route_chain's next location hop.
function resolveTransferToLocationNextAction({ shipment, account, user, userRoles, role, shipmentId, locale }) {
    if (!isTransferToLocationEligible(shipment, account._id)) return null;

    const endpoint = `/shipments/${shipmentId}/actions/transfer-to-location`;

    if (role === 'admin' || role === 'operations') {
        return {
            key: 'transfer_to_location',
            label: mapReadableMessage(messageKeys.shipmentAction.transferToLocation, locale),
            endpoint,
            method: 'POST',
            requires: [],
        };
    }

    if (role === 'driver') {
        if (!isDriverSelfHolder(shipment, user, userRoles, account._id)) return null;
        return {
            key: 'transfer_to_location',
            label: mapReadableMessage(messageKeys.shipmentAction.dropAtLocation, locale),
            endpoint,
            method: 'POST',
            requires: [],
        };
    }

    return null;
}

// 8. dispatch_to_driver — admin/ops dispatch a named driver; driver
// self-pickup uses the no-reliance path. Driver label flips between
// `Pick Up For Delivery` / `Pick Up For Dropoff` based on the
// canonical final-mile predicate.
function resolveDispatchToDriverNextAction({
    shipment, account, user, userRoles, role, shipmentId, locale,
}) {
    const endpoint = `/shipments/${shipmentId}/actions/dispatch-to-driver`;

    if (role === 'admin' || role === 'operations') {
        if (!isDispatchToDriverEligibleAdmin(shipment, account._id)) return null;
        return {
            key: 'dispatch_to_driver',
            label: mapReadableMessage(messageKeys.shipmentAction.dispatchToDriver, locale),
            endpoint,
            method: 'POST',
            requires: [
                {
                    key: 'driver_user_id',
                    type: 'driver_select',
                    label: mapReadableMessage(messageKeys.shipmentAction.dispatchTo, locale),
                    required: true,
                },
            ],
        };
    }

    if (role === 'driver') {
        if (!user || !user.user_id) return null;
        if (!isDispatchToDriverEligibleDriver(shipment, account._id, userRoles, user.user_id)) {
            return null;
        }
        const labelKey = resolveDriverPickupLabelKey(shipment);
        return {
            key: 'dispatch_to_driver',
            label: mapReadableMessage(labelKey, locale),
            endpoint,
            method: 'POST',
            requires: [],
        };
    }

    return null;
}

// 9. confirm_delivery — own-network to-address terminal step.
//
// Admin/ops branch: OFD-only, enabled descriptor.
//
// Driver branch is run-aware. The controller pre-fetches the gate via
// `loadDriverConfirmDeliveryRunGate`; the gate's cheap-check skip set
// (role, shape, holder, role-membership) ensures we only see a
// non-null gate when every other precondition already holds:
//   - gate absent ⇒ emit no descriptor.
//   - driver-held pre-run shape ⇒ disabled descriptor with the
//     start-delivery-run copy.
//   - OFD shape + gate.live === true ⇒ enabled descriptor.
//   - OFD shape + gate.live === false ⇒ disabled descriptor with the
//     gate-supplied `disabled_reason`. The orchestrator emits the
//     distinct `_run_required` / `_run_expired` errors on submit.
function resolveConfirmDeliveryNextAction({
    shipment,
    account,
    user,
    role,
    shipmentId,
    confirmDeliveryDriverRunGate,
    locale,
}) {
    const endpoint = `/shipments/${shipmentId}/actions/confirm-delivery`;

    if (role === 'admin' || role === 'operations') {
        if (!isConfirmDeliveryEligible(shipment, account._id)) return null;
        return {
            key: 'confirm_delivery',
            label: mapReadableMessage(messageKeys.shipmentAction.confirmDelivery, locale),
            endpoint,
            method: 'POST',
            requires: [],
        };
    }

    if (role === 'driver') {
        if (!user || !user.user_id) return null;

        const isOfdEligible = isConfirmDeliveryEligible(shipment, account._id);
        const isPreRunEligible = isDriverHeldPreRunConfirmDeliveryShape(
            shipment,
            account._id,
            user.user_id,
        );
        if (!isOfdEligible && !isPreRunEligible) return null;

        // Driver must be the current holder. The pre-run predicate
        // already enforces this; the explicit clause keeps OFD parity
        // and survives fixture drift.
        const holderUserId = shipment.current_holder?.user_id
            ? String(shipment.current_holder.user_id)
            : null;
        if (!holderUserId || holderUserId !== String(user.user_id)) return null;

        if (!confirmDeliveryDriverRunGate) return null;

        const baseDescriptor = {
            key: 'confirm_delivery',
            label: mapReadableMessage(messageKeys.shipmentAction.confirmDelivery, locale),
            endpoint,
            method: 'POST',
            requires: [],
        };

        if (isPreRunEligible) {
            return {
                ...baseDescriptor,
                enabled: false,
                disabled_reason: mapReadableMessage(
                    messageKeys.validation.shipmentConfirmDeliveryRunRequired,
                    locale,
                ),
            };
        }

        if (confirmDeliveryDriverRunGate.live === true) {
            return { ...baseDescriptor, enabled: true, disabled_reason: null };
        }

        return {
            ...baseDescriptor,
            enabled: false,
            disabled_reason: confirmDeliveryDriverRunGate.disabled_reason || null,
        };
    }

    return null;
}

// 10. confirm_collection — admin/operations only (drivers do not
// surface this action; collection-location close-out is owned by
// the controlling account).
function resolveConfirmCollectionNextAction({ shipment, account, role, shipmentId, locale }) {
    if (role !== 'admin' && role !== 'operations') return null;
    if (!isConfirmCollectionEligible(shipment, account._id)) return null;

    return {
        key: 'confirm_collection',
        label: mapReadableMessage(messageKeys.shipmentAction.confirmCollection, locale),
        endpoint: `/shipments/${shipmentId}/actions/confirm-collection`,
        method: 'POST',
        requires: [],
    };
}

module.exports = {
    resolveShipmentNextAction,
    withAvailabilityDefaults,
};
