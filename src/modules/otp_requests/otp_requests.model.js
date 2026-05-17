const mongoose = require('mongoose');

const {
  SUPPORTED_OTP_PURPOSES,
  SUPPORTED_OTP_CHANNELS,
} = require('./otp_requests.constants');

const otpRequestsSchema = new mongoose.Schema(
  {
    user_id: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'users',
    },
    phone_number: {
      type: String,
      required: true,
      trim: true,
    },
    channel: {
      type: String,
      required: true,
      enum: SUPPORTED_OTP_CHANNELS,
    },
    purpose: {
      type: String,
      required: true,
      enum: SUPPORTED_OTP_PURPOSES,
    },
    code_hash: {
      type: String,
      required: true,
    },
    expires_at: {
      type: Date,
      required: true,
    },
    used_at: {
      type: Date,
      default: null,
    },
    attempt_count: {
      type: Number,
      default: 0,
    },
  },
  {
    timestamps: {
      createdAt: 'created_at',
      updatedAt: false,
    },
  }
);

const OtpRequestsModel = mongoose.model('otp_requests', otpRequestsSchema);

module.exports = OtpRequestsModel;