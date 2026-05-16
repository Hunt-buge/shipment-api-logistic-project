jest.mock('../src/integrations/integrations.repository', () => ({
    findIntegrationByKey: jest.fn(),
}));
jest.mock('../src/integrations/integrations_accounts.repository', () => ({
    findIntegrationAccount: jest.fn(),
}));

const integrationsRepository = require('../src/integrations/integrations.repository');
const integrationsAccountsRepository = require('../src/integrations/integrations_accounts.repository');
const { resolveIntegration } = require('../src/integrations/integrations.resolver');
const IntegrationsModel = require('../src/integrations/integrations.model');
const IntegrationsAccountsModel = require('../src/integrations/integrations_accounts.model');
const {
    INTEGRATION_DEFAULT_SCOPES,
    DEFAULT_SCOPE_GLOBAL,
    DEFAULT_SCOPE_ACCOUNT_EXPLICIT,
} = require('../src/integrations/integrations.constants');

function findIndex(indexes, predicate) {
    return indexes.find(([fields]) => predicate(fields));
}

const ACCOUNT_ID = '507f1f77bcf86cd799439001';

describe('integrations.constants', () => {
    it('exposes only the approved default_scope values', () => {
        expect(INTEGRATION_DEFAULT_SCOPES).toEqual(['global', 'account_explicit']);
        expect(DEFAULT_SCOPE_GLOBAL).toBe('global');
        expect(DEFAULT_SCOPE_ACCOUNT_EXPLICIT).toBe('account_explicit');
    });
});

describe('integrations.resolver', () => {
    beforeEach(() => {
        jest.clearAllMocks();
    });

    it('resolves a global integration with no account row from base config/secrets', async () => {
        integrationsRepository.findIntegrationByKey.mockResolvedValue({
            key: 'bird',
            name: 'Bird',
            is_active: true,
            default_scope: DEFAULT_SCOPE_GLOBAL,
            config: { default_workspace_id: 'ws-1' },
            secrets: { access_key_ref: 'ssm://bird/key' },
        });
        integrationsAccountsRepository.findIntegrationAccount.mockResolvedValue(null);

        const resolved = await resolveIntegration({ key: 'bird', account_id: ACCOUNT_ID });

        expect(resolved.key).toBe('bird');
        expect(resolved.default_scope).toBe(DEFAULT_SCOPE_GLOBAL);
        expect(resolved.config).toEqual({ default_workspace_id: 'ws-1' });
        expect(resolved.secrets).toEqual({ access_key_ref: 'ssm://bird/key' });
        // No account row means no rules source. The resolver must not invent one.
        expect(resolved.rules).toBeUndefined();
    });

    it('blocks a global integration when the account row is inactive', async () => {
        integrationsRepository.findIntegrationByKey.mockResolvedValue({
            key: 'bird',
            is_active: true,
            default_scope: DEFAULT_SCOPE_GLOBAL,
            config: {},
            secrets: {},
        });
        integrationsAccountsRepository.findIntegrationAccount.mockResolvedValue({
            account_id: ACCOUNT_ID,
            integration_key: 'bird',
            is_active: false,
            config_overrides: {},
            secrets_overrides: {},
            rules: {},
        });

        await expect(
            resolveIntegration({ key: 'bird', account_id: ACCOUNT_ID })
        ).rejects.toThrow('integration_blocked_for_account');
    });

    it('merges config/secrets/rules for a global integration with an active account row', async () => {
        integrationsRepository.findIntegrationByKey.mockResolvedValue({
            key: 'bird',
            is_active: true,
            default_scope: DEFAULT_SCOPE_GLOBAL,
            config: { default_workspace_id: 'ws-1', limits: { rpm: 60 } },
            secrets: { access_key_ref: 'ssm://bird/base' },
        });
        integrationsAccountsRepository.findIntegrationAccount.mockResolvedValue({
            account_id: ACCOUNT_ID,
            integration_key: 'bird',
            is_active: true,
            config_overrides: { auth_sender_number: '+100', limits: { burst: 10 } },
            secrets_overrides: { access_key_ref: 'ssm://bird/account' },
            rules: { auth_template: 'otp_v2' },
        });

        const resolved = await resolveIntegration({ key: 'bird', account_id: ACCOUNT_ID });

        expect(resolved.config).toEqual({
            default_workspace_id: 'ws-1',
            auth_sender_number: '+100',
            limits: { rpm: 60, burst: 10 },
        });
        expect(resolved.secrets).toEqual({ access_key_ref: 'ssm://bird/account' });
        expect(resolved.rules).toEqual({ auth_template: 'otp_v2' });
    });

    it('replaces (does not deep-merge) arrays and non-plain values on override', async () => {
        integrationsRepository.findIntegrationByKey.mockResolvedValue({
            key: 'hawak',
            is_active: true,
            default_scope: DEFAULT_SCOPE_GLOBAL,
            config: { service_area_ids: [1, 2, 3] },
            secrets: {},
        });
        integrationsAccountsRepository.findIntegrationAccount.mockResolvedValue({
            account_id: ACCOUNT_ID,
            integration_key: 'hawak',
            is_active: true,
            config_overrides: { service_area_ids: [9] },
            secrets_overrides: {},
            rules: {},
        });

        const resolved = await resolveIntegration({ key: 'hawak', account_id: ACCOUNT_ID });

        // Replacement semantics: array overrides replace base arrays outright.
        expect(resolved.config).toEqual({ service_area_ids: [9] });
    });

    it('blocks an account_explicit integration when no account row exists', async () => {
        integrationsRepository.findIntegrationByKey.mockResolvedValue({
            key: 'hawak',
            is_active: true,
            default_scope: DEFAULT_SCOPE_ACCOUNT_EXPLICIT,
            config: {},
            secrets: {},
        });
        integrationsAccountsRepository.findIntegrationAccount.mockResolvedValue(null);

        await expect(
            resolveIntegration({ key: 'hawak', account_id: ACCOUNT_ID })
        ).rejects.toThrow('integration_not_enabled_for_account');
    });

    it('blocks an account_explicit integration when the account row is inactive', async () => {
        integrationsRepository.findIntegrationByKey.mockResolvedValue({
            key: 'hawak',
            is_active: true,
            default_scope: DEFAULT_SCOPE_ACCOUNT_EXPLICIT,
            config: {},
            secrets: {},
        });
        integrationsAccountsRepository.findIntegrationAccount.mockResolvedValue({
            account_id: ACCOUNT_ID,
            integration_key: 'hawak',
            is_active: false,
            config_overrides: {},
            secrets_overrides: {},
            rules: {},
        });

        await expect(
            resolveIntegration({ key: 'hawak', account_id: ACCOUNT_ID })
        ).rejects.toThrow('integration_not_enabled_for_account');
    });

    it('resolves an account_explicit integration with merged overrides when the account row is active', async () => {
        integrationsRepository.findIntegrationByKey.mockResolvedValue({
            key: 'hawak',
            is_active: true,
            default_scope: DEFAULT_SCOPE_ACCOUNT_EXPLICIT,
            config: { api_base_url: 'https://hawak.example' },
            secrets: { client_id_ref: 'ssm://hawak/base' },
        });
        integrationsAccountsRepository.findIntegrationAccount.mockResolvedValue({
            account_id: ACCOUNT_ID,
            integration_key: 'hawak',
            is_active: true,
            config_overrides: { default_pickup_location_id: 'loc-7' },
            secrets_overrides: { client_secret_ref: 'ssm://hawak/account' },
            rules: { tracking_poll_seconds: 30 },
        });

        const resolved = await resolveIntegration({ key: 'hawak', account_id: ACCOUNT_ID });

        expect(resolved.default_scope).toBe(DEFAULT_SCOPE_ACCOUNT_EXPLICIT);
        expect(resolved.config).toEqual({
            api_base_url: 'https://hawak.example',
            default_pickup_location_id: 'loc-7',
        });
        expect(resolved.secrets).toEqual({
            client_id_ref: 'ssm://hawak/base',
            client_secret_ref: 'ssm://hawak/account',
        });
        expect(resolved.rules).toEqual({ tracking_poll_seconds: 30 });
    });

    it('blocks an inactive base integration even when an active account row exists', async () => {
        integrationsRepository.findIntegrationByKey.mockResolvedValue({
            key: 'bird',
            is_active: false,
            default_scope: DEFAULT_SCOPE_GLOBAL,
            config: {},
            secrets: {},
        });
        integrationsAccountsRepository.findIntegrationAccount.mockResolvedValue({
            account_id: ACCOUNT_ID,
            integration_key: 'bird',
            is_active: true,
            config_overrides: {},
            secrets_overrides: {},
            rules: {},
        });

        await expect(
            resolveIntegration({ key: 'bird', account_id: ACCOUNT_ID })
        ).rejects.toThrow('integration_disabled');
    });

    it('returns a controlled not-configured error when the base integration is missing', async () => {
        integrationsRepository.findIntegrationByKey.mockResolvedValue(null);

        await expect(
            resolveIntegration({ key: 'bird', account_id: ACCOUNT_ID })
        ).rejects.toThrow('integration_not_configured');
    });

    it('resolves a global integration with no account context from base config/secrets without touching account settings', async () => {
        integrationsRepository.findIntegrationByKey.mockResolvedValue({
            key: 'bird',
            is_active: true,
            default_scope: DEFAULT_SCOPE_GLOBAL,
            config: { default_workspace_id: 'ws-1' },
            secrets: { access_key_ref: 'ssm://bird/key' },
        });

        const resolved = await resolveIntegration({ key: 'bird' });

        expect(resolved.key).toBe('bird');
        expect(resolved.default_scope).toBe(DEFAULT_SCOPE_GLOBAL);
        expect(resolved.config).toEqual({ default_workspace_id: 'ws-1' });
        expect(resolved.secrets).toEqual({ access_key_ref: 'ssm://bird/key' });
        expect(resolved.rules).toBeUndefined();
        expect(
            integrationsAccountsRepository.findIntegrationAccount
        ).not.toHaveBeenCalled();
    });

    it('fails closed for an account_explicit integration with no account context without touching account settings', async () => {
        integrationsRepository.findIntegrationByKey.mockResolvedValue({
            key: 'hawak',
            is_active: true,
            default_scope: DEFAULT_SCOPE_ACCOUNT_EXPLICIT,
            config: {},
            secrets: {},
        });

        await expect(
            resolveIntegration({ key: 'hawak' })
        ).rejects.toThrow('integration_not_enabled_for_account');
        expect(
            integrationsAccountsRepository.findIntegrationAccount
        ).not.toHaveBeenCalled();
    });

    it('treats an explicit null account id as no account context for a global integration', async () => {
        integrationsRepository.findIntegrationByKey.mockResolvedValue({
            key: 'bird',
            is_active: true,
            default_scope: DEFAULT_SCOPE_GLOBAL,
            config: { default_workspace_id: 'ws-1' },
            secrets: {},
        });

        const resolved = await resolveIntegration({ key: 'bird', account_id: null });

        expect(resolved.config).toEqual({ default_workspace_id: 'ws-1' });
        expect(
            integrationsAccountsRepository.findIntegrationAccount
        ).not.toHaveBeenCalled();
    });
});

describe('integrations.model schema', () => {
    const indexes = IntegrationsModel.schema.indexes();
    const paths = IntegrationsModel.schema.paths;

    it('declares the approved integrations fields', () => {
        expect(paths.key).toBeTruthy();
        expect(paths.name).toBeTruthy();
        expect(paths.is_active).toBeTruthy();
        expect(paths.default_scope).toBeTruthy();
        expect(paths.config).toBeTruthy();
        expect(paths.secrets).toBeTruthy();
        expect(paths.created_at).toBeTruthy();
        expect(paths.updated_at).toBeTruthy();
    });

    it('declares a unique { key: 1 } index', () => {
        const keyIndex = findIndex(indexes, (fields) => fields.key === 1);
        expect(keyIndex).toBeTruthy();
        const [, options] = keyIndex;
        expect(options.unique).toBe(true);
    });

    it('rejects an invalid default_scope', () => {
        const doc = new IntegrationsModel({
            key: 'bird',
            name: 'Bird',
            is_active: true,
            default_scope: 'everyone',
            config: {},
            secrets: {},
        });

        const err = doc.validateSync();
        expect(err).toBeTruthy();
        expect(err.errors.default_scope).toBeTruthy();
    });

    it('accepts the approved default_scope values', () => {
        for (const scope of INTEGRATION_DEFAULT_SCOPES) {
            const doc = new IntegrationsModel({
                key: 'bird',
                name: 'Bird',
                is_active: true,
                default_scope: scope,
                config: {},
                secrets: {},
            });
            expect(doc.validateSync()).toBeUndefined();
        }
    });

    it('maps timestamps to created_at and updated_at', () => {
        const timestamps = IntegrationsModel.schema.options.timestamps;
        expect(timestamps.createdAt).toBe('created_at');
        expect(timestamps.updatedAt).toBe('updated_at');
    });
});

describe('integrations_accounts.model schema', () => {
    const indexes = IntegrationsAccountsModel.schema.indexes();
    const paths = IntegrationsAccountsModel.schema.paths;

    it('declares the approved integrations_accounts fields', () => {
        expect(paths.account_id).toBeTruthy();
        expect(paths.integration_key).toBeTruthy();
        expect(paths.is_active).toBeTruthy();
        expect(paths.config_overrides).toBeTruthy();
        expect(paths.secrets_overrides).toBeTruthy();
        expect(paths.rules).toBeTruthy();
        expect(paths.created_at).toBeTruthy();
        expect(paths.updated_at).toBeTruthy();
    });

    it('declares a unique { account_id: 1, integration_key: 1 } index', () => {
        const compoundIndex = findIndex(
            indexes,
            (fields) => fields.account_id === 1 && fields.integration_key === 1
        );
        expect(compoundIndex).toBeTruthy();
        const [, options] = compoundIndex;
        expect(options.unique).toBe(true);
    });

    it('maps timestamps to created_at and updated_at', () => {
        const timestamps = IntegrationsAccountsModel.schema.options.timestamps;
        expect(timestamps.createdAt).toBe('created_at');
        expect(timestamps.updatedAt).toBe('updated_at');
    });
});
