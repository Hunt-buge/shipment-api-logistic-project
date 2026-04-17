const mongoose = require('mongoose');

const usersSchema = new mongoose.Schema(
  {
    phone_number: {
      type: String,
      required: true,
      unique: true,
      trim: true,
    },
    is_phone_verified: {
      type: Boolean,
      required: true,
      default: false,
    },
    email: {
      type: String,
      trim: true,
      lowercase: true,
      sparse: true,
      unique: true,
    },
    is_email_verified: {
      type: Boolean,
      default: false,
    },
    password_hash: {
      type: String,
    },
    entity_type: {
      type: String,
      required: true,
      enum: ['internal', 'partner', 'shipper'],
    },
    shipper_type: {
      type: String,
      enum: ['business', 'individual'],
    },
    first_name: {
      type: String,
      trim: true,
    },
    last_name: {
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

const UsersModel = mongoose.model('users', usersSchema);

module.exports = UsersModel;