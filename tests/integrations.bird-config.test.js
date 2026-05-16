const {
    validateBirdConfig,
    validateBirdSecrets,
    validateBirdRules,
    validateBirdInstallation,
} = require('../src/integrations/bird/bird.config');
const {
    APPROVED_SECRET_REF_PREFIXES,
    isSecretRef,
    validateSecretRef,
} = require('../src/integrations/secrets/secretRefs');

function baseConfig() {
    return {
        workspace_id: 'ws-123',
        message_triggers: {
            auth_otp: {
                channel_id: 'ch-456',
                template: {
                    project_id: 'proj-789',
                    locale: 'en',
                    version: 'v-1',
                },
            },
        },
    };
}

function configWithoutVersion() {
    const config = baseConfig();
    delete config.message_triggers.auth_otp.template.version;
    return config;
}

function baseSecrets() {
    return { access_key_ref: 'env:BIRD_ACCESS_KEY' };
}

describe('validateBirdConfig', () => {
    it('passes a valid minimal Bird OTP config', () => {
        expect(validateBirdConfig(configWithoutVersion())).toEqual(configWithoutVersion());
    });

    it('passes a valid config with optional template.version', () => {
        expect(validateBirdConfig(baseConfig())).toEqual(baseConfig());
    });

    it('passes a valid config without template.version', () => {
        const result = validateBirdConfig(configWithoutVersion());
        expect(result.message_triggers.auth_otp.template).not.toHaveProperty('version');
    });

    it('fails when workspace_id is missing', () => {
        const config = baseConfig();
        delete config.workspace_id;
        expect(() => validateBirdConfig(config)).toThrow('bird_config_invalid');
    });

    it('fails when message_triggers is missing', () => {
        const config = baseConfig();
        delete config.message_triggers;
        expect(() => validateBirdConfig(config)).toThrow('bird_config_invalid');
    });

    it('fails when auth_otp is missing', () => {
        const config = baseConfig();
        delete config.message_triggers.auth_otp;
        expect(() => validateBirdConfig(config)).toThrow('bird_config_invalid');
    });

    it('fails when auth_otp.channel_id is missing', () => {
        const config = baseConfig();
        delete config.message_triggers.auth_otp.channel_id;
        expect(() => validateBirdConfig(config)).toThrow('bird_config_invalid');
    });

    it('fails when auth_otp.template.project_id is missing', () => {
        const config = baseConfig();
        delete config.message_triggers.auth_otp.template.project_id;
        expect(() => validateBirdConfig(config)).toThrow('bird_config_invalid');
    });

    it('fails when auth_otp.template.locale is missing', () => {
        const config = baseConfig();
        delete config.message_triggers.auth_otp.template.locale;
        expect(() => validateBirdConfig(config)).toThrow('bird_config_invalid');
    });

    it('fails when a required string is blank', () => {
        const config = baseConfig();
        config.workspace_id = '   ';
        expect(() => validateBirdConfig(config)).toThrow('bird_config_invalid');
    });

    it('fails when a required string is the wrong type', () => {
        const config = baseConfig();
        config.message_triggers.auth_otp.channel_id = 123;
        expect(() => validateBirdConfig(config)).toThrow('bird_config_invalid');
    });

    it('fails when template.version is present but blank', () => {
        const config = baseConfig();
        config.message_triggers.auth_otp.template.version = '  ';
        expect(() => validateBirdConfig(config)).toThrow('bird_config_invalid');
    });

    it('fails on unknown root config fields', () => {
        const config = baseConfig();
        config.unexpected = 'x';
        expect(() => validateBirdConfig(config)).toThrow('bird_config_invalid');
    });

    it('fails on unknown trigger keys', () => {
        const config = baseConfig();
        config.message_triggers.shipment_update = { channel_id: 'ch' };
        expect(() => validateBirdConfig(config)).toThrow('bird_config_invalid');
    });

    it('fails on unknown fields inside auth_otp', () => {
        const config = baseConfig();
        config.message_triggers.auth_otp.unexpected = 'x';
        expect(() => validateBirdConfig(config)).toThrow('bird_config_invalid');
    });

    it('fails on unknown fields inside template', () => {
        const config = baseConfig();
        config.message_triggers.auth_otp.template.unexpected = 'x';
        expect(() => validateBirdConfig(config)).toThrow('bird_config_invalid');
    });

    it('fails on forbidden sender/phone-number config fields', () => {
        const senderField = baseConfig();
        senderField.message_triggers.auth_otp.sender_number = '+15550000000';
        expect(() => validateBirdConfig(senderField)).toThrow('bird_config_invalid');

        const phoneField = baseConfig();
        phoneField.phone_number = '+15550000000';
        expect(() => validateBirdConfig(phoneField)).toThrow('bird_config_invalid');
    });

    it('fails when config is not a plain object', () => {
        expect(() => validateBirdConfig(null)).toThrow('bird_config_invalid');
        expect(() => validateBirdConfig('x')).toThrow('bird_config_invalid');
        expect(() => validateBirdConfig([])).toThrow('bird_config_invalid');
    });

    it('fails when a partial account override is validated alone', () => {
        const partialOverride = { message_triggers: { auth_otp: { channel_id: 'ch-override' } } };
        expect(() => validateBirdConfig(partialOverride)).toThrow('bird_config_invalid');
    });

    it('passes a complete merged config produced by an account override', () => {
        const merged = baseConfig();
        merged.message_triggers.auth_otp.channel_id = 'ch-override';
        expect(validateBirdConfig(merged)).toEqual(merged);
    });
});

describe('validateBirdSecrets', () => {
    it('passes a valid access_key_ref for each approved prefix', () => {
        for (const prefix of APPROVED_SECRET_REF_PREFIXES) {
            const secrets = { access_key_ref: `${prefix}BIRD_ACCESS_KEY` };
            expect(validateBirdSecrets(secrets)).toEqual(secrets);
        }
    });

    it('fails when access_key_ref is missing', () => {
        expect(() => validateBirdSecrets({})).toThrow('bird_secrets_invalid');
    });

    it('fails when access_key_ref is a plaintext-looking access key', () => {
        expect(() => validateBirdSecrets({ access_key_ref: 'sk_live_abcdef123456' })).toThrow(
            'bird_secrets_invalid',
        );
        expect(() => validateBirdSecrets({ access_key_ref: 'AccessKey abcd' })).toThrow(
            'bird_secrets_invalid',
        );
    });

    it('fails when access_key_ref uses an unsupported prefix', () => {
        expect(() => validateBirdSecrets({ access_key_ref: 'http:not-a-ref' })).toThrow(
            'bird_secrets_invalid',
        );
    });

    it('fails when access_key_ref body after the prefix is blank', () => {
        expect(() => validateBirdSecrets({ access_key_ref: 'env:   ' })).toThrow(
            'bird_secrets_invalid',
        );
    });

    it('fails on unknown secret fields', () => {
        const secrets = baseSecrets();
        secrets.webhook_signing_key_ref = 'env:SIGNING';
        expect(() => validateBirdSecrets(secrets)).toThrow('bird_secrets_invalid');
    });

    it('fails when secrets is not a plain object', () => {
        expect(() => validateBirdSecrets(null)).toThrow('bird_secrets_invalid');
        expect(() => validateBirdSecrets([])).toThrow('bird_secrets_invalid');
    });

    it('does not leak the raw secret value in the error', () => {
        try {
            validateBirdSecrets({ access_key_ref: 'sk_live_supersecretvalue' });
            throw new Error('expected validateBirdSecrets to throw');
        } catch (err) {
            expect(err.message).toBe('bird_secrets_invalid');
            expect(err.message).not.toContain('supersecretvalue');
        }
    });
});

describe('validateBirdRules', () => {
    it('returns {} for undefined', () => {
        expect(validateBirdRules(undefined)).toEqual({});
    });

    it('returns {} for null', () => {
        expect(validateBirdRules(null)).toEqual({});
    });

    it('returns {} for {}', () => {
        expect(validateBirdRules({})).toEqual({});
    });

    it('accepts message_triggers.auth_otp.is_active true (allowed but redundant)', () => {
        const enabled = { message_triggers: { auth_otp: { is_active: true } } };
        expect(validateBirdRules(enabled)).toEqual(enabled);
    });

    it('rejects message_triggers.auth_otp.is_active false (auth_otp is a locked system trigger)', () => {
        const disabled = { message_triggers: { auth_otp: { is_active: false } } };
        expect(() => validateBirdRules(disabled)).toThrow('bird_rules_invalid');
    });

    it('fails when rules is not an object', () => {
        expect(() => validateBirdRules('x')).toThrow('bird_rules_invalid');
        expect(() => validateBirdRules([])).toThrow('bird_rules_invalid');
        expect(() => validateBirdRules(5)).toThrow('bird_rules_invalid');
    });

    it('fails on unknown root rule fields', () => {
        expect(() => validateBirdRules({ unexpected: true })).toThrow('bird_rules_invalid');
    });

    it('fails on unknown trigger keys', () => {
        expect(() =>
            validateBirdRules({ message_triggers: { shipment_update: { is_active: true } } }),
        ).toThrow('bird_rules_invalid');
    });

    it('fails on unknown trigger rule fields', () => {
        expect(() =>
            validateBirdRules({ message_triggers: { auth_otp: { is_active: true, extra: 1 } } }),
        ).toThrow('bird_rules_invalid');
    });

    it('fails when is_active is not a boolean', () => {
        expect(() =>
            validateBirdRules({ message_triggers: { auth_otp: { is_active: 'yes' } } }),
        ).toThrow('bird_rules_invalid');
    });
});

describe('validateBirdInstallation', () => {
    it('returns sanitized config/secrets/rules together', () => {
        const result = validateBirdInstallation({
            config: baseConfig(),
            secrets: baseSecrets(),
            rules: { message_triggers: { auth_otp: { is_active: true } } },
        });
        expect(result).toEqual({
            config: baseConfig(),
            secrets: baseSecrets(),
            rules: { message_triggers: { auth_otp: { is_active: true } } },
        });
    });

    it('defaults rules to {} when omitted', () => {
        const result = validateBirdInstallation({
            config: baseConfig(),
            secrets: baseSecrets(),
        });
        expect(result.rules).toEqual({});
    });

    it('fails through invalid config', () => {
        expect(() => validateBirdInstallation({ config: {}, secrets: baseSecrets() })).toThrow(
            'bird_config_invalid',
        );
    });

    it('fails through invalid secrets', () => {
        expect(() => validateBirdInstallation({ config: baseConfig(), secrets: {} })).toThrow(
            'bird_secrets_invalid',
        );
    });

    it('fails through invalid rules', () => {
        expect(() =>
            validateBirdInstallation({
                config: baseConfig(),
                secrets: baseSecrets(),
                rules: { unexpected: true },
            }),
        ).toThrow('bird_rules_invalid');
    });
});

describe('secretRefs', () => {
    it('exposes the approved secret-ref prefixes', () => {
        expect(APPROVED_SECRET_REF_PREFIXES).toEqual(['env:', 'ssm:', 'secrets-manager:', 'vault:']);
    });

    it('isSecretRef accepts approved prefixes with a non-blank body', () => {
        expect(isSecretRef('env:BIRD_ACCESS_KEY')).toBe(true);
        expect(isSecretRef('vault:secret/bird#key')).toBe(true);
    });

    it('isSecretRef rejects plaintext-looking values and unapproved prefixes', () => {
        expect(isSecretRef('sk_live_abcdef')).toBe(false);
        expect(isSecretRef('AccessKey abcd')).toBe(false);
        expect(isSecretRef('http:nope')).toBe(false);
        expect(isSecretRef('env:   ')).toBe(false);
        expect(isSecretRef('')).toBe(false);
        expect(isSecretRef(null)).toBe(false);
    });

    it('validateSecretRef returns the ref or throws invalid_secret_ref', () => {
        expect(validateSecretRef('ssm:/bird/access-key')).toBe('ssm:/bird/access-key');
        expect(() => validateSecretRef('sk_live_abc')).toThrow('invalid_secret_ref');
    });
});
