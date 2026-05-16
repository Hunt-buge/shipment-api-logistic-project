// Bird provider-owned vocabulary. Bird-backed names come from the Bird Channels
// API send-message contract; Shanoo-owned names express the OTP message trigger
// Shanoo controls. Generic integration code must not reach into these shapes.

const BIRD_INTEGRATION_KEY = 'bird';

const BIRD_CONFIG_ROOT_FIELDS = Object.freeze(['workspace_id', 'message_triggers']);

const BIRD_MESSAGE_TRIGGER_KEYS = Object.freeze(['auth_otp']);

const BIRD_AUTH_OTP_CONFIG_FIELDS = Object.freeze(['channel_id', 'template']);

const BIRD_TEMPLATE_REQUIRED_FIELDS = Object.freeze(['project_id', 'locale']);

const BIRD_TEMPLATE_OPTIONAL_FIELDS = Object.freeze(['version']);

const BIRD_SECRET_REF_FIELDS = Object.freeze(['access_key_ref']);

const BIRD_RULES_ROOT_FIELDS = Object.freeze(['message_triggers']);

const BIRD_RULES_TRIGGER_KEYS = Object.freeze(['auth_otp']);

const BIRD_AUTH_OTP_RULE_FIELDS = Object.freeze(['is_active']);

const BIRD_CONFIG_INVALID = 'bird_config_invalid';
const BIRD_SECRETS_INVALID = 'bird_secrets_invalid';
const BIRD_RULES_INVALID = 'bird_rules_invalid';

module.exports = {
    BIRD_INTEGRATION_KEY,
    BIRD_CONFIG_ROOT_FIELDS,
    BIRD_MESSAGE_TRIGGER_KEYS,
    BIRD_AUTH_OTP_CONFIG_FIELDS,
    BIRD_TEMPLATE_REQUIRED_FIELDS,
    BIRD_TEMPLATE_OPTIONAL_FIELDS,
    BIRD_SECRET_REF_FIELDS,
    BIRD_RULES_ROOT_FIELDS,
    BIRD_RULES_TRIGGER_KEYS,
    BIRD_AUTH_OTP_RULE_FIELDS,
    BIRD_CONFIG_INVALID,
    BIRD_SECRETS_INVALID,
    BIRD_RULES_INVALID,
};
