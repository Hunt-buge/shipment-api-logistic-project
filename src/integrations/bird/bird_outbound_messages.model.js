const mongoose = require('mongoose');

const {
  BIRD_INTEGRATION_KEY,
  BIRD_AUTH_OTP_TRIGGER,
  BIRD_MESSAGE_TRIGGER_KEYS,
} = require('./bird.constants');

// Bird-owned outbound message audit. Operational record only: it tracks
// whether an outbound provider send was attempted/accepted/failed. It is not
// billing, finance, pricing, or customer-charging state.
//
// `auth_otp` is a locked system trigger with no account context at send time,
// so its rows always store `account_id: null`. The nullable account field and
// the account index exist for future account-scoped triggers, which are not
// part of this work.

const OUTBOUND_PROVIDER_STATUSES = ['submit_failed', 'accepted', 'send_failed'];

const birdOutboundMessagesSchema = new mongoose.Schema(
  {
    // auth_otp has no account context at send time, so its rows carry an
    // explicit null. The field is always materialized (default null), never a
    // silently-absent untracked field. The validator rejects any non-null
    // account_id on an auth_otp row.
    account_id: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'accounts',
      default: null,
      validate: {
        validator: function (value) {
          if (this.message_trigger === BIRD_AUTH_OTP_TRIGGER) {
            return value === null || value === undefined;
          }
          return true;
        },
        message: 'bird_outbound_account_scope_invalid',
      },
    },
    integration_key: {
      type: String,
      required: true,
      trim: true,
      enum: [BIRD_INTEGRATION_KEY],
    },
    message_trigger: {
      type: String,
      required: true,
      trim: true,
      enum: BIRD_MESSAGE_TRIGGER_KEYS,
    },
    provider_message_id: {
      type: String,
      default: null,
    },
    provider_status: {
      type: String,
      required: true,
      enum: OUTBOUND_PROVIDER_STATUSES,
    },
    destination_phone_hash: {
      type: String,
      required: true,
    },
    destination_phone_last4: {
      type: String,
    },
    channel_id: {
      type: String,
      required: true,
    },
    error_code: {
      type: String,
    },
  },
  {
    timestamps: {
      createdAt: 'created_at',
      updatedAt: 'updated_at',
    },
  },
);

birdOutboundMessagesSchema.index({ message_trigger: 1, created_at: -1 });
birdOutboundMessagesSchema.index({ provider_message_id: 1 });
birdOutboundMessagesSchema.index({ account_id: 1, created_at: -1 });

const BirdOutboundMessagesModel = mongoose.model(
  'integrations_bird_outbound_messages',
  birdOutboundMessagesSchema,
);

module.exports = BirdOutboundMessagesModel;
module.exports.OUTBOUND_PROVIDER_STATUSES = OUTBOUND_PROVIDER_STATUSES;
