const mongoose = require('mongoose');
const { ROUTE_HOP_TYPES } = require('./service_routes.constants');

// Template hop subdocument. Stored fields are deliberately permissive at
// the schema layer: ObjectId references default to null and the type
// discriminates which references are required. The service-layer
// validation (`service_routes.service.validateRouteTemplate`) enforces
// the per-type invariants so wire/data shape stays one canonical
// representation.
const templateHopSchema = new mongoose.Schema(
    {
        index: {
            type: Number,
            required: true,
            min: 0,
        },
        type: {
            type: String,
            required: true,
            enum: ROUTE_HOP_TYPES,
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
    },
    { _id: false }
);

const serviceRoutesSchema = new mongoose.Schema(
    {
        origin_location_id: {
            type: mongoose.Schema.Types.ObjectId,
            ref: 'locations',
            required: true,
        },
        destination_city_id: {
            type: mongoose.Schema.Types.ObjectId,
            ref: 'destinations',
            required: true,
        },
        hops: {
            type: [templateHopSchema],
            required: true,
            default: [],
        },
        is_active: {
            type: Boolean,
            required: true,
            default: true,
        },
        // Canonical route-identity signature: a deterministic string
        // derived from `origin_location_id + destination_city_id +
        // canonical hops` by `service_routes.signature`. The unique
        // index below makes it the persisted duplicate-route guard.
        // `is_active` is route state, not identity, so it is not part
        // of the signature: a route identity is unique across active
        // and inactive rows together.
        route_signature: {
            type: String,
            required: true,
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

// Availability read path: from a set of origin location ids (resolved by
// from_city_id) + destination_city_id + is_active.
serviceRoutesSchema.index({
    origin_location_id: 1,
    destination_city_id: 1,
    is_active: 1,
});

// Management read path: list/active routes anchored at a given origin
// location.
serviceRoutesSchema.index({ origin_location_id: 1, is_active: 1 });

// Duplicate-route guard. One route identity may exist at most once,
// across active and inactive rows together. This is the race-safe
// backstop behind the service-layer duplicate preflight; existing rows
// must be backfilled with `route_signature` before this index is
// relied on (see scripts/dedupe-service-routes.js).
serviceRoutesSchema.index({ route_signature: 1 }, { unique: true });

const ServiceRoutesModel = mongoose.model('service_routes', serviceRoutesSchema);

module.exports = ServiceRoutesModel;
