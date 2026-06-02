// Logistics workspace read model. Backend-owned, read-only derived view
// for a logistics account's operational shipments. This module owns the
// workspace envelope, the standing-scoped candidate load, and the V1 row
// contract: bucket, queue state, attention, display-safe fields, and
// counts. It does not mutate lifecycle, events, or route_chain, and it
// never persists queue state.
//
// The candidate set is loaded through the uncapped repository helper
// `shipmentsRepository.listAllShipmentsForVisibilityScope`, which reuses
// the canonical `buildListQuery` standing so workspace visibility is
// identical to `GET /shipments`: origin account, current controlling
// account, or a non-cancelled account route_chain hop.
// `current_holder.account_id` is intentionally NOT a visibility source —
// holding custody is not standing. Client input cannot widen this scope:
// the caller's active account id is the only visibility input.
//
// Bucket, queue state, and attention are derived overlays — not shipment
// statuses and not persisted. Route-chain custody questions are answered
// by the owning custody helpers; route-hop type and status vocabulary is
// imported from its owning modules, never re-declared here.

const shipmentsRepository = require('../shipments.repository');
const { messageKeys } = require('../../../config/messageKeys');
const { mapReadableMessage } = require('../../../utils/responseMessages');
const { ROUTE_HOP_TYPE_ACCOUNT } = require('../../service_routes/service_routes.constants');
const {
    HOP_STATUSES,
    hasShipmentCurrentControl,
    isExpectedRouteReceiver,
    hasUnconfirmedInboundReceipt,
    getRouteChainHops,
} = require('../route_chain/shipments.route_chain.custody');
const {
    resolveShipmentNextAction,
} = require('../lifecycle/shipments.service.lifecycle.next_action');

const LOGISTICS_WORKSPACE_ROLES = new Set(['admin', 'operations']);

// Completed is a recent-confidence view, not an archive. Terminal rows
// older than the window are excluded, and the displayed rows are capped;
// `counts.completed` still reports the in-window total before the cap.
const LOGISTICS_WORKSPACE_COMPLETED_WINDOW_MS = 14 * 24 * 60 * 60 * 1000;
const LOGISTICS_WORKSPACE_COMPLETED_LIMIT = 50;

// Bucket and queue-state keys are the logistics workspace row contract.
// This module is their owner. Labels resolve through the backend
// shipment-workspace message family; clients receive DisplayValues and
// never translate the keys themselves.
const BUCKET = Object.freeze({
    INCOMING: 'incoming',
    AT_FACILITY: 'at_facility',
    ON_ROUTE: 'on_route',
    LAST_MILE: 'last_mile',
    COMPLETED: 'completed',
});

const QUEUE_STATE = Object.freeze({
    READY_TO_RECEIVE: 'ready_to_receive',
    ON_THE_WAY: 'on_the_way',
    WAITING_UPSTREAM: 'waiting_upstream',
    AT_FACILITY: 'at_facility',
    ON_ROUTE: 'on_route',
    OUT_FOR_DELIVERY: 'out_for_delivery',
    READY_FOR_COLLECTION: 'ready_for_collection',
    COMPLETED: 'completed',
});

const ATTENTION = Object.freeze({
    RECEIPT_PENDING: 'receipt_pending',
});

const BUCKET_MESSAGE_KEY = Object.freeze({
    [BUCKET.INCOMING]: messageKeys.shipmentWorkspace.bucketIncoming,
    [BUCKET.AT_FACILITY]: messageKeys.shipmentWorkspace.bucketAtFacility,
    [BUCKET.ON_ROUTE]: messageKeys.shipmentWorkspace.bucketOnRoute,
    [BUCKET.LAST_MILE]: messageKeys.shipmentWorkspace.bucketLastMile,
    [BUCKET.COMPLETED]: messageKeys.shipmentWorkspace.bucketCompleted,
});

const QUEUE_STATE_MESSAGE_KEY = Object.freeze({
    [QUEUE_STATE.READY_TO_RECEIVE]: messageKeys.shipmentWorkspace.stateReadyToReceive,
    [QUEUE_STATE.ON_THE_WAY]: messageKeys.shipmentWorkspace.stateOnTheWay,
    [QUEUE_STATE.WAITING_UPSTREAM]: messageKeys.shipmentWorkspace.stateWaitingUpstream,
    [QUEUE_STATE.AT_FACILITY]: messageKeys.shipmentWorkspace.stateAtFacility,
    [QUEUE_STATE.ON_ROUTE]: messageKeys.shipmentWorkspace.stateOnRoute,
    [QUEUE_STATE.OUT_FOR_DELIVERY]: messageKeys.shipmentWorkspace.stateOutForDelivery,
    [QUEUE_STATE.READY_FOR_COLLECTION]: messageKeys.shipmentWorkspace.stateReadyForCollection,
    [QUEUE_STATE.COMPLETED]: messageKeys.shipmentWorkspace.stateCompleted,
});

const ATTENTION_MESSAGE_KEY = Object.freeze({
    [ATTENTION.RECEIPT_PENDING]: messageKeys.shipmentWorkspace.attentionReceiptPending,
});

function buildDisplayValue(key, messageKey, locale) {
    return { key, label: mapReadableMessage(messageKey, locale) };
}

function buildBucketOptions(locale) {
    return Object.values(BUCKET).map((key) =>
        buildDisplayValue(key, BUCKET_MESSAGE_KEY[key], locale)
    );
}

function buildEmptyBuckets() {
    return {
        [BUCKET.INCOMING]: [],
        [BUCKET.AT_FACILITY]: [],
        [BUCKET.ON_ROUTE]: [],
        [BUCKET.LAST_MILE]: [],
        [BUCKET.COMPLETED]: [],
    };
}

function toIdString(value) {
    if (value == null) return null;
    if (typeof value === 'object' && value._id != null) return String(value._id);
    return String(value);
}

// True when this account has a route-chain account hop that is still
// pending or active (an unfinished participation). Completed and
// cancelled hops are finished participation and do not count.
function hasUnfinishedAccountHop(shipment, accountIdStr) {
    const hops = getRouteChainHops(shipment);
    for (const hop of hops) {
        if (!hop || hop.type !== ROUTE_HOP_TYPE_ACCOUNT) continue;
        if (hop.status !== HOP_STATUSES.PENDING && hop.status !== HOP_STATUSES.ACTIVE) continue;
        if (toIdString(hop.account_id) === accountIdStr) return true;
    }
    return false;
}

// True when an earlier route participant (lower stable hop.index than
// this account's unfinished hop) is itself still unresolved (pending or
// active), across any hop type. Used only to split incoming between
// `waiting_upstream` and `on_the_way`.
function hasEarlierUnresolvedParticipant(shipment, accountIdStr) {
    const hops = getRouteChainHops(shipment);
    let myIndex = Infinity;
    for (const hop of hops) {
        if (!hop || hop.type !== ROUTE_HOP_TYPE_ACCOUNT) continue;
        if (hop.status !== HOP_STATUSES.PENDING && hop.status !== HOP_STATUSES.ACTIVE) continue;
        if (toIdString(hop.account_id) !== accountIdStr) continue;
        const idx = Number.isFinite(Number(hop.index)) ? Number(hop.index) : Infinity;
        if (idx < myIndex) myIndex = idx;
    }
    if (!Number.isFinite(myIndex)) return false;
    for (const hop of hops) {
        if (!hop) continue;
        if (hop.status !== HOP_STATUSES.PENDING && hop.status !== HOP_STATUSES.ACTIVE) continue;
        const idx = Number.isFinite(Number(hop.index)) ? Number(hop.index) : Infinity;
        if (idx < myIndex) return true;
    }
    return false;
}

// Mutually-exclusive bucket assignment in the documented priority order:
// completed > last_mile > incoming > at_facility > on_route. Returns null
// when the account has no V1 operational relationship with the shipment
// (e.g. a past participant whose hop is finished and that is neither the
// current controller nor an unfinished route participant). Such residual
// visibility rows are not surfaced as workspace rows in V1.
function classifyBucket(shipment, accountIdStr) {
    const status = shipment && shipment.current_status;

    if (status === 'delivered') return BUCKET.COMPLETED;
    if (status === 'out_for_delivery' || status === 'ready_for_collection') return BUCKET.LAST_MILE;

    const isController = hasShipmentCurrentControl(shipment, accountIdStr);

    if (!isController) {
        if (hasUnfinishedAccountHop(shipment, accountIdStr)) return BUCKET.INCOMING;
        return null;
    }

    const holderType = shipment && shipment.current_holder && shipment.current_holder.holder_type;
    return holderType === 'driver' ? BUCKET.ON_ROUTE : BUCKET.AT_FACILITY;
}

function resolveQueueStateKey(shipment, accountIdStr, bucketKey) {
    if (bucketKey === BUCKET.COMPLETED) return QUEUE_STATE.COMPLETED;

    if (bucketKey === BUCKET.LAST_MILE) {
        return shipment.current_status === 'out_for_delivery'
            ? QUEUE_STATE.OUT_FOR_DELIVERY
            : QUEUE_STATE.READY_FOR_COLLECTION;
    }

    if (bucketKey === BUCKET.INCOMING) {
        if (
            isExpectedRouteReceiver(shipment, accountIdStr)
            || hasUnconfirmedInboundReceipt(shipment, accountIdStr)
        ) {
            return QUEUE_STATE.READY_TO_RECEIVE;
        }
        if (hasEarlierUnresolvedParticipant(shipment, accountIdStr)) {
            return QUEUE_STATE.WAITING_UPSTREAM;
        }
        return QUEUE_STATE.ON_THE_WAY;
    }

    if (bucketKey === BUCKET.AT_FACILITY) return QUEUE_STATE.AT_FACILITY;
    return QUEUE_STATE.ON_ROUTE;
}

// Customer label prefers the recipient identity, then the sender, with
// company over person. Dynamic data — never catalogued.
function buildCustomerDisplay(shipment) {
    const recipient = shipment && shipment.recipient;
    const sender = shipment && shipment.sender;

    if (recipient && recipient.company_name) return { label: recipient.company_name, kind: 'business' };
    if (recipient && recipient.name) return { label: recipient.name, kind: 'person' };
    if (sender && sender.company_name) return { label: sender.company_name, kind: 'business' };
    if (sender && sender.name) return { label: sender.name, kind: 'person' };
    return { label: null, kind: 'unknown' };
}

// City ref carries `id` (allowed for client-side filters) plus a single
// resolved label. City names are dynamic data; the locale only selects
// which stored name to surface, it does not translate through a catalogue.
function buildCityRef(populatedCity, locale) {
    if (!populatedCity) return null;
    if (typeof populatedCity !== 'object') {
        return { id: String(populatedCity), label: null };
    }
    const id = populatedCity._id != null ? String(populatedCity._id) : null;
    const name = populatedCity.name || null;
    const nameAr = populatedCity.name_ar || null;
    const label = locale === 'ar' ? (nameAr || name || null) : (name || null);
    return { id, label };
}

// Holder display: a holder kind key plus a resolved name from already-
// populated holder refs or sender/recipient snapshots. No raw account /
// location / partner / user ids are emitted.
function buildHolderDisplay(shipment) {
    const holder = shipment && shipment.current_holder;
    if (!holder || !holder.holder_type) return null;

    const kindKey = holder.holder_type;
    let label = null;
    switch (kindKey) {
        case 'account': {
            const account = holder.account_id;
            label = account && typeof account === 'object' ? (account.name || null) : null;
            break;
        }
        case 'location': {
            const location = holder.location_id;
            label = location && typeof location === 'object'
                ? (location.name || location.name_ar || location.contact_name || null)
                : null;
            break;
        }
        case 'partner': {
            const partner = holder.partner_id;
            label = partner && typeof partner === 'object' ? (partner.name || null) : null;
            break;
        }
        case 'driver': {
            const user = holder.user_id;
            if (user && typeof user === 'object') {
                const parts = [user.first_name, user.last_name].filter(Boolean);
                label = parts.length > 0 ? parts.join(' ') : null;
            }
            break;
        }
        case 'sender':
            label = (shipment.sender && (shipment.sender.company_name || shipment.sender.name)) || null;
            break;
        case 'recipient':
            label = (shipment.recipient && (shipment.recipient.company_name || shipment.recipient.name)) || null;
            break;
        default:
            label = null;
    }
    return { kind_key: kindKey, label };
}

function buildDriverDisplay(shipment) {
    const holder = shipment && shipment.current_holder;
    if (!holder || holder.holder_type !== 'driver') return null;
    const user = holder.user_id;
    if (!user || typeof user !== 'object') return null;
    const parts = [user.first_name, user.last_name].filter(Boolean);
    if (parts.length === 0) return null;
    return { label: parts.join(' ') };
}

function buildWorkspaceRow(shipment, accountIdStr, bucketKey, taskActor) {
    const { account, user, userRoles, activeMembership, locale } = taskActor;
    const stateKey = resolveQueueStateKey(shipment, accountIdStr, bucketKey);
    const receiptPending = hasUnconfirmedInboundReceipt(shipment, accountIdStr);
    const toCity = buildCityRef(shipment.to_city_id, locale);
    const createdAt = shipment.created_at || null;
    const lastEventAt = shipment.last_event_at || null;

    // The single backend-owned action descriptor for the active actor on
    // this shipment. The resolver owns the cascade, eligibility, and the
    // localized label/disabled_reason; the workspace passes the active
    // context through and emits the descriptor verbatim (or null). No
    // workspace-local task vocabulary, no second eligibility path.
    const task = resolveShipmentNextAction({
        shipment,
        account,
        user,
        userRoles,
        activeMembership,
        locale,
    });

    return {
        id: String(shipment._id),
        tracking_id: shipment.tracking_id || null,
        package_count: typeof shipment.package_count === 'number' ? shipment.package_count : 0,
        bucket: buildDisplayValue(bucketKey, BUCKET_MESSAGE_KEY[bucketKey], locale),
        queue_state: buildDisplayValue(stateKey, QUEUE_STATE_MESSAGE_KEY[stateKey], locale),
        attention: receiptPending
            ? buildDisplayValue(
                ATTENTION.RECEIPT_PENDING,
                ATTENTION_MESSAGE_KEY[ATTENTION.RECEIPT_PENDING],
                locale
            )
            : null,
        task: task || null,
        display: {
            customer: buildCustomerDisplay(shipment),
            route: {
                from_city: buildCityRef(shipment.from_city_id, locale),
                to_city: toCity,
            },
            current_holder: buildHolderDisplay(shipment),
            // The next expected route receiver is an account_id on the
            // route chain that this read path does not populate. Emitting
            // a raw account id is forbidden, and this read model does not
            // load account documents to resolve a name, so next_target is
            // null.
            next_target: null,
            driver: buildDriverDisplay(shipment),
            destination_city: toCity,
        },
        timestamps: {
            created_at: createdAt,
            last_event_at: lastEventAt,
            queue_since: lastEventAt || createdAt || null,
        },
    };
}

// Terminal recency for the completed window/sort. There is no separate
// completion timestamp on the read-model row; `last_event_at` is the
// delivered/collected event time for a terminal shipment, with
// `created_at` as the only fallback. Returns epoch ms, or null when
// neither is a usable date.
function completedRecencyMs(row) {
    const raw = row.timestamps.last_event_at || row.timestamps.created_at || null;
    if (!raw) return null;
    const ms = new Date(raw).getTime();
    return Number.isFinite(ms) ? ms : null;
}

// The whole active-account scoped set is loaded so bucket counts and the
// in-window completed total reflect every scoped shipment, not a
// paginated page. Visibility is the canonical `buildListQuery` standing
// (reused via the repository helper); only the completed DISPLAY list is
// capped, after classification.
async function loadStandingScopedCandidates(accountIdStr) {
    const items = await shipmentsRepository.listAllShipmentsForVisibilityScope({
        visibility_account_id: accountIdStr,
    });
    return Array.isArray(items) ? items : [];
}

async function getLogisticsWorkspace(context = {}) {
    const account = context.account;
    const user = context.user;
    const activeMembership = context.activeMembership;
    const locale = context.locale || 'en';

    // Fail closed. The route middleware gates this, but the service must
    // be safe if called directly: no active account or user means no
    // standing input, so there is nothing this account may see.
    if (!account || !account._id) {
        throw new Error('shipment_logistics_workspace_not_eligible');
    }
    if (!user || !user.user_id) {
        throw new Error('shipment_logistics_workspace_not_eligible');
    }

    // The logistics workspace is logistics-account scoped. An inactive
    // account or any non-logistics account type has no access here.
    if (account.account_type !== 'logistics' || account.is_active !== true) {
        throw new Error('shipment_logistics_workspace_not_eligible');
    }

    const role = activeMembership?.role;
    if (!LOGISTICS_WORKSPACE_ROLES.has(role)) {
        throw new Error('shipment_logistics_workspace_role_invalid');
    }

    const accountIdStr = String(account._id);
    const taskActor = { account, user, userRoles: context.userRoles, activeMembership, locale };
    const candidates = await loadStandingScopedCandidates(accountIdStr);

    const buckets = buildEmptyBuckets();
    for (const shipment of candidates) {
        const bucketKey = classifyBucket(shipment, accountIdStr);
        if (!bucketKey) continue;
        buckets[bucketKey].push(buildWorkspaceRow(shipment, accountIdStr, bucketKey, taskActor));
    }

    // Completed hardening: keep only terminal rows whose recency is inside
    // the window, most-recent first; the in-window total is the count, the
    // displayed rows are capped.
    const cutoff = Date.now() - LOGISTICS_WORKSPACE_COMPLETED_WINDOW_MS;
    const completedInWindow = buckets[BUCKET.COMPLETED]
        .filter((row) => {
            const recency = completedRecencyMs(row);
            return recency !== null && recency >= cutoff;
        })
        .sort((a, b) => completedRecencyMs(b) - completedRecencyMs(a));
    const completedInWindowCount = completedInWindow.length;
    buckets[BUCKET.COMPLETED] = completedInWindow.slice(0, LOGISTICS_WORKSPACE_COMPLETED_LIMIT);

    return {
        buckets,
        bucket_options: buildBucketOptions(locale),
        counts: {
            [BUCKET.INCOMING]: buckets[BUCKET.INCOMING].length,
            [BUCKET.AT_FACILITY]: buckets[BUCKET.AT_FACILITY].length,
            [BUCKET.ON_ROUTE]: buckets[BUCKET.ON_ROUTE].length,
            [BUCKET.LAST_MILE]: buckets[BUCKET.LAST_MILE].length,
            // Full in-window scoped completed total, before the display cap.
            [BUCKET.COMPLETED]: completedInWindowCount,
        },
    };
}

module.exports = {
    getLogisticsWorkspace,
};
