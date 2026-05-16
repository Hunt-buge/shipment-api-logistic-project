const ShipmentsModel = require('./shipments.model');

async function createShipment(data, options = {}) {
    const [shipment] = await ShipmentsModel.create([data], { session: options.session });
    return shipment;
}

async function findById(id, options = {}) {
    return await ShipmentsModel.findById(id).session(options.session || null);
}

async function findByTrackingId(tracking_id) {
    return await ShipmentsModel.findOne({ tracking_id });
}

async function existsByTrackingId(tracking_id, options = {}) {
    const found = await ShipmentsModel.findOne({ tracking_id }).session(options.session || null).select('_id').lean();
    return Boolean(found);
}

async function updateShipmentAssignment(id, active_assignment) {
    return await ShipmentsModel.findByIdAndUpdate(
        id,
        {
            $set: { active_assignment },
        },
        {
            returnDocument: 'after',
            runValidators: true,
        }
    );
}

// Escape regex metacharacters in user-supplied search input. Without this,
// a stray `.` or `(` would change query semantics or throw inside Mongo.
function escapeRegex(value) {
    return String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

// Resolve a single freeform search input into a Mongo $or clause list.
//
// Rules (mirrored in the portal docs):
//   • If the input contains any letter (Latin or Arabic) → name-only match
//     against sender.name / recipient.name. Tracking and phone are skipped
//     entirely (a name with stray digits is still a name).
//   • Otherwise the input is treated as numeric. Non-digits are stripped,
//     and the remaining digit substring is required to be ≥ 4 chars before
//     either phone or tracking matches fire. This avoids spamming results
//     for trivial inputs like "12".
//
// Returns [] when the input shouldn't filter anything — caller then omits
// the $or entirely.
function buildSearchOrClauses(rawInput) {
    const value = String(rawInput || '').trim();
    if (!value) return [];

    const hasLetters = /\p{L}/u.test(value);
    if (hasLetters) {
        const partial = new RegExp(escapeRegex(value), 'i');
        return [
            { 'sender.name': partial },
            { 'recipient.name': partial },
        ];
    }

    const digits = value.replace(/\D/g, '');
    if (digits.length < 4) return [];

    const partial = new RegExp(escapeRegex(digits), 'i');
    return [
        { 'sender.phone': partial },
        { 'recipient.phone': partial },
        { tracking_id: partial },
    ];
}

// Build the Mongo query for the shipments list endpoint.
//
// Account-standing visibility is non-negotiable for this list: a shipment
// is visible only when the active account is one of origin_account_id /
// current_account_id / a non-cancelled route_chain hop account. The caller
// (controller) is responsible for resolving `visibility_account_id` from
// req.account._id — this helper refuses to build a query without it so a
// missing-context bug can never silently widen scope.
//
// Client-supplied filters (origin/current/holder ids, cities, statuses,
// etc.) only narrow within the visibility scope; they cannot broaden it
// because they apply alongside the visibility $or via $and.
function buildListQuery(filters = {}) {
    if (!filters.visibility_account_id) {
        throw new Error('visibility_account_id is required to list shipments');
    }

    const query = {};

    if (filters.current_status) {
        const statuses = String(filters.current_status)
            .split(',')
            .map((value) => value.trim())
            .filter(Boolean);
        query.current_status = statuses.length > 1 ? { $in: statuses } : statuses[0];
    }

    if (filters.tracking_id) {
        query.tracking_id = filters.tracking_id;
    }

    if (filters.fulfillment_type) {
        query.fulfillment_type = filters.fulfillment_type;
    }

    if (filters.origin_account_id) {
        query.origin_account_id = filters.origin_account_id;
    }

    if (filters.current_account_id) {
        query.current_account_id = filters.current_account_id;
    }

    if (filters.current_holder_type) {
        query['current_holder.holder_type'] = filters.current_holder_type;
    }

    if (filters.current_holder_account_id) {
        query['current_holder.account_id'] = filters.current_holder_account_id;
    }

    if (filters.current_holder_location_id) {
        query['current_holder.location_id'] = filters.current_holder_location_id;
    }

    if (filters.current_holder_user_id) {
        query['current_holder.user_id'] = filters.current_holder_user_id;
    }

    if (filters.from_city_id) {
        query.from_city_id = filters.from_city_id;
    }

    if (filters.to_city_id) {
        query.to_city_id = filters.to_city_id;
    }

    if (typeof filters.has_active_assignment === 'boolean') {
        query.active_assignment = filters.has_active_assignment ? { $ne: null } : null;
    }

    if (filters.status_reason_code) {
        query.status_reason_code = filters.status_reason_code;
    }

    // Account-standing visibility $or. List standing comes from origin /
    // current / non-cancelled `account` route_chain hop only.
    // `current_holder.account_id` is intentionally NOT a list visibility
    // source (holding custody is not standing). Partner hops never
    // grant standing.
    //
    // The hop clause uses $elemMatch so account_id and status apply to the
    // SAME hop element — a shipment is not visible to account X just
    // because some hop matches X and another (different) hop is
    // non-cancelled.
    const visibilityOr = [
        { origin_account_id: filters.visibility_account_id },
        { current_account_id: filters.visibility_account_id },
        {
            'route_chain.hops': {
                $elemMatch: {
                    account_id: filters.visibility_account_id,
                    status: { $ne: 'cancelled' },
                },
            },
        },
    ];

    const searchOr = filters.q ? buildSearchOrClauses(filters.q) : [];

    if (searchOr.length > 0) {
        // Two top-level $or sets — combine via $and so search can never
        // surface shipments outside the visibility scope.
        query.$and = [{ $or: visibilityOr }, { $or: searchOr }];
    } else {
        query.$or = visibilityOr;
    }

    return query;
}

// Full account-standing scoped read, no skip/limit. Reuses the exact
// `buildListQuery` visibility contract (origin / current / non-cancelled
// account route_chain hop; `current_holder.account_id` is never standing)
// so a derived read model can classify and count the WHOLE scoped set
// rather than a paginated page. Not a list/pagination surface — there is
// no skip/limit and no total; callers that need a page use
// `listShipments`.
async function listAllShipmentsForVisibilityScope(filters = {}) {
    const query = buildListQuery(filters);

    return ShipmentsModel.find(query)
        .sort({ created_at: -1 })
        .populate('from_city_id', 'name name_ar')
        .populate('to_city_id', 'name name_ar')
        .populate('current_holder.account_id', 'name')
        .populate('current_holder.location_id', 'name name_ar contact_name')
        .populate('current_holder.partner_id', 'name')
        .populate('current_holder.user_id', 'first_name last_name')
        .lean();
}

async function listShipments({ filters = {}, limit = 20, skip = 0 } = {}) {
    const query = buildListQuery(filters);

    const [items, total] = await Promise.all([
        ShipmentsModel.find(query)
            .sort({ created_at: -1 })
            .skip(skip)
            .limit(limit)
            .populate('from_city_id', 'name name_ar')
            .populate('to_city_id', 'name name_ar')
            // Holder display names. Populated here (not on every read path)
            // so the production list view can render "Holder: Lawazim",
            // "Holder: Damascus Warehouse", "Holder: Ahmed" without each
            // row firing a follow-up detail fetch.
            .populate('current_holder.account_id', 'name')
            .populate('current_holder.location_id', 'name name_ar contact_name')
            .populate('current_holder.partner_id', 'name')
            .populate('current_holder.user_id', 'first_name last_name')
            .lean(),
        ShipmentsModel.countDocuments(query),
    ]);

    return { items, total };
}

async function updateShipmentCustodyTransfer(id, { current_status, current_holder, last_event_at }) {
    return await ShipmentsModel.findByIdAndUpdate(
        id,
        {
            $set: {
                current_status,
                current_holder,
                last_event_at,
            },
        },
        {
            returnDocument: 'after',
            runValidators: true,
        }
    );
}

// Projection persistence for the post-event recompute, and the single
// lifecycle_version compare-and-swap owner per recordShipmentEvent
// transaction.
//
// Updates ONLY the four projection fields. The $set object is built from
// an explicit projection-field allowlist so the caller cannot
// accidentally smuggle origin_account_id / route_chain / sender /
// recipient / pricing / package / fulfillment fields through this method.
//
// The filter is `_id` plus the expected pre-event lifecycle_version
// (captured by the orchestrator from the in-transaction shipment read),
// and the update $incs lifecycle_version by exactly one. Generation 0 is
// the initial generation: a document whose lifecycle_version is 0 OR
// absent matches it, so a shipment that predates the field advances on
// its first lifecycle event without a backfill. If the conditional update
// matches no document the expected generation is stale — a concurrent
// lifecycle transition already advanced this shipment — and the write
// fails closed with `shipment_lifecycle_conflict` instead of clobbering
// it. This is mechanical compare-and-swap state, not eligibility policy.
//
// Session-aware so the projection write and the lifecycle_version bump
// happen in the same transaction as the event append in
// shipments.service.recordShipmentEvent.
async function updateShipmentProjection(
    id,
    { current_status, current_holder, current_account_id, last_event_at } = {},
    options = {}
) {
    const expected = options.expectedLifecycleVersion;
    if (!Number.isInteger(expected) || expected < 0) {
        throw new Error('shipment_lifecycle_version_expected_required');
    }

    const filter = { _id: id };
    if (expected === 0) {
        filter.$or = [
            { lifecycle_version: 0 },
            { lifecycle_version: { $exists: false } },
        ];
    } else {
        filter.lifecycle_version = expected;
    }

    const updated = await ShipmentsModel.findOneAndUpdate(
        filter,
        {
            $set: {
                current_status,
                current_holder,
                current_account_id,
                last_event_at,
            },
            $inc: { lifecycle_version: 1 },
        },
        {
            returnDocument: 'after',
            runValidators: true,
            session: options.session,
        }
    );

    if (!updated) {
        throw new Error('shipment_lifecycle_conflict');
    }

    return updated;
}

// Slice 5 of the Delivery Run lifecycle correction —
// `origin_last_mile_handoff`. Persists ONLY `current_account_id`. The
// origin-reclaim event records `to_holder = { holder_type: 'driver',
// user_id: <origin driver> }`; projection's `applyAccountResponsibility`
// rule deliberately ignores driver `to_holder` (it only acts when
// `to_holder.holder_type === 'account'`), so projection alone cannot
// snap `current_account_id` back to origin. The orchestrator runs this
// writer inside the event-recording transaction via
// `afterProjectionWrite`. Session-aware so the account-snap and the
// event append happen together-or-not-at-all.
async function updateShipmentCurrentAccountId(id, accountId, options = {}) {
    return await ShipmentsModel.findByIdAndUpdate(
        id,
        {
            $set: {
                current_account_id: accountId,
            },
        },
        {
            returnDocument: 'after',
            runValidators: true,
            session: options.session,
        }
    );
}

// V1 account-custody actions (transfer_to_account / receive_from_account)
// route_chain advancement. Persists ONLY route_chain.hops — the projection
// fields (current_status / current_holder / current_account_id /
// last_event_at) move via the event recording path's own projection write.
async function updateShipmentRouteChain(id, hops, options = {}) {
    return await ShipmentsModel.findByIdAndUpdate(
        id,
        {
            $set: {
                'route_chain.hops': Array.isArray(hops) ? hops : [],
            },
        },
        {
            returnDocument: 'after',
            runValidators: true,
            session: options.session,
        }
    );
}

// Driver-held in_transit shipments scoped to a (account, driver) pair.
// Backs the `start_delivery_run` orchestrator: it fans out
// `out_for_delivery` events across the eligible held parcels for the
// active account context.
//
// The query is intentionally narrow:
//   - `current_account_id` MUST equal the active account (no cross-
//     account batching for a multi-account driver);
//   - `current_holder.user_id` MUST equal the authenticated user;
//   - `current_holder.holder_type` MUST be `'driver'` (account-held or
//     location-held shipments are not eligible — those need
//     `dispatch_to_driver` first).
// The status filter is `'in_transit'` so already-out-for-delivery and
// already-delivered shipments are excluded by the database, not by a
// service-layer skip-with-reason. Per-shipment eligibility (delivery
// type, route responsibility) is still re-checked in the service so the
// skipped-with-reason payload remains consistent with what a single
// dispatch would have rejected.
async function listShipmentsHeldByDriver({ account_id, driver_user_id }) {
    if (!account_id || !driver_user_id) return [];
    return ShipmentsModel.find({
        current_status: 'in_transit',
        current_account_id: account_id,
        'current_holder.holder_type': 'driver',
        'current_holder.user_id': driver_user_id,
    }).sort({ created_at: 1 });
}

// Backend driver workspace read model. Lists shipments the
// authenticated driver currently holds in the active account, scoped
// to the statuses relevant to the Track screen: `in_transit` (custody
// pickup, dropoff handoffs) and `out_for_delivery` (active recipient
// delivery). The narrower `listShipmentsHeldByDriver` is retained for
// Start Delivery Run's fan-out (intentionally `in_transit`-only);
// this helper is read-only and adds the `out_for_delivery` shape the
// workspace needs.
//
// Cancelled / delivered / returned / created shipments are excluded
// at the database layer so the workspace never shows terminal
// shipments. Same custody scoping rule as Start Run: never batch
// across accounts for a multi-account driver.
async function listDriverWorkspaceShipments({ account_id, driver_user_id }) {
    if (!account_id || !driver_user_id) return [];
    return ShipmentsModel.find({
        current_status: { $in: ['in_transit', 'out_for_delivery'] },
        current_account_id: account_id,
        'current_holder.holder_type': 'driver',
        'current_holder.user_id': driver_user_id,
    })
        .populate('from_city_id', 'name name_ar')
        .populate('to_city_id', 'name name_ar')
        .sort({ created_at: 1 });
}

// Fetch the shipments referenced by the recent-driver-completed event
// rows the workspace completed bucket assembles. The query is scoped
// by `_id` $in only — the caller (the workspace service) is the sole
// authority that decided which ids are eligible based on event
// evidence + recency. Same population shape as the active workspace
// list so the formatter can render the city display.
async function listShipmentsByIds(ids) {
    if (!Array.isArray(ids) || ids.length === 0) return [];
    return ShipmentsModel.find({ _id: { $in: ids } })
        .populate('from_city_id', 'name name_ar')
        .populate('to_city_id', 'name name_ar');
}

module.exports = {
    createShipment,
    findById,
    findByTrackingId,
    existsByTrackingId,
    updateShipmentAssignment,
    updateShipmentCustodyTransfer,
    updateShipmentProjection,
    updateShipmentCurrentAccountId,
    updateShipmentRouteChain,
    listShipments,
    listAllShipmentsForVisibilityScope,
    listShipmentsHeldByDriver,
    listDriverWorkspaceShipments,
    listShipmentsByIds,
    // Exported for unit testing of the search-rule and list-scoping contracts.
    buildSearchOrClauses,
    buildListQuery,
};
