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
const shipmentsLifecycleDeliveryRuns = require('./lifecycle/shipments.service.lifecycle.delivery_runs');
const shipmentsLifecycleWorkspace = require('./lifecycle/shipments.service.lifecycle.workspace');
const shipmentsLifecycleActions = require('./lifecycle/shipments.service.lifecycle.actions');
const {
    loadDriverConfirmDeliveryRunGate,
    performStartDeliveryRunAction,
} = shipmentsLifecycleDeliveryRuns;
const { getDriverWorkspace } = shipmentsLifecycleWorkspace;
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
    performTakeOverDeliveryAction,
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
const { mapReadableMessage } = require('../../utils/responseMessages');
const messageKeys = require('../../config/messageKeys.shared.json');
const partnersService = require('../partners/partners.service');
const { projectShipment } = require('./shipment_events.projection');
const {
    hasShipmentStanding: hasShipmentStandingHelper,
} = require('./shipment_route_chain.helpers');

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
    // Re-exported so the lifecycle delivery-runs module can reuse the
    // action-body guard through the facade. The helper itself lives with
    // the action handlers in `lifecycle/shipments.service.lifecycle.actions`.
    rejectIfActionPayloadHasFields,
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
