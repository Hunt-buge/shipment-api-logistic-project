// Shipment scanner action resolver.
//
// The scanner-result endpoint
// (GET /shipments/by-tracking/:tracking_id/scanner-result) returns
// either a single backend-derived action descriptor or a read-only
// shipment_view fallback. This module owns:
//   - the status-disjoint direct dispatcher and the per-action scanner
//     descriptors;
//   - the public dispatcher that runs the direct resolver first and
//     falls back to scanner-only `take_custody` (same-account
//     driver-to-driver custody substitution) via a post-custody
//     eligibility check.
//
// Eligibility predicates come from
// `shipments.service.lifecycle.eligibility` so scanner preflight cannot
// drift from the detail / submit surfaces.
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
    isTakeCustodyEligible,
    isOriginLastMileHandoffEligible,
    isDriverHeldPreRunConfirmDeliveryShape,
    resolveDriverPickupLabelKey,
} = require('./shipments.service.lifecycle.eligibility');

// =====================================================================
// Direct dispatcher
// =====================================================================

// Status-disjoint dispatcher for the direct (non-substitution) scanner
// cascade. The public `resolveScannerAction` wraps this and runs the
// custody-substitution probe when the direct cascade returns null.
//
//   - 'created'          → pickup
//   - 'in_transit'       → transfer_to_location → transfer_to_partner
//                          → transfer_to_account → dispatch_to_driver
//                          → origin_last_mile_handoff
//                          → confirm_delivery (driver-held pre-run
//                            disabled descriptor)
//   - 'out_for_delivery' → confirm_delivery (current-holder driver)
//                          → origin_last_mile_handoff (cross-account
//                            origin reclaim)
//
// `confirm_collection` is intentionally NOT exposed via scanner —
// collection-location collection is the admin/operations detail-view
// workflow.
//
// Within `in_transit`, the resolvers are predicate-safe by shape so the
// order does not affect correctness; the chosen order favors the most
// specific shape first. Within `out_for_delivery`, the two shapes are
// mutually exclusive by predicate.
function resolveScannerActionDirect(result, context = {}) {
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
        return resolveScannerOriginLastMileHandoffAction(result, context);
    }
    return null;
}

// =====================================================================
// Public dispatcher — direct, then custody substitution
// =====================================================================

// Public entry point. Runs the direct cascade first and, if no direct
// action surfaces, runs the `take_custody` substitution probe.
//
// The substitution probe never calls the public dispatcher — it calls
// `resolveScannerActionDirect` against an in-memory post-custody
// shipment copy — so the substitution path cannot recurse into itself.
function resolveScannerAction(result, context = {}) {
    const direct = resolveScannerActionDirect(result, context);
    if (direct) return direct;

    const takeCustody = resolveScannerTakeCustodyAction(result, context);
    if (takeCustody) return takeCustody;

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

// =====================================================================
// take_custody — scanner-only same-account custody substitution
// =====================================================================

// Returns a plain-object shallow copy of the shipment usable as the base
// for the in-memory post-custody shipment. `shipment` is a read-side
// value that may be a Mongoose document (real request path) or a plain
// object (unit-test fixtures); a plain object-spread on a Mongoose
// document copies internal slots instead of the document's data fields,
// so the post-custody copy ends up missing `current_status`,
// `route_chain`, `delivery_type`, and friends and the direct resolver
// rejects every shape. Calling `toObject()` materializes the document's
// data first; otherwise we shallow-copy the already-plain object.
function toPlainScannerShipment(shipment) {
    if (shipment && typeof shipment.toObject === 'function') {
        return shipment.toObject();
    }
    return { ...shipment };
}

// Maps the post-custody direct scanner action key to the dynamic
// `take_custody` label message key. Only the four approved follow-up
// actions surface custody substitution; anything else fails closed.
function resolveTakeCustodyLabelKey(postCustodyActionKey) {
    if (postCustodyActionKey === 'confirm_delivery') {
        return messageKeys.shipmentAction.takeCustodyDelivery;
    }
    if (postCustodyActionKey === 'transfer_to_location') {
        return messageKeys.shipmentAction.takeCustodyDropoff;
    }
    if (postCustodyActionKey === 'transfer_to_account') {
        return messageKeys.shipmentAction.takeCustodyHandover;
    }
    if (postCustodyActionKey === 'transfer_to_partner') {
        return messageKeys.shipmentAction.takeCustodyHandover;
    }
    return null;
}

// `take_custody` scanner resolver. Same-account driver-to-driver custody
// substitution: driver B in the current controlling account scans a
// shipment held by driver A and takes physical custody.
//
// The resolver:
//   1. checks `isTakeCustodyEligible` against the real shipment;
//   2. builds an in-memory post-custody shipment copy whose
//      `current_holder` is the scanning driver;
//   3. runs the direct scanner cascade
//      (`resolveScannerActionDirect`) against that copy with the
//      post-custody confirm-delivery driver run gate from context;
//   4. returns a `take_custody` descriptor only when the direct
//      resolver returns one of the four approved post-custody action
//      keys (confirm_delivery, transfer_to_location,
//      transfer_to_account, transfer_to_partner). Any other key (and
//      any null) fails closed.
//
// The descriptor's label is selected by the post-custody direct action
// so users see Take Over Delivery / Take Over Drop-off / Take Over
// Handover. The action key on the wire is always `take_custody`.
function resolveScannerTakeCustodyAction(result, context = {}) {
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
    if (!isTakeCustodyEligible(shipment, account._id, user.user_id, userRoles)) return null;

    const shipmentId = shipment._id ? String(shipment._id) : null;
    if (!shipmentId) return null;

    // In-memory post-custody shipment copy: only `current_holder` flips
    // to the scanning driver. Status, account, route_chain, and every
    // other field stay identical to the real shipment, so the direct
    // resolver evaluates the same shape it would after a real custody
    // change. The shipment is materialized to a plain object first
    // (`toPlainScannerShipment`) so a Mongoose document does not lose
    // its data fields to internal-slot copying.
    const postCustodyShipment = toPlainScannerShipment(shipment);
    postCustodyShipment.current_holder = {
        holder_type: 'driver',
        user_id: String(user.user_id),
    };
    const postCustodyResult = { ...result, shipment: postCustodyShipment };

    // The post-custody confirm-delivery driver run gate is keyed on the
    // scanning driver. The controller computes it alongside the
    // primary gate and threads it through context. When the post-custody
    // direct resolver does not produce confirm_delivery, this value is
    // ignored by the per-action resolvers.
    const postCustodyContext = {
        ...context,
        confirmDeliveryDriverRunGate: context.postCustodyConfirmDeliveryDriverRunGate,
    };

    const postCustodyAction = resolveScannerActionDirect(postCustodyResult, postCustodyContext);
    if (!postCustodyAction) return null;

    const labelKey = resolveTakeCustodyLabelKey(postCustodyAction.key);
    if (!labelKey) return null;

    return {
        key: 'take_custody',
        label: mapReadableMessage(labelKey, locale),
        screen: 'confirm',
        method: 'POST',
        endpoint: `/shipments/${shipmentId}/actions/take-custody`,
    };
}

module.exports = {
    resolveScannerAction,
    resolveScannerActionDirect,
};
