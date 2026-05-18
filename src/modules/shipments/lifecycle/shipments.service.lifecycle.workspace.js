// Driver workspace read model.
//
// Backend-owned response for the mobile Track screen. The workspace is
// strictly read-only — no shipments, events, route_chain entries, or
// delivery_runs rows are mutated by anything in this module. The
// endpoint returns:
//
//   - `active_run`: the driver's current non-ended delivery run for the
//     active account if it exists AND is not expired; otherwise `null`.
//     Expired rows are NOT lazy-ended here; Start Delivery Run owns that
//     transition.
//   - `buckets.in_custody` / `buckets.on_route`: shipments currently
//     held by the authenticated driver in the active account, split by
//     whether the driver has a live active run. The split is a UX
//     container; it does not change `current_status` or `delivery_type`.
//   - `buckets.completed`: recent driver-completed work (delivered or
//     handed-off shipments where the driver was the `from_holder`) up
//     to a retention window and per-account cap.
//
// Per active row `task` is the canonical backend action descriptor for
// the authenticated driver — the same shape and source detail
// `next_action` and logistics workspace `task` use:
//
//   { key, label, endpoint, method, requires, enabled, disabled_reason }
//   | null
//
// It is produced by `resolveShipmentNextAction` for the driver actor
// context, so the workspace cannot drift from scanner/detail on what the
// next action is, its endpoint, or its enabled/disabled state. The
// workspace owns buckets, display, and attention; it does not own action
// vocabulary or eligibility. Labels and disabled reasons come from the
// resolver path via `mapReadableMessage(..., locale)` (Translation
// Ownership Law 2). Completed rows are read-only history and carry no
// task.

const shipmentsRepository = require('../shipments.repository');
const shipmentEventsRepository = require('../events/shipments.events.repository');
const deliveryRunsRepository = require('../../delivery_runs/delivery_runs.repository');
const shipmentsReadService = require('../shipments.service.read');
const {
    getExpectedRouteReceiverAccountId,
} = require('../route_chain/shipments.route_chain.custody');
const {
    hasActiveDriverRoleInAccount,
    isDriverPickupForDeliveryShape,
    hasNonCancelledPartnerHop,
} = require('./shipments.service.lifecycle.eligibility');
const {
    isLiveDeliveryRun,
    formatDeliveryRunEnvelope,
    buildDriverConfirmDeliveryRunGate,
} = require('./shipments.service.lifecycle.delivery_runs');
const {
    resolveShipmentNextAction,
} = require('./shipments.service.lifecycle.next_action');
const {
    formatShipmentStatus,
    formatDeliveryType,
    formatListCurrentHolder,
} = require('../shipments.display_values');

// =====================================================================
// Active-row task (canonical action descriptor) + display classification
// =====================================================================

// Display-only shape hint for `display.drop_off_target` routing. This is
// NOT the action: it only decides whether a drop-off target card is
// rendered and how it is labelled. Action authority is the canonical
// descriptor from `resolveDriverWorkspaceTask`. Single source of truth
// for the final-mile predicate stays `isDriverPickupForDeliveryShape`.
function classifyDriverWorkspaceTask(shipment) {
    if (!shipment) return { type: 'unknown' };
    if (isDriverPickupForDeliveryShape(shipment)) {
        return { type: 'deliver' };
    }
    return { type: 'drop_off' };
}

// Canonical backend action descriptor for the authenticated driver on an
// active row. Delegates to the same `resolveShipmentNextAction` cascade
// detail and logistics workspace use. The confirm-delivery run gate is
// built from the workspace's already-loaded current run (one active-run
// lookup per response, not one per row) via the shared pure
// `buildDriverConfirmDeliveryRunGate`, so run-gated `confirm_delivery`
// stays identical across scanner/detail/workspace and the response can
// never tear between the top-level run read and row gating. Returns the
// normalized descriptor `{ key, label, endpoint, method, requires,
// enabled, disabled_reason }` or `null` when no action applies. The
// workspace does not decide eligibility here — the resolver and
// orchestrators do; this only supplies run-liveness the resolver expects.
function resolveDriverWorkspaceTask({
    shipment,
    account,
    user,
    userRoles,
    activeMembership,
    currentRun,
    now,
    locale,
}) {
    const confirmDeliveryDriverRunGate = buildDriverConfirmDeliveryRunGate({
        run: currentRun,
        now,
        locale,
    });

    return resolveShipmentNextAction({
        shipment,
        account,
        user,
        userRoles,
        activeMembership,
        confirmDeliveryDriverRunGate,
        locale,
    });
}

// =====================================================================
// Display helpers (data-owned strings)
// =====================================================================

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

// Workspace drop-off target. Route-chain authority is consulted first
// (next non-cancelled account hop); a typed partner hop is next; the
// shipment's `collection_location_id` is the final fallback. Names are
// data-owned (account / partner / location records), not catalogued.
function buildDropOffTargetDisplay(shipment, refs, locale) {
    if (classifyDriverWorkspaceTask(shipment).type !== 'drop_off') return null;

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

// =====================================================================
// Per-shipment envelopes
// =====================================================================

async function formatDriverWorkspaceShipment(shipment, refs, locale, taskContext) {
    const task = resolveDriverWorkspaceTask({
        shipment,
        account: taskContext.account,
        user: taskContext.user,
        userRoles: taskContext.userRoles,
        activeMembership: taskContext.activeMembership,
        currentRun: taskContext.currentRun,
        now: taskContext.now,
        locale,
    });
    return {
        id: shipment._id ? String(shipment._id) : null,
        tracking_id: shipment.tracking_id || null,
        package_count: shipment.package_count ?? null,
        current_status: formatShipmentStatus(shipment.current_status, locale),
        current_holder: formatListCurrentHolder(
            shipment.current_holder,
            locale,
            shipment.sender,
            shipment.recipient
        ),
        current_account_id: shipment.current_account_id ? String(shipment.current_account_id) : null,
        origin_account_id: shipment.origin_account_id ? String(shipment.origin_account_id) : null,
        delivery_type: formatDeliveryType(shipment.delivery_type, locale) ?? null,
        collection_location_id: shipment.collection_location_id ? String(shipment.collection_location_id) : null,
        sender: shipment.sender || null,
        recipient: shipment.recipient || null,
        from_city_id: normalizeCityIdField(shipment.from_city_id),
        to_city_id: normalizeCityIdField(shipment.to_city_id),
        last_event_at: shipment.last_event_at || null,
        task,
        display: {
            customer: buildCustomerDisplay(shipment.sender),
            destination_city: buildDestinationCityDisplay(shipment.to_city_id, locale),
            drop_off_target: buildDropOffTargetDisplay(shipment, refs, locale),
        },
    };
}

function formatDriverWorkspaceCompletedShipment({ shipment, refs, locale, completed_at }) {
    return {
        id: shipment._id ? String(shipment._id) : null,
        tracking_id: shipment.tracking_id || null,
        package_count: shipment.package_count ?? null,
        current_status: formatShipmentStatus(shipment.current_status, locale),
        current_holder: formatListCurrentHolder(
            shipment.current_holder,
            locale,
            shipment.sender,
            shipment.recipient
        ),
        current_account_id: shipment.current_account_id ? String(shipment.current_account_id) : null,
        origin_account_id: shipment.origin_account_id ? String(shipment.origin_account_id) : null,
        delivery_type: formatDeliveryType(shipment.delivery_type, locale) ?? null,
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

// =====================================================================
// Completed bucket
// =====================================================================

// Recent driver-completed work, backed by shipment events. The driver is
// considered to have completed work on a shipment when:
//   - the active account reported a `delivered` or `transferred` event
//     within the retention window;
//   - the event's `from_holder` was this driver (`holder_type: 'driver'`
//     + `user_id` match);
//   - the driver is no longer the current holder of the shipment
//     (otherwise the shipment is still active driver work and belongs
//     in `in_custody` / `on_route`).
// The bucket is read-only history/proof, not a lifecycle status. It is
// bounded by the retention window and the per-account cap so the
// workspace stays responsive on high-throughput accounts.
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

// =====================================================================
// GET /shipments/driver-workspace
// =====================================================================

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

    // Active-run lookup mirrors the confirm-delivery gate exactly: the
    // repository returns the current non-ended row regardless of expiry;
    // this read surface then applies the `expires_at > now` check itself
    // via `isLiveDeliveryRun`. The same helper backs
    // `loadDriverConfirmDeliveryRunGate` so workspace, scanner, and
    // detail compute live identically. This endpoint MUST NOT lazy-end
    // an expired row — Start Delivery Run owns that transition.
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
            return formatDriverWorkspaceShipment(shipment, refs, locale, {
                account,
                user,
                userRoles,
                activeMembership,
                currentRun,
                now,
            });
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

module.exports = {
    getDriverWorkspace,
};
