const BirdOutboundMessagesModel = require('./bird_outbound_messages.model');

// Thin persistence boundary. The caller (bird.service) owns building the
// audit record shape; the repository only writes it. The model is injectable
// so the write path can be tested without a Mongo connection.
async function createOutboundMessage(record, { model = BirdOutboundMessagesModel } = {}) {
  return model.create(record);
}

module.exports = {
  createOutboundMessage,
};
