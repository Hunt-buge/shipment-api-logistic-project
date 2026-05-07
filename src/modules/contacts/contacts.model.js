const mongoose = require('mongoose');

const contactsSchema = new mongoose.Schema(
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
        // only one phone field — phone_number IS the normalized value.
        phone_number: {
            type: String,
            required: true,
            trim: true,
        },
        company_name: {
            type: String,
            trim: true,
            default: null,
        },
        external_id: {
            // Optional account-local identifier. Intentionally has no default
            // and is omitted (not stored as null) when not provided so the
            // partial unique index below only applies to rows that actually
            // carry an external_id.
            type: String,
            trim: true,
        },
        linked_user_id: {
            type: mongoose.Schema.Types.ObjectId,
            ref: 'users',
            default: null,
        },
        is_deleted: {
            type: Boolean,
            required: true,
            default: false,
        },
        // Optional current saved address for the contact (address-memory
        // fields). Only the *current* saved address is stored — there is no
        // history and no list of address choices. Shipment-create prefill
        // wiring that consumes these fields is not yet implemented; see
        // docs/architecture/contacts.md (§14, plus the Slice 4 entry in
        // contact_modal_update_plan.md).
        city_id: {
            type: mongoose.Schema.Types.ObjectId,
            ref: 'destinations',
            default: null,
        },
        area: {
            type: String,
            trim: true,
            default: null,
        },
        address: {
            type: String,
            trim: true,
            default: null,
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
// of inserting a duplicate.
contactsSchema.index(
    { account_id: 1, phone_number: 1 },
    { unique: true }
);

contactsSchema.index({ account_id: 1, is_deleted: 1, name: 1 });
contactsSchema.index({ phone_number: 1, linked_user_id: 1 });

// Partial unique index on (account_id, external_id) so external_id is unique
// per account when present. Rows without an external_id are excluded from the
// index (multiple contacts in the same account may have no external_id), and
// rows with null external_id never reach the index because the field is not
// stored when absent.
contactsSchema.index(
    { account_id: 1, external_id: 1 },
    {
        unique: true,
        partialFilterExpression: { external_id: { $type: 'string' } },
    }
);

const ContactsModel = mongoose.model('contacts', contactsSchema);

module.exports = ContactsModel;
