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
// Per-shipment `task` carries the workspace UX hint (`type`, `label`,
// `enabled`, `disabled_reason`). Backend authority for confirm-delivery
// / handoff actions lives in the per-action eligibility predicates and
// orchestrators; this descriptor is rendering metadata, not a permission
// grant. The final-mile / dropoff decision composes
// `isDriverPickupForDeliveryShape` so workspace, scanner, and detail
// agree on one rule. Labels and disabled reasons resolve through
// `mapReadableMessage(messageKeys.shipmentWorkspace.*, locale)`
// (Translation Ownership Law 2).

const shipmentsRepository = require('../shipments.repository');
const shipmentEventsRepository = require('../events/shipments.events.repository');
const deliveryRunsRepository = require('../../delivery_runs/delivery_runs.repository');
const shipmentsReadService = require('../shipments.service.read');
const { mapReadableMessage } = require('../../../utils/responseMessages');
const messageKeys = require('../../../config/messageKeys.shared.json');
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
} = require('./shipments.service.lifecycle.delivery_runs');

// =====================================================================
// Task classification + descriptor
// =====================================================================

// Single source of truth for "is this driver pickup final-mile delivery?"
// is `isDriverPickupForDeliveryShape` in the eligibility module —
// workspace, scanner-label, and start-run fanout all compose it. Any
// shape that does not satisfy it falls through to `drop_off`.
function classifyDriverWorkspaceTask(shipment) {
    if (!shipment) return { type: 'unknown' };
    if (isDriverPickupForDeliveryShape(shipment)) {
        return { type: 'deliver' };
    }
    return { type: 'drop_off' };
}

// Workspace UX hint. `enabled` reflects the per-task gate every surface
// already respects on submit; `disabled_reason` is backend-owned copy
// resolved through `messageKeys.shipmentWorkspace.*`. The descriptor is
// rendering metadata only — the orchestrators
// (`performConfirmDeliveryAction`, `performTransfer*Action`, etc.)
// remain the authoritative gates.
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

module.exports = {
    getDriverWorkspace,
};
