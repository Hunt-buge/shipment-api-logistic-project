const mongoose = require('mongoose');
const { TEMPLATE_HOP_TYPES } = require('./service_routes.constants');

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
            enum: TEMPLATE_HOP_TYPES,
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

const ServiceRoutesModel = mongoose.model('service_routes', serviceRoutesSchema);

module.exports = ServiceRoutesModel;
