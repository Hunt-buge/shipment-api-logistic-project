const mongoose = require('mongoose');

const packageTypesSchema = new mongoose.Schema(
    {
        name: {
            type: String,
            required: true,
            trim: true,
        },
        name_ar: {
            type: String,
            trim: true,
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

const PackageTypesModel = mongoose.model('package_types', packageTypesSchema);

module.exports = PackageTypesModel;