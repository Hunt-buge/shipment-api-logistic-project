const mongoose = require('mongoose');

const partnersSchema = new mongoose.Schema(
    {
        account_id: {
            type: mongoose.Schema.Types.ObjectId,
            ref: 'accounts',
            required: true,
            immutable: true,
        },
        name: {
            type: String,
            required: true,
            trim: true,
        },
        // Stored already-normalized. Callers must normalize input via
        // src/utils/phone before saving / querying. There is intentionally
        // only one phone field — phone_number IS the normalized value, and
        // is omitted (not stored as null) when not provided so the partial
        // unique index below only applies to rows that actually carry a phone.
        phone_number: {
            type: String,
            trim: true,
        },
        city_id: {
            type: mongoose.Schema.Types.ObjectId,
            default: null,
        },
        linked_account_id: {
            type: mongoose.Schema.Types.ObjectId,
            ref: 'accounts',
            default: null,
        },
        is_active: {
            type: Boolean,
            required: true,
            default: true,
        },
        is_deleted: {
            type: Boolean,
            required: true,
            default: false,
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

// Account-scoped uniqueness on the (already-normalized) phone, including
// soft-deleted rows so recreate-by-phone restores the existing record instead
// of inserting a duplicate. Partial: only rows that carry a phone_number
// participate in this unique index.
partnersSchema.index(
    { account_id: 1, phone_number: 1 },
    {
        unique: true,
        partialFilterExpression: { phone_number: { $type: 'string' } },
    }
);

partnersSchema.index({ account_id: 1, is_deleted: 1, is_active: 1, name: 1 });

partnersSchema.index(
    { account_id: 1, linked_account_id: 1 },
    {
        partialFilterExpression: { linked_account_id: { $type: 'objectId' } },
    }
);

const PartnersModel = mongoose.model('partners', partnersSchema);

module.exports = PartnersModel;
