const mongoose = require('mongoose');

const partnersSchema = new mongoose.Schema(
  {
    account_id: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'accounts',
      required: true,
      immutable: true,
    },
    // Local nickname/alias owned by the adding company. Required at create
    // for off-platform partners (their only identity) — enforced in the
    // service, which knows linked status. NOT required on the model: a
    // linked partner's nickname is optional and clearable (the official
    // identity comes from the linked account, not this field), and update
    // runs with runValidators:true, so a model-level `required` would block
    // clearing it.
    name: {
      type: String,
      trim: true,
    },
    // Stored already-normalized. Callers must normalize input via
    // src/utils/phone before saving / querying. There is intentionally only
    // one phone field — phone_number IS the normalized value. It is link-time
    // match evidence: required for off-platform partners and the match key
    // when linking. Once a partner is linked it is retired (projected as null
    // and never re-associated) — the stored value is left untouched
    // (soft-drop), so the field stays populated and required on the model.
    phone_number: {
      type: String,
      required: true,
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
  },
);

// Account-scoped uniqueness on the (already-normalized) phone, including
// soft-deleted rows so recreate-by-phone restores the existing record instead
// of inserting a duplicate. phone_number is required, so no partial filter is
// needed — every row participates in this unique index.
partnersSchema.index({ account_id: 1, phone_number: 1 }, { unique: true });

partnersSchema.index({ account_id: 1, is_deleted: 1, is_active: 1, name: 1 });

partnersSchema.index(
  { account_id: 1, linked_account_id: 1 },
  {
    partialFilterExpression: { linked_account_id: { $type: 'objectId' } },
  },
);

const PartnersModel = mongoose.model('partners', partnersSchema);

module.exports = PartnersModel;
