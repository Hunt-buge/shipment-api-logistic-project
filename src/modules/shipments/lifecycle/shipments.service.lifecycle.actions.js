// Write-side action orchestrators for the shipment lifecycle.
//
// Each `perform*Action` validates context + body, reloads the shipment,
// re-asserts the per-action eligibility predicate already used by the
// detail/scanner read surfaces, builds a v3 event command, and writes
// it through the public facade's `recordShipmentEvent`. The lazy facade
// access is the spy seam: tests that
// `jest.spyOn(shipmentsService, 'recordShipmentEvent')` continue to
// intercept every write here.
//
// Route-chain advancement, account-responsibility snaps, and the
// action-local confirmation-state override all ride the
// `afterProjectionWrite` hook so the event, projection, and
// route_chain rows commit (or roll back) in a single Mongo session.

// =====================================================================
// Imports
// =====================================================================

const shipmentsRepository = require('../shipments.repository');
const userRolesRepository = require('../../user_roles/user_roles.repository');
const locationsRepository = require('../../locations/locations.repository');
const deliveryRunsRepository = require('../../delivery_runs/delivery_runs.repository');
const shipmentsCreateService = require('../shipments.service.create');
const {
    hasShipmentStanding: hasAccountStanding,
    findActiveHopForAccount,
    getExpectedRouteReceiverAccountId,
    findReportHandoverDownstreamTarget,
    applyTransferToAccountAdvance,
    applyReceiveFromAccountAdvance,
    applyReportHandoverAdvance,
    applyOriginReclaimRouteChain,
} = require('../route_chain/shipments.route_chain.custody');
const {
    getExpectedLocationReceiver,
    getExpectedPartnerReceiverId,
    advanceTransferToLocation,
    advanceTransferToPartner,
} = require('../route_plan/shipments.route_plan.rules');
const {
    hasActiveDriverRoleInAccount,
    isAwaitingPickupStatus,
    resolvePickupFromSenderControllingAccount,
    isReceiveFromAccountEligible,
    isTransferToAccountEligible,
    isTransferToPartnerEligible,
    isTransferToLocationEligible,
    isReportDeliveredEligible,
    isRegularPartnerOutcomeReportEligible,
    isCurrentControllerReportDeliveredEligible,
    isReportHandoverEligible,
    isDispatchToDriverEligibleCommon,
    isTakeOverDeliveryEligible,
    isOriginLastMileHandoffEligible,
    isConfirmDeliveryEligible,
    isConfirmCollectionEligible,
    isStartDeliveryRunShipmentEligible,
} = require('./shipments.service.lifecycle.eligibility');
const {
    isLiveDeliveryRun,
} = require('./shipments.service.lifecycle.delivery_runs');

// =====================================================================
// Shared submit helpers
// =====================================================================

// Action-neutral holder snapshot. Each caller passes its own
// missing-holder error key so a missing `current_holder` surfaces in the
// action's own error vocabulary instead of leaking another action's key.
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

// Empty-body invariant for actions whose target is server-derived
// (route_chain / membership default). Direct service callers (internal
// flows, tests) cannot smuggle fields past the route validator either.
function rejectIfActionPayloadHasFields(payload, errorCode) {
    if (payload === undefined || payload === null) return;
    if (typeof payload !== 'object' || Array.isArray(payload)) {
        throw new Error('shipment_action_payload_invalid');
    }
    if (Object.keys(payload).length > 0) {
        throw new Error(errorCode);
    }
}

// Membership-level default-location id for admin/operations transfer-to-
// location confirmation. Returns null if the membership has no default or
// the id is shaped unexpectedly; callers fall back to `'reported'`.
function readMembershipDefaultLocationId(activeMembership) {
    if (!activeMembership) return null;
    const raw = activeMembership.default_location_id;
    if (!raw) return null;
    if (typeof raw === 'string') return raw;
    if (shipmentsCreateService.isRawObjectIdLike(raw)) return String(raw);
    if (typeof raw === 'object' && raw._id) return String(raw._id);
    return null;
}

// =====================================================================
// Pickup / intake
// =====================================================================
//
// Pickup is the entry point: a customer-held / origin-account shipment
// becomes driver-held in_transit. Receive-from-account is the receiving-
// side counterpart that stamps the receiving hop's `received_at` after a
// reported transfer.

// POST /shipments/:id/actions/pickup
//
// Loads the shipment, enforces standing + pickup eligibility, picks the
// effective driver_user_id (admin/operations supply it; drivers use
// req.user.user_id), validates that driver belongs to the controlling
// account, builds the v3 event command, and delegates to recordShipmentEvent
// so the existing confirmation-derivation path stays the single source of
// reported/confirmed truth. Driver-acting-on-self derives `confirmed`;
// admin/operations recording for a driver derives `reported` because the
// authenticated user is not the receiving-side driver.
//
// Active-run pickup fanout: when the actor is a driver who already has a
// live delivery run for `(active account, driver_user_id)` and the just-
// picked-up shipment satisfies `isStartDeliveryRunShipmentEligible`,
// immediately record `out_for_delivery` so a shipment created and picked
// up AFTER `start_delivery_run` does not stay `in_transit` and miss its
// Confirm Delivery descriptor. Admin/ops pickups never trigger the
// fanout (they carry no run). Missing or expired run preserves the
// current behavior (no fanout, no lazy end).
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
    if (!isAwaitingPickupStatus(shipment)) {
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

    // Lazy facade require keeps the spy seam alive:
    // `jest.spyOn(shipmentsService, 'recordShipmentEvent')` intercepts
    // every write below.
    const shipmentsService = require('../shipments.service');
    const pickupResult = await shipmentsService.recordShipmentEvent(
        shipmentId,
        eventPayload,
        { account, user, initiated_by_user_id }
    );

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

    return shipmentsService.recordShipmentEvent(
        shipmentId,
        {
            event_type: 'out_for_delivery',
            from_holder: fanoutFromHolder,
            to_holder: fanoutToHolder,
        },
        { account, user, initiated_by_user_id }
    );
}

// POST /shipments/:id/actions/receive-from-account
//
// Receive-side stamp. `transferred` event with `to_holder = active
// account`; `afterProjectionWrite` stamps `received_at` on the receiving
// hop. Confirmation derives `confirmed` because the actor matches the
// `to_holder.account_id` (vs admin/ops `transfer_to_account` which
// derives `reported`).
//
// V1 safety: if `current_holder` is non-account (e.g. recipient, after
// a prior report_delivered), the from_holder is rewritten to a self-
// account snapshot so the audit-safe self-transfer pattern stays valid.
// See docs/architecture/report-delivered-action-plan.md §6.1 + §6.2.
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
        // message. Use `findActiveHopForAccount` — first-match
        // `findHopForAccount` would mis-classify a duplicate-account
        // revisit (earlier completed A, later active A) as
        // `not_expected_receiver` because it returns the earlier
        // completed hop. The active-only matcher looks past the
        // completed hop to the active one and yields the correct
        // `not_eligible` classification.
        const activeOwnHop = findActiveHopForAccount(shipment, String(account._id));
        if (!activeOwnHop) {
            throw new Error('shipment_receive_from_account_not_expected_receiver');
        }
        throw new Error('shipment_receive_from_account_not_eligible');
    }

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

    // The receipt-stamp time is decided once at action time; the
    // route_chain advancement itself is recomputed inside the
    // transaction from the re-read shipment so a concurrent advance
    // is never clobbered by stale route-chain state.
    const receivedAt = new Date();

    const shipmentsService = require('../shipments.service');
    return shipmentsService.recordShipmentEvent(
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
            afterProjectionWrite: async ({ session, shipment: txShipment }) => {
                // Re-check the same pure invariant against in-transaction
                // truth and recompute the advancement from the re-read
                // route_chain. If the shipment changed after the
                // pre-checks, fail closed so the event recorder retries
                // against fresh shipment state instead of writing stale
                // hops.
                if (!txShipment || !isReceiveFromAccountEligible(txShipment, account._id)) {
                    throw new Error('shipment_lifecycle_conflict');
                }
                const advancedRouteChain = applyReceiveFromAccountAdvance(
                    txShipment.route_chain,
                    {
                        accountId: String(account._id),
                        receivedAt,
                    }
                );
                await shipmentsRepository.updateShipmentRouteChain(
                    shipmentId,
                    advancedRouteChain.hops,
                    { session }
                );
            },
        }
    );
}

// =====================================================================
// Route handoff
// =====================================================================
//
// Three actions move custody to the next stop on the route_chain:
//   - transfer_to_account: receiver is an account hop;
//   - transfer_to_partner: receiver is an off-platform partner hop;
//   - transfer_to_location: receiver is an in-network location hop.
//
// All three are idempotent at the route-plan / route-chain layer, all
// three commit the route_chain advancement inside the same
// recordShipmentEvent transaction as the event itself.

// POST /shipments/:id/actions/transfer-to-account
//
// Records a `transferred` event whose `to_holder.account_id` is derived
// server-side from the route_chain's next pending account hop. Clients
// cannot smuggle a `to_account_id` through the payload — the body must
// be empty. `applyTransferToAccountAdvance` flips hop states inside the
// same Mongo session as the event append.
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

    // Driver outbound account handoff is allowed alongside admin/operations;
    // the driver branch is gated below (current-holder + active driver
    // role) so a driver who is NOT the current holder cannot hand off
    // someone else's parcel.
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

    if (!isTransferToAccountEligible(shipment, account._id, { role })) {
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

    const shipmentsService = require('../shipments.service');
    return shipmentsService.recordShipmentEvent(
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
            afterProjectionWrite: async ({ session, shipment: txShipment }) => {
                // Recompute the advance from the in-transaction shipment.
                // Re-run the same pure eligibility predicate and require
                // the route's next receiver still be the account the
                // recorded event's to_holder names — divergence means a
                // concurrent transfer advanced the chain, so fail closed
                // and let the event recorder retry against fresh shipment
                // state rather than write stale or mismatched hops.
                if (
                    !txShipment
                    || !isTransferToAccountEligible(txShipment, account._id, { role })
                ) {
                    throw new Error('shipment_lifecycle_conflict');
                }
                if (
                    getExpectedRouteReceiverAccountId(txShipment)
                    !== String(expectedReceiverAccountId)
                ) {
                    throw new Error('shipment_lifecycle_conflict');
                }
                const advancedRouteChain = applyTransferToAccountAdvance(
                    txShipment.route_chain,
                    {
                        fromAccountId,
                        toAccountId: expectedReceiverAccountId,
                    }
                );
                await shipmentsRepository.updateShipmentRouteChain(
                    shipmentId,
                    advancedRouteChain.hops,
                    { session }
                );
            },
        }
    );
}

// POST /shipments/:id/actions/transfer-to-partner
//
// Off-platform partner handoff. Records a `transferred` event whose
// `to_holder` is the typed partner hop's partner. The target partner is
// derived server-side from the route's next pending `partner` hop via
// the route-plan rules module — clients never select a partner at action
// time. Partner hops grant no Shanoo account standing of their own; the
// eligibility predicate enforces admin/operations OR driver-as-current-
// holder. The matching pending partner hop moves to `active`; any active
// sender hop on the chain moves to `completed`. The advancement is
// recomputed inside `afterProjectionWrite` from the transaction-scoped
// shipment and committed there so event / projection / route_chain land
// in the same transaction. `current_account_id` is not moved (partner
// to_holder is non-account so applyAccountResponsibility is a no-op).
// Status stays `in_transit`.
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
        // hold an active driver role in the active account. Aligns the
        // POST with the detail/scanner resolvers; without this, a driver
        // whose role was deactivated could still submit successfully.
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

    const shipmentsService = require('../shipments.service');
    return shipmentsService.recordShipmentEvent(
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
            afterProjectionWrite: async ({ session, shipment: txShipment }) => {
                // Recompute the typed partner-hop advancement from the
                // in-transaction shipment. Re-run the pure predicate and
                // require the route's next partner receiver still match
                // the recorded event's to_holder; divergence means a
                // concurrent advance, so fail closed so the event
                // recorder retries against fresh shipment state.
                if (
                    !txShipment
                    || !isTransferToPartnerEligible(txShipment, account._id)
                ) {
                    throw new Error('shipment_lifecycle_conflict');
                }
                if (
                    String(getExpectedPartnerReceiverId(txShipment))
                    !== String(targetPartnerId)
                ) {
                    throw new Error('shipment_lifecycle_conflict');
                }
                const advancedRouteChain = advanceTransferToPartner(
                    txShipment.route_chain,
                    { partnerId: String(targetPartnerId) }
                );
                await shipmentsRepository.updateShipmentRouteChain(
                    shipmentId,
                    advancedRouteChain.hops,
                    { session }
                );
            },
        }
    );
}

// POST /shipments/:id/actions/transfer-to-location
//
// Own-location custody action. Records a `transferred` event whose
// `to_holder` is the route's next typed `location` hop. Clients never
// select a location at action time — changing the planned location is a
// separate reroute/edit-location workflow. The matching pending location
// hop is moved to `active`, and any active sender hop on the chain is
// moved to `completed`. The advancement is recomputed inside
// `afterProjectionWrite` from the transaction-scoped shipment and
// committed there so event / projection / route_chain land in the same
// transaction. `current_account_id` is not moved (location holder is
// non-account so applyAccountResponsibility is a no-op).
//
// Authority: admin / operations / driver actor allowed; driver must be
// the current holder. The shipment-level `collection_location_id` is the
// recipient-collection field; it is NOT used for routing.
//
// Action-local confirmation rule (does not change the global /events
// derivation): driver actor → reported; admin/ops with
// `activeMembership.default_location_id === target` → confirmed; admin/ops
// with no/different default_location_id → reported. The trusted
// `confirmationStateOverride` context option on `recordShipmentEvent`
// lets this rule fire without affecting any other action's behavior.
//
// Defense-in-depth location ownership: the derived location must exist,
// be active, and its `account_id` must equal the route hop's `account_id`
// (the hop names the owner). The locations repository is the source of
// truth.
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

    const shipmentsService = require('../shipments.service');
    return shipmentsService.recordShipmentEvent(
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
            afterProjectionWrite: async ({ session, shipment: txShipment }) => {
                // Recompute the location-hop advancement from the
                // in-transaction shipment. Re-run the pure predicate and
                // require the route's next location receiver still match
                // the recorded event's to_holder; divergence means a
                // concurrent advance, so fail closed so the event
                // recorder retries against fresh shipment state.
                if (
                    !txShipment
                    || !isTransferToLocationEligible(txShipment, account._id)
                ) {
                    throw new Error('shipment_lifecycle_conflict');
                }
                const txLocationReceiver = getExpectedLocationReceiver(txShipment);
                if (
                    !txLocationReceiver
                    || String(txLocationReceiver.location_id) !== targetLocationId
                ) {
                    throw new Error('shipment_lifecycle_conflict');
                }
                const advancedRouteChain = advanceTransferToLocation(
                    txShipment.route_chain,
                    { locationId: targetLocationId }
                );
                await shipmentsRepository.updateShipmentRouteChain(
                    shipmentId,
                    advancedRouteChain.hops,
                    { session }
                );
            },
        }
    );
}

// =====================================================================
// Outcome reporting
// =====================================================================
//
// report_delivered and report_handover are the audit-safe escape hatches
// for prior accepted custodians (typically the origin account or a hop
// upstream of a stuck receiver) plus the off-platform partner outcome
// path. They never bypass the cascade — visibility is controlled by
// disjoint eligibility predicates that prevent shadowing higher-priority
// receipt or handoff actions.

// POST /shipments/:id/actions/report-delivered
//
// Three structurally disjoint branches share one endpoint, action key,
// and not-eligible error:
//   Path A — prior accepted-custodian escape hatch
//            (`isReportDeliveredEligible`): a prior accepted custodian
//            reports final delivery after a downstream receiver never
//            confirms. The active account is NOT the current controller;
//            the route is exhausted. See
//            docs/architecture/report-delivered-action-plan.md.
//   Path B — regular partner outcome report
//            (`isRegularPartnerOutcomeReportEligible`): the current
//            controller reports the off-platform partner's outcome
//            after `transfer_to_partner` handed physical custody to a
//            regular partner. See
//            docs/architecture/regular-partner-360-completion-plan.md.
//   Current-controller close-out
//            (`isCurrentControllerReportDeliveredEligible`): the current
//            controller closes a `to_address` shipment from `in_transit`
//            / `out_for_delivery` directly. Admin/ops only — never gated
//            by the driver run gate (that lives on
//            `performConfirmDeliveryAction`'s driver branch).
//
// Mutual exclusion across the three paths:
//   - Path A vs the other two: A requires `!isCurrentControllingAccount`;
//     the other two require `isCurrentControllingAccount`.
//   - Path B vs the current-controller path: B requires
//     `current_holder.holder_type === 'partner'`; the current-controller
//     path requires `current_holder.holder_type !== 'partner'`.
//
// All three record a `delivered` event whose `to_holder` is the
// recipient. Confirmation derives `'reported'` (admin/ops actor identity
// vs recipient is irrelevant). Projection sets `current_status =
// 'delivered'`; `current_account_id` and `route_chain` are both
// untouched. All three share the same client-facing not-eligible error
// (`shipment_report_delivered_not_eligible`).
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

    const shipmentsService = require('../shipments.service');
    return shipmentsService.recordShipmentEvent(
        shipmentId,
        {
            event_type: 'delivered',
            from_holder: fromHolder,
            to_holder: toHolder,
        },
        { account, user, initiated_by_user_id }
    );
}

// POST /shipments/:id/actions/report-handover
//
// Multi-hop escape hatch. A prior accepted custodian advances the
// route_chain past a stuck receiver while downstream hops are still
// pending. Records a `transferred` event whose from_holder is the
// shipment's current_holder snapshot and whose to_holder is the next
// pending hop's account. Confirmation derives `'reported'` because the
// active actor is not the receiving-side party. Route_chain advancement
// is paired atomically via afterProjectionWrite: the active-unresolved
// hop transitions to `completed` (received_at stays null — audit
// evidence the account never accepted custody) and the next pending hop
// transitions to `active`. Status remains `in_transit` (route is not yet
// final). See docs/architecture/report-delivered-action-plan.md.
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

    const shipmentsService = require('../shipments.service');
    return shipmentsService.recordShipmentEvent(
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
            afterProjectionWrite: async ({ session, shipment: txShipment }) => {
                // Recompute the handover advancement from the
                // in-transaction shipment. Re-run the pure predicate and
                // require the downstream target still match the recorded
                // event's to_holder; divergence means a concurrent
                // advance, so fail closed so the event recorder retries
                // against fresh shipment state.
                // Both the recorded `to_holder` and the hop activation
                // come from `findReportHandoverDownstreamTarget`, so they
                // cannot disagree within one in-transaction view.
                if (
                    !txShipment
                    || !isReportHandoverEligible(txShipment, account._id)
                ) {
                    throw new Error('shipment_lifecycle_conflict');
                }
                const txTarget = findReportHandoverDownstreamTarget(txShipment);
                const txDownstreamAccountId =
                    txTarget && txTarget.nextPendingHop && txTarget.nextPendingHop.account_id;
                if (
                    !txDownstreamAccountId
                    || String(txDownstreamAccountId) !== String(downstreamAccountId)
                ) {
                    throw new Error('shipment_lifecycle_conflict');
                }
                const advanced = applyReportHandoverAdvance(txShipment.route_chain);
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

// =====================================================================
// Dispatch / driver custody
// =====================================================================
//
// Three actions move physical custody to a driver:
//   - dispatch_to_driver: account/location → driver (admin/ops dispatch
//     or driver self-pickup);
//   - take_over_delivery: driver → another driver in the same controlling
//     account (out_for_delivery only);
//   - origin_last_mile_handoff: origin account driver reclaims custody
//     from a non-origin current controller (route-chain reclaim).

// POST /shipments/:id/actions/dispatch-to-driver
//
// Custody-handoff dispatch. Records a `transferred` event whose
// `to_holder` is the dispatched driver. Status stays `in_transit` and
// `current_holder` becomes the driver. Confirmation derives `'reported'`
// for admin/ops (actor is not the receiving-side driver) and
// `'confirmed'` for a driver picking up for themselves. `route_chain` is
// not touched (dispatch is a custody change inside the current account);
// `current_account_id` is not moved (driver to_holder is non-account so
// applyAccountResponsibility is a no-op).
//
// Authority rules:
//   - admin/operations: supply `driver_user_id` for an active driver in
//     the controlling account. If the active account has an active
//     route_chain hop, that hop's received_at MUST be set — admin/ops
//     cannot dispatch on top of an unconfirmed receipt; the receiver
//     should run receive_from_account first.
//   - driver: pick up custody for themselves; body may be empty; any
//     supplied `driver_user_id` MUST equal the authenticated user. The
//     driver's authority is their active driver role on the controlling
//     account — the no-reliance rule (no `received_at` dependency).
//   - re-dispatch is rejected when the shipment is already driver-held;
//     driver-to-driver custody movement is `take_over_delivery`'s scope.
//
// Active-run dispatch fanout mirrors the pickup fanout: when the
// dispatched driver is the authenticated actor AND they already have a
// live delivery run AND the resulting shipment shape satisfies
// `isStartDeliveryRunShipmentEligible`, record `out_for_delivery`
// immediately so the just-claimed shipment doesn't get stuck `in_transit`
// with a hidden Start Delivery Run card.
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
    const shipmentsService = require('../shipments.service');
    const dispatchResult = await shipmentsService.recordShipmentEvent(
        shipmentId,
        {
            event_type: 'transferred',
            from_holder: fromHolder,
            to_holder: toHolder,
        },
        { account, user, initiated_by_user_id }
    );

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

    return shipmentsService.recordShipmentEvent(
        shipmentId,
        {
            event_type: 'out_for_delivery',
            from_holder: fanoutFromHolder,
            to_holder: fanoutToHolder,
        },
        { account, user, initiated_by_user_id }
    );
}

// POST /shipments/:id/actions/take-over-delivery
//
// Driver-to-driver custody takeover during the recipient-facing
// delivery phase. Driver B in the same controlling account scans an
// `out_for_delivery` shipment held by Driver A and takes physical
// custody. `current_status` stays `out_for_delivery` (preserved by
// `applyTransferred`'s `PRESERVE_ON_TRANSFERRED` set); only
// `current_holder` changes. No route-chain mutation, no
// account-responsibility snap (driver to_holder is non-account).
//
// Takeover does NOT require the actor to have an active delivery run.
// The confirm-delivery run gate is on `performConfirmDeliveryAction`'s
// driver branch only and remains untouched — the new holder still needs
// an active, non-expired delivery run to confirm delivery once they take
// custody.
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

    const shipmentsService = require('../shipments.service');
    return shipmentsService.recordShipmentEvent(
        shipmentId,
        {
            event_type: 'transferred',
            from_holder: fromHolder,
            to_holder: toHolder,
        },
        { account, user, initiated_by_user_id }
    );
}

// POST /shipments/:id/actions/origin-last-mile-handoff
//
// Origin-account final-mile reclaim. The shipment origin account takes
// custody back from a non-origin current controller through a scanner-
// only driver action. Supported audit-safe v1 reclaim shapes:
//   - empty `route_chain.hops`;
//   - all hops are completed/cancelled;
//   - prior controller has an `active` hop with `received_at` SET and no
//     pending downstream hop — the hop is completed by
//     `applyOriginReclaimRouteChain`, preserving `received_at` for audit.
//
// The orchestrator runs the account-responsibility snap explicitly
// inside the same Mongo session as the event append: projection's
// `applyAccountResponsibility` is a no-op for driver to_holders, so the
// orchestrator must write `current_account_id` itself via
// `afterProjectionWrite` → `updateShipmentCurrentAccountId`. The
// optional route_chain completion happens in the same hook.
//
// The returned projection is patched after the hook to reflect the
// post-hook `current_account_id` — the in-memory projection from
// `recordShipmentEvent` would otherwise be stale by exactly that field.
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

    const shipmentsService = require('../shipments.service');
    const recorded = await shipmentsService.recordShipmentEvent(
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
            // Projection alone leaves `current_account_id` unchanged
            // for driver to_holders, so the orchestrator must write
            // it explicitly inside the event-recording transaction.
            afterProjectionWrite: async ({ session, shipment: txShipment }) => {
                // Re-run the pure predicate against in-transaction truth
                // and recompute both the optional route_chain reclaim and
                // the account-snap from the re-read shipment. The helper
                // only mutates when the previous controller has an
                // active+received_at hop; an empty / completed-only chain
                // is a no-op pass-through. Fail closed so the event
                // recorder retries against fresh shipment state if the
                // shipment changed.
                if (
                    !txShipment
                    || !isOriginLastMileHandoffEligible(txShipment, account._id, user.user_id)
                ) {
                    throw new Error('shipment_lifecycle_conflict');
                }
                const txPreviousControllerId = txShipment.current_account_id
                    ? String(txShipment.current_account_id)
                    : null;
                const reclaim = applyOriginReclaimRouteChain(txShipment.route_chain, {
                    previousControllerAccountId: txPreviousControllerId,
                });
                if (reclaim.mutated) {
                    await shipmentsRepository.updateShipmentRouteChain(
                        shipmentId,
                        reclaim.hops,
                        { session }
                    );
                }
                await shipmentsRepository.updateShipmentCurrentAccountId(
                    shipmentId,
                    String(txShipment.origin_account_id),
                    { session }
                );
            },
        }
    );

    // The projection from `recordShipmentEvent` carries the previous
    // controller because `applyAccountResponsibility` is a no-op for
    // driver `to_holder`s. The afterProjectionWrite hook above
    // corrected the persisted `current_account_id` to origin in the
    // same Mongo session; patch the returned projection so the action
    // response reflects the final post-hook truth.
    if (recorded && recorded.projection) {
        recorded.projection = {
            ...recorded.projection,
            current_account_id: originAccountId,
        };
    }
    return recorded;
}

// =====================================================================
// Terminal close-out
// =====================================================================
//
// confirm_delivery (to_address) and confirm_collection
// (collection_location) are status-disjoint and delivery_type-disjoint
// — the cascade cannot pick both. Both record `delivered` events whose
// `to_holder` is the recipient; projection advances `current_status` to
// `delivered` and `current_holder` to a recipient holder.

// POST /shipments/:id/actions/confirm-delivery
//
// `to_address` terminal close-out. Records a `delivered` event whose
// to_holder is the recipient. Confirmation derives `'reported'`
// (recipient has no auth/proof in the current model). `route_chain` is
// not touched; `current_account_id` is not moved (recipient holder is
// non-account so applyAccountResponsibility is a no-op).
//
// Authority:
//   - admin/operations: empty body.
//   - driver: empty body AND driver must be the current holder
//     (defense-in-depth re-check) AND the driver must be inside an
//     active non-expired delivery run scoped to (active account,
//     driver). Production-reachable failure shapes:
//       * no row → `shipment_confirm_delivery_run_required`;
//       * row exists but `expires_at <= now` →
//         `shipment_confirm_delivery_run_expired`.
//     The expired row is lazily ended at the next
//     `start_delivery_run` call — this orchestrator never mutates the
//     delivery_runs row.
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

        // A driver can confirm delivery only inside an active, non-
        // expired delivery run scoped to (active account, driver). The
        // repository returns the current non-ended row regardless of
        // expiry; the service distinguishes _required from _expired so
        // mobile can surface the right disabled reason. Expired rows
        // are lazily ended at the next `start_delivery_run`.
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

    const shipmentsService = require('../shipments.service');
    return shipmentsService.recordShipmentEvent(
        shipmentId,
        {
            event_type: 'delivered',
            from_holder: fromHolder,
            to_holder: toHolder,
        },
        { account, user, initiated_by_user_id }
    );
}

// POST /shipments/:id/actions/confirm-collection
//
// `collection_location` terminal close-out. Records a `delivered` event
// whose to_holder is the recipient. Confirmation derives `'reported'`.
// Symmetric with `performConfirmDeliveryAction` but covers the
// recipient-collection branch; status-disjoint
// (out_for_delivery vs ready_for_collection) and delivery_type-disjoint
// (to_address vs collection_location). No route_chain mutation; no
// account-responsibility snap. Admin/operations only — driver collection
// confirmation is not implemented; the role gate at the route handles
// the route layer and the orchestrator re-checks defense-in-depth.
//
// Defense-in-depth location ownership: when the shipment carries a
// collection_location_id, the location must belong to the active account
// and be active. When current_holder is a location holder (rare under
// V1 since the ready_for_collection auto-transition leaves current_holder as
// an account holder), the holder location must also belong to the
// active account. Client cannot supply a location id — there is no body
// field for it.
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
    // production shipment in ready_for_collection with a stale or cross-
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

    // When current_holder is a location holder, require the holder
    // location to belong to the active account too. Under V1 the
    // ready_for_collection auto-transition leaves current_holder as an
    // account holder (the final receiver), so this branch is rarely
    // hit; it covers any future projection refinement that moves
    // current_holder to a location once the parcel is in the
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

    const shipmentsService = require('../shipments.service');
    return shipmentsService.recordShipmentEvent(
        shipmentId,
        {
            event_type: 'delivered',
            from_holder: fromHolder,
            to_holder: toHolder,
        },
        { account, user, initiated_by_user_id }
    );
}

// =====================================================================
// Exports
// =====================================================================

module.exports = {
    // Shared submit helpers
    buildHolderSnapshotOrThrow,
    rejectIfActionPayloadHasFields,
    readMembershipDefaultLocationId,
    // Pickup / intake
    performPickupAction,
    performReceiveFromAccountAction,
    // Route handoff
    performTransferToAccountAction,
    performTransferToPartnerAction,
    performTransferToLocationAction,
    // Outcome reporting
    performReportDeliveredAction,
    performReportHandoverAction,
    // Dispatch / driver custody
    performDispatchToDriverAction,
    performTakeOverDeliveryAction,
    performOriginLastMileHandoffAction,
    // Terminal close-out
    performConfirmDeliveryAction,
    performConfirmCollectionAction,
};
