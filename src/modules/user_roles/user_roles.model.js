const mongoose = require('mongoose');

const userRolesSchema = new mongoose.Schema(
  {
    user_id: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'users',
      required: true,
    },
    account_id: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'accounts',
      required: true,
    },
    role: {
      type: String,
      required: true,
      enum: ['admin', 'operations', 'driver'],
    },
    default_location_id: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'locations',
      required: false,
      default: null,
    },
    is_active: {
      type: Boolean,
      default: true,
    },
    is_deleted: {
      type: Boolean,
      default: false,
    },
  },
  {
    timestamps: {
      createdAt: 'created_at',
      updatedAt: 'updated_at',
    },
  },
);

// One non-deleted membership per (user, account). The partial filter is
// is_deleted: false so soft-deleted rows do not occupy the slot — the
// migration backfill canonicalises missing/null is_deleted to false so
// this index can be built against any environment.
userRolesSchema.index(
  { user_id: 1, account_id: 1 },
  {
    unique: true,
    name: 'uniq_user_roles_user_account_non_deleted',
    partialFilterExpression: { is_deleted: false },
  },
);

userRolesSchema.index({ account_id: 1, default_location_id: 1 });

const UserRolesModel = mongoose.model('user_roles', userRolesSchema);

module.exports = UserRolesModel;
