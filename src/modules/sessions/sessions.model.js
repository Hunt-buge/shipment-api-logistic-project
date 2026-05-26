const mongoose = require('mongoose');
const { SUPPORTED_OTP_CHANNELS } = require('../otp_requests/otp_requests.constants');

const SESSION_LOGIN_METHODS = SUPPORTED_OTP_CHANNELS.map((channel) => `${channel}_otp`);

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
      enum: SESSION_LOGIN_METHODS,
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