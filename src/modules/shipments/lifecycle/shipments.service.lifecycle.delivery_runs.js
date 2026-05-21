// Delivery-run runtime owner.
//
// One row per (account_id, driver_user_id) represents the driver's active
// run for an account. This module owns:
//   - the shape-level liveness predicate (`isLiveDeliveryRun`);
//   - the read-side confirm-delivery driver run gate consumed by the
//     detail/scanner surfaces;
//   - the find-or-create + lazy-end transition the Start Delivery Run
//     action performs against `delivery_runs`;
//   - the wire envelope for a run row;
//   - the `start_delivery_run` orchestrator that fans an
//     `out_for_delivery` event across every eligible held shipment.
//
// Fanout eligibility lives in
// `shipments.service.lifecycle.eligibility` — this module composes those
// predicates; it never re-derives them. `recordShipmentEvent` and the
// other submit handlers remain on the public facade; the orchestrator
// reaches them through `require('../shipments.service')` at call time so
// `jest.spyOn(shipmentsService, 'recordShipmentEvent')` continues to
// intercept the per-shipment event writes.

const shipmentsRepository = require('../shipments.repository');
const deliveryRunsRepository = require('../../delivery_runs/delivery_runs.repository');
const { mapReadableMessage } = require('../../../utils/responseMessages');
const messageKeys = require('../../../config/messageKeys.shared.json');
const {
    hasActiveDriverRoleInAccount,
    isConfirmDeliveryEligible,
    isDriverHeldPreRunConfirmDeliveryShape,
    isStartDeliveryRunShipmentEligible,
    isTakeCustodyEligible,
} = require('./shipments.service.lifecycle.eligibility');

// =====================================================================
// Run-row liveness
// =====================================================================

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

// =====================================================================
// Confirm-delivery driver run gate (read-only)
// =====================================================================

// Read-only confirm-delivery driver run gate. The gate is consumed by:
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
//     take-custody, origin-last-mile-handoff, admin/ops detail,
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
// Pure run-gate construction. Given an already-loaded current run (or
// `null`) plus the evaluation instant and locale, returns the
// confirm-delivery run-gate verdict. No repository read and no actor /
// shape / eligibility decision — callers that already hold the run
// (driver workspace) reuse this so the active-run lookup stays one read
// per response instead of one per confirm-delivery row. Disabled-reason
// copy comes from the shared validation message keys (Translation
// Ownership Law 2); it is not duplicated by callers.
function buildDriverConfirmDeliveryRunGate({ run, now, locale } = {}) {
    const cutoff = now instanceof Date ? now : new Date();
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

    return buildDriverConfirmDeliveryRunGate({ run, now: cutoff, locale });
}

// =====================================================================
// Post-custody confirm-delivery driver run gate (read-only)
// =====================================================================

// Read-only run gate for the scanner-only `take_custody` substitution
// probe. The scanner runs the direct resolver against an in-memory
// post-custody shipment copy (current holder = scanning driver); when
// the post-custody direct resolver could produce `confirm_delivery`,
// the per-action resolver needs a run gate keyed on the scanning
// driver, not on the real (pre-custody) holder.
//
// Returns:
//   - `null` when the shipment is not a `take_custody` candidate for
//     this actor (status, holder, account, role mismatch). The
//     scanner-side post-custody probe is suppressed entirely in those
//     cases by `resolveScannerTakeCustodyAction`; this helper mirrors
//     the cheap-check skip so we never touch the delivery-run repo
//     unnecessarily.
//   - Whatever `loadDriverConfirmDeliveryRunGate` returns against the
//     post-custody shipment copy. That helper does its own cheap-check
//     skip (only OFD-eligible and driver-held pre-run shapes consult
//     the repo), so an in_transit partner-handoff or
//     downstream-account-hop shape never reads the repo even though
//     it is `take_custody`-eligible.
async function loadPostCustodyConfirmDeliveryDriverRunGate({
    account,
    user,
    activeMembership,
    userRoles,
    shipment,
    now,
    locale,
} = {}) {
    if (!activeMembership || activeMembership.role !== 'driver') return null;
    if (!account || !account._id) return null;
    if (!user || !user.user_id) return null;
    if (!shipment) return null;

    if (!isTakeCustodyEligible(shipment, account._id, user.user_id, userRoles)) {
        return null;
    }

    // Materialize Mongoose documents to a plain object before applying
    // the holder swap. Plain object-spread on a Mongoose document copies
    // internal slots instead of the document's data fields, so the
    // post-custody copy would lose `current_status`, `route_chain`, etc.
    // and the downstream `loadDriverConfirmDeliveryRunGate` cheap-checks
    // would all skip.
    const postCustodyShipment = shipment && typeof shipment.toObject === 'function'
        ? shipment.toObject()
        : { ...shipment };
    postCustodyShipment.current_holder = {
        holder_type: 'driver',
        user_id: String(user.user_id),
    };

    return loadDriverConfirmDeliveryRunGate({
        account,
        user,
        activeMembership,
        userRoles,
        shipment: postCustodyShipment,
        now,
        locale,
    });
}

// =====================================================================
// Active-run find-or-create
// =====================================================================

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

// =====================================================================
// Wire envelope
// =====================================================================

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

// =====================================================================
// Orchestrator — POST /shipments/actions/start-delivery-run
// =====================================================================

// Driver-only action. Establishes (or reuses) the driver's active run
// for the account, then fans an `out_for_delivery` event across every
// held shipment that passes `isStartDeliveryRunShipmentEligible`. The
// run row is the visibility anchor for the confirm-delivery gate, so it
// is created BEFORE the per-shipment events land.
//
// Per-shipment failures do not block the rest of the fanout — each
// shipment carries its own result entry (`started`, `skipped`, or
// `error`) so the caller can correlate.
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
    // tests) cannot smuggle anything past the action either. The
    // helper and the event writer both live on the public facade so
    // the spy seam `jest.spyOn(shipmentsService, 'recordShipmentEvent')`
    // continues to intercept fanout writes.
    const shipmentsService = require('../shipments.service');
    shipmentsService.rejectIfActionPayloadHasFields(payload, 'shipment_action_field_not_allowed');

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
            const { event } = await shipmentsService.recordShipmentEvent(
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

module.exports = {
    isLiveDeliveryRun,
    buildDriverConfirmDeliveryRunGate,
    loadDriverConfirmDeliveryRunGate,
    loadPostCustodyConfirmDeliveryDriverRunGate,
    ensureActiveDeliveryRun,
    formatDeliveryRunEnvelope,
    performStartDeliveryRunAction,
};
