const mongoose = require('mongoose');

const sessionsSchema = new mongoose.Schema(
  {
    user_id: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'users',
      required: true,
    },
    refresh_token_hash: {
      type: String,
      required: true,
    },
    login_method: {
      type: String,
      required: true,
      enum: ['whatsapp_otp', 'sms_otp', 'email_password'],
    },
    device_name: {
      type: String,
      trim: true,
    },
    device_platform: {
      type: String,
      enum: ['ios', 'android', 'web'],
    },
    user_agent: {
      type: String,
    },
    ip_address: {
      type: String,
    },
    expires_at: {
      type: Date,
      required: true,
    },
    revoked_at: {
      type: Date,
      default: null,
    },
    last_used_at: {
      type: Date,
    },
  },
  {
    timestamps: {
      createdAt: 'created_at',
      updatedAt: 'updated_at',
    },
  }
);

sessionsSchema.index({ refresh_token_hash: 1 }, { unique: true });
sessionsSchema.index({ user_id: 1 });
sessionsSchema.index({ expires_at: 1 }, { expireAfterSeconds: 0 });

const SessionsModel = mongoose.model('sessions', sessionsSchema);

module.exports = SessionsModel;