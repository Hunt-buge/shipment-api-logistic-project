const IntegrationsAccountsModel = require('./integrations_accounts.model');

async function findIntegrationAccount({ account_id, integration_key }) {
  return IntegrationsAccountsModel.findOne({ account_id, integration_key });
}

module.exports = {
  findIntegrationAccount,
};
