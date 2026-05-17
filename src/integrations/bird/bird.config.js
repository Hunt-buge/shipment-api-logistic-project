const { isSecretRef } = require('../secrets/secretRefs');
const {
    BIRD_CONFIG_ROOT_FIELDS,
    BIRD_AUTH_OTP_TRIGGER,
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
} = require('./bird.constants');

function isPlainObject(value) {
    if (Object.prototype.toString.call(value) !== '[object Object]') {
        return false;
    }
    const proto = Object.getPrototypeOf(value);
    return proto === Object.prototype || proto === null;
}

function isNonBlankString(value) {
    return typeof value === 'string' && value.trim().length > 0;
}

function rejectUnknownKeys(object, allowedKeys, errorMessage) {
    for (const key of Object.keys(object)) {
        if (!allowedKeys.includes(key)) {
            throw new Error(errorMessage);
        }
    }
}

function validateBirdTemplate(template) {
    if (!isPlainObject(template)) {
        throw new Error(BIRD_CONFIG_INVALID);
    }

    const allowedFields = [
        ...BIRD_TEMPLATE_REQUIRED_FIELDS,
        ...BIRD_TEMPLATE_OPTIONAL_FIELDS,
    ];
    rejectUnknownKeys(template, allowedFields, BIRD_CONFIG_INVALID);

    const sanitized = {};

    for (const field of BIRD_TEMPLATE_REQUIRED_FIELDS) {
        if (!isNonBlankString(template[field])) {
            throw new Error(BIRD_CONFIG_INVALID);
        }
        sanitized[field] = template[field];
    }

    for (const field of BIRD_TEMPLATE_OPTIONAL_FIELDS) {
        if (template[field] === undefined) {
            continue;
        }
        if (!isNonBlankString(template[field])) {
            throw new Error(BIRD_CONFIG_INVALID);
        }
        sanitized[field] = template[field];
    }

    return sanitized;
}

function validateBirdAuthOtpConfig(authOtp) {
    if (!isPlainObject(authOtp)) {
        throw new Error(BIRD_CONFIG_INVALID);
    }

    rejectUnknownKeys(authOtp, BIRD_AUTH_OTP_CONFIG_FIELDS, BIRD_CONFIG_INVALID);

    if (!isNonBlankString(authOtp.channel_id)) {
        throw new Error(BIRD_CONFIG_INVALID);
    }

    if (authOtp.template === undefined) {
        throw new Error(BIRD_CONFIG_INVALID);
    }

    return {
        channel_id: authOtp.channel_id,
        template: validateBirdTemplate(authOtp.template),
    };
}

function validateBirdConfig(config) {
    if (!isPlainObject(config)) {
        throw new Error(BIRD_CONFIG_INVALID);
    }

    rejectUnknownKeys(config, BIRD_CONFIG_ROOT_FIELDS, BIRD_CONFIG_INVALID);

    if (!isNonBlankString(config.workspace_id)) {
        throw new Error(BIRD_CONFIG_INVALID);
    }

    if (!isPlainObject(config.message_triggers)) {
        throw new Error(BIRD_CONFIG_INVALID);
    }

    rejectUnknownKeys(config.message_triggers, BIRD_MESSAGE_TRIGGER_KEYS, BIRD_CONFIG_INVALID);

    if (config.message_triggers[BIRD_AUTH_OTP_TRIGGER] === undefined) {
        throw new Error(BIRD_CONFIG_INVALID);
    }

    return {
        workspace_id: config.workspace_id,
        message_triggers: {
            [BIRD_AUTH_OTP_TRIGGER]: validateBirdAuthOtpConfig(
                config.message_triggers[BIRD_AUTH_OTP_TRIGGER],
            ),
        },
    };
}

function validateBirdSecrets(secrets) {
    if (!isPlainObject(secrets)) {
        throw new Error(BIRD_SECRETS_INVALID);
    }

    rejectUnknownKeys(secrets, BIRD_SECRET_REF_FIELDS, BIRD_SECRETS_INVALID);

    const sanitized = {};

    for (const field of BIRD_SECRET_REF_FIELDS) {
        // Never echo the offending value: a plaintext access key would land in
        // the error message, logs, and snapshots.
        if (!isSecretRef(secrets[field])) {
            throw new Error(BIRD_SECRETS_INVALID);
        }
        sanitized[field] = secrets[field];
    }

    return sanitized;
}

function validateBirdAuthOtpRules(authOtpRules) {
    if (!isPlainObject(authOtpRules)) {
        throw new Error(BIRD_RULES_INVALID);
    }

    rejectUnknownKeys(authOtpRules, BIRD_AUTH_OTP_RULE_FIELDS, BIRD_RULES_INVALID);

    // auth_otp is a locked Shanoo system trigger. It may carry the generic
    // trigger-rule shape, but it cannot be disabled per account; the only
    // accepted value is the redundant `is_active: true`. To stop auth OTP,
    // disable the whole Bird integration with integrations.is_active = false.
    if (authOtpRules.is_active !== true) {
        throw new Error(BIRD_RULES_INVALID);
    }

    return { is_active: true };
}

function validateBirdRules(rules) {
    if (rules === undefined || rules === null) {
        return {};
    }

    if (!isPlainObject(rules)) {
        throw new Error(BIRD_RULES_INVALID);
    }

    if (Object.keys(rules).length === 0) {
        return {};
    }

    rejectUnknownKeys(rules, BIRD_RULES_ROOT_FIELDS, BIRD_RULES_INVALID);

    if (!isPlainObject(rules.message_triggers)) {
        throw new Error(BIRD_RULES_INVALID);
    }

    rejectUnknownKeys(rules.message_triggers, BIRD_RULES_TRIGGER_KEYS, BIRD_RULES_INVALID);

    if (rules.message_triggers[BIRD_AUTH_OTP_TRIGGER] === undefined) {
        throw new Error(BIRD_RULES_INVALID);
    }

    return {
        message_triggers: {
            [BIRD_AUTH_OTP_TRIGGER]: validateBirdAuthOtpRules(
                rules.message_triggers[BIRD_AUTH_OTP_TRIGGER],
            ),
        },
    };
}

function validateBirdInstallation({ config, secrets, rules } = {}) {
    return {
        config: validateBirdConfig(config),
        secrets: validateBirdSecrets(secrets),
        rules: validateBirdRules(rules),
    };
}

module.exports = {
    validateBirdConfig,
    validateBirdSecrets,
    validateBirdRules,
    validateBirdInstallation,
};
