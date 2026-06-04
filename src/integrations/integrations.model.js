const mongoose = require('mongoose');

const { INTEGRATION_DEFAULT_SCOPES } = require('./integrations.constants');

const integrationsSchema = new mongoose.Schema(
  {
    key: {
      type: String,
      required: true,
      trim: true,
    },
    name: {
      type: String,
      required: true,
      trim: true,
    },
    is_active: {
      type: Boolean,
      required: true,
    },
    default_scope: {
      type: String,
      required: true,
      enum: INTEGRATION_DEFAULT_SCOPES,
    },
    config: {
      type: mongoose.Schema.Types.Mixed,
      required: true,
    },
    secrets: {
      type: mongoose.Schema.Types.Mixed,
      required: true,
    },
  },
  {
    timestamps: {
      createdAt: 'created_at',
      updatedAt: 'updated_at',
    },
  },
);

integrationsSchema.index({ key: 1 }, { unique: true });

const IntegrationsModel = mongoose.model('integrations', integrationsSchema);

module.exports = IntegrationsModel;
