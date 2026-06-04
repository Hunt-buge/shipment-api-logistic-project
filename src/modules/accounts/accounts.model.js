const mongoose = require('mongoose');

const accountsSchema = new mongoose.Schema(
  {
    name: {
      type: String,
      required: true,
      trim: true,
    },
    account_type: {
      type: String,
      required: true,
      enum: ['operator', 'logistics', 'customer'],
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
  },
);

const AccountsModel = mongoose.model('accounts', accountsSchema);

module.exports = AccountsModel;
