// Slice 3 — explicit Bird integration seed path.
//
// The seed proves itself through the already-built Bird validator
// (`validateBirdInstallation`) instead of inventing a second mini
// contract. No runtime hidden defaults: every required value comes from
// env and fails closed through Bird validation when missing/blank/not a
// secret reference. The base `integrations` document never carries a
// top-level `rules` field.

jest.mock('../src/integrations/integrations.model', () => ({
    findOneAndUpdate: jest.fn(),
}));

const IntegrationsModel = require('../src/integrations/integrations.model');
const { isSecretRef } = require('../src/integrations/secrets/secretRefs');
const { DEFAULT_SCOPE_GLOBAL } = require('../src/integrations/integrations.constants');
const { BIRD_INTEGRATION_KEY } = require('../src/integrations/bird/bird.constants');

const {
    buildBirdIntegrationSeed,
    seedBirdIntegration,
    seedIntegrations,
} = require('../scripts/seed-integrations');

function validEnv(overrides = {}) {
    return {
        BIRD_WORKSPACE_ID: 'ws-123',
        BIRD_AUTH_OTP_CHANNEL_ID: 'ch-456',
        BIRD_AUTH_OTP_TEMPLATE_PROJECT_ID: 'proj-789',
        BIRD_AUTH_OTP_TEMPLATE_LOCALE: 'en',
        BIRD_ACCESS_KEY_REF: 'ssm:/shanoo/bird/access-key',
        ...overrides,
    };
}

beforeEach(() => {
    jest.clearAllMocks();
});

describe('buildBirdIntegrationSeed', () => {
    it('returns the exact approved Bird document for valid env (version omitted)', () => {
        const seed = buildBirdIntegrationSeed(validEnv());

        expect(seed).toEqual({
            key: 'bird',
            name: 'Bird',
            is_active: true,
            default_scope: 'global',
            config: {
                workspace_id: 'ws-123',
                message_triggers: {
                    auth_otp: {
                        channel_id: 'ch-456',
                        template: {
                            project_id: 'proj-789',
                            locale: 'en',
                        },
                    },
                },
            },
            secrets: {
                access_key_ref: 'ssm:/shanoo/bird/access-key',
            },
        });
        expect(seed.key).toBe(BIRD_INTEGRATION_KEY);
        expect(seed.default_scope).toBe(DEFAULT_SCOPE_GLOBAL);
    });

    it('includes template.version when BIRD_AUTH_OTP_TEMPLATE_VERSION is present', () => {
        const seed = buildBirdIntegrationSeed(
            validEnv({ BIRD_AUTH_OTP_TEMPLATE_VERSION: 'v-1' }),
        );
        expect(seed.config.message_triggers.auth_otp.template).toEqual({
            project_id: 'proj-789',
            locale: 'en',
            version: 'v-1',
        });
    });

    it('omits template.version when BIRD_AUTH_OTP_TEMPLATE_VERSION is undefined', () => {
        const seed = buildBirdIntegrationSeed(validEnv());
        expect(
            'version' in seed.config.message_triggers.auth_otp.template,
        ).toBe(false);
    });

    it('does not include a top-level rules field', () => {
        const seed = buildBirdIntegrationSeed(validEnv());
        expect('rules' in seed).toBe(false);
    });

    it('does not store a plaintext secret — access_key_ref is a secret reference', () => {
        const seed = buildBirdIntegrationSeed(validEnv());
        expect(isSecretRef(seed.secrets.access_key_ref)).toBe(true);
        expect(JSON.stringify(seed)).not.toMatch(/AKIA|BEGIN [A-Z ]*PRIVATE KEY/);
    });

    it.each([
        ['BIRD_WORKSPACE_ID', 'bird_config_invalid'],
        ['BIRD_AUTH_OTP_CHANNEL_ID', 'bird_config_invalid'],
        ['BIRD_AUTH_OTP_TEMPLATE_PROJECT_ID', 'bird_config_invalid'],
        ['BIRD_AUTH_OTP_TEMPLATE_LOCALE', 'bird_config_invalid'],
        ['BIRD_ACCESS_KEY_REF', 'bird_secrets_invalid'],
    ])('fails through Bird validation when %s is missing', (key, expectedError) => {
        expect(() =>
            buildBirdIntegrationSeed(validEnv({ [key]: undefined })),
        ).toThrow(expectedError);
    });

    it.each([
        ['BIRD_WORKSPACE_ID', 'bird_config_invalid'],
        ['BIRD_AUTH_OTP_CHANNEL_ID', 'bird_config_invalid'],
        ['BIRD_AUTH_OTP_TEMPLATE_PROJECT_ID', 'bird_config_invalid'],
        ['BIRD_AUTH_OTP_TEMPLATE_LOCALE', 'bird_config_invalid'],
        ['BIRD_ACCESS_KEY_REF', 'bird_secrets_invalid'],
    ])('fails when %s is blank', (key, expectedError) => {
        expect(() =>
            buildBirdIntegrationSeed(validEnv({ [key]: '   ' })),
        ).toThrow(expectedError);
    });

    it('fails when the optional template version is provided but blank', () => {
        expect(() =>
            buildBirdIntegrationSeed(
                validEnv({ BIRD_AUTH_OTP_TEMPLATE_VERSION: '' }),
            ),
        ).toThrow('bird_config_invalid');
    });

    it('rejects a plaintext-looking BIRD_ACCESS_KEY_REF', () => {
        expect(() =>
            buildBirdIntegrationSeed(
                validEnv({ BIRD_ACCESS_KEY_REF: 'AKIAEXAMPLEPLAINTEXTKEY' }),
            ),
        ).toThrow('bird_secrets_invalid');
    });

    it('rejects an unsupported secret-ref prefix', () => {
        expect(() =>
            buildBirdIntegrationSeed(
                validEnv({ BIRD_ACCESS_KEY_REF: 'gcp:/shanoo/bird/key' }),
            ),
        ).toThrow('bird_secrets_invalid');
    });
});

describe('seedBirdIntegration', () => {
    it('upserts exactly one bird integration with the approved filter/options', async () => {
        const upserted = { _id: 'mongo-id', key: 'bird' };
        IntegrationsModel.findOneAndUpdate.mockResolvedValue(upserted);

        const result = await seedBirdIntegration({ env: validEnv() });

        expect(IntegrationsModel.findOneAndUpdate).toHaveBeenCalledTimes(1);
        const [filter, update, options] =
            IntegrationsModel.findOneAndUpdate.mock.calls[0];
        expect(filter).toEqual({ key: 'bird' });
        expect(update).toEqual({ $set: buildBirdIntegrationSeed(validEnv()) });
        expect(options).toEqual({ upsert: true, new: true, runValidators: true });
        expect(result).toBe(upserted);
    });

    it('does not write when env fails Bird validation', async () => {
        await expect(
            seedBirdIntegration({ env: validEnv({ BIRD_WORKSPACE_ID: undefined }) }),
        ).rejects.toThrow('bird_config_invalid');
        expect(IntegrationsModel.findOneAndUpdate).not.toHaveBeenCalled();
    });
});

describe('seedIntegrations', () => {
    it('returns { bird: <upserted document> }', async () => {
        const upserted = { _id: 'mongo-id', key: 'bird' };
        IntegrationsModel.findOneAndUpdate.mockResolvedValue(upserted);

        const result = await seedIntegrations({ env: validEnv() });

        expect(result).toEqual({ bird: upserted });
    });
});

describe('import safety', () => {
    it('does not connect to Mongo when imported', () => {
        jest.isolateModules(() => {
            const mongoose = require('mongoose');
            const connectSpy = jest
                .spyOn(mongoose, 'connect')
                .mockResolvedValue(undefined);
            // Re-require under isolation; the CLI block is guarded by
            // require.main === module, so import must not connect.
            require('../scripts/seed-integrations');
            expect(connectSpy).not.toHaveBeenCalled();
            connectSpy.mockRestore();
        });
    });
});

describe('resolver regression (seed work must not change resolver behavior)', () => {
    beforeEach(() => {
        jest.resetModules();
    });

    it('treats a missing Bird integration as integration_not_configured', async () => {
        jest.doMock('../src/integrations/integrations.repository', () => ({
            findIntegrationByKey: jest.fn().mockResolvedValue(null),
        }));
        jest.doMock('../src/integrations/integrations_accounts.repository', () => ({
            findIntegrationAccount: jest.fn(),
        }));
        const { resolveIntegration } = require('../src/integrations/integrations.resolver');

        await expect(
            resolveIntegration({ key: 'bird' }),
        ).rejects.toThrow('integration_not_configured');
    });

    it('treats an inactive Bird integration as integration_disabled', async () => {
        jest.doMock('../src/integrations/integrations.repository', () => ({
            findIntegrationByKey: jest.fn().mockResolvedValue({
                key: 'bird',
                is_active: false,
                default_scope: 'global',
                config: {},
                secrets: {},
            }),
        }));
        jest.doMock('../src/integrations/integrations_accounts.repository', () => ({
            findIntegrationAccount: jest.fn(),
        }));
        const { resolveIntegration } = require('../src/integrations/integrations.resolver');

        await expect(
            resolveIntegration({ key: 'bird' }),
        ).rejects.toThrow('integration_disabled');
    });
});
