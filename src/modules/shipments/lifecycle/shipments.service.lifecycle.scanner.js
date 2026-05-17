// Shipment scanner action resolver.
//
// The scanner-result endpoint
// (GET /shipments/by-tracking/:tracking_id/scanner-result) returns
// either a single backend-derived action descriptor or a read-only
// shipment_view fallback. This module owns the status-disjoint
// dispatcher and the per-action scanner descriptors; eligibility
// predicates come from `shipments.service.lifecycle.eligibility` so
// scanner preflight cannot drift from the detail / submit surfaces.
//
// Scanner is driver-only. The mobile envelope is informational — the
// action endpoint revalidates every check on submit.

const { mapReadableMessage } = require('../../../utils/responseMessages');
const messageKeys = require('../../../config/messageKeys.shared.json');
const {
    hasShipmentStanding: hasAccountStanding,
} = require('../route_chain/shipments.route_chain.custody');
const {
    hasActiveDriverRoleInAccount,
    isDriverSelfHolder,
    isAwaitingPickupStatus,
    resolvePickupFromSenderControllingAccount,
    isConfirmDeliveryEligible,
    isTransferToLocationEligible,
    isTransferToPartnerEligible,
    isTransferToAccountEligible,
    isDispatchToDriverEligibleDriver,
    isTakeOverDeliveryEligible,
    isOriginLastMileHandoffEligible,
    isDriverHeldPreRunConfirmDeliveryShape,
    resolveDriverPickupLabelKey,
} = require('./shipments.service.lifecycle.eligibility');

// =====================================================================
// Cascade
// =====================================================================

// Status-disjoint dispatcher. All scanner surfaces are driver-only.
//
//   - 'created'          → pickup
//   - 'in_transit'       → transfer_to_location → transfer_to_partner
//                          → transfer_to_account → dispatch_to_driver
//                          → origin_last_mile_handoff
//                          → confirm_delivery (driver-held pre-run
//                            disabled descriptor)
//   - 'out_for_delivery' → confirm_delivery (current-holder driver)
//                          → take_over_delivery (different driver in
//                            the same controlling account)
//                          → origin_last_mile_handoff (cross-account
//                            origin reclaim)
//
// `confirm_collection` is intentionally NOT exposed via scanner —
// collection-location collection is the admin/operations detail-view
// workflow.
//
// Within `in_transit`, the resolvers are predicate-safe by shape so
// the order does not affect correctness; the chosen order favors the
// most specific shape first. Within `out_for_delivery`, the three
// shapes are mutually exclusive by predicate.
function resolveScannerAction(result, context = {}) {
    const shipment = result && result.shipment ? result.shipment : null;
    if (!shipment) return null;

    const account = context.account;
    const user = context.user;
    const activeMembership = context.activeMembership;

    if (!account || !account._id) return null;
    if (!user || !user.user_id) return null;
    if (activeMembership?.role !== 'driver') return null;

    const status = shipment.current_status;
    if (isAwaitingPickupStatus(shipment)) {
        return resolveScannerPickupAction(result, context);
    }
    if (status === 'in_transit') {
        const transfer = resolveScannerTransferToLocationAction(result, context);
        if (transfer) return transfer;
        const partner = resolveScannerTransferToPartnerAction(result, context);
        if (partner) return partner;
        const accountHop = resolveScannerTransferToAccountAction(result, context);
        if (accountHop) return accountHop;
        const dispatch = resolveScannerDispatchToDriverAction(result, context);
        if (dispatch) return dispatch;
        const originHandoff = resolveScannerOriginLastMileHandoffAction(result, context);
        if (originHandoff) return originHandoff;
        return resolveScannerConfirmDeliveryAction(result, context);
    }
    if (status === 'out_for_delivery') {
        const confirm = resolveScannerConfirmDeliveryAction(result, context);
        if (confirm) return confirm;
        const takeover = resolveScannerTakeOverDeliveryAction(result, context);
        if (takeover) return takeover;
        return resolveScannerOriginLastMileHandoffAction(result, context);
    }
    return null;
}

// =====================================================================
// Per-action scanner resolvers (in cascade / status order)
// =====================================================================

// pickup — driver scans an `awaiting_pickup` shipment they are
// authorized to pick up under the default rule or the request_pickup
// exception.
function resolveScannerPickupAction(result, context) {
    const shipment = result.shipment;
    const account = context.account;
    const user = context.user;
    const userRoles = context.userRoles;
    const locale = context.locale;

    if (!isAwaitingPickupStatus(shipment)) return null;
    if (!hasAccountStanding(shipment, account._id)) return null;

    let controllingAccountId;
    try {
        controllingAccountId = resolvePickupFromSenderControllingAccount(shipment, account);
    } catch (_) {
        return null;
    }
    if (!controllingAccountId) return null;

    if (!hasActiveDriverRoleInAccount(userRoles, user.user_id, controllingAccountId)) {
        return null;
    }

    const shipmentId = shipment._id ? String(shipment._id) : null;
    if (!shipmentId) return null;

    return {
        key: 'pickup',
        label: mapReadableMessage(messageKeys.shipmentAction.confirmPickup, locale),
        screen: 'confirm',
        endpoint: `/shipments/${shipmentId}/actions/pickup`,
        method: 'POST',
    };
}

// transfer_to_location — driver scans an in-transit shipment whose
// next route step is a typed `location` hop. The action endpoint
// server-derives the receiving location from the route_chain; the
// scanner submits an empty body.
function resolveScannerTransferToLocationAction(result, context) {
    const shipment = result?.shipment;
    if (!shipment) return null;

    const account = context.account;
    const user = context.user;
    const userRoles = context.userRoles;
    const activeMembership = context.activeMembership;
    const locale = context.locale;

    if (activeMembership?.role !== 'driver') return null;
    if (!hasAccountStanding(shipment, account._id)) return null;
    if (!isTransferToLocationEligible(shipment, account._id)) return null;
    if (!isDriverSelfHolder(shipment, user, userRoles, account._id)) return null;

    const shipmentId = shipment._id ? String(shipment._id) : null;
    if (!shipmentId) return null;

    return {
        key: 'transfer_to_location',
        label: mapReadableMessage(messageKeys.shipmentAction.dropAtLocation, locale),
        screen: 'confirm',
        method: 'POST',
        endpoint: `/shipments/${shipmentId}/actions/transfer-to-location`,
    };
}

// transfer_to_partner — driver scans an in-transit shipment whose
// next route step is a typed `partner` hop. Same key/label/endpoint
// as the detail driver branch; parity invariant against
// `resolveTransferToPartnerNextAction`.
function resolveScannerTransferToPartnerAction(result, context) {
    const shipment = result?.shipment;
    if (!shipment) return null;

    const account = context.account;
    const user = context.user;
    const userRoles = context.userRoles;
    const activeMembership = context.activeMembership;
    const locale = context.locale;

    if (activeMembership?.role !== 'driver') return null;
    if (!hasAccountStanding(shipment, account._id)) return null;
    if (!isTransferToPartnerEligible(shipment, account._id)) return null;
    if (!isDriverSelfHolder(shipment, user, userRoles, account._id)) return null;

    const shipmentId = shipment._id ? String(shipment._id) : null;
    if (!shipmentId) return null;

    return {
        key: 'transfer_to_partner',
        label: mapReadableMessage(messageKeys.shipmentAction.confirmHandover, locale),
        screen: 'confirm',
        method: 'POST',
        endpoint: `/shipments/${shipmentId}/actions/transfer-to-partner`,
    };
}

// transfer_to_account — driver scans an in-transit shipment whose
// current holder is the authenticated driver and whose route has a
// pending downstream account hop. The action endpoint server-derives
// the receiver from the route_chain.
function resolveScannerTransferToAccountAction(result, context) {
    const shipment = result?.shipment;
    if (!shipment) return null;

    const account = context.account;
    const user = context.user;
    const userRoles = context.userRoles;
    const activeMembership = context.activeMembership;
    const locale = context.locale;

    if (activeMembership?.role !== 'driver') return null;
    if (!hasAccountStanding(shipment, account._id)) return null;
    if (!isTransferToAccountEligible(shipment, account._id, { role: 'driver' })) return null;
    if (!isDriverSelfHolder(shipment, user, userRoles, account._id)) return null;

    const shipmentId = shipment._id ? String(shipment._id) : null;
    if (!shipmentId) return null;

    return {
        key: 'transfer_to_account',
        label: mapReadableMessage(messageKeys.shipmentAction.confirmHandover, locale),
        screen: 'confirm',
        method: 'POST',
        endpoint: `/shipments/${shipmentId}/actions/transfer-to-account`,
    };
}

// dispatch_to_driver — driver self-pickup (the no-reliance path).
// Active hop's `received_at` is intentionally NOT required for the
// driver branch; the driver's authority is their active driver role
// on the controlling account.
function resolveScannerDispatchToDriverAction(result, context) {
    const shipment = result?.shipment;
    if (!shipment) return null;

    const account = context.account;
    const user = context.user;
    const userRoles = context.userRoles;
    const activeMembership = context.activeMembership;
    const locale = context.locale;

    if (activeMembership?.role !== 'driver') return null;
    if (!account || !account._id) return null;
    if (!user || !user.user_id) return null;
    if (!hasAccountStanding(shipment, account._id)) return null;
    if (!isDispatchToDriverEligibleDriver(
        shipment,
        account._id,
        userRoles,
        user.user_id,
    )) {
        return null;
    }

    const shipmentId = shipment._id ? String(shipment._id) : null;
    if (!shipmentId) return null;

    const labelKey = resolveDriverPickupLabelKey(shipment);
    return {
        key: 'dispatch_to_driver',
        label: mapReadableMessage(labelKey, locale),
        screen: 'confirm',
        method: 'POST',
        endpoint: `/shipments/${shipmentId}/actions/dispatch-to-driver`,
    };
}

// confirm_delivery — driver-held shipment closure. Two visibility
// shapes share one descriptor contract:
//
//   - OFD shape (`current_status === 'out_for_delivery'`): full
//     `isConfirmDeliveryEligible` predicate. Enabled with a live run;
//     disabled with the gate-supplied `disabled_reason` otherwise.
//   - Driver-held pre-run shape (`in_transit`): driver-held,
//     to-address, current controller, no downstream account hop, no
//     partner hop, no collection_location_id. Always disabled with
//     the start-delivery-run copy so Scan and Track render the same
//     gated CTA the workspace shows.
//
// Both shapes share key/label/endpoint/method/requires. Submit
// authority sits in `performConfirmDeliveryAction`, which rejects
// every non-OFD submit with
// `shipment_confirm_delivery_not_eligible`.
//
// If the run gate is absent (e.g. a unit-level call that did not
// pre-fetch), the safe default is to suppress — there is nothing to
// render disabled because we cannot prove the run is the only blocker.
function resolveScannerConfirmDeliveryAction(result, context) {
    const shipment = result?.shipment;
    if (!shipment) return null;

    const account = context.account;
    const user = context.user;
    const userRoles = context.userRoles;
    const activeMembership = context.activeMembership;
    const confirmDeliveryDriverRunGate = context.confirmDeliveryDriverRunGate;
    const locale = context.locale;

    if (activeMembership?.role !== 'driver') return null;
    if (!hasAccountStanding(shipment, account._id)) return null;

    const isOfdEligible = isConfirmDeliveryEligible(shipment, account._id);
    const isPreRunEligible = isDriverHeldPreRunConfirmDeliveryShape(
        shipment,
        account._id,
        user.user_id,
    );
    if (!isOfdEligible && !isPreRunEligible) return null;

    if (!isDriverSelfHolder(shipment, user, userRoles, account._id)) return null;

    if (!confirmDeliveryDriverRunGate) return null;

    const shipmentId = shipment._id ? String(shipment._id) : null;
    if (!shipmentId) return null;

    const baseDescriptor = {
        key: 'confirm_delivery',
        label: mapReadableMessage(messageKeys.shipmentAction.confirmDelivery, locale),
        screen: 'confirm',
        method: 'POST',
        endpoint: `/shipments/${shipmentId}/actions/confirm-delivery`,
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

// take_over_delivery — driver B in the current controlling account
// scans an OFD shipment held by driver A and takes physical custody.
// Mutual exclusion with `confirm_delivery` is enforced by
// `isTakeOverDeliveryEligible` (returns false when the scanning
// driver IS the current holder).
function resolveScannerTakeOverDeliveryAction(result, context) {
    const shipment = result?.shipment;
    if (!shipment) return null;

    const account = context.account;
    const user = context.user;
    const userRoles = context.userRoles;
    const activeMembership = context.activeMembership;
    const locale = context.locale;

    if (activeMembership?.role !== 'driver') return null;
    if (!hasAccountStanding(shipment, account._id)) return null;
    if (!isTakeOverDeliveryEligible(shipment, account._id, user.user_id)) return null;
    if (!hasActiveDriverRoleInAccount(userRoles, user.user_id, String(account._id))) return null;

    const shipmentId = shipment._id ? String(shipment._id) : null;
    if (!shipmentId) return null;

    return {
        key: 'take_over_delivery',
        label: mapReadableMessage(messageKeys.shipmentAction.takeOverDelivery, locale),
        screen: 'confirm',
        method: 'POST',
        endpoint: `/shipments/${shipmentId}/actions/take-over-delivery`,
    };
}

// origin_last_mile_handoff — origin-account driver reclaims custody
// of a to-address shipment whose current controller is a different
// account. Surfaces only when the active membership account IS the
// origin and has an active driver role on it.
function resolveScannerOriginLastMileHandoffAction(result, context) {
    const shipment = result?.shipment;
    if (!shipment) return null;

    const account = context.account;
    const user = context.user;
    const userRoles = context.userRoles;
    const activeMembership = context.activeMembership;
    const locale = context.locale;

    if (activeMembership?.role !== 'driver') return null;
    if (!account || !account._id || !user || !user.user_id) return null;
    if (!hasAccountStanding(shipment, account._id)) return null;
    if (!isOriginLastMileHandoffEligible(shipment, account._id, user.user_id)) return null;
    if (!hasActiveDriverRoleInAccount(userRoles, user.user_id, String(account._id))) return null;

    const shipmentId = shipment._id ? String(shipment._id) : null;
    if (!shipmentId) return null;

    return {
        key: 'origin_last_mile_handoff',
        label: mapReadableMessage(messageKeys.shipmentAction.acceptLastMileHandoff, locale),
        screen: 'confirm',
        method: 'POST',
        endpoint: `/shipments/${shipmentId}/actions/origin-last-mile-handoff`,
    };
}

module.exports = {
    resolveScannerAction,
};
