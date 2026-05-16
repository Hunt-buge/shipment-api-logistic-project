const IntegrationsModel = require('./integrations.model');

async function findIntegrationByKey(key) {
  return IntegrationsModel.findOne({ key });
}

module.exports = {
  findIntegrationByKey,
};
