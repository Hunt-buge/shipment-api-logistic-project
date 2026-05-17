const { APPROVED_SECRET_REF_PREFIXES } = require('../secrets/secretRefs');
const {
  BIRD_ACCEPTED_MESSAGE_STATUS,
  BIRD_AUTH_OTP_TRIGGER,
} = require('./bird.constants');

const BIRD_API_BASE_URL = 'https://api.bird.com';
const OTP_PARAMETER_KEY = 'otp';
const BIRD_DEBUG_LOG_ENV = 'BIRD_DEBUG_LOG_RESPONSES';
const PRODUCTION_ENV_VALUES = new Set(['production', 'prod']);
const REDACTED = '<redacted>';

function isBirdProviderDebugEnabled(env = process.env) {
  if (env[BIRD_DEBUG_LOG_ENV] !== 'true') {
    return false;
  }
  return !PRODUCTION_ENV_VALUES.has(String(env.NODE_ENV || '').toLowerCase());
}

function redactSensitiveValue(value, sensitiveValues) {
  if (typeof value !== 'string') {
    return value;
  }

  let redacted = value;
  for (const sensitiveValue of sensitiveValues) {
    if (typeof sensitiveValue === 'string' && sensitiveValue.length > 0) {
      redacted = redacted.split(sensitiveValue).join(REDACTED);
    }
  }
  return redacted;
}

function redactBirdDebugBody(value, sensitiveValues) {
  if (Array.isArray(value)) {
    return value.map((item) => redactBirdDebugBody(item, sensitiveValues));
  }

  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value).map(([key, entryValue]) => {
        if (/authorization|access[_-]?key|secret|token|otp/i.test(key)) {
          return [key, REDACTED];
        }
        return [key, redactBirdDebugBody(entryValue, sensitiveValues)];
      })
    );
  }

  return redactSensitiveValue(value, sensitiveValues);
}

async function readBirdDebugBody(response) {
  const source = response && typeof response.clone === 'function'
    ? response.clone()
    : response;

  if (!source) {
    return null;
  }

  if (typeof source.text === 'function') {
    const text = await source.text();
    try {
      return JSON.parse(text);
    } catch (err) {
      return text;
    }
  }

  if (typeof source.json === 'function') {
    return source.json();
  }

  return null;
}

async function logBirdProviderDebug({
  event,
  response,
  body,
  error,
  accessKey,
  otpCode,
  destinationPhone,
  env,
  logger,
}) {
  if (!isBirdProviderDebugEnabled(env)) {
    return;
  }

  const sensitiveValues = [accessKey, otpCode, destinationPhone].filter(Boolean);
  const entry = {
    component: 'bird.client',
    event,
    status: response && typeof response.status === 'number' ? response.status : null,
    status_text: response && typeof response.statusText === 'string'
      ? response.statusText
      : null,
    ok: response && typeof response.ok === 'boolean' ? response.ok : null,
  };

  if (body !== undefined) {
    entry.body = redactBirdDebugBody(body, sensitiveValues);
  }

  if (error) {
    entry.error = redactSensitiveValue(error.message || String(error), sensitiveValues);
  }

  logger('bird_provider_debug', JSON.stringify(entry));
}

// Single stable Shanoo-owned send error. `audit_status` tells the service
// which provider_status to persist:
//   - 'submit_failed' : failed after config is known but before HTTP/accept
//   - 'send_failed'   : provider returned non-2xx, or transport failed
// The message is a constant and never carries the access key, the resolved
// secret, the Authorization header, the OTP code, or raw provider payloads.
function sendError(audit_status) {
  return Object.assign(new Error('bird_otp_send_failed'), { audit_status });
}

// Resolve a secret reference to a usable access key at the provider edge only.
// `env:` refs read process.env directly. Other supported schemes require an
// injected resolveSecretRef; with no resolver we fail closed.
async function resolveAccessKey(accessKeyRef, resolveSecretRef) {
  if (typeof accessKeyRef !== 'string') {
    throw sendError('submit_failed');
  }

  const prefix = APPROVED_SECRET_REF_PREFIXES.find((p) =>
    accessKeyRef.startsWith(p)
  );
  if (!prefix) {
    throw sendError('submit_failed');
  }

  const refBody = accessKeyRef.slice(prefix.length).trim();
  if (refBody.length === 0) {
    throw sendError('submit_failed');
  }

  if (prefix === 'env:') {
    const value = process.env[refBody];
    if (typeof value !== 'string' || value.trim().length === 0) {
      throw sendError('submit_failed');
    }
    return value;
  }

  if (typeof resolveSecretRef !== 'function') {
    throw sendError('submit_failed');
  }

  let resolved;
  try {
    resolved = await resolveSecretRef(accessKeyRef);
  } catch (err) {
    throw sendError('submit_failed');
  }
  if (typeof resolved !== 'string' || resolved.trim().length === 0) {
    throw sendError('submit_failed');
  }
  return resolved;
}

function buildTemplate(authOtpConfig, otp_code) {
  const { template } = authOtpConfig;
  const built = {
    projectId: template.project_id,
    locale: template.locale,
    parameters: [{ type: 'string', key: OTP_PARAMETER_KEY, value: otp_code }],
  };
  if (template.version !== undefined) {
    built.version = template.version;
  }
  return built;
}

// Send an auth OTP through Bird. `config`/`secrets` must already be the
// validated, sanitized Bird installation shape. Returns
// `{ provider_message_id, status }` on an accepted send; throws the stable
// send error otherwise.
async function sendBirdAuthOtp(
  { config, secrets, destination_phone, otp_code },
  {
    fetchImpl = globalThis.fetch,
    resolveSecretRef,
    env = process.env,
    logger = console.warn,
  } = {}
) {
  const authOtp = config.message_triggers[BIRD_AUTH_OTP_TRIGGER];
  const accessKey = await resolveAccessKey(
    secrets.access_key_ref,
    resolveSecretRef
  );

  const url = `${BIRD_API_BASE_URL}/workspaces/${config.workspace_id}/channels/${authOtp.channel_id}/messages`;
  const init = {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `AccessKey ${accessKey}`,
    },
    body: JSON.stringify({
      receiver: { contacts: [{ identifierValue: destination_phone }] },
      template: buildTemplate(authOtp, otp_code),
    }),
  };

  let response;
  try {
    response = await fetchImpl(url, init);
  } catch (err) {
    await logBirdProviderDebug({
      event: 'transport_error',
      error: err,
      accessKey,
      otpCode: otp_code,
      destinationPhone: destination_phone,
      env,
      logger,
    });
    throw sendError('send_failed');
  }

  if (!response || response.ok !== true) {
    let body;
    try {
      body = await readBirdDebugBody(response);
    } catch (err) {
      body = { body_read_error: err.message || 'body_read_failed' };
    }
    await logBirdProviderDebug({
      event: 'non_2xx_response',
      response,
      body,
      accessKey,
      otpCode: otp_code,
      destinationPhone: destination_phone,
      env,
      logger,
    });
    throw sendError('send_failed');
  }

  let payload;
  try {
    payload = await response.json();
  } catch (err) {
    await logBirdProviderDebug({
      event: 'invalid_json_response',
      response,
      error: err,
      accessKey,
      otpCode: otp_code,
      destinationPhone: destination_phone,
      env,
      logger,
    });
    throw sendError('send_failed');
  }

  // An accepted send is a 2xx whose body carries a non-blank message id and
  // Bird status 'accepted'. A 2xx with a
  // missing/blank id, a missing status, or a non-accepted status is a
  // provider failure on the same stable path — never a defaulted success.
  const providerMessageId =
    payload && typeof payload.id === 'string' ? payload.id.trim() : '';
  const providerStatus =
    payload && typeof payload.status === 'string' ? payload.status : '';

  if (
    providerMessageId.length === 0 ||
    providerStatus !== BIRD_ACCEPTED_MESSAGE_STATUS
  ) {
    await logBirdProviderDebug({
      event: 'unexpected_success_payload',
      response,
      body: payload,
      accessKey,
      otpCode: otp_code,
      destinationPhone: destination_phone,
      env,
      logger,
    });
    throw sendError('send_failed');
  }

  return {
    provider_message_id: providerMessageId,
    status: providerStatus,
  };
}

module.exports = {
  sendBirdAuthOtp,
  BIRD_API_BASE_URL,
  OTP_PARAMETER_KEY,
};
