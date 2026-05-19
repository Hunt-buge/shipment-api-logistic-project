const mongoose = require('mongoose');
const {
    SHIPMENT_STATUSES,
    HOLDER_TYPES,
    SHIPMENT_ROUTE_CHAIN_HOP_STATUSES,
    SHIPMENT_ROUTE_CHAIN_MAX_HOPS,
} = require('./lifecycle/shipments.lifecycle.constants');
const {
    ROUTE_HOP_TYPES,
    ROUTE_HOP_TYPE_ACCOUNT,
    ROUTE_HOP_TYPE_LOCATION,
    ROUTE_HOP_TYPE_PARTNER,
} = require('../service_routes/service_routes.constants');

const DELIVERY_TYPES = ['collection_location', 'to_address'];
const HANDOVER_METHODS = ['request_pickup', 'drop_off'];
const FULFILLMENT_TYPES = ['network', 'private'];
const ASSIGNMENT_TYPES = ['pickup', 'linehaul', 'delivery', 'return'];

// Sender / recipient person snapshot.
//
// V3 rule: sender and recipient are ALWAYS people. They are human identity
// snapshots tied to a phone number, even for business deliveries. Company
// information is metadata only — it does NOT create account authority,
// location custody, partner participation, or lifecycle permission. Lifecycle
// permissions come from account responsibility fields (origin_account_id,
// current_account_id) and route_chain hop standing, plus event/reporting
// rules. See `docs/architecture/shipment-lifecycle-v3.md` §3 "Sender And
// Recipient".
//
// Allowed fields: name, phone, optional contact_id, optional company_name,
// optional external_id. Forbidden: account_id, location_id, partner_id, or
// any branch / location / account role fields.
const personSnapshotSchema = new mongoose.Schema(
    {
        name: {
            type: String,
            required: true,
            trim: true,
        },
        phone: {
            type: String,
            required: true,
            trim: true,
        },
        contact_id: {
            type: mongoose.Schema.Types.ObjectId,
            ref: 'contacts',
            default: null,
        },
        company_name: {
            type: String,
            trim: true,
            default: null,
        },
        external_id: {
            type: String,
            trim: true,
            default: null,
        },
    },
    {
        _id: false,
    }
);

// Shipment projection holder snapshot. Holder vocabulary is the v3 set
// (account/driver/location/partner/sender/recipient).
//
// Operational/logistics holders (account/driver/location/partner) carry
// their respective ids. Person-backed custody holders (sender/recipient)
// reference the shipment's person snapshot via `contact_id` when a contact
// record exists; they MUST NOT carry account_id, location_id, or partner_id.
// Sender/recipient custody never grants account authority.
const currentHolderSchema = new mongoose.Schema(
    {
        holder_type: {
            type: String,
            enum: HOLDER_TYPES,
            required: true,
        },
        account_id: {
            type: mongoose.Schema.Types.ObjectId,
            ref: 'accounts',
            default: null,
        },
        location_id: {
            type: mongoose.Schema.Types.ObjectId,
            ref: 'locations',
            default: null,
        },
        partner_id: {
            type: mongoose.Schema.Types.ObjectId,
            ref: 'partners',
            default: null,
        },
        contact_id: {
            type: mongoose.Schema.Types.ObjectId,
            ref: 'contacts',
            default: null,
        },
        user_id: {
            type: mongoose.Schema.Types.ObjectId,
            ref: 'users',
            default: null,
        },
        acquired_at: {
            type: Date,
            required: true,
        },
    },
    {
        _id: false,
    }
);

// Reject sender/recipient holders that carry operational-layer references.
// Lifecycle permissions come from account responsibility fields, never from
// sender/recipient custody. (validateSync() picks this up; mongoose runs
// schema.validate before persisting.)
function rejectAuthorityFieldsOnPersonHolder(value) {
    if (!value || (value.holder_type !== 'sender' && value.holder_type !== 'recipient')) {
        return true;
    }

    return value.account_id == null
        && value.location_id == null
        && value.partner_id == null;
}

currentHolderSchema.path('holder_type').validate(function () {
    return rejectAuthorityFieldsOnPersonHolder(this);
}, 'Sender/recipient holders must not carry account_id, location_id, or partner_id');

// Persisted typed route-chain hop. `type` carries the target identity:
//   - `account`  hops carry `account_id` (the custody anchor).
//   - `location` hops carry `account_id` (the location's owning
//                account — ownership context only, NOT account
//                standing) and `location_id` (the actual handoff
//                target).
//   - `partner`  hops carry `partner_id` (an off-platform, non-linked
//                partner of the route owner account).
// `type` is required with NO schema default; writers must set it
// explicitly so missing values surface as schema validation errors.
// Hop count is bounded by SHIPMENT_ROUTE_CHAIN_MAX_HOPS (backend
// product policy). The bound is NOT stored on the shipment and is NOT
// exposed in any shipment response.
const routeChainHopSchema = new mongoose.Schema(
    {
        index: {
            type: Number,
            required: true,
            min: 0,
        },
        type: {
            type: String,
            enum: ROUTE_HOP_TYPES,
            required: true,
        },
        // Required on `account` hops (custody anchor) and on `location`
        // hops (the location's owning account). Must be unset on
        // `partner` hops. Per-type required check below.
        account_id: {
            type: mongoose.Schema.Types.ObjectId,
            ref: 'accounts',
            required: false,
            default: null,
        },
        // Set only on `location` hops. Per-type required check below.
        location_id: {
            type: mongoose.Schema.Types.ObjectId,
            ref: 'locations',
            required: false,
            default: null,
        },
        // Set only on `partner` hops. Per-type required check below.
        partner_id: {
            type: mongoose.Schema.Types.ObjectId,
            ref: 'partners',
            required: false,
            default: null,
        },
        status: {
            type: String,
            enum: SHIPMENT_ROUTE_CHAIN_HOP_STATUSES,
            required: true,
        },
        // Server-managed receipt confirmation marker. Stamped when the hop's
        // account confirms receipt via POST /shipments/:id/actions/receive-
        // from-account. Distinguishes "transfer reported but not yet
        // confirmed" (received_at = null) from "receipt confirmed" (Date)
        // on an active hop. Clients cannot set this field — the create-
        // payload validator's hop allowlist rejects it.
        received_at: {
            type: Date,
            default: null,
        },
    },
    {
        _id: false,
    }
);

// Per-type invariants on the persisted hop:
//   - `account`  hops persist with `account_id` only; `location_id`
//                and `partner_id` must be unset.
//   - `location` hops persist with both `account_id` (owning account)
//                AND `location_id` (handoff target); `partner_id` must
//                be unset.
//   - `partner`  hops persist with `partner_id` only; `account_id` and
//                `location_id` must be unset.
routeChainHopSchema.path('type').validate(function (value) {
    if (value === ROUTE_HOP_TYPE_ACCOUNT) {
        return Boolean(this.account_id) && !this.location_id && !this.partner_id;
    }
    if (value === ROUTE_HOP_TYPE_LOCATION) {
        return Boolean(this.account_id) && Boolean(this.location_id) && !this.partner_id;
    }
    if (value === ROUTE_HOP_TYPE_PARTNER) {
        return Boolean(this.partner_id) && !this.account_id && !this.location_id;
    }
    return false;
}, 'route_chain.hops entry shape does not match its declared type');

// route_chain wraps the hops array so callers always see a stable shape.
// `hops` defaults to an empty array — a shipment with no account-backed
// routing simply has zero hops.
const routeChainSchema = new mongoose.Schema(
    {
        hops: {
            type: [routeChainHopSchema],
            default: () => [],
        },
    },
    {
        _id: false,
    }
);

// Schema-level invariants on route_chain.hops. Defense-in-depth: the request
// validator rejects bad payloads, the service layer enforces transition
// rules, and the schema rejects any document that slipped through with a
// non-array hops field, too many hops, multiple active hops, duplicate hop
// indexes, or out-of-order/gapped hop indexes.
//
// Persisted shape rule: hops is ALWAYS an array. Null and non-array values
// are rejected. The v1 ordering rule is hop.index === array position, which
// implies ordered + contiguous from 0 and is stricter than uniqueness alone.
routeChainSchema.path('hops').validate(function (hops) {
    return Array.isArray(hops);
}, 'route_chain.hops must be an array');

routeChainSchema.path('hops').validate(function (hops) {
    if (!Array.isArray(hops)) return true;
    return hops.length <= SHIPMENT_ROUTE_CHAIN_MAX_HOPS;
}, `route_chain.hops length exceeds SHIPMENT_ROUTE_CHAIN_MAX_HOPS (${SHIPMENT_ROUTE_CHAIN_MAX_HOPS})`);

routeChainSchema.path('hops').validate(function (hops) {
    if (!Array.isArray(hops)) return true;
    let activeCount = 0;
    for (const hop of hops) {
        if (hop && hop.status === 'active') activeCount += 1;
        if (activeCount > 1) return false;
    }
    return true;
}, 'route_chain.hops may contain at most one active hop');

routeChainSchema.path('hops').validate(function (hops) {
    if (!Array.isArray(hops)) return true;
    const seen = new Set();
    for (const hop of hops) {
        if (!hop || typeof hop.index !== 'number') continue;
        if (seen.has(hop.index)) return false;
        seen.add(hop.index);
    }
    return true;
}, 'route_chain.hops must have unique stable indexes');

routeChainSchema.path('hops').validate(function (hops) {
    if (!Array.isArray(hops)) return true;
    for (let i = 0; i < hops.length; i += 1) {
        const hop = hops[i];
        if (!hop) return false;
        if (typeof hop.index !== 'number' || hop.index !== i) return false;
    }
    return true;
}, 'route_chain.hops must use contiguous indexes matching array position');

const activeAssignmentSchema = new mongoose.Schema(
    {
        driver_user_id: {
            type: mongoose.Schema.Types.ObjectId,
            ref: 'users',
            required: true,
        },
        account_id: {
            type: mongoose.Schema.Types.ObjectId,
            ref: 'accounts',
            required: true,
        },
        assignment_type: {
            type: String,
            enum: ASSIGNMENT_TYPES,
            required: true,
        },
        assigned_by: {
            type: mongoose.Schema.Types.ObjectId,
            ref: 'users',
            required: true,
        },
        assigned_at: {
            type: Date,
            required: true,
        },
    },
    {
        _id: false,
    }
);

const shipmentsSchema = new mongoose.Schema(
    {
        tracking_id: {
            type: String,
            required: true,
            trim: true,
            immutable: true,
        },
        sender: {
            type: personSnapshotSchema,
            required: true,
        },
        recipient: {
            type: personSnapshotSchema,
            required: true,
        },
        from_city_id: {
            type: mongoose.Schema.Types.ObjectId,
            ref: 'destinations',
            required: true,
            immutable: true,
        },
        to_city_id: {
            type: mongoose.Schema.Types.ObjectId,
            ref: 'destinations',
            required: true,
            immutable: true,
        },
        delivery_type: {
            type: String,
            enum: DELIVERY_TYPES,
            required: true,
        },
        // Customer-facing intake behavior for customer network handoff.
        // Private-fleet customer shipments and logistics-created
        // shipments persist null because no external carrier handoff is
        // being modeled at create time. Allow null at the schema level.
        handover_method: {
            type: String,
            enum: [...HANDOVER_METHODS, null],
            default: null,
        },
        collection_location_id: {
            type: mongoose.Schema.Types.ObjectId,
            ref: 'locations',
            default: null,
        },
        // Recipient collection target when the collection point is a
        // terminal off-platform partner rather than a real location.
        // Mutually exclusive with collection_location_id; never holds a
        // location id. Required-exactly-one-of contract is enforced in
        // the create service for delivery_type === 'collection_location'.
        collection_partner_id: {
            type: mongoose.Schema.Types.ObjectId,
            ref: 'partners',
            default: null,
        },
        area: {
            type: String,
            trim: true,
        },
        address: {
            type: String,
            trim: true,
        },
        package_type_id: {
            type: mongoose.Schema.Types.ObjectId,
            ref: 'package_types',
            required: true,
        },
        package_count: {
            type: Number,
            required: true,
            min: 1,
            immutable: true,
        },
        is_cod: {
            type: Boolean,
            required: true,
        },
        cod_amount: {
            type: Number,
            default: null,
        },
        unit_price: {
            type: Number,
        },
        total_amount: {
            type: Number,
        },
        fulfillment_type: {
            type: String,
            enum: FULFILLMENT_TYPES,
            required: true,
        },
        // V3 account responsibility and routing fields:
        //   origin_account_id  — account that created the shipment and
        //                        retains origin standing.
        //   current_account_id — account currently responsible for operating
        //                        the shipment.
        //   route_chain        — bounded ordered chain of typed route
        //                        hops. Each hop is one of `account`,
        //                        `location`, or `partner`. Partner hops
        //                        carry their `partner_id` inside the hop
        //                        and never grant account standing or
        //                        current-control.
        //
        // No retired account fields are allowed (owner_account_id,
        // operator_account_id, fulfillment_account_id, planned_account_id).
        origin_account_id: {
            type: mongoose.Schema.Types.ObjectId,
            ref: 'accounts',
            required: true,
            immutable: true,
        },
        current_account_id: {
            type: mongoose.Schema.Types.ObjectId,
            ref: 'accounts',
            default: null,
        },
        route_chain: {
            type: routeChainSchema,
            default: () => ({ hops: [] }),
        },
        reference_number: {
            type: String,
            trim: true,
        },
        current_status: {
            type: String,
            enum: SHIPMENT_STATUSES,
            default: 'created',
            required: true,
        },
        current_holder: {
            type: currentHolderSchema,
            default: null,
        },
        active_assignment: {
            type: activeAssignmentSchema,
            default: null,
        },
        status_reason_code: {
            type: String,
            trim: true,
            default: null,
        },
        // Renamed from last_transfer_at as part of the v3 schema surface.
        // Set by the service when a new shipment_event is appended; not a
        // projection engine output.
        last_event_at: {
            type: Date,
            default: null,
        },
        // Monotonic lifecycle transition generation. Exactly one logical
        // lifecycle event (one successful recordShipmentEvent transaction)
        // advances it by one, via the projection write — the single
        // compare-and-swap owner. Route-chain / current-account hook
        // writers never touch it. The projection CAS reads the expected
        // generation from the in-transaction shipment and fails the
        // transaction closed when the document no longer matches it, so a
        // stale lifecycle write cannot silently clobber a concurrent
        // advance. Generation 0 is "no lifecycle transition recorded
        // through the CAS yet"; an absent value is generation 0.
        lifecycle_version: {
            type: Number,
            required: true,
            default: 0,
            min: 0,
        },
        created_by: {
            type: mongoose.Schema.Types.ObjectId,
            ref: 'users',
            required: true,
            immutable: true,
        },
    },
    {
        timestamps: {
            createdAt: 'created_at',
            updatedAt: 'updated_at',
        },
    }
);

shipmentsSchema.index({ tracking_id: 1 }, { unique: true });
shipmentsSchema.index({ origin_account_id: 1, created_at: -1 });
shipmentsSchema.index({ current_account_id: 1, created_at: -1 });
// Route-chain visibility/scoping. Compound on (account_id, status) supports
// "shipments visible to account X via a non-cancelled hop" queries.
shipmentsSchema.index({ 'route_chain.hops.account_id': 1, 'route_chain.hops.status': 1 });
shipmentsSchema.index({ current_status: 1, created_at: -1 });
shipmentsSchema.index({ from_city_id: 1, to_city_id: 1 });
shipmentsSchema.index({ 'current_holder.account_id': 1 });
shipmentsSchema.index({ 'current_holder.location_id': 1 });
shipmentsSchema.index({ 'current_holder.partner_id': 1 });
shipmentsSchema.index({ 'current_holder.contact_id': 1 });
shipmentsSchema.index({ 'sender.contact_id': 1 });
shipmentsSchema.index({ 'recipient.contact_id': 1 });

const ShipmentsModel = mongoose.model('shipments', shipmentsSchema);

module.exports = ShipmentsModel;
