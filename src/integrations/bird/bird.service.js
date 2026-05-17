const crypto = require('crypto');

const { BIRD_INTEGRATION_KEY, BIRD_AUTH_OTP_TRIGGER } = require('./bird.constants');
const { validateBirdInstallation: defaultValidateBirdInstallation } =
  require('./bird.config');
const { resolveIntegration: defaultResolveIntegration } =
  require('../integrations.resolver');
const { sendBirdAuthOtp: defaultSendBirdAuthOtp } = require('./bird.client');
const { createOutboundMessage: defaultCreateOutboundMessage } =
  require('./bird_outbound_messages.repository');

function hashDestinationPhone(destination_phone) {
  return crypto.createHash('sha256').update(destination_phone).digest('hex');
}

function destinationPhoneLast4(destination_phone) {
  const digits = String(destination_phone).replace(/\D/g, '');
  return digits.length >= 4 ? digits.slice(-4) : undefined;
}

// Send a login/registration OTP through Bird.
//
// `auth_otp` is a locked system trigger with no account context at send time
// (auth.requestCode does not resolve an account; otp_requests has no
// account_id; account access is only checked later in verifyCode). Every
// audit row therefore stores `account_id: null`. This is operational audit
// only — not billing, finance, pricing, or customer charging.
//
// Audit policy:
//   - integration not configured / disabled / invalid before channel_id is
//     known: fail closed, no HTTP, no audit row (it could not be valid);
//   - provider accepted: one `accepted` row;
//   - failure after config is known but before accept: one `submit_failed`;
//   - provider non-2xx / transport failure: one `send_failed`.
async function sendAuthOtp(
  { destination_phone, otp_code },
  {
    resolveIntegration = defaultResolveIntegration,
    validateBirdInstallation = defaultValidateBirdInstallation,
    sendBirdAuthOtp = defaultSendBirdAuthOtp,
    createOutboundMessage = defaultCreateOutboundMessage,
    fetchImpl,
    resolveSecretRef,
    env,
    logger,
  } = {}
) {
  // No account_id: auth_otp is never account-scoped.
  const resolved = await resolveIntegration({ key: BIRD_INTEGRATION_KEY });

  const validated = validateBirdInstallation({
    config: resolved.config,
    secrets: resolved.secrets,
    rules: resolved.rules,
  });

  const channel_id =
    validated.config.message_triggers[BIRD_AUTH_OTP_TRIGGER].channel_id;
  const auditBase = {
    account_id: null,
    integration_key: BIRD_INTEGRATION_KEY,
    message_trigger: BIRD_AUTH_OTP_TRIGGER,
    channel_id,
    destination_phone_hash: hashDestinationPhone(destination_phone),
    destination_phone_last4: destinationPhoneLast4(destination_phone),
  };

  let result;
  try {
    result = await sendBirdAuthOtp(
      {
        config: validated.config,
        secrets: validated.secrets,
        destination_phone,
        otp_code,
      },
      { fetchImpl, resolveSecretRef, env, logger }
    );
  } catch (err) {
    const audit_status =
      err && err.audit_status === 'submit_failed'
        ? 'submit_failed'
        : 'send_failed';
    await createOutboundMessage({
      ...auditBase,
      provider_message_id: null,
      provider_status: audit_status,
      error_code: 'bird_otp_send_failed',
    });
    throw err;
  }

  await createOutboundMessage({
    ...auditBase,
    provider_message_id: result.provider_message_id,
    provider_status: 'accepted',
  });

  return {
    provider_message_id: result.provider_message_id,
    provider_status: 'accepted',
  };
}

module.exports = {
  sendAuthOtp,
};
