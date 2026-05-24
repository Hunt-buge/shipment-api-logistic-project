const mongoose = require('mongoose');

// Canonical key for icon/cargo behaviour. Stored lowercase; the validation
// layer constrains the allowed character set so clients can rely on a
// stable, lowercase token. New writes are required to provide a key
// (enforced at the request validator). Older documents may not have one
// yet — the unique index is partial so missing/null does not violate
// uniqueness, and the shipment detail view degrades to `package_type:null`
// when the field is absent rather than fabricating one.
const packageTypesSchema = new mongoose.Schema(
    {
        key: {
            type: String,
            trim: true,
            lowercase: true,
            default: null,
        },
        name: {
            type: String,
            required: true,
            trim: true,
        },
        name_ar: {
            type: String,
            trim: true,
        },
        name_plural: {
            type: String,
            trim: true,
            default: null,
        },
        name_plural_ar: {
            type: String,
            trim: true,
            default: null,
        },
        is_active: {
            type: Boolean,
            default: true,
        },
    },
    {
        timestamps: {
            createdAt: 'created_at',
            updatedAt: 'updated_at',
        },
    }
);

packageTypesSchema.index(
    { name: 1 },
    { unique: true }
);

packageTypesSchema.index(
    { key: 1 },
    {
        unique: true,
        partialFilterExpression: { key: { $type: 'string' } },
    }
);

const PackageTypesModel = mongoose.model('package_types', packageTypesSchema);

module.exports = PackageTypesModel;
