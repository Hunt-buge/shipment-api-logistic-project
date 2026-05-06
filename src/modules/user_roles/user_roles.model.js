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
  }
);

userRolesSchema.index(
  { user_id: 1, account_id: 1, role: 1 },
  { unique: true }
);

userRolesSchema.index({ account_id: 1, default_location_id: 1 });

const UserRolesModel = mongoose.model('user_roles', userRolesSchema);

module.exports = UserRolesModel;
