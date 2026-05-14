const mongoose = require('mongoose');
const shipmentsRepository = require('./shipments.repository');
const shipmentPackagesRepository = require('../shipment_packages/shipment_packages.repository');
const shipmentLabelsRepository = require('../shipment_labels/shipment_labels.repository');
const shipmentEventsRepository = require('./shipment_events.repository');
const userRolesRepository = require('../user_roles/user_roles.repository');
const deliveryRunsRepository = require('../delivery_runs/delivery_runs.repository');
const accountsRepository = require('../accounts/accounts.repository');
const destinationsRepository = require('../destinations/destinations.repository');
const locationsService = require('../locations/locations.service');
const locationsRepository = require('../locations/locations.repository');
const usersRepository = require('../users/users.repository');
const shipmentsLabelsService = require('./shipments.service.labels');
const shipmentsReadService = require('./shipments.service.read');
const shipmentsCreateService = require('./shipments.service.create');
const shipmentsLifecycleEligibility = require('./lifecycle/shipments.service.lifecycle.eligibility');
const shipmentsLifecycleNextAction = require('./lifecycle/shipments.service.lifecycle.next_action');
const shipmentsLifecycleScanner = require('./lifecycle/shipments.service.lifecycle.scanner');
const {
    hasActiveDriverRoleInAccount,
    isReceiveFromAccountEligible,
    isReportDeliveredEligible,
    isRegularPartnerOutcomeReportEligible,
    isCurrentControllerReportDeliveredEligible,
    isReportHandoverEligible,
    isTransferToAccountEligible,
    isTransferToPartnerEligible,
    isDispatchToDriverEligibleCommon,
    isDriverPickupForDeliveryShape,
    isTransferToLocationEligible,
    isConfirmDeliveryEligible,
    isConfirmCollectionEligible,
    isTakeOverDeliveryEligible,
    isOriginLastMileHandoffEligible,
    hasNonCancelledPartnerHop,
    isStartDeliveryRunShipmentEligible,
    isDriverHeldPreRunConfirmDeliveryShape,
    resolvePickupFromSenderControllingAccount,
    START_DELIVERY_RUN_SKIP_REASONS,
} = shipmentsLifecycleEligibility;
const { resolveShipmentNextAction } = shipmentsLifecycleNextAction;
const { resolveScannerAction } = shipmentsLifecycleScanner;
const { mapReadableMessage } = require('../../utils/responseMessages');
const messageKeys = require('../../config/messageKeys.shared.json');
const partnersService = require('../partners/partners.service');
const { projectShipment } = require('./shipment_events.projection');
const {
    hasShipmentStanding: hasShipmentStandingHelper,
    isExpectedRouteReceiver,
    getExpectedRouteReceiverAccountId,
    isCurrentControllingAccount,
    hasUnconfirmedInboundReceipt,
    hasAcceptedCustodyHistory,
    findHopForAccount,
    findActiveHopForAccount,
    applyTransferToAccountAdvance,
    applyReceiveFromAccountAdvance,
    applyReportHandoverAdvance,
    applyOriginReclaimRouteChain,
    findReportHandoverDownstreamTarget,
    hasAnyActiveHop,
    hasActiveUnresolvedHop,
    isCollectionLocationState,
} = require('./shipment_route_chain.helpers');
const partnersRepository = require('../partners/partners.repository');
const {
    ROUTE_HOP_TYPE_ACCOUNT,
    ROUTE_HOP_TYPE_LOCATION,
    ROUTE_HOP_TYPE_PARTNER,
} = require('../service_routes/service_routes.constants');
const {
    getExpectedLocationReceiver,
    getExpectedPartnerReceiverId,
    isRouteExhausted,
    hasDownstreamPendingHop,
    advanceTransferToLocation,
    advanceTransferToPartner,
} = require('./route_plan/shipment_route_plan.rules');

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

// Receive-at-location (Phase 6) controlling-account resolution.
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

// ------------------------------------------------------------------
// Phase 1 — POST /shipments/:id/actions/pickup orchestrator
// ------------------------------------------------------------------
//
// Loads the shipment, enforces standing + pickup eligibility, picks the
// effective driver_user_id (admin/operations supply it; drivers use
// req.user.user_id), validates that driver belongs to the controlling
// account, builds the v3 event command, and delegates to recordShipmentEvent
// so the existing confirmation-derivation path stays the single source of
// reported/confirmed truth.
//
// This function does NOT decide reported vs confirmed — that's
// recordShipmentEvent's deriveConfirmationState. The driver-acting-on-self
// case naturally derives `confirmed`; admin/operations recording for a
// driver derives `reported` because the authenticated user is not the
// receiving-side driver.
async function performPickupAction(shipmentId, payload, context = {}) {
    if (!shipmentId) {
        throw new Error('shipment_event_payload_invalid');
    }
    const account = context.account;
    const user = context.user;
    const userRoles = context.userRoles;
    const activeMembership = context.activeMembership;
    const initiated_by_user_id = context.initiated_by_user_id || user?.user_id;

    if (!account || !account._id) {
        throw new Error('shipment_event_no_standing');
    }
    if (!initiated_by_user_id) {
        throw new Error('shipment_event_payload_invalid');
    }

    const role = activeMembership?.role;
    if (role !== 'admin' && role !== 'operations' && role !== 'driver') {
        throw new Error('shipment_pickup_action_role_invalid');
    }

    const shipment = await shipmentsRepository.findById(shipmentId);
    if (!shipment) {
        throw new Error('shipment_not_found');
    }

    if (!hasAccountStanding(shipment, account._id)) {
        throw new Error('shipment_event_no_standing');
    }
    if (shipment.current_status !== 'created') {
        throw new Error('shipment_pickup_action_not_eligible');
    }

    let controllingAccountId;
    try {
        controllingAccountId = resolvePickupFromSenderControllingAccount(shipment, account);
    } catch (_) {
        throw new Error('shipment_pickup_action_not_eligible');
    }
    if (!controllingAccountId) {
        throw new Error('shipment_pickup_action_not_eligible');
    }

    let effectiveDriverUserId;
    if (role === 'admin' || role === 'operations') {
        const supplied = payload && typeof payload === 'object' ? payload.driver_user_id : null;
        if (!supplied) {
            throw new Error('shipment_pickup_driver_user_id_required');
        }
        // findUserRole already enforces is_active=true and is_deleted!=true,
        // so a single repository check covers the "active and not deleted"
        // requirement without duplicating it here.
        const driverMembership = await userRolesRepository.findUserRole({
            user_id: supplied,
            account_id: controllingAccountId,
            role: 'driver',
        });
        if (!driverMembership) {
            throw new Error('shipment_pickup_driver_invalid');
        }
        effectiveDriverUserId = supplied;
    } else {
        // Drivers cannot pick another driver. Any supplied driver_user_id
        // is ignored — the authenticated user is always the actor.
        if (!hasActiveDriverRoleInAccount(userRoles, user.user_id, controllingAccountId)) {
            throw new Error('shipment_pickup_driver_invalid');
        }
        effectiveDriverUserId = user.user_id;
    }

    // Build the v3 event command server-side. The portal never constructs
    // raw from_holder / to_holder snapshots — that's a backend trust
    // boundary.
    const fromHolderSnapshot = (() => {
        const ch = shipment.current_holder;
        if (!ch) {
            // Defensive: a created shipment always has a holder snapshot,
            // but if it's missing we cannot record a pickup event.
            throw new Error('shipment_pickup_action_not_eligible');
        }
        const snap = { holder_type: ch.holder_type };
        if (ch.account_id) snap.account_id = String(ch.account_id);
        if (ch.location_id) snap.location_id = String(ch.location_id);
        if (ch.partner_id) snap.partner_id = String(ch.partner_id);
        if (ch.contact_id) snap.contact_id = String(ch.contact_id);
        if (ch.user_id) snap.user_id = String(ch.user_id);
        return snap;
    })();

    const toHolder = {
        holder_type: 'driver',
        user_id: String(effectiveDriverUserId),
    };

    const eventPayload = {
        event_type: 'picked_up',
        from_holder: fromHolderSnapshot,
        to_holder: toHolder,
    };

    // Call through module.exports so jest.spyOn(shipmentsService,
    // 'recordShipmentEvent') intercepts and we don't duplicate the v3
    // event-recording / confirmation-derivation path. Production callers
    // see no functional difference — the export is the same function.
    const pickupResult = await module.exports.recordShipmentEvent(
        shipmentId,
        eventPayload,
        { account, user, initiated_by_user_id }
    );

    // Active-run pickup fanout.
    //
    // When the actor is a driver who already has a live delivery run
    // for `(active account, driver_user_id)` and the just-picked-up
    // shipment satisfies the same eligibility predicate Start
    // Delivery Run uses, immediately fan it into `out_for_delivery`.
    // This closes the gap where a shipment created and picked up
    // AFTER `start_delivery_run` previously stayed `in_transit` and
    // never exposed `confirm_delivery` from any surface.
    //
    // Constraints:
    //   - driver actor only; admin/operations pickups never trigger
    //     the fanout because admin/ops do not carry their own
    //     delivery runs;
    //   - a missing or expired run preserves the current behavior
    //     exactly (no fanout, no lazy end);
    //   - the predicate is `isStartDeliveryRunShipmentEligible`
    //     verbatim, evaluated against the RELOADED shipment so the
    //     `current_status: 'in_transit'` and `current_holder = driver`
    //     fields the projection just produced are the inputs;
    //   - the `out_for_delivery` event payload mirrors the
    //     `performStartDeliveryRunAction` shape exactly so the
    //     projection's `applyAccountResponsibility` no-op is the
    //     same and `current_account_id` is preserved;
    //   - no `afterProjectionWrite` hook, no shipment-level
    //     `delivery_run_id`, no compatibility shim.
    if (role !== 'driver') {
        return pickupResult;
    }

    const reloaded = await shipmentsRepository.findById(shipmentId);
    if (!reloaded) {
        return pickupResult;
    }
    const accountIdStr = String(account._id);
    const driverIdStr = String(effectiveDriverUserId);
    const skipReason = isStartDeliveryRunShipmentEligible(
        reloaded,
        accountIdStr,
        driverIdStr,
    );
    if (skipReason) {
        return pickupResult;
    }
    const run = await deliveryRunsRepository.findCurrentRunByDriverAccount({
        account_id: accountIdStr,
        driver_user_id: driverIdStr,
    });
    if (!isLiveDeliveryRun(run)) {
        return pickupResult;
    }

    const fanoutFromHolder = (() => {
        const ch = reloaded.current_holder;
        const snap = { holder_type: ch.holder_type };
        if (ch.user_id) snap.user_id = String(ch.user_id);
        return snap;
    })();
    const fanoutToHolder = { holder_type: 'driver', user_id: driverIdStr };

    return module.exports.recordShipmentEvent(
        shipmentId,
        {
            event_type: 'out_for_delivery',
            from_holder: fanoutFromHolder,
            to_holder: fanoutToHolder,
        },
        { account, user, initiated_by_user_id }
    );
}

// ------------------------------------------------------------------
// V1 account-custody action orchestrators
// ------------------------------------------------------------------
//
// transfer_to_account and receive_from_account both delegate to the same
// `transferred` event command and let recordShipmentEvent's
// deriveConfirmationState pick the final reported / confirmed value.
// Sender-side transfer derives `reported`; receiver-side receipt derives
// `confirmed` because the active actor matches the to_holder.account_id.
//
// route_chain.hops advancement is applied AFTER the event commits. The
// advancement is idempotent (see helpers) so a retried submit produces
// the same final state and never doubles up.

// Action-neutral holder snapshot helper. Each action passes its own
// missing-holder error key so a missing current_holder maps to the
// action's own user-facing error vocabulary instead of leaking another
// action's error key. Used by performTransferToAccountAction and
// performReportDeliveredAction.
function buildHolderSnapshotOrThrow(currentHolder, missingHolderError) {
    if (!currentHolder) {
        throw new Error(missingHolderError);
    }
    const snap = { holder_type: currentHolder.holder_type };
    if (currentHolder.account_id) snap.account_id = String(currentHolder.account_id);
    if (currentHolder.location_id) snap.location_id = String(currentHolder.location_id);
    if (currentHolder.partner_id) snap.partner_id = String(currentHolder.partner_id);
    if (currentHolder.contact_id) snap.contact_id = String(currentHolder.contact_id);
    if (currentHolder.user_id) snap.user_id = String(currentHolder.user_id);
    return snap;
}

function rejectIfActionPayloadHasFields(payload, errorCode) {
    if (payload === undefined || payload === null) return;
    if (typeof payload !== 'object' || Array.isArray(payload)) {
        throw new Error('shipment_action_payload_invalid');
    }
    if (Object.keys(payload).length > 0) {
        throw new Error(errorCode);
    }
}

async function performTransferToAccountAction(shipmentId, payload, context = {}) {
    if (!shipmentId) {
        throw new Error('shipment_event_payload_invalid');
    }

    const account = context.account;
    const user = context.user;
    const userRoles = context.userRoles;
    const activeMembership = context.activeMembership;
    const initiated_by_user_id = context.initiated_by_user_id || user?.user_id;

    if (!account || !account._id) {
        throw new Error('shipment_event_no_standing');
    }
    if (!initiated_by_user_id) {
        throw new Error('shipment_event_payload_invalid');
    }

    // Scan / Track Action Parity Slice 6B — driver outbound account
    // handoff is now allowed in addition to admin/operations. The
    // driver branch is gated again below (current-holder + active
    // driver role) so a driver who is NOT the current holder cannot
    // hand off someone else's parcel.
    const role = activeMembership?.role;
    if (role !== 'admin' && role !== 'operations' && role !== 'driver') {
        throw new Error('shipment_transfer_to_account_role_invalid');
    }

    // Server derives the receiver from route_chain. Clients cannot smuggle
    // a `to_account_id` or any other field through the payload.
    rejectIfActionPayloadHasFields(payload, 'shipment_action_field_not_allowed');

    const shipment = await shipmentsRepository.findById(shipmentId);
    if (!shipment) {
        throw new Error('shipment_not_found');
    }

    if (!hasAccountStanding(shipment, account._id)) {
        throw new Error('shipment_event_no_standing');
    }

    if (!isTransferToAccountEligible(shipment, account._id)) {
        throw new Error('shipment_transfer_to_account_not_eligible');
    }

    if (role === 'driver') {
        // Driver may submit only when they ARE the current holder. The
        // resolver gates visibility, but the orchestrator re-checks so
        // a crafted submit by a driver who isn't the current holder
        // cannot sneak past — same defense-in-depth pattern used by
        // `performTransferToPartnerAction`.
        if (!hasActiveDriverRoleInAccount(userRoles, user.user_id, String(account._id))) {
            throw new Error('shipment_transfer_to_account_not_eligible');
        }
        const holderUserId = shipment.current_holder?.user_id
            ? String(shipment.current_holder.user_id)
            : null;
        const actorUserId = String(user.user_id);
        if (!holderUserId || holderUserId !== actorUserId) {
            throw new Error('shipment_transfer_to_account_not_eligible');
        }
    }

    const expectedReceiverAccountId = getExpectedRouteReceiverAccountId(shipment);
    if (!expectedReceiverAccountId) {
        throw new Error('shipment_transfer_to_account_no_receiver');
    }

    const fromAccountId = String(account._id);
    const fromHolder = buildHolderSnapshotOrThrow(
        shipment.current_holder,
        'shipment_transfer_to_account_not_eligible'
    );
    const toHolder = {
        holder_type: 'account',
        account_id: String(expectedReceiverAccountId),
    };

    // Pre-compute the advanced route_chain.hops from the in-memory
    // shipment we just read. The advancement is idempotent (cancelled
    // hops never reactivate; re-applying produces the same result), so
    // a withTransaction retry on sequence-conflict re-runs the same
    // computation safely. Persisting INSIDE the recordShipmentEvent
    // transaction guarantees the event/projection/route_chain commit
    // together — no partial state where current_account_id moved but
    // the receiver hop is still pending.
    const advancedRouteChain = applyTransferToAccountAdvance(shipment.route_chain, {
        fromAccountId,
        toAccountId: expectedReceiverAccountId,
    });

    return module.exports.recordShipmentEvent(
        shipmentId,
        {
            event_type: 'transferred',
            from_holder: fromHolder,
            to_holder: toHolder,
        },
        {
            account,
            user,
            initiated_by_user_id,
            afterProjectionWrite: async ({ session }) => {
                await shipmentsRepository.updateShipmentRouteChain(
                    shipmentId,
                    advancedRouteChain.hops,
                    { session }
                );
            },
        }
    );
}

async function performReceiveFromAccountAction(shipmentId, payload, context = {}) {
    if (!shipmentId) {
        throw new Error('shipment_event_payload_invalid');
    }

    const account = context.account;
    const user = context.user;
    const activeMembership = context.activeMembership;
    const initiated_by_user_id = context.initiated_by_user_id || user?.user_id;

    if (!account || !account._id) {
        throw new Error('shipment_event_no_standing');
    }
    if (!initiated_by_user_id) {
        throw new Error('shipment_event_payload_invalid');
    }

    const role = activeMembership?.role;
    if (role !== 'admin' && role !== 'operations') {
        throw new Error('shipment_receive_from_account_role_invalid');
    }

    rejectIfActionPayloadHasFields(payload, 'shipment_action_field_not_allowed');

    const shipment = await shipmentsRepository.findById(shipmentId);
    if (!shipment) {
        throw new Error('shipment_not_found');
    }

    if (!hasAccountStanding(shipment, account._id)) {
        throw new Error('shipment_event_no_standing');
    }

    if (!isReceiveFromAccountEligible(shipment, account._id)) {
        // Distinguish "active account is not the expected receiver" from
        // "already received / wrong status" so the client gets a useful
        // message. The active hop test below is the practical receiver
        // predicate: if the active account has an active hop, it IS a
        // receiver — it's just not currently eligible to confirm again.
        //
        // Use `findActiveHopForAccount` — first-match `findHopForAccount`
        // would mis-classify a duplicate-account revisit (earlier
        // completed A, later active A) as `not_expected_receiver` because
        // it returns the earlier completed hop. The active-only matcher
        // looks past the completed hop to the active one and yields the
        // correct `not_eligible` classification.
        const activeOwnHop = findActiveHopForAccount(shipment, String(account._id));
        if (!activeOwnHop) {
            throw new Error('shipment_receive_from_account_not_expected_receiver');
        }
        throw new Error('shipment_receive_from_account_not_eligible');
    }

    // V1 receive-after-reported-delivered safety: report_delivered moves
    // current_holder to a recipient holder via projection's applyDelivered.
    // If receive_from_account fires after that, we must NOT record a
    // "recipient → account" transferred event — recipient holders are
    // people, not custody-transferring entities. When current_holder is
    // non-account, the action service overrides from_holder to a self-
    // account snapshot of the receiving account. The resulting event
    // matches the existing V1 self-transfer pattern (account B → account
    // B, confirmation_state=confirmed) that receive_from_account already
    // produces in the normal flow where current_holder is already the
    // receiving account. The event is audit-safe receipt confirmation
    // evidence, not a physical movement claim. See
    // docs/architecture/report-delivered-action-plan.md §6.1 + §6.2.
    const fromHolder = shipment.current_holder?.holder_type === 'account'
        ? buildHolderSnapshotOrThrow(
            shipment.current_holder,
            'shipment_receive_from_account_not_eligible'
        )
        : { holder_type: 'account', account_id: String(account._id) };
    const toHolder = {
        holder_type: 'account',
        account_id: String(account._id),
    };

    // Pre-compute the route_chain advancement (received_at stamp). Stamps
    // are idempotent — once received_at is set, the helper preserves it,
    // so a withTransaction retry produces the same result. Persisting
    // INSIDE the recordShipmentEvent transaction guarantees that the
    // confirmation event, projection, and route_chain commit together
    // (or roll back together).
    const advancedRouteChain = applyReceiveFromAccountAdvance(shipment.route_chain, {
        accountId: String(account._id),
        receivedAt: new Date(),
    });

    return module.exports.recordShipmentEvent(
        shipmentId,
        {
            event_type: 'transferred',
            from_holder: fromHolder,
            to_holder: toHolder,
        },
        {
            account,
            user,
            initiated_by_user_id,
            afterProjectionWrite: async ({ session }) => {
                await shipmentsRepository.updateShipmentRouteChain(
                    shipmentId,
                    advancedRouteChain.hops,
                    { session }
                );
            },
        }
    );
}

// `report_delivered` action orchestrator. Three structurally disjoint
// branches share the SAME endpoint, key, and not-eligible error key:
//
//   Path A — V1 account-route escape hatch (`isReportDeliveredEligible`):
//     a prior accepted custodian (origin or any non-cancelled route_chain
//     hop with received_at) reports final delivery after a downstream
//     receiver never confirms a reported transfer. The active account is
//     NOT the current controller; the route is exhausted (no pending
//     downstream hop). See docs/architecture/report-delivered-action-plan.md.
//
//   Path B — regular partner outcome report
//     (`isRegularPartnerOutcomeReportEligible`): the current controller
//     reports the off-platform partner's outcome after
//     `transfer_to_partner` has handed physical custody to a regular
//     partner (current_holder.holder_type === 'partner'). See
//     docs/architecture/regular-partner-360-completion-plan.md and
//     docs/architecture/regular-partner-360-phase-0-audit.md.
//
//   Slice 3 path — current-controller delivery close-out
//     (`isCurrentControllerReportDeliveredEligible`): the current
//     controller closes a to_address shipment from `in_transit` or
//     `out_for_delivery` directly, without faking a driver-facing
//     out_for_delivery step. The action does NOT require an active
//     delivery run — admin/ops never pass through Slice 2's run gate
//     (the gate is on `performConfirmDeliveryAction`'s driver branch
//     only). The predicate keeps `getExpectedRouteReceiverAccountId
//     === null` and `!isTransferToPartnerEligible` clauses so the
//     branch does not shadow higher-priority required receipt /
//     account-handoff / partner-handoff actions; pending downstream
//     route-chain hop cleanup/supersede is intentionally deferred.
//
// All three paths record a `delivered` event whose `to_holder` is the
// recipient. Confirmation derives `'reported'` (existing rule for
// `delivered` — admin/ops actor identity vs. recipient is irrelevant).
// Projection sets `current_status = 'delivered'`; `current_account_id`
// and `route_chain` are both untouched. Path A preserves the
// receiver's outstanding receipt cleanup data; Path B preserves the
// post-handoff typed-partner audit trail (the active partner hop on
// the chain stays where it is); the current-controller path preserves
// the current controller's audit trail without route-chain mutation
// (pending downstream hops are rejected by the predicate; route
// cleanup/supersede design is deferred).
//
// Mutual exclusion among the three predicates:
//   - Path A vs Path B / Slice 3 path: A requires `!isCurrentControllingAccount`;
//     B and Slice 3 require `isCurrentControllingAccount`. Disjoint.
//   - Path B vs Slice 3 path: B requires `current_holder.holder_type === 'partner'`;
//     Slice 3 requires `current_holder.holder_type !== 'partner'`. Disjoint.
// The disjunction therefore cannot conflate any two paths. All three
// share the same client-facing not-eligible error
// (`shipment_report_delivered_not_eligible`) — clients only see "your
// action is not the current available action" and do not need to
// discriminate between the three ineligibility shapes.
async function performReportDeliveredAction(shipmentId, payload, context = {}) {
    if (!shipmentId) {
        throw new Error('shipment_event_payload_invalid');
    }

    const account = context.account;
    const user = context.user;
    const activeMembership = context.activeMembership;
    const initiated_by_user_id = context.initiated_by_user_id || user?.user_id;

    if (!account || !account._id) {
        throw new Error('shipment_event_no_standing');
    }
    if (!initiated_by_user_id) {
        throw new Error('shipment_event_payload_invalid');
    }

    const role = activeMembership?.role;
    if (role !== 'admin' && role !== 'operations') {
        throw new Error('shipment_report_delivered_role_invalid');
    }

    rejectIfActionPayloadHasFields(payload, 'shipment_action_field_not_allowed');

    const shipment = await shipmentsRepository.findById(shipmentId);
    if (!shipment) {
        throw new Error('shipment_not_found');
    }

    if (!hasAccountStanding(shipment, account._id)) {
        throw new Error('shipment_event_no_standing');
    }

    const eligible = isReportDeliveredEligible(shipment, account._id)
        || isRegularPartnerOutcomeReportEligible(shipment, account._id)
        || isCurrentControllerReportDeliveredEligible(shipment, account._id);
    if (!eligible) {
        throw new Error('shipment_report_delivered_not_eligible');
    }

    // Action-neutral holder snapshot — passes its own missing-holder error
    // so we don't leak `shipment_transfer_to_account_not_eligible` from the
    // shared helper into the report path. For Path B, the current holder
    // is `{ holder_type: 'partner', partner_id }`; the snapshot helper
    // serializes that shape directly so the `delivered` event's
    // `from_holder` records the off-platform partner.
    const fromHolder = buildHolderSnapshotOrThrow(
        shipment.current_holder,
        'shipment_report_delivered_not_eligible'
    );
    const toHolder = { holder_type: 'recipient' };

    return module.exports.recordShipmentEvent(
        shipmentId,
        {
            event_type: 'delivered',
            from_holder: fromHolder,
            to_holder: toHolder,
        },
        { account, user, initiated_by_user_id }
    );
}

// V1 escape hatch (multi-hop): a prior accepted custodian advances the
// route_chain past a stuck receiver while downstream hops are still
// pending. Records a `transferred` event whose from_holder is the
// shipment's current_holder snapshot and whose to_holder is the next
// pending hop's account. Confirmation derivation produces `'reported'`
// because the active actor is not the receiving-side party. The
// route_chain advancement is paired atomically via afterProjectionWrite:
// the active-unresolved hop transitions to `completed` (received_at
// stays null — audit evidence the account never accepted custody) and
// the next pending hop transitions to `active`. Status remains
// `in_transit` (route is not yet final). See
// docs/architecture/report-delivered-action-plan.md.
async function performReportHandoverAction(shipmentId, payload, context = {}) {
    if (!shipmentId) {
        throw new Error('shipment_event_payload_invalid');
    }

    const account = context.account;
    const user = context.user;
    const activeMembership = context.activeMembership;
    const initiated_by_user_id = context.initiated_by_user_id || user?.user_id;

    if (!account || !account._id) {
        throw new Error('shipment_event_no_standing');
    }
    if (!initiated_by_user_id) {
        throw new Error('shipment_event_payload_invalid');
    }

    const role = activeMembership?.role;
    if (role !== 'admin' && role !== 'operations') {
        throw new Error('shipment_report_handover_role_invalid');
    }

    rejectIfActionPayloadHasFields(payload, 'shipment_action_field_not_allowed');

    const shipment = await shipmentsRepository.findById(shipmentId);
    if (!shipment) {
        throw new Error('shipment_not_found');
    }

    if (!hasAccountStanding(shipment, account._id)) {
        throw new Error('shipment_event_no_standing');
    }

    if (!isReportHandoverEligible(shipment, account._id)) {
        throw new Error('shipment_report_handover_not_eligible');
    }

    // Resolve the downstream target from the same helper the route_chain
    // advancement uses. The event's `to_holder.account_id` MUST be the
    // exact same hop the route_chain will activate — divergence here
    // would let the recorded `transferred` event point at one account
    // while route_chain activates another. (`isReportHandoverEligible`
    // already requires this target to exist; the throw is defense in
    // depth and surfaces the action's own error key.)
    const target = findReportHandoverDownstreamTarget(shipment);
    if (!target) {
        throw new Error('shipment_report_handover_not_eligible');
    }
    const downstreamAccountId = target.nextPendingHop && target.nextPendingHop.account_id;
    if (!downstreamAccountId) {
        throw new Error('shipment_report_handover_not_eligible');
    }

    const fromHolder = buildHolderSnapshotOrThrow(
        shipment.current_holder,
        'shipment_report_handover_not_eligible'
    );
    const toHolder = {
        holder_type: 'account',
        account_id: String(downstreamAccountId),
    };

    // Pre-compute the route_chain advancement. The helper is idempotent —
    // once the active hop is marked completed and the next pending hop is
    // activated, re-applying produces the same shape. Persisting INSIDE
    // the recordShipmentEvent transaction guarantees the event/projection/
    // route_chain commit together. Both the `to_holder` above and the
    // hop activation below come from `findReportHandoverDownstreamTarget`
    // — they cannot disagree.
    const advanced = applyReportHandoverAdvance(shipment.route_chain);

    return module.exports.recordShipmentEvent(
        shipmentId,
        {
            event_type: 'transferred',
            from_holder: fromHolder,
            to_holder: toHolder,
        },
        {
            account,
            user,
            initiated_by_user_id,
            afterProjectionWrite: async ({ session }) => {
                if (!advanced.advanced) return;
                await shipmentsRepository.updateShipmentRouteChain(
                    shipmentId,
                    advanced.hops,
                    { session }
                );
            },
        }
    );
}

// Off-platform partner handoff action. Records a `transferred` event
// whose `to_holder` is the typed partner hop's partner. The target
// partner is derived server-side from the route's next pending
// `partner` hop via the route-plan rules module — clients never select
// a partner at action time. Partner hops grant no Shanoo account
// standing of their own; the eligibility predicate enforces
// admin/operations OR driver-as-current-holder.
//
// Route_chain advancement:
//   - The matching pending partner hop moves to `active`; any active
//     sender hop on the chain moves to `completed`. The advancement
//     is pre-computed and committed via `afterProjectionWrite` so
//     event / projection / route_chain land in the same transaction.
//
// current_account_id rule:
//   - Not moved. Partner to_holder is non-account, so the projection's
//     applyAccountResponsibility is a no-op. Status stays `in_transit`.
async function performTransferToPartnerAction(shipmentId, payload, context = {}) {
    if (!shipmentId) {
        throw new Error('shipment_event_payload_invalid');
    }

    const account = context.account;
    const user = context.user;
    const userRoles = context.userRoles;
    const activeMembership = context.activeMembership;
    const initiated_by_user_id = context.initiated_by_user_id || user?.user_id;

    if (!account || !account._id) {
        throw new Error('shipment_event_no_standing');
    }
    if (!initiated_by_user_id) {
        throw new Error('shipment_event_payload_invalid');
    }

    const role = activeMembership?.role;
    if (role !== 'admin' && role !== 'operations' && role !== 'driver') {
        throw new Error('shipment_transfer_to_partner_role_invalid');
    }

    rejectIfActionPayloadHasFields(payload, 'shipment_action_field_not_allowed');

    const shipment = await shipmentsRepository.findById(shipmentId);
    if (!shipment) {
        throw new Error('shipment_not_found');
    }

    if (!hasAccountStanding(shipment, account._id)) {
        throw new Error('shipment_event_no_standing');
    }

    if (!isTransferToPartnerEligible(shipment, account._id)) {
        throw new Error('shipment_transfer_to_partner_not_eligible');
    }

    if (role === 'driver') {
        // Driver may submit only when they ARE the current holder AND
        // hold an active driver role in the active account. The resolver
        // gates visibility, but the orchestrator re-checks so a crafted
        // submit by a driver without active membership or who isn't the
        // current holder cannot sneak past.
        // Slice 6B review fix: align the POST with the detail/scanner
        // resolvers; without this, a driver whose role was deactivated
        // could still submit successfully (Parity Law 2 / endpoint
        // safety).
        if (!hasActiveDriverRoleInAccount(userRoles, user.user_id, String(account._id))) {
            throw new Error('shipment_transfer_to_partner_not_eligible');
        }
        const holderUserId = shipment.current_holder?.user_id
            ? String(shipment.current_holder.user_id)
            : null;
        const actorUserId = String(user.user_id);
        if (!holderUserId || holderUserId !== actorUserId) {
            throw new Error('shipment_transfer_to_partner_not_eligible');
        }
    }

    const fromHolder = buildHolderSnapshotOrThrow(
        shipment.current_holder,
        'shipment_transfer_to_partner_not_eligible'
    );

    // Derive the target from the route_chain's next typed `partner`
    // hop. The eligibility predicate already enforced this exists;
    // re-deriving here keeps the contract local to readers of this
    // function and surfaces drift as a hard reject.
    const targetPartnerId = getExpectedPartnerReceiverId(shipment);
    if (!targetPartnerId) {
        throw new Error('shipment_transfer_to_partner_not_eligible');
    }
    const toHolder = {
        holder_type: 'partner',
        partner_id: String(targetPartnerId),
    };

    // Pre-compute the typed partner-hop advancement so the event,
    // projection, and route_chain write commit together inside the
    // recordShipmentEvent transaction. The advancement is idempotent —
    // re-applying the same args after a successful run is a no-op —
    // so withTransaction retries re-run safely.
    const advancedRouteChain = advanceTransferToPartner(shipment.route_chain, {
        partnerId: String(targetPartnerId),
    });

    return module.exports.recordShipmentEvent(
        shipmentId,
        {
            event_type: 'transferred',
            from_holder: fromHolder,
            to_holder: toHolder,
        },
        {
            account,
            user,
            initiated_by_user_id,
            afterProjectionWrite: async ({ session }) => {
                await shipmentsRepository.updateShipmentRouteChain(
                    shipmentId,
                    advancedRouteChain.hops,
                    { session }
                );
            },
        }
    );
}

// Custody-handoff dispatch action. Records a `transferred` event whose
// `to_holder` is the dispatched driver. Status stays `in_transit` and
// `current_holder` becomes the driver. Backend confirmation derivation
// produces `'reported'` for admin/ops (the actor is not the receiving-
// side driver) and `'confirmed'` for a driver picking up custody for
// themselves (the actor IS the receiving-side driver).
//
// Strict non-mutation rules:
//   - route_chain is NOT touched (dispatch is a custody change inside
//     the current account, not a route advancement).
//   - current_account_id is NOT moved by this action — the driver
//     to_holder is non-account, so projection's
//     applyAccountResponsibility is a no-op for it.
//
// Authority and gating rules:
//   - admin/operations: supply `driver_user_id` for an active driver in
//     the controlling account. If the active account has an active
//     route_chain hop, that hop's received_at MUST be set — admin/ops
//     cannot dispatch on top of an unconfirmed receipt; the receiver
//     should run receive_from_account first. The cascade ranks
//     receive_from_account ahead, so this is also defense-in-depth at
//     the orchestrator.
//   - driver: pick up custody for themselves. Body may be empty; if
//     `driver_user_id` is supplied it MUST equal the authenticated user.
//     The driver's authority is their active driver role on the
//     controlling account — the no-reliance rule (no `received_at`
//     dependency on admin/ops).
//   - re-dispatch is rejected when the shipment is already driver-held;
//     driver-to-driver custody movement is not within this action's
//     scope (Slice 4's `take_over_delivery`).
async function performDispatchToDriverAction(shipmentId, payload, context = {}) {
    if (!shipmentId) {
        throw new Error('shipment_event_payload_invalid');
    }

    const account = context.account;
    const user = context.user;
    const userRoles = context.userRoles;
    const activeMembership = context.activeMembership;
    const initiated_by_user_id = context.initiated_by_user_id || user?.user_id;

    if (!account || !account._id) {
        throw new Error('shipment_event_no_standing');
    }
    if (!initiated_by_user_id) {
        throw new Error('shipment_event_payload_invalid');
    }

    const role = activeMembership?.role;
    if (role !== 'admin' && role !== 'operations' && role !== 'driver') {
        throw new Error('shipment_dispatch_to_driver_role_invalid');
    }

    const shipment = await shipmentsRepository.findById(shipmentId);
    if (!shipment) {
        throw new Error('shipment_not_found');
    }

    if (!hasAccountStanding(shipment, account._id)) {
        throw new Error('shipment_event_no_standing');
    }

    if (!isDispatchToDriverEligibleCommon(shipment, account._id)) {
        throw new Error('shipment_dispatch_to_driver_not_eligible');
    }

    const controllingAccountId = String(account._id);

    let effectiveDriverUserId;
    if (role === 'admin' || role === 'operations') {
        // Admin/ops accepted-custody check. Eligibility predicate covers
        // the same rule, but re-asserting at the orchestrator makes the
        // failure mode explicit and gives the test a stable error key.
        const ownActiveHop = findActiveHopForAccount(shipment, controllingAccountId);
        if (ownActiveHop && !ownActiveHop.received_at) {
            throw new Error('shipment_dispatch_to_driver_not_eligible');
        }

        const supplied = payload && typeof payload === 'object' ? payload.driver_user_id : null;
        if (!supplied) {
            throw new Error('shipment_dispatch_driver_user_id_required');
        }
        const driverMembership = await userRolesRepository.findUserRole({
            user_id: supplied,
            account_id: controllingAccountId,
            role: 'driver',
        });
        if (!driverMembership) {
            throw new Error('shipment_dispatch_driver_invalid');
        }
        effectiveDriverUserId = String(supplied);
    } else {
        // Driver self-pickup. Drivers cannot dispatch another driver via
        // this endpoint: any supplied driver_user_id that does not match
        // the authenticated user is rejected, and the authenticated user
        // is always the actor. The active driver role on the controlling
        // account is the driver's authority — independent of admin/ops
        // confirming receipt (no-reliance rule).
        const supplied = payload && typeof payload === 'object' ? payload.driver_user_id : null;
        if (supplied && String(supplied) !== String(user.user_id)) {
            throw new Error('shipment_dispatch_driver_invalid');
        }
        if (!hasActiveDriverRoleInAccount(userRoles, user.user_id, controllingAccountId)) {
            throw new Error('shipment_dispatch_driver_invalid');
        }
        effectiveDriverUserId = String(user.user_id);
    }

    // Build the v3 event command server-side. The portal never
    // constructs raw from_holder / to_holder snapshots.
    const fromHolder = (() => {
        const ch = shipment.current_holder;
        if (!ch) {
            throw new Error('shipment_dispatch_to_driver_not_eligible');
        }
        const snap = { holder_type: ch.holder_type };
        if (ch.account_id) snap.account_id = String(ch.account_id);
        if (ch.location_id) snap.location_id = String(ch.location_id);
        if (ch.partner_id) snap.partner_id = String(ch.partner_id);
        if (ch.contact_id) snap.contact_id = String(ch.contact_id);
        if (ch.user_id) snap.user_id = String(ch.user_id);
        return snap;
    })();

    const toHolder = {
        holder_type: 'driver',
        user_id: effectiveDriverUserId,
    };

    // `transferred` event preserves `in_transit` outside the
    // PRESERVE_ON_TRANSFERRED set (see projection's applyTransferred),
    // updates `current_holder` to the dispatched driver, and leaves
    // `current_account_id` untouched (driver to_holder is non-account so
    // applyAccountResponsibility is a no-op). No route_chain mutation.
    const dispatchResult = await module.exports.recordShipmentEvent(
        shipmentId,
        {
            event_type: 'transferred',
            from_holder: fromHolder,
            to_holder: toHolder,
        },
        { account, user, initiated_by_user_id }
    );

    // Active-run dispatch fanout. Mirrors the active-run pickup
    // fanout in `performPickupAction`: when the dispatched driver is
    // the authenticated actor AND they already have a live delivery
    // run for `(active account, driver_user_id)` AND the resulting
    // shipment shape satisfies `isStartDeliveryRunShipmentEligible`,
    // record `out_for_delivery` immediately so the just-claimed
    // shipment does not get stuck `in_transit` with a hidden
    // Start Delivery Run card. Admin/ops dispatch never triggers the
    // fanout because admin/ops do not carry their own delivery runs.
    //
    // Constraints (identical to the pickup fanout):
    //   - driver actor only;
    //   - missing or expired run preserves current behavior (no
    //     fanout, no lazy end);
    //   - `isStartDeliveryRunShipmentEligible` is evaluated against
    //     the RELOADED shipment so the post-projection
    //     `current_status: 'in_transit'` / `current_holder = driver`
    //     fields are the inputs;
    //   - the `out_for_delivery` event payload mirrors
    //     `performStartDeliveryRunAction` exactly;
    //   - no per-shipment `start_delivery_run` next_action;
    //   - no `afterProjectionWrite` hook, no compatibility shim.
    if (role !== 'driver') {
        return dispatchResult;
    }

    const reloaded = await shipmentsRepository.findById(shipmentId);
    if (!reloaded) {
        return dispatchResult;
    }
    const skipReason = isStartDeliveryRunShipmentEligible(
        reloaded,
        controllingAccountId,
        effectiveDriverUserId,
    );
    if (skipReason) {
        return dispatchResult;
    }
    const run = await deliveryRunsRepository.findCurrentRunByDriverAccount({
        account_id: controllingAccountId,
        driver_user_id: effectiveDriverUserId,
    });
    if (!isLiveDeliveryRun(run)) {
        return dispatchResult;
    }

    const fanoutFromHolder = (() => {
        const ch = reloaded.current_holder;
        const snap = { holder_type: ch.holder_type };
        if (ch.user_id) snap.user_id = String(ch.user_id);
        return snap;
    })();
    const fanoutToHolder = { holder_type: 'driver', user_id: effectiveDriverUserId };

    return module.exports.recordShipmentEvent(
        shipmentId,
        {
            event_type: 'out_for_delivery',
            from_holder: fanoutFromHolder,
            to_holder: fanoutToHolder,
        },
        { account, user, initiated_by_user_id }
    );
}

// =====================================================================
// Slice 4 of the Delivery Run lifecycle correction — take_over_delivery
// =====================================================================
//
// Driver-to-driver custody takeover during the recipient-facing
// delivery phase. Driver B in the same controlling account scans an
// `out_for_delivery` shipment held by Driver A and takes physical
// custody. The shipment's `current_status` stays `out_for_delivery`
// (preserved by `applyTransferred`'s `PRESERVE_ON_TRANSFERRED` set);
// only `current_holder` changes.
//
// What this slice does NOT do:
//   - it is NOT admin dispatch (that's Slice 1's `dispatch_to_driver`);
//   - it is NOT origin last-mile handoff (Slice 5);
//   - it is NOT route-chain cleanup (no `afterProjectionWrite` hook);
//   - it does NOT change `current_account_id` (driver to_holder is
//     non-account; `applyAccountResponsibility` is a no-op);
//   - it is NOT exposed as a broad portal/detail `next_action` —
//     surfaces only via scanner for the eligible scanning driver.
//
// Active-run rule: takeover does NOT require the actor to have an
// active delivery run. The Slice 2 confirm-delivery run gate is on
// `performConfirmDeliveryAction`'s driver branch only — it remains
// untouched, so the new holder still needs an active, non-expired
// delivery run to confirm delivery once they take custody.

// Scanner driver-only resolver for `take_over_delivery`. Mirrors the
// confirm-delivery scanner pattern (informational preflight; the
// action endpoint re-validates everything on submit). Status branch
// in `resolveScannerAction` is unchanged at `out_for_delivery`: when
// the scanning driver IS the current holder, the existing
// confirm-delivery scanner descriptor wins; when the driver is a
// different active driver in the controlling account, the takeover
// descriptor surfaces.

async function performTakeOverDeliveryAction(shipmentId, payload, context = {}) {
    if (!shipmentId) {
        throw new Error('shipment_event_payload_invalid');
    }

    const account = context.account;
    const user = context.user;
    const userRoles = context.userRoles;
    const activeMembership = context.activeMembership;
    const initiated_by_user_id = context.initiated_by_user_id || user?.user_id;

    if (!account || !account._id) {
        throw new Error('shipment_event_no_standing');
    }
    if (!user || !user.user_id) {
        throw new Error('shipment_event_payload_invalid');
    }
    if (!initiated_by_user_id) {
        throw new Error('shipment_event_payload_invalid');
    }

    const role = activeMembership?.role;
    if (role !== 'driver') {
        throw new Error('shipment_take_over_delivery_role_invalid');
    }

    rejectIfActionPayloadHasFields(payload, 'shipment_action_field_not_allowed');

    const shipment = await shipmentsRepository.findById(shipmentId);
    if (!shipment) {
        throw new Error('shipment_not_found');
    }

    if (!hasAccountStanding(shipment, account._id)) {
        throw new Error('shipment_event_no_standing');
    }

    if (!isTakeOverDeliveryEligible(shipment, account._id, user.user_id)) {
        throw new Error('shipment_take_over_delivery_not_eligible');
    }

    const controllingAccountId = String(account._id);
    if (!hasActiveDriverRoleInAccount(userRoles, user.user_id, controllingAccountId)) {
        throw new Error('shipment_take_over_delivery_not_eligible');
    }

    // Build the v3 event command server-side. `from_holder` is the
    // current driver holder (the previous custodian); `to_holder` is
    // the authenticated driver (the new custodian).
    const fromHolder = buildHolderSnapshotOrThrow(
        shipment.current_holder,
        'shipment_take_over_delivery_not_eligible'
    );
    const toHolder = {
        holder_type: 'driver',
        user_id: String(user.user_id),
    };

    // `transferred` event with prev.current_status === 'out_for_delivery'
    // is preserved by projection's `applyTransferred` (see
    // PRESERVE_ON_TRANSFERRED) — status stays `out_for_delivery` and
    // only `current_holder` advances. `current_account_id` is
    // untouched (driver to_holder is non-account, so
    // applyAccountResponsibility is a no-op). No route_chain mutation;
    // no afterProjectionWrite hook is passed.
    return module.exports.recordShipmentEvent(
        shipmentId,
        {
            event_type: 'transferred',
            from_holder: fromHolder,
            to_holder: toHolder,
        },
        { account, user, initiated_by_user_id }
    );
}

// =====================================================================
// Slice 5 of the Delivery Run lifecycle correction —
//   origin_last_mile_handoff
// =====================================================================
//
// Origin-account final-mile reclaim. The shipment origin account takes
// custody back from a non-origin current controller through a
// scanner-only driver action. This is a supported lifecycle process,
// not an emergency override and not a generic any-account takeover.
//
// What this slice does NOT do:
//   - it is NOT same-account driver-to-driver takeover (Slice 4 owns
//     `take_over_delivery`); origin reclaim's mutual exclusion with
//     Slice 4 is enforced at the predicate level (Slice 4 requires
//     active account = current controller; Slice 5 requires active
//     account = origin AND origin ≠ current controller);
//   - it is NOT admin/ops portal override (driver scanner-only in v1);
//   - it is NOT exposed via `resolveShipmentNextAction` (no broad
//     detail-view surface; mirrors Slice 4's scanner-only pattern);
//   - it does NOT mutate route_chain for shapes the audit defers
//     (pending downstream hop, active+received_at-null hop,
//     collection-location). Those are rejected with the existing
//     `_not_eligible` key — cancel-with-reason / supersede /
//     revoke-standing design is deferred per the Slice 5 audit.
//
// The audit-approved safe v1 reclaim shapes are:
//   - empty `route_chain.hops`;
//   - all hops are completed/cancelled;
//   - prior controller has an `active` hop with `received_at` SET and
//     no pending downstream hop — the hop is completed by
//     `applyOriginReclaimRouteChain`, preserving `received_at` for
//     audit. No other hops are touched.
//
// Account-responsibility snap: projection's
// `applyAccountResponsibility` only acts on `account` to_holders. The
// `transferred` event here records `to_holder = { holder_type:
// 'driver', user_id: <origin driver> }`, so projection alone leaves
// `current_account_id` unchanged. The orchestrator runs the snap via
// `afterProjectionWrite` → `updateShipmentCurrentAccountId` inside the
// same Mongo session as the event append. The optional route_chain
// completion happens in the same hook.
//
// Slice 2 confirm-delivery run gate is NOT consulted here. Origin
// reclaim does NOT require an active delivery run; once custody
// returns to origin, the new (origin) holder still needs an active
// non-expired delivery run to confirm delivery — Slice 2's gate is
// driver-branch only on `performConfirmDeliveryAction` and remains
// untouched.

// Scanner driver-only resolver for `origin_last_mile_handoff`. Mirrors
// the Slice 4 takeover pattern: informational preflight; the action
// endpoint re-validates everything on submit. Surfaces only when the
// active membership role is driver, the actor has an active driver
// role on `origin_account_id`, and the predicate above is satisfied.

async function performOriginLastMileHandoffAction(shipmentId, payload, context = {}) {
    if (!shipmentId) {
        throw new Error('shipment_event_payload_invalid');
    }

    const account = context.account;
    const user = context.user;
    const userRoles = context.userRoles;
    const activeMembership = context.activeMembership;
    const initiated_by_user_id = context.initiated_by_user_id || user?.user_id;

    if (!account || !account._id) {
        throw new Error('shipment_event_no_standing');
    }
    if (!user || !user.user_id) {
        throw new Error('shipment_event_payload_invalid');
    }
    if (!initiated_by_user_id) {
        throw new Error('shipment_event_payload_invalid');
    }

    const role = activeMembership?.role;
    if (role !== 'driver') {
        throw new Error('shipment_origin_last_mile_handoff_role_invalid');
    }

    rejectIfActionPayloadHasFields(payload, 'shipment_action_field_not_allowed');

    const shipment = await shipmentsRepository.findById(shipmentId);
    if (!shipment) {
        throw new Error('shipment_not_found');
    }

    if (!hasAccountStanding(shipment, account._id)) {
        throw new Error('shipment_event_no_standing');
    }

    if (!isOriginLastMileHandoffEligible(shipment, account._id, user.user_id)) {
        throw new Error('shipment_origin_last_mile_handoff_not_eligible');
    }

    const originAccountId = String(shipment.origin_account_id);
    if (!hasActiveDriverRoleInAccount(userRoles, user.user_id, originAccountId)) {
        throw new Error('shipment_origin_last_mile_handoff_not_eligible');
    }

    // Build the v3 event command server-side. `from_holder` is the
    // current holder snapshot (the previous custodian — partner,
    // account, location, or another driver). `to_holder` is the
    // authenticated origin driver.
    const fromHolder = buildHolderSnapshotOrThrow(
        shipment.current_holder,
        'shipment_origin_last_mile_handoff_not_eligible'
    );
    const toHolder = {
        holder_type: 'driver',
        user_id: String(user.user_id),
    };

    // Compute the optional route_chain mutation BEFORE recording so
    // the afterProjectionWrite hook is a pure write. The helper is a
    // no-op pass-through for empty hops / completed-or-cancelled-only
    // shapes; it only mutates when the previous controller has an
    // active+received_at hop.
    const previousControllerId = shipment.current_account_id
        ? String(shipment.current_account_id)
        : null;
    const reclaim = applyOriginReclaimRouteChain(shipment.route_chain, {
        previousControllerAccountId: previousControllerId,
    });

    const recorded = await module.exports.recordShipmentEvent(
        shipmentId,
        {
            event_type: 'transferred',
            from_holder: fromHolder,
            to_holder: toHolder,
        },
        {
            account,
            user,
            initiated_by_user_id,
            // The account-responsibility snap is the central
            // Slice 5 invariant: projection alone leaves
            // `current_account_id` unchanged for driver to_holders,
            // so the orchestrator must write it explicitly inside
            // the event-recording transaction.
            afterProjectionWrite: async ({ session }) => {
                if (reclaim.mutated) {
                    await shipmentsRepository.updateShipmentRouteChain(
                        shipmentId,
                        reclaim.hops,
                        { session }
                    );
                }
                await shipmentsRepository.updateShipmentCurrentAccountId(
                    shipmentId,
                    originAccountId,
                    { session }
                );
            },
        }
    );

    // `recordShipmentEvent` returns the projection it computed and
    // persisted via `updateShipmentProjection` — that pre-hook
    // projection still carries the previous controller because
    // projection's `applyAccountResponsibility` is a no-op for driver
    // `to_holder`s. The afterProjectionWrite hook above corrected the
    // persisted `current_account_id` to origin in the same Mongo
    // session, but the in-memory projection object the API returns
    // would otherwise be stale by exactly one field. Patch it here so
    // the action response reflects the final post-hook truth (route
    // chain plus account snap). No projection-engine change required.
    if (recorded && recorded.projection) {
        recorded.projection = {
            ...recorded.projection,
            current_account_id: originAccountId,
        };
    }
    return recorded;
}

// =====================================================================
// Slice 2 of the Delivery Run lifecycle correction — start_delivery_run
// =====================================================================
//
// Route-level driver action. Creates / reuses an active delivery run
// for the (active account, authenticated driver) pair, then fans out
// the existing `out_for_delivery` event to every eligible held
// shipment. Slice 2 deliberately keeps the run-model minimal: there is
// no per-shipment `delivery_run_id`, no shipment-run membership table,
// no manifest. The run state's only role is to gate Confirm Delivery
// (a driver who has not started a run cannot confirm).
//
// Per-shipment eligibility for the fan-out:
//   - shipment is `in_transit`;
//   - active account is `current_account_id` (no cross-account batch);
//   - shipment current_holder is the authenticated driver;
//   - shipment is `delivery_type === 'to_address'` (collection_location
//     uses `transfer_to_location` then `confirm_collection`, not the
//     last-mile run);
//   - no pending downstream account hop / partner-handoff / planned
//     location-dropoff (those would normally surface a different
//     action; the run must NOT silently override them — skip with an
//     explicit reason instead);
//   - no collection-location collection state.
//
// Slice 2 does NOT mutate `route_chain`, does NOT close/cancel/
// supersede route hops, and does NOT block the whole run because one
// shipment is skipped. Skipped shipments come back with a typed reason
// so the client can surface them per item.

// True when the route_chain carries a non-cancelled `partner` hop —
// either pending (pre-handoff) or active (post-handoff, awaiting the
// outcome report). Single source for "this shipment is partner-routed"
// decisions in `isStartDeliveryRunShipmentEligible`,
// `classifyDriverWorkspaceTask`, and `buildDropOffTargetDisplay`. Typed
// partner hops are the only routing truth.

// True when the supplied partner_id matches an `active` (post-handoff)
// `partner` hop on the route_chain. Used by the post-handoff partner
// outcome report path to confirm `current_holder.partner_id` is backed
// by the route plan, not an orphaned custody snapshot.

// Returns `null` when the shipment is eligible to move to
// out_for_delivery, otherwise a typed skip reason from
// START_DELIVERY_RUN_SKIP_REASONS. The query in
// `listShipmentsHeldByDriver` already filters by status / account /
// holder, but we re-check those here so the predicate is callable
// against any shipment fixture in tests and so the skip-with-reason
// payload remains symmetric with the orchestrator's defensive guards.

// Driver-held pre-run confirm-delivery visibility shape. The shipment
// already sits in the driver's `in_custody` workspace bucket and is
// exactly one user step (Start Delivery Run) away from emitting an
// enabled Confirm Delivery action — Start Run's fanout would move it
// to `out_for_delivery` and the existing OFD confirm-delivery shape
// would take over.
//
// The predicate is `isStartDeliveryRunShipmentEligible` verbatim:
// reusing the Start Run fanout candidate ensures Scan/Track only emit
// the disabled descriptor for shapes Start Run can actually advance.
// Submit authority is unchanged — `performConfirmDeliveryAction`
// still rejects every non-OFD shipment with
// `shipment_confirm_delivery_not_eligible`.

// Find or create the active delivery run for (account, driver). The
// active-slot uniqueness invariant ("at most one non-ended row per
// pair") is enforced by the partial unique index on
// `delivery_runs`. The service composes that durable invariant with a
// tiny retry loop so that:
//
//   1. concurrent starts converge on a single active row (loser
//      catches E11000 and re-reads to find the winner's row);
//   2. an expired-but-not-ended row is ended lazily before the new
//      insert (otherwise the partial unique index would block the
//      fresh row).
//
// Both transitions are race-safe: insert is mediated by the unique
// index; the lazy end is mediated by a narrow `{_id, ended_at: null}`
// filter so a competing caller that already ended the row produces a
// no-op. `MAX_ENSURE_RUN_RETRIES` is generous — realistic concurrency
// on a single (account, driver) pair never collides more than twice.
// Scan / Track Action Parity Slice 2 (corrected) — every emitted
// next-action descriptor (detail and scanner) carries `enabled` and
// `disabled_reason`. The wrapper applies actionable defaults to any
// descriptor that does not already opt in to a disabled variant.
//
// `enabled === true` ⇔ submission is expected to succeed for this
// actor on this shipment given backend authority. The orchestrator
// remains the sole authority and re-checks every condition on POST.
// `enabled === false` is reserved for narrow shapes where every
// resolver precondition holds except for one user-recoverable gate
// (today: driver `confirm_delivery` with a missing or expired
// delivery run). Mobile renders the descriptor verbatim and never
// re-derives availability from status / holder / run / account.

// Backend-owned copy for the disabled `confirm_delivery` descriptor
// emitted by Scan / Track Action Parity Slice 2 (corrected) is
// localized through the shared message-key dictionary, not held as
// service-local English constants. The two run-gate reasons reuse
// existing dictionary entries so the disabled descriptor speaks with
// one voice and Translation Ownership Law 2 holds:
//
//   `messageKeys.validation.shipmentConfirmDeliveryRunRequired` →
//     `validation.shipment_confirm_delivery_run_required`
//   `messageKeys.validation.shipmentConfirmDeliveryRunExpired` →
//     `validation.shipment_confirm_delivery_run_expired`
//
// Both keys also back the `performConfirmDeliveryAction` orchestrator
// errors, so the disabled-descriptor copy and the POST-rejection copy
// stay in sync by construction.

// Pure liveness check shared by every read surface that decides
// whether a `delivery_runs` row counts as the driver's active run:
// workspace endpoint, Scan / Track confirm-delivery visibility gate,
// and `ensureActiveDeliveryRun`. Live ⇔ row exists, has a stamped
// `expires_at`, and that timestamp is strictly in the future. The
// helper performs no I/O and never mutates the row.
function isLiveDeliveryRun(run, now) {
    if (!run) return false;
    if (!run.expires_at) return false;
    const cutoff = now instanceof Date ? now : new Date();
    const expiresAt = run.expires_at instanceof Date
        ? run.expires_at
        : new Date(run.expires_at);
    if (Number.isNaN(expiresAt.getTime())) return false;
    return expiresAt.getTime() > cutoff.getTime();
}

// Read-only confirm-delivery driver run gate. The gate is consulted by:
//   - `resolveScannerConfirmDeliveryAction` via `context.confirmDeliveryDriverRunGate`;
//   - `resolveConfirmDeliveryNextAction` driver branch via the
//     same key threaded through `resolveShipmentNextAction`.
// It is computed once per request by the controllers (passing the
// fetched shipment) and threaded through resolver context so the
// resolvers stay synchronous and pure.
//
// Two shapes admit a driver `confirm_delivery` descriptor (and hence a
// gate read):
//   - OFD shape — `current_status === 'out_for_delivery'`, the full
//     `isConfirmDeliveryEligible` predicate, and the driver is the
//     current holder. Gate state determines `enabled`: live → enabled,
//     missing/expired → disabled with the gate-supplied
//     `disabled_reason`.
//   - Driver-held pre-run shape —
//     `isStartDeliveryRunShipmentEligible(...) === null`
//     (in_transit, driver-held, current-controller, to_address, no
//     partner, no collection_location, no pending downstream account
//     hop). The descriptor is always disabled with the start-delivery-run
//     reason; the gate is still consulted so the visibility surfaces
//     share one repo-read site.
//
// Returns:
//   - `null` when the request shape cannot produce a driver
//     `confirm_delivery` descriptor. In that case the helper does
//     **not** read `deliveryRunsRepository`. The cheap-check skip set:
//       * actor is not a driver;
//       * shipment is missing or matches neither the OFD nor the
//         driver-held pre-run shape;
//       * `current_holder.user_id` does not match the authenticated
//         user (driver-branch holder-self requirement);
//       * authenticated user does not have an active driver role on
//         the active account.
//     Unrelated scanner/detail flows (pickup, transfer-to-location,
//     take-over-delivery, origin-last-mile-handoff, admin/ops detail,
//     partner shipments, collection-location delivery, pending downstream
//     hops, terminal states) never depend on a delivery-run read.
//   - `{ live: true, missing: false, expired: false, run_id }` when a
//     live (non-expired, non-ended) run exists.
//   - `{ live: false, missing: true,  expired: false, disabled_reason }`
//     when no non-ended row exists.
//   - `{ live: false, missing: false, expired: true,  disabled_reason }`
//     when the non-ended row's `expires_at <= now`.
//
// Strict invariants:
//   - This helper MUST NOT call `endRunIfNotEnded` or any other
//     mutator. Lazy ending of expired rows is owned by
//     `ensureActiveDeliveryRun` (Start Delivery Run).
//   - This helper MUST NOT throw on a missing/expired row. The shape
//     above is the wire contract for visibility callers.
//   - This helper MUST NOT widen visibility: a missing or expired row
//     produces a non-live verdict. The orchestrator
//     (`performConfirmDeliveryAction`) re-checks the run on submit
//     and is the sole authority for the distinct
//     `shipment_confirm_delivery_run_required` /
//     `shipment_confirm_delivery_run_expired` errors.
async function loadDriverConfirmDeliveryRunGate({
    account,
    user,
    activeMembership,
    userRoles,
    shipment,
    now,
    locale,
} = {}) {
    // Cheap actor checks. Admin/operations and unauthenticated callers
    // never see driver `confirm_delivery`; skip the repo read.
    if (!activeMembership || activeMembership.role !== 'driver') return null;
    if (!account || !account._id) return null;
    if (!user || !user.user_id) return null;

    // Cheap shape checks. The gate only matters when the resolver could
    // emit driver `confirm_delivery`; mirror its preconditions exactly
    // so we never read the run repo for shapes the resolver would
    // reject anyway.
    if (!shipment) return null;
    const isOfdEligible = isConfirmDeliveryEligible(shipment, account._id);
    const isPreRunEligible = isDriverHeldPreRunConfirmDeliveryShape(
        shipment,
        account._id,
        user.user_id,
    );
    if (!isOfdEligible && !isPreRunEligible) return null;

    const holderUserId = shipment.current_holder?.user_id
        ? String(shipment.current_holder.user_id)
        : null;
    if (!holderUserId || holderUserId !== String(user.user_id)) return null;

    if (!hasActiveDriverRoleInAccount(userRoles, user.user_id, String(account._id))) {
        return null;
    }

    // Only after every cheap check passes do we touch the
    // delivery_runs repository. The read is a single
    // `findCurrentRunByDriverAccount` call — no mutator, no lazy end.
    const cutoff = now instanceof Date ? now : new Date();
    const run = await deliveryRunsRepository.findCurrentRunByDriverAccount({
        account_id: String(account._id),
        driver_user_id: String(user.user_id),
    });

    if (!run) {
        return {
            live: false,
            missing: true,
            expired: false,
            disabled_reason: mapReadableMessage(
                messageKeys.validation.shipmentConfirmDeliveryRunRequired,
                locale,
            ),
        };
    }
    if (!isLiveDeliveryRun(run, cutoff)) {
        return {
            live: false,
            missing: false,
            expired: true,
            disabled_reason: mapReadableMessage(
                messageKeys.validation.shipmentConfirmDeliveryRunExpired,
                locale,
            ),
        };
    }
    return {
        live: true,
        missing: false,
        expired: false,
        run_id: run._id ? String(run._id) : null,
    };
}

const MAX_ENSURE_RUN_RETRIES = 5;
async function ensureActiveDeliveryRun({ account, user, now }) {
    const accountId = String(account._id);
    const driverUserId = String(user.user_id);
    const cutoff = now instanceof Date ? now : new Date();

    for (let attempt = 0; attempt < MAX_ENSURE_RUN_RETRIES; attempt += 1) {
        const existing = await deliveryRunsRepository.findCurrentRunByDriverAccount({
            account_id: accountId,
            driver_user_id: driverUserId,
        });

        if (isLiveDeliveryRun(existing, cutoff)) {
            // Live active run — reuse.
            return { run: existing, created: false };
        }

        if (existing) {
            // Expired-but-not-ended row blocks the partial unique
            // index. End it lazily so the new insert can succeed.
            const expiryStamp = existing.expires_at instanceof Date
                ? existing.expires_at
                : cutoff;
            await deliveryRunsRepository.endRunIfNotEnded(existing._id, expiryStamp);
        }

        try {
            const run = await deliveryRunsRepository.createRun({
                account_id: accountId,
                driver_user_id: driverUserId,
                started_at: cutoff,
            });
            return { run, created: true };
        } catch (err) {
            if (deliveryRunsRepository.isDuplicateKeyError(err)) {
                // A competing request inserted the active row first
                // (or our lazy-end raced with another caller's
                // lazy-end + insert). Retry: the next read converges
                // on whichever row currently occupies the slot.
                continue;
            }
            throw err;
        }
    }

    // Race exhausted only if MAX_ENSURE_RUN_RETRIES concurrent
    // requests collided on the same (account, driver) — practically
    // impossible for a single driver. The not-eligible key is the
    // safest mapping (the route's role gate already proves the
    // driver is allowed; the failure here is operational, not
    // authorization). The catch path lets the controller surface a
    // 403 with a clean validation message.
    throw new Error('shipment_start_delivery_run_not_eligible');
}

function formatDeliveryRunEnvelope(run) {
    if (!run) return null;
    return {
        id: run._id ? String(run._id) : null,
        account_id: run.account_id ? String(run.account_id) : null,
        driver_user_id: run.driver_user_id ? String(run.driver_user_id) : null,
        started_at: run.started_at || null,
        expires_at: run.expires_at || null,
        ended_at: run.ended_at || null,
    };
}

async function performStartDeliveryRunAction(payload, context = {}) {
    const account = context.account;
    const user = context.user;
    const userRoles = context.userRoles;
    const activeMembership = context.activeMembership;
    const initiated_by_user_id = context.initiated_by_user_id || user?.user_id;

    if (!account || !account._id) {
        throw new Error('shipment_event_no_standing');
    }
    if (!user || !user.user_id) {
        throw new Error('shipment_event_payload_invalid');
    }
    if (!initiated_by_user_id) {
        throw new Error('shipment_event_payload_invalid');
    }

    const role = activeMembership?.role;
    if (role !== 'driver') {
        throw new Error('shipment_start_delivery_run_role_invalid');
    }

    const accountIdStr = String(account._id);
    if (!hasActiveDriverRoleInAccount(userRoles, user.user_id, accountIdStr)) {
        throw new Error('shipment_start_delivery_run_not_eligible');
    }

    // Reject hostile body fields. The route validator already rejects
    // these at the wire, but direct service callers (internal flows /
    // tests) cannot smuggle anything past the action either.
    rejectIfActionPayloadHasFields(payload, 'shipment_action_field_not_allowed');

    const driverUserIdStr = String(user.user_id);
    const heldShipments = await shipmentsRepository.listShipmentsHeldByDriver({
        account_id: accountIdStr,
        driver_user_id: driverUserIdStr,
    });

    // Find or create the active run BEFORE fanning out events. Confirm
    // Delivery's run gate reads this row, so the run must exist by the
    // time the per-shipment events land.
    const { run, created: runCreated } = await ensureActiveDeliveryRun({ account, user });

    const results = [];
    for (const shipment of heldShipments) {
        const skipReason = isStartDeliveryRunShipmentEligible(
            shipment,
            accountIdStr,
            driverUserIdStr
        );
        const shipmentId = shipment._id ? String(shipment._id) : null;
        if (skipReason) {
            results.push({
                shipment_id: shipmentId,
                status: 'skipped',
                reason: skipReason,
            });
            continue;
        }
        const fromHolder = (() => {
            const ch = shipment.current_holder;
            const snap = { holder_type: ch.holder_type };
            if (ch.user_id) snap.user_id = String(ch.user_id);
            return snap;
        })();
        const toHolder = { holder_type: 'driver', user_id: driverUserIdStr };
        try {
            const { event } = await module.exports.recordShipmentEvent(
                shipmentId,
                {
                    event_type: 'out_for_delivery',
                    from_holder: fromHolder,
                    to_holder: toHolder,
                },
                { account, user, initiated_by_user_id }
            );
            results.push({
                shipment_id: shipmentId,
                status: 'started',
                event_id: event && event._id ? String(event._id) : null,
            });
        } catch (error) {
            // One bad shipment must not block the rest of the run. Log
            // through the error message so callers can correlate.
            results.push({
                shipment_id: shipmentId,
                status: 'error',
                reason: error?.message || 'shipment_event_failed',
            });
        }
    }

    return {
        run: formatDeliveryRunEnvelope(run),
        run_created: runCreated,
        results,
    };
}

// =====================================================================
// Driver workspace read model
// =====================================================================
//
// Backend-owned read model for the mobile Track screen. Returns:
//   - `active_run`: the driver's current non-ended delivery run for
//     the active account if it exists AND is not expired; otherwise
//     `null`. Read-only — this endpoint MUST NOT lazy-end expired
//     runs (Start Delivery Run owns that transition);
//   - `buckets.in_custody` / `buckets.on_route`: shipments currently
//     held by the authenticated driver in the active account, split
//     by whether the driver has an active run. The buckets are
//     workspace UX containers, NOT new lifecycle statuses. A
//     shipment's `current_status` (in_transit / out_for_delivery)
//     and `delivery_type` are unchanged by which bucket it appears
//     in.
//
// Bucket assignment rule:
//   - `active_run === null` → every held shipment goes to `in_custody`;
//   - `active_run !== null` → every held shipment goes to `on_route`.
//
// Per-shipment task descriptor (workspace UX hint, not a lifecycle
// permission grant):
//   - `task.type`:
//     - `deliver` for `delivery_type === 'to_address'` with no typed
//       partner hop on the route, no collection_location_id, and no
//       pending downstream account hop (the recipient-delivery shape
//       Start Run fans out to `out_for_delivery`);
//     - `drop_off` for any other lifecycle-recognised handoff shape
//       (partner pre-handoff, planned location dropoff, pending
//       account hop, collection_location delivery type);
//     - `unknown` only when the shipment shape cannot be classified
//       confidently — never invent lifecycle permission.
//   - `task.enabled`:
//     - `deliver`: enabled when `active_run !== null` AND status is
//       `out_for_delivery`. The actual confirm-delivery active-run
//       gate lives in `performConfirmDeliveryAction`'s driver branch
//       and is unchanged by this endpoint.
//     - `drop_off`: enabled when `active_run !== null` (mobile UX
//       gate). Backend handoff endpoints (transfer_to_partner /
//       transfer_to_location / etc.) are NOT run-gated by this read
//       endpoint; they keep their own eligibility predicates.
//   - `task.disabled_reason` is a short copy hint when `enabled`
//     is false; mobile renders it verbatim.
//
// Strict read-only contract: this method MUST NOT mutate shipments,
// delivery_runs, route_chain, current_holder, or current_account_id;
// MUST NOT record events; MUST NOT call `endRunIfNotEnded` /
// `createRun`; MUST NOT add shipment-level run membership.
function classifyDriverWorkspaceTask(shipment) {
    if (!shipment) return { type: 'unknown' };
    // Single source of truth: same canonical final-mile predicate the
    // driver pickup label resolver and start-run eligibility predicate
    // consume. Workspace must agree with scanner/detail; one rule, one
    // place.
    if (isDriverPickupForDeliveryShape(shipment)) {
        return { type: 'deliver' };
    }
    return { type: 'drop_off' };
}

function buildWorkspaceTaskDescriptor(shipment, hasActiveRun, locale) {
    const classification = classifyDriverWorkspaceTask(shipment);
    const deliverLabel = mapReadableMessage(messageKeys.shipmentWorkspace.taskDeliver, locale);
    const dropOffLabel = mapReadableMessage(messageKeys.shipmentWorkspace.taskDropOff, locale);
    if (classification.type === 'deliver') {
        const status = String(shipment.current_status);
        if (!hasActiveRun) {
            return {
                type: 'deliver',
                label: deliverLabel,
                enabled: false,
                disabled_reason: mapReadableMessage(
                    messageKeys.shipmentWorkspace.disabledRunRequiredToConfirm,
                    locale,
                ),
            };
        }
        if (status === 'out_for_delivery') {
            return {
                type: 'deliver',
                label: deliverLabel,
                enabled: true,
                disabled_reason: null,
            };
        }
        // Active run, but the shipment itself is still `in_transit`.
        // Start Run only fans out at run-create time, so a shipment
        // picked up after the run was created stays `in_transit` until
        // its own fanout fires.
        return {
            type: 'deliver',
            label: deliverLabel,
            enabled: false,
            disabled_reason: mapReadableMessage(
                messageKeys.shipmentWorkspace.disabledDeliveryNotStarted,
                locale,
            ),
        };
    }
    // Drop-off / handoff shape.
    if (!hasActiveRun) {
        return {
            type: 'drop_off',
            label: dropOffLabel,
            enabled: false,
            disabled_reason: mapReadableMessage(
                messageKeys.shipmentWorkspace.disabledRunRequiredToDropOff,
                locale,
            ),
        };
    }
    return {
        type: 'drop_off',
        label: dropOffLabel,
        enabled: true,
        disabled_reason: null,
    };
}

function buildCustomerDisplay(sender) {
    if (!sender) return { label: null, kind: null };
    const company = typeof sender.company_name === 'string' ? sender.company_name.trim() : '';
    if (company) return { label: company, kind: 'business' };
    const name = typeof sender.name === 'string' ? sender.name.trim() : '';
    if (name) return { label: name, kind: 'person' };
    return { label: null, kind: null };
}

function buildDestinationCityDisplay(city, locale) {
    if (!city || !city._id) return null;
    const name = city.name ?? null;
    const name_ar = city.name_ar ?? null;
    const label = locale === 'ar' ? (name_ar || name) : (name || name_ar);
    return { id: String(city._id), name, name_ar, label: label ?? null };
}

function normalizeCityIdField(value) {
    if (!value) return null;
    if (typeof value === 'object' && value._id) return String(value._id);
    return String(value);
}

function buildDropOffTargetDisplay(shipment, refs, locale) {
    if (classifyDriverWorkspaceTask(shipment).type !== 'drop_off') return null;

    // Route-chain authority comes first: a non-cancelled account hop is
    // an account-backed routing step. After exhausting account hops, a
    // typed partner hop on the route surfaces the partner target.
    const routeReceiverAccountId = getExpectedRouteReceiverAccountId(shipment);
    if (routeReceiverAccountId) {
        const account = refs.route_chain_accounts.get(routeReceiverAccountId);
        return {
            type: 'account',
            id: routeReceiverAccountId,
            label: account ? (account.name ?? null) : null,
        };
    }

    const partnerHopId = shipmentsReadService.resolvePartnerIdForDisplay(shipment);
    if (partnerHopId && hasNonCancelledPartnerHop(shipment)) {
        return {
            type: 'partner',
            id: String(partnerHopId),
            label: refs.partner ? (refs.partner.name ?? null) : null,
        };
    }

    if (shipment.collection_location_id) {
        const pl = refs.collection_location;
        const label = pl
            ? (locale === 'ar' ? (pl.name_ar || pl.name) : (pl.name || pl.name_ar))
            : null;
        return {
            type: 'collection_location',
            id: String(shipment.collection_location_id),
            label: label ?? null,
        };
    }

    return null;
}

async function formatDriverWorkspaceShipment(shipment, hasActiveRun, refs, locale) {
    return {
        id: shipment._id ? String(shipment._id) : null,
        tracking_id: shipment.tracking_id || null,
        package_count: shipment.package_count ?? null,
        current_status: shipment.current_status || null,
        current_holder: shipment.current_holder || null,
        current_account_id: shipment.current_account_id ? String(shipment.current_account_id) : null,
        origin_account_id: shipment.origin_account_id ? String(shipment.origin_account_id) : null,
        delivery_type: shipment.delivery_type || null,
        collection_location_id: shipment.collection_location_id ? String(shipment.collection_location_id) : null,
        sender: shipment.sender || null,
        recipient: shipment.recipient || null,
        from_city_id: normalizeCityIdField(shipment.from_city_id),
        to_city_id: normalizeCityIdField(shipment.to_city_id),
        last_event_at: shipment.last_event_at || null,
        task: buildWorkspaceTaskDescriptor(shipment, hasActiveRun, locale),
        display: {
            customer: buildCustomerDisplay(shipment.sender),
            destination_city: buildDestinationCityDisplay(shipment.to_city_id, locale),
            drop_off_target: buildDropOffTargetDisplay(shipment, refs, locale),
        },
    };
}

async function getDriverWorkspace(context = {}) {
    const account = context.account;
    const user = context.user;
    const userRoles = context.userRoles;
    const activeMembership = context.activeMembership;
    const locale = context.locale || 'en';

    if (!account || !account._id) {
        throw new Error('shipment_driver_workspace_not_eligible');
    }
    if (!user || !user.user_id) {
        throw new Error('shipment_driver_workspace_not_eligible');
    }

    const role = activeMembership?.role;
    if (role !== 'driver') {
        throw new Error('shipment_driver_workspace_role_invalid');
    }

    const accountIdStr = String(account._id);
    const driverUserIdStr = String(user.user_id);
    if (!hasActiveDriverRoleInAccount(userRoles, driverUserIdStr, accountIdStr)) {
        throw new Error('shipment_driver_workspace_not_eligible');
    }

    // Active-run lookup mirrors the confirm-delivery gate exactly:
    // the repository returns the current non-ended row regardless of
    // expiry; this read surface then applies the `expires_at > now`
    // check itself via `isLiveDeliveryRun`. The same helper is used by
    // the Scan / Track Action Parity Slice 2 confirm-delivery
    // visibility gate (`loadDriverConfirmDeliveryRunGate`) so all
    // three read surfaces (workspace, scanner, detail) compute live
    // identically. This endpoint MUST NOT lazy-end an expired row —
    // Start Delivery Run owns that transition.
    const now = new Date();
    const currentRun = await deliveryRunsRepository.findCurrentRunByDriverAccount({
        account_id: accountIdStr,
        driver_user_id: driverUserIdStr,
    });
    const isLiveActiveRun = isLiveDeliveryRun(currentRun, now);
    const activeRun = isLiveActiveRun ? formatDeliveryRunEnvelope(currentRun) : null;

    const heldShipments = await shipmentsRepository.listDriverWorkspaceShipments({
        account_id: accountIdStr,
        driver_user_id: driverUserIdStr,
    });

    const formatted = await Promise.all(
        heldShipments.map(async (shipment) => {
            const refs = await shipmentsReadService.loadShipmentRoutingRefs(shipment);
            return formatDriverWorkspaceShipment(shipment, isLiveActiveRun, refs, locale);
        })
    );
    const completed = await collectDriverWorkspaceCompletedBucket({
        account_id: accountIdStr,
        driver_user_id: driverUserIdStr,
        now,
        locale,
    });

    const buckets = isLiveActiveRun
        ? { in_custody: [], on_route: formatted, completed }
        : { in_custody: formatted, on_route: [], completed };

    return {
        active_run: activeRun,
        buckets,
    };
}

// Workspace `completed` bucket — recent driver-completed work, backed
// by shipment events. The driver is considered to have completed work
// on a shipment when:
//   - the active account reported a `delivered` or `transferred` event
//     within the retention window;
//   - the event's `from_holder` was this driver (`holder_type: 'driver'`
//     + `user_id` match);
//   - the driver is no longer the current holder of the shipment
//     (otherwise the shipment is still active driver work and belongs
//     in `in_custody` / `on_route`).
// The bucket is read-only history/proof, not a lifecycle status. It is
// bounded by the retention window and the per-account cap so the
// workspace stays responsive on accounts with high throughput.
const DRIVER_WORKSPACE_COMPLETED_WINDOW_MS = 7 * 24 * 60 * 60 * 1000; // 7 days
const DRIVER_WORKSPACE_COMPLETED_LIMIT = 50;

async function collectDriverWorkspaceCompletedBucket({
    account_id,
    driver_user_id,
    now,
    locale,
}) {
    const since = new Date(now.getTime() - DRIVER_WORKSPACE_COMPLETED_WINDOW_MS);
    const eventRows = await shipmentEventsRepository.findRecentDriverCompletedShipmentIds({
        account_id,
        driver_user_id,
        since,
        limit: DRIVER_WORKSPACE_COMPLETED_LIMIT,
    });
    if (!eventRows || !eventRows.length) return [];

    const completedAtById = new Map(
        eventRows.map((row) => [String(row.shipment_id), row.completed_at]),
    );
    const shipments = await shipmentsRepository.listShipmentsByIds(
        eventRows.map((row) => row.shipment_id),
    );
    if (!shipments || !shipments.length) return [];

    // Re-confirm that the driver is no longer the current holder so a
    // shipment the driver still actively holds (and would already
    // appear in `in_custody` / `on_route`) cannot also land here.
    const driverUserIdStr = String(driver_user_id);
    const eligible = shipments.filter((shipment) => {
        const holder = shipment.current_holder;
        if (!holder) return true;
        if (holder.holder_type !== 'driver') return true;
        return String(holder.user_id || '') !== driverUserIdStr;
    });

    const formatted = await Promise.all(
        eligible.map(async (shipment) => {
            const refs = await shipmentsReadService.loadShipmentRoutingRefs(shipment);
            return formatDriverWorkspaceCompletedShipment({
                shipment,
                refs,
                locale,
                completed_at: completedAtById.get(String(shipment._id)) || null,
            });
        }),
    );

    // Most-recent completion first.
    formatted.sort((a, b) => {
        const aTime = a.completed_at ? new Date(a.completed_at).getTime() : 0;
        const bTime = b.completed_at ? new Date(b.completed_at).getTime() : 0;
        return bTime - aTime;
    });

    return formatted;
}

function formatDriverWorkspaceCompletedShipment({ shipment, refs, locale, completed_at }) {
    return {
        id: shipment._id ? String(shipment._id) : null,
        tracking_id: shipment.tracking_id || null,
        package_count: shipment.package_count ?? null,
        current_status: shipment.current_status || null,
        current_holder: shipment.current_holder || null,
        current_account_id: shipment.current_account_id ? String(shipment.current_account_id) : null,
        origin_account_id: shipment.origin_account_id ? String(shipment.origin_account_id) : null,
        delivery_type: shipment.delivery_type || null,
        collection_location_id: shipment.collection_location_id ? String(shipment.collection_location_id) : null,
        sender: shipment.sender || null,
        recipient: shipment.recipient || null,
        from_city_id: normalizeCityIdField(shipment.from_city_id),
        to_city_id: normalizeCityIdField(shipment.to_city_id),
        last_event_at: shipment.last_event_at || null,
        completed_at: completed_at || null,
        display: {
            customer: buildCustomerDisplay(shipment.sender),
            destination_city: buildDestinationCityDisplay(shipment.to_city_id, locale),
            drop_off_target: buildDropOffTargetDisplay(shipment, refs, locale),
        },
    };
}

// Slice 1 own-network terminal action: confirm_delivery. Records a
// `delivered` event whose to_holder is the recipient. Confirmation
// derivation produces `'reported'` (Phase 2A delivered rule — recipient
// has no auth/proof in the current model). Projection still advances to
// current_status='delivered' and current_holder={holder_type:'recipient'}.
//
// Strict non-mutation rules (mirrors the dispatch action):
//   - route_chain is NOT touched (the to_address own-network terminal
//     step is not a route advancement).
//   - current_account_id is NOT moved (recipient holder is non-account,
//     so projection's applyAccountResponsibility is a no-op).
//
// Authority rules:
//   - admin/operations: empty body.
//   - driver: empty body AND driver must be the current holder
//     (shipment.current_holder.user_id === authenticated user). A driver
//     who is not the current holder cannot close someone else's
//     delivery.
async function performConfirmDeliveryAction(shipmentId, payload, context = {}) {
    if (!shipmentId) {
        throw new Error('shipment_event_payload_invalid');
    }

    const account = context.account;
    const user = context.user;
    const activeMembership = context.activeMembership;
    const initiated_by_user_id = context.initiated_by_user_id || user?.user_id;

    if (!account || !account._id) {
        throw new Error('shipment_event_no_standing');
    }
    if (!initiated_by_user_id) {
        throw new Error('shipment_event_payload_invalid');
    }

    const role = activeMembership?.role;
    if (role !== 'admin' && role !== 'operations' && role !== 'driver') {
        throw new Error('shipment_confirm_delivery_role_invalid');
    }

    rejectIfActionPayloadHasFields(payload, 'shipment_action_field_not_allowed');

    const shipment = await shipmentsRepository.findById(shipmentId);
    if (!shipment) {
        throw new Error('shipment_not_found');
    }

    if (!hasAccountStanding(shipment, account._id)) {
        throw new Error('shipment_event_no_standing');
    }

    if (!isConfirmDeliveryEligible(shipment, account._id)) {
        throw new Error('shipment_confirm_delivery_not_eligible');
    }

    if (role === 'driver') {
        // Re-check at the orchestrator: a crafted submit by a driver who
        // is not the current holder must not sneak past the resolver
        // gate. The resolver controls visibility only; the orchestrator
        // is the authoritative authority gate.
        const holderUserId = shipment.current_holder?.user_id
            ? String(shipment.current_holder.user_id)
            : null;
        if (!holderUserId || holderUserId !== String(user.user_id)) {
            throw new Error('shipment_confirm_delivery_role_invalid');
        }

        // Slice 2: a driver can confirm delivery only inside an active,
        // non-expired delivery run scoped to (active account, driver).
        // This is the run-gate that turns custody pickup
        // (`dispatch_to_driver` / `Pick Up For Delivery`) into a
        // recipient-facing close-out: the driver must have signaled
        // "I am now in delivery mode" via `start_delivery_run`.
        //
        // The repository returns the current non-ended row (if any),
        // regardless of expiry. The service distinguishes the two
        // production-reachable failure shapes:
        //   - no row at all → `_required` (driver never started a run);
        //   - row exists but `expires_at <= now` → `_expired` (driver
        //     started a run earlier; it timed out before they
        //     confirmed). The expired row will be lazily ended the
        //     next time the driver calls `start_delivery_run`.
        const now = new Date();
        const currentRun = await deliveryRunsRepository.findCurrentRunByDriverAccount({
            account_id: String(account._id),
            driver_user_id: String(user.user_id),
        });
        if (!currentRun) {
            throw new Error('shipment_confirm_delivery_run_required');
        }
        if (!currentRun.expires_at || currentRun.expires_at <= now) {
            throw new Error('shipment_confirm_delivery_run_expired');
        }
    }

    const fromHolder = buildHolderSnapshotOrThrow(
        shipment.current_holder,
        'shipment_confirm_delivery_not_eligible'
    );
    const toHolder = { holder_type: 'recipient' };

    return module.exports.recordShipmentEvent(
        shipmentId,
        {
            event_type: 'delivered',
            from_holder: fromHolder,
            to_holder: toHolder,
        },
        { account, user, initiated_by_user_id }
    );
}

// Slice 2 own-network terminal action: confirm_collection. Records a
// `delivered` event whose to_holder is the recipient. Confirmation
// derivation produces `'reported'` (Phase 2A delivered rule — recipient
// has no auth/proof in the current model). Projection still advances to
// current_status='delivered' and current_holder={holder_type:'recipient'}.
//
// Strict non-mutation rules (mirrors Slice 1):
//   - route_chain is NOT touched.
//   - current_account_id is NOT moved (recipient holder is non-account).
//
// Authority rules:
//   - admin/operations: empty body.
//   - driver: rejected. Slice 2 does not implement driver collection
//     confirmation. The role gate at the route handles the route layer;
//     the orchestrator re-checks for defense-in-depth.
//
// Defense-in-depth location ownership: when the shipment carries a
// collection_location_id, the location must belong to the active account
// and be active. When current_holder is a location holder, the holder
// location must also belong to the active account. Mirrors the create-
// time validateCreateCollectionLocation pattern. Client cannot supply a
// location id — there is no body field for it.
async function performConfirmCollectionAction(shipmentId, payload, context = {}) {
    if (!shipmentId) {
        throw new Error('shipment_event_payload_invalid');
    }

    const account = context.account;
    const user = context.user;
    const activeMembership = context.activeMembership;
    const initiated_by_user_id = context.initiated_by_user_id || user?.user_id;

    if (!account || !account._id) {
        throw new Error('shipment_event_no_standing');
    }
    if (!initiated_by_user_id) {
        throw new Error('shipment_event_payload_invalid');
    }

    const role = activeMembership?.role;
    if (role !== 'admin' && role !== 'operations') {
        throw new Error('shipment_confirm_collection_role_invalid');
    }

    rejectIfActionPayloadHasFields(payload, 'shipment_action_field_not_allowed');

    const shipment = await shipmentsRepository.findById(shipmentId);
    if (!shipment) {
        throw new Error('shipment_not_found');
    }

    if (!hasAccountStanding(shipment, account._id)) {
        throw new Error('shipment_event_no_standing');
    }

    if (!isConfirmCollectionEligible(shipment, account._id)) {
        throw new Error('shipment_confirm_collection_not_eligible');
    }

    const activeAccountId = String(account._id);

    // Defense-in-depth: collection_location_id must belong to the active
    // account and be active. The create-time path enforces this, so a
    // production shipment in ready_for_pickup with a stale or cross-
    // account collection_location_id is not expected — but the explicit
    // check makes the contract auditable and protects against test
    // fixtures or future create-flow regressions.
    if (shipment.collection_location_id) {
        const collectionLocation = await locationsRepository.findById(shipment.collection_location_id);
        if (!collectionLocation) {
            throw new Error('shipment_confirm_collection_location_invalid');
        }
        if (collectionLocation.is_active !== true) {
            throw new Error('shipment_confirm_collection_location_invalid');
        }
        const collectionLocationAccountId = collectionLocation.account_id ? String(collectionLocation.account_id) : null;
        if (!collectionLocationAccountId || collectionLocationAccountId !== activeAccountId) {
            throw new Error('shipment_confirm_collection_location_invalid');
        }
    }

    // Defense-in-depth: when current_holder is a location holder,
    // require the holder location to belong to the active account too.
    // Under V1 the ready_for_pickup auto-transition leaves
    // current_holder as an account holder (the final receiver), so this
    // branch is rarely hit; it covers any future projection refinement
    // that moves current_holder to a location once the parcel is in the
    // collection-location facility.
    if (shipment.current_holder?.holder_type === 'location' && shipment.current_holder.location_id) {
        const holderLocation = await locationsRepository.findById(shipment.current_holder.location_id);
        if (!holderLocation) {
            throw new Error('shipment_confirm_collection_location_invalid');
        }
        if (holderLocation.is_active !== true) {
            throw new Error('shipment_confirm_collection_location_invalid');
        }
        const holderLocationAccountId = holderLocation.account_id ? String(holderLocation.account_id) : null;
        if (!holderLocationAccountId || holderLocationAccountId !== activeAccountId) {
            throw new Error('shipment_confirm_collection_location_invalid');
        }
    }

    const fromHolder = buildHolderSnapshotOrThrow(
        shipment.current_holder,
        'shipment_confirm_collection_not_eligible'
    );
    const toHolder = { holder_type: 'recipient' };

    return module.exports.recordShipmentEvent(
        shipmentId,
        {
            event_type: 'delivered',
            from_holder: fromHolder,
            to_holder: toHolder,
        },
        { account, user, initiated_by_user_id }
    );
}

// Own-location custody action: transfer_to_location. Records a
// `transferred` event whose to_holder is the route's next typed
// `location` hop. Clients never select a location at action time —
// changing the planned location is a separate reroute/edit-location
// workflow.
//
// Route_chain advancement:
//   - The matching pending location hop is moved to `active`, and any
//     active sender hop on the chain is moved to `completed`. The
//     advancement is pre-computed and committed via
//     `afterProjectionWrite` so event / projection / route_chain land
//     in the same transaction.
//
// current_account_id rule:
//   - Not moved. The location holder is non-account, so the
//     projection's applyAccountResponsibility is a no-op for this
//     event. Account responsibility movement is exclusively an
//     account-hop concept.
//
// Authority rules:
//   - body must be empty (`{}`); any field is rejected.
//   - admin / operations / driver actor allowed.
//   - driver must be the current holder
//     (shipment.current_holder.user_id === auth user).
//
// Target derivation:
//   - target = the route's next typed `location` hop (the route-plan
//     rules module's `getExpectedLocationReceiver`).
//   - The eligibility guard already required a typed location hop to
//     be first-pending overall (no skipping past earlier hops).
//   - The shipment-level `collection_location_id` is the recipient-
//     collection field; it is NOT used for routing.
//
// Confirmation rule (action-local — does not change the global
// /events confirmation derivation):
//   - driver actor                                            → reported
//   - admin/ops with activeMembership.default_location_id     → confirmed
//     === derived target location id
//   - admin/ops with no/different default_location_id          → reported
//
// The trusted `confirmationStateOverride` context option on
// `recordShipmentEvent` lets this rule fire without affecting any
// other action's behavior.
//
// Defense-in-depth location ownership: the derived location must exist,
// be active, and its `account_id` must equal the route hop's
// `account_id` (the hop names the owner). The locations repository
// is the source of truth.
function readMembershipDefaultLocationId(activeMembership) {
    if (!activeMembership) return null;
    const raw = activeMembership.default_location_id;
    if (!raw) return null;
    if (typeof raw === 'string') return raw;
    if (shipmentsCreateService.isRawObjectIdLike(raw)) return String(raw);
    if (typeof raw === 'object' && raw._id) return String(raw._id);
    return null;
}

async function performTransferToLocationAction(shipmentId, payload, context = {}) {
    if (!shipmentId) {
        throw new Error('shipment_event_payload_invalid');
    }

    const account = context.account;
    const user = context.user;
    const userRoles = context.userRoles;
    const activeMembership = context.activeMembership;
    const initiated_by_user_id = context.initiated_by_user_id || user?.user_id;

    if (!account || !account._id) {
        throw new Error('shipment_event_no_standing');
    }
    if (!initiated_by_user_id) {
        throw new Error('shipment_event_payload_invalid');
    }

    const role = activeMembership?.role;
    if (role !== 'admin' && role !== 'operations' && role !== 'driver') {
        throw new Error('shipment_transfer_to_location_role_invalid');
    }

    // Body must be empty — the action executes the predetermined
    // location transfer; the client cannot pick a location at action
    // time.
    if (payload !== undefined && payload !== null) {
        if (typeof payload !== 'object' || Array.isArray(payload)) {
            throw new Error('shipment_action_payload_invalid');
        }
        if (Object.keys(payload).length > 0) {
            throw new Error('shipment_action_field_not_allowed');
        }
    }

    const shipment = await shipmentsRepository.findById(shipmentId);
    if (!shipment) {
        throw new Error('shipment_not_found');
    }

    if (!hasAccountStanding(shipment, account._id)) {
        throw new Error('shipment_event_no_standing');
    }

    if (!isTransferToLocationEligible(shipment, account._id)) {
        throw new Error('shipment_transfer_to_location_not_eligible');
    }

    if (role === 'driver') {
        // Re-check at the orchestrator: a crafted submit by a driver who
        // is not the current holder must not sneak past the resolver
        // gate.
        const holderUserId = shipment.current_holder?.user_id
            ? String(shipment.current_holder.user_id)
            : null;
        if (!holderUserId || holderUserId !== String(user.user_id)) {
            throw new Error('shipment_transfer_to_location_role_invalid');
        }
        if (!hasActiveDriverRoleInAccount(userRoles, user.user_id, String(account._id))) {
            throw new Error('shipment_transfer_to_location_role_invalid');
        }
    }

    // Derive the target from the route_chain's next typed `location`
    // hop. The eligibility predicate already enforced this exists;
    // re-deriving here keeps the contract local to readers of this
    // function and surfaces drift as a hard reject rather than a
    // silent fallback.
    const expectedLocationReceiver = getExpectedLocationReceiver(shipment);
    if (!expectedLocationReceiver || !expectedLocationReceiver.location_id) {
        throw new Error('shipment_transfer_to_location_not_eligible');
    }
    const targetLocationId = String(expectedLocationReceiver.location_id);
    const hopOwnerAccountId = expectedLocationReceiver.account_id
        ? String(expectedLocationReceiver.account_id)
        : null;

    // Server-resolve location ownership + active state. The target came
    // from the shipment's route plan; defense-in-depth verifies the
    // location still exists, is active, and is owned by the same
    // account the route_chain hop names. The location may belong to a
    // different account than the current controller (e.g. customer
    // route owned by A with a downstream location hop owned by B): the
    // hop names the owner, not the active account.
    const location = await locationsRepository.findById(targetLocationId);
    if (!location) {
        throw new Error('shipment_transfer_to_location_location_invalid');
    }
    if (location.is_active !== true) {
        throw new Error('shipment_transfer_to_location_location_invalid');
    }
    const locationAccountId = location.account_id ? String(location.account_id) : null;
    if (
        !locationAccountId
        || !hopOwnerAccountId
        || locationAccountId !== hopOwnerAccountId
    ) {
        throw new Error('shipment_transfer_to_location_location_invalid');
    }

    const fromHolder = buildHolderSnapshotOrThrow(
        shipment.current_holder,
        'shipment_transfer_to_location_not_eligible'
    );
    const toHolder = {
        holder_type: 'location',
        location_id: targetLocationId,
    };

    // Action-local confirmation derivation. Driver always reports;
    // admin/ops only confirm when the active member's default location
    // matches the derived target location.
    let confirmationStateOverride = 'reported';
    if (role === 'admin' || role === 'operations') {
        const defaultLocationId = readMembershipDefaultLocationId(activeMembership);
        if (defaultLocationId && defaultLocationId === targetLocationId) {
            confirmationStateOverride = 'confirmed';
        }
    }

    // Pre-compute the advanced route_chain so the event/projection/
    // route_chain write commit together inside the recordShipmentEvent
    // transaction. The advancement is idempotent — re-applying the
    // same args after a successful run is a no-op — so withTransaction
    // retries re-run safely.
    const advancedRouteChain = advanceTransferToLocation(shipment.route_chain, {
        locationId: targetLocationId,
    });

    return module.exports.recordShipmentEvent(
        shipmentId,
        {
            event_type: 'transferred',
            from_holder: fromHolder,
            to_holder: toHolder,
        },
        {
            account,
            user,
            initiated_by_user_id,
            confirmationStateOverride,
            afterProjectionWrite: async ({ session }) => {
                await shipmentsRepository.updateShipmentRouteChain(
                    shipmentId,
                    advancedRouteChain.hops,
                    { session }
                );
            },
        }
    );
}

// ------------------------------------------------------------------
// V3 Phase 2A — recordShipmentEvent
// ------------------------------------------------------------------
//
// Phase 2A is a thin command boundary. Per
// `docs/architecture/shipment-lifecycle-v3-phase-2a-event-command-plan.md`
// it appends exactly one `shipment_events` row per accepted command and
// does NOT compute or persist projection. It must not mutate
// `current_status`, `current_holder`, `current_account_id`, or `route_chain`.
//
// Account standing comes ONLY from origin / current / non-cancelled
// route_chain hop accounts (see `shipment_route_chain.helpers`). Sender /
// recipient custody, contact identity, partner_id, and company-name metadata
// never grant command authority.

const PHASE_2A_EVENT_TYPES_SET = new Set([
    'picked_up',
    'transferred',
    'out_for_delivery',
    'delivered',
]);

const PHASE_2A_CONFIRMATION_STATES_SET = new Set(['reported', 'confirmed']);

const PHASE_2A_HOLDER_TYPES_SET = new Set([
    'account',
    'driver',
    'location',
    'partner',
    'sender',
    'recipient',
]);

const MAX_EVENT_SEQUENCE_RETRIES = 5;

// Top-level command field allowlist. Mirrors the route validator so direct
// service callers (internal flows / tests) cannot smuggle fields like
// `status_before`, `occurred_at`, `action`, etc. into the event store.
const SHIPMENT_EVENT_COMMAND_FIELDS_SET = new Set([
    'event_type',
    'confirmation_state',
    'from_holder',
    'to_holder',
    'corrects_event_id',
]);

// Holder snapshot field allowlist. Mirrors the route validator. Unknown
// holder keys are rejected at the service layer too, so internal callers
// cannot bypass it.
const HOLDER_SNAPSHOT_ALLOWED_FIELDS_SET = new Set([
    'holder_type',
    'account_id',
    'location_id',
    'partner_id',
    'contact_id',
    'user_id',
    'acquired_at',
]);

// Allowed reference id fields per holder type. Mirrors the validator-level
// trust boundary so direct service callers (tests, internal flows) can't
// bypass it. account_id on a non-account holder, location_id on a
// non-location holder, etc. — all rejected. Sender/recipient authority
// fields collapse to the existing person-holder error key for backward
// compat.
const ALLOWED_HOLDER_REFS_BY_TYPE = {
    account: new Set(['account_id', 'contact_id']),
    driver: new Set(['user_id', 'contact_id']),
    location: new Set(['location_id', 'contact_id']),
    partner: new Set(['partner_id', 'contact_id']),
    sender: new Set(['contact_id']),
    recipient: new Set(['contact_id']),
};
const HOLDER_REF_FIELDS_LIST = ['account_id', 'location_id', 'partner_id', 'user_id', 'contact_id'];

function defensiveValidateHolder(holder, label) {
    if (!holder || typeof holder !== 'object') {
        throw new Error(`shipment_event_${label}_required`);
    }
    // Defensive holder-snapshot field allowlist. Mirrors the route
    // validator so direct service callers can't smuggle arbitrary keys
    // (e.g. `action`, `status`, `note`) into the holder snapshot.
    for (const key of Object.keys(holder)) {
        if (!HOLDER_SNAPSHOT_ALLOWED_FIELDS_SET.has(key)) {
            throw new Error(`shipment_event_${label}_unknown_field`);
        }
    }
    if (!PHASE_2A_HOLDER_TYPES_SET.has(holder.holder_type)) {
        throw new Error(`shipment_event_${label}_holder_type_invalid`);
    }
    if (holder.holder_type === 'account' && !holder.account_id) {
        throw new Error(`shipment_event_${label}_account_id_required`);
    }
    if (holder.holder_type === 'driver' && !holder.user_id) {
        throw new Error(`shipment_event_${label}_user_id_required`);
    }
    if (holder.holder_type === 'location' && !holder.location_id) {
        throw new Error(`shipment_event_${label}_location_id_required`);
    }
    if (holder.holder_type === 'partner' && !holder.partner_id) {
        throw new Error(`shipment_event_${label}_partner_id_required`);
    }

    // Phase 2A1 trust boundary: reject cross-refs. Defends against direct
    // callers / internal flows / tests that bypass the route validator —
    // a smuggled to_holder.account_id on a location/partner holder cannot
    // reach derivation, and the location/partner ownership check stays
    // server-side.
    const allowedRefs = ALLOWED_HOLDER_REFS_BY_TYPE[holder.holder_type];
    for (const refField of HOLDER_REF_FIELDS_LIST) {
        if (allowedRefs.has(refField)) continue;
        if (holder[refField] == null) continue;

        if (holder.holder_type === 'sender' || holder.holder_type === 'recipient') {
            throw new Error(`shipment_event_${label}_person_holder_authority_forbidden`);
        }
        throw new Error(`shipment_event_${label}_holder_ref_not_allowed`);
    }
}

function buildHolderSnapshot(holder) {
    const snapshot = { holder_type: holder.holder_type };
    if (holder.account_id) snapshot.account_id = holder.account_id;
    if (holder.location_id) snapshot.location_id = holder.location_id;
    if (holder.partner_id) snapshot.partner_id = holder.partner_id;
    if (holder.contact_id) snapshot.contact_id = holder.contact_id;
    if (holder.user_id) snapshot.user_id = holder.user_id;
    return snapshot;
}

// Active account has standing iff it is the origin, the current responsible
// account, or appears as a non-cancelled hop in the route_chain. Delegates
// to the centralized helper so every gate uses the same predicate.
//
// Sender, recipient, contact, partner_id, and company-name references are
// intentionally not standing sources.
function hasAccountStanding(shipment, accountId) {
    return hasShipmentStandingHelper(shipment, accountId);
}

// V3 Phase 2A1 confirmation-state derivation — RECEIVING-SIDE rule.
//
// `confirmed` is recorded ONLY when the backend can prove the active
// authenticated account/user is the side TAKING CUSTODY (the to_holder
// receiving side) for this event. Everything else is `reported`.
//
//   A reports handoff to B → reported
//   B records receipt from A → confirmed
//
// Account standing alone is NOT enough. Admin/operator role is NOT enough.
// from_holder match is NOT enough. Client-supplied confirmation_state is
// NOT enough. Client-supplied holder.account_id on location/partner is NOT
// enough — location ownership is resolved server-side; partner ownership
// is not provable in Phase 2A.
//
// Receiving-side proof, by to_holder.holder_type:
//   - account   → confirmed iff to_holder.account_id === active account
//   - location  → confirmed iff server-resolved location.account_id ===
//                 active account (client-supplied to_holder.account_id is
//                 ignored)
//   - partner   → reported (no authoritative partner-account receiving
//                 relationship exists in Phase 2A; Shanoo partners are
//                 typically not Shanoo accounts)
//   - driver    → confirmed iff authenticated user.user_id ===
//                 to_holder.user_id (admin/operator recording for someone
//                 else does NOT count)
//   - sender    → reported (no sender auth in Phase 2A)
//   - recipient → reported (no OTP/signature/proof/recipient-auth in
//                 Phase 2A)
//
// Per-event receiving-side anchor:
//   - picked_up        → to_holder
//   - transferred      → to_holder (B accepts from A)
//   - out_for_delivery → to_holder
//   - delivered        → ALWAYS reported (no recipient-side auth in
//                        Phase 2A; do NOT mark delivered confirmed just
//                        because driver/admin/account reports it)
//
// `actorMatchesHolder` remains as a thin sync helper for in-process
// matching that does NOT require I/O (account/driver/sender/recipient).
// Location resolution lives in `activeActorIsReceivingSide` because it
// requires a server-side lookup.
function actorMatchesHolder(holder, { user, account }) {
    if (!holder) return false;
    const holderType = holder.holder_type;

    if (holderType === 'driver') {
        const userId = user && user.user_id;
        return Boolean(userId && holder.user_id && String(holder.user_id) === String(userId));
    }

    if (holderType === 'account') {
        const activeAccountId = account && account._id;
        return Boolean(
            activeAccountId
            && holder.account_id
            && String(holder.account_id) === String(activeAccountId)
        );
    }

    // location, partner, sender, recipient — no in-process matching for
    // Phase 2A1. location ownership requires server-side resolution;
    // partner / sender / recipient never anchor confirmed.
    return false;
}

async function activeActorIsReceivingSide(to_holder, { user, account }, deps = {}) {
    if (!to_holder || typeof to_holder !== 'object') return false;
    const holderType = to_holder.holder_type;

    if (holderType === 'account' || holderType === 'driver') {
        return actorMatchesHolder(to_holder, { user, account });
    }

    if (holderType === 'location') {
        // Trust boundary: ignore any client-supplied to_holder.account_id.
        // Resolve the location server-side and check ownership.
        if (!to_holder.location_id || !account || !account._id) return false;
        const locationsRepo = deps.locationsRepository || locationsRepository;
        try {
            const location = await locationsRepo.findById(to_holder.location_id);
            return Boolean(
                location
                && location.account_id
                && String(location.account_id) === String(account._id)
            );
        } catch (_) {
            return false;
        }
    }

    // partner, sender, recipient — Phase 2A has no authoritative
    // receiving-side proof for these holder types. Always reported.
    return false;
}

async function deriveConfirmationState({ event_type, to_holder, user, account }, deps = {}) {
    // Phase 2A: delivered is always reported. There is no recipient-side
    // auth/proof system, and a driver/admin/account "I delivered it"
    // report is not receiving-side proof.
    if (event_type === 'delivered') {
        return 'reported';
    }

    if (!['picked_up', 'transferred', 'out_for_delivery'].includes(event_type)) {
        return 'reported';
    }

    const isReceivingSide = await activeActorIsReceivingSide(to_holder, { user, account }, deps);
    return isReceivingSide ? 'confirmed' : 'reported';
}

// Optional `afterProjectionWrite({ session, shipment, projection })` hook
// runs INSIDE the same `session.withTransaction(...)` as the event append
// and projection write. Action services (e.g. transfer_to_account /
// receive_from_account) use it to advance route_chain.hops atomically:
// any error thrown from the hook aborts the whole transaction so the
// event row, projection, and route_chain stay consistent.
async function recordShipmentEvent(shipmentId, payload, { account, user, initiated_by_user_id, afterProjectionWrite, confirmationStateOverride } = {}) {
    if (!shipmentId) {
        throw new Error('shipment_event_payload_invalid');
    }
    if (!payload || typeof payload !== 'object') {
        throw new Error('shipment_event_payload_invalid');
    }

    // Defensive top-level command field allowlist. Mirrors the route
    // validator. Direct service callers (internal flows / tests) cannot
    // smuggle fields like `status_before`, `occurred_at`, `action`, etc.
    for (const key of Object.keys(payload)) {
        if (!SHIPMENT_EVENT_COMMAND_FIELDS_SET.has(key)) {
            throw new Error('shipment_event_field_not_allowed');
        }
    }

    const { event_type, confirmation_state: clientConfirmationState, from_holder, to_holder, corrects_event_id } = payload;

    // Defensive command-shape validation. The route validator catches this
    // first, but the service must independently enforce v3 contract limits
    // because it can also be called from internal callers/tests.
    if (!PHASE_2A_EVENT_TYPES_SET.has(event_type)) {
        throw new Error('shipment_event_event_type_invalid');
    }
    // V3 Phase 2A1: client `confirmation_state` is ADVISORY only. The final
    // recorded value is always derived below. We still reject deferred /
    // unsupported values when the client *does* send something — so a
    // hostile client cannot smuggle `rejected` / `corrected` / `disputed`
    // through the service. Missing / null is allowed.
    if (
        clientConfirmationState !== undefined
        && clientConfirmationState !== null
        && !PHASE_2A_CONFIRMATION_STATES_SET.has(clientConfirmationState)
    ) {
        throw new Error('shipment_event_confirmation_state_invalid');
    }
    if (corrects_event_id !== undefined && corrects_event_id !== null) {
        throw new Error('shipment_event_corrects_event_id_forbidden');
    }
    defensiveValidateHolder(from_holder, 'from_holder');
    defensiveValidateHolder(to_holder, 'to_holder');

    if (!account || !account._id) {
        throw new Error('shipment_event_no_standing');
    }
    if (!initiated_by_user_id) {
        throw new Error('shipment_event_payload_invalid');
    }

    const shipment = await shipmentsRepository.findById(shipmentId);
    if (!shipment) {
        throw new Error('shipment_not_found');
    }

    if (!hasAccountStanding(shipment, account._id)) {
        throw new Error('shipment_event_no_standing');
    }

    const reportedByAccountId = String(account._id);

    // V3 Phase 2A1: derive the final confirmation_state from event_type +
    // to_holder + authenticated actor context. The client-supplied value
    // (if any) is intentionally NOT used. A "confirmed" claim from a
    // client whose actor context does not prove receiving-side custody is
    // silently downgraded to "reported". Location ownership is resolved
    // server-side via locationsRepository so a client cannot smuggle
    // confirmation through a fabricated `to_holder.account_id`.
    //
    // `confirmationStateOverride` is a TRUSTED service-only escape hatch
    // for action services that need an action-local confirmation rule
    // (e.g. Slice 3 transfer_to_location, where confirmed is anchored on
    // the actor's active-membership default_location_id rather than on
    // the generic location-ownership rule). It is NOT plumbed through
    // any HTTP route — only direct service callers can pass it. The
    // value still has to be a Phase 2A confirmation state.
    let derivedConfirmationState;
    if (confirmationStateOverride !== undefined && confirmationStateOverride !== null) {
        if (!PHASE_2A_CONFIRMATION_STATES_SET.has(confirmationStateOverride)) {
            throw new Error('shipment_event_confirmation_state_invalid');
        }
        derivedConfirmationState = confirmationStateOverride;
    } else {
        derivedConfirmationState = await deriveConfirmationState({
            event_type,
            to_holder,
            user: user || (initiated_by_user_id ? { user_id: initiated_by_user_id } : null),
            account,
        });
    }

    const session = await mongoose.startSession();
    let recordedEvent = null;
    let projection = null;

    try {
        for (let attempt = 0; attempt < MAX_EVENT_SEQUENCE_RETRIES; attempt += 1) {
            try {
                await session.withTransaction(async () => {
                    const sequenceNo = await shipmentEventsRepository.getNextSequenceNo(
                        shipment._id,
                        { session }
                    );

                    recordedEvent = await shipmentEventsRepository.createShipmentEvent(
                        {
                            shipment_id: shipment._id,
                            sequence_no: sequenceNo,
                            event_type,
                            from_holder: buildHolderSnapshot(from_holder),
                            to_holder: buildHolderSnapshot(to_holder),
                            confirmation_state: derivedConfirmationState,
                            corrects_event_id: null,
                            initiated_by_user_id,
                            reported_by_account_id: reportedByAccountId,
                        },
                        { session }
                    );

                    // V3 Phase 2B — recompute and persist the shipment
                    // projection inside the same transaction as the
                    // event append. The projection module is pure: we
                    // pass the current shipment baseline (for
                    // origin-routing-aware current_account_id) plus the
                    // full ordered event history. The repository's
                    // updateShipmentProjection enforces the
                    // four-field allowlist; nothing else can be
                    // smuggled through this write path.
                    const allEvents = await shipmentEventsRepository.findByShipmentId(
                        shipment._id,
                        { session }
                    );
                    projection = projectShipment({ shipment, events: allEvents });
                    await shipmentsRepository.updateShipmentProjection(
                        shipment._id,
                        projection,
                        { session }
                    );

                    // Atomic afterProjectionWrite hook. Action callers
                    // (account custody, etc.) use it to extend the same
                    // transaction with their own writes. Any thrown error
                    // here aborts the transaction along with the event
                    // append and projection write — projection drift
                    // (event committed but downstream state stale) is
                    // therefore impossible at the storage layer.
                    if (typeof afterProjectionWrite === 'function') {
                        await afterProjectionWrite({
                            session,
                            shipment,
                            projection,
                            event: recordedEvent,
                        });
                    }
                });
                break;
            } catch (error) {
                // Concurrent commands may race the unique
                // (shipment_id, sequence_no) index. Retry the whole
                // transaction a small bounded number of times. After the
                // final attempt, surface a stable sequence-conflict error
                // so the caller can map to 409. The projection write is
                // inside the transaction body, so a sequence-conflict
                // abort also rolls projection back automatically.
                if (
                    shipmentsCreateService.isDuplicateKeyError(error)
                    && error.keyPattern
                    && Object.prototype.hasOwnProperty.call(error.keyPattern, 'sequence_no')
                ) {
                    if (attempt + 1 >= MAX_EVENT_SEQUENCE_RETRIES) {
                        throw new Error('shipment_event_sequence_conflict');
                    }
                    recordedEvent = null;
                    projection = null;
                    continue;
                }
                throw error;
            }
        }
    } finally {
        await session.endSession();
    }

    if (!recordedEvent) {
        throw new Error('shipment_event_sequence_conflict');
    }

    return { event: recordedEvent, projection };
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
    performPickupAction,
    performTransferToAccountAction,
    performReceiveFromAccountAction,
    performReportDeliveredAction,
    performReportHandoverAction,
    performTransferToPartnerAction,
    performDispatchToDriverAction,
    performTakeOverDeliveryAction,
    performOriginLastMileHandoffAction,
    performStartDeliveryRunAction,
    getDriverWorkspace,
    performConfirmDeliveryAction,
    performConfirmCollectionAction,
    performTransferToLocationAction,
    // exposed for focused testing of Slice 2 fan-out predicate
    isStartDeliveryRunShipmentEligible,
    START_DELIVERY_RUN_SKIP_REASONS,
    // exposed for focused testing of v3 Phase 2A1 derivation rules
    deriveConfirmationState,
    actorMatchesHolder,
    activeActorIsReceivingSide,
    // exposed for focused testing of the pickup-from-sender / request_pickup
    // current-control rule (route_chain expected-receiver semantics).
    resolvePickupFromSenderControllingAccount,
    resolveCustomerOriginLocationContext: shipmentsCreateService.resolveCustomerOriginLocationContext,
};
