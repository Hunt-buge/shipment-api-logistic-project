const mongoose = require('mongoose');

const integrationsAccountsSchema = new mongoose.Schema(
  {
    account_id: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'accounts',
      required: true,
    },
    integration_key: {
      type: String,
      required: true,
      trim: true,
    },
    is_active: {
      type: Boolean,
      required: true,
    },
    config_overrides: {
      type: mongoose.Schema.Types.Mixed,
      required: true,
    },
    secrets_overrides: {
      type: mongoose.Schema.Types.Mixed,
      required: true,
    },
    rules: {
      type: mongoose.Schema.Types.Mixed,
      required: true,
    },
  },
  {
    timestamps: {
      createdAt: 'created_at',
      updatedAt: 'updated_at',
    },
  }
);

integrationsAccountsSchema.index(
  { account_id: 1, integration_key: 1 },
  { unique: true }
);

const IntegrationsAccountsModel = mongoose.model(
  'integrations_accounts',
  integrationsAccountsSchema
);

module.exports = IntegrationsAccountsModel;
