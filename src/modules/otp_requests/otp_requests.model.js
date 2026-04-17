const mongoose = require('mongoose');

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
      enum: ['whatsapp', 'sms', 'voice'],
    },
    purpose: {
      type: String,
      required: true,
      enum: ['login', 'verify_phone', 'second_factor'],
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