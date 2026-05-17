const crypto = require('crypto');
const mongoose = require('mongoose');

const {
    sendBirdAuthOtp,
} = require('../src/integrations/bird/bird.client');
const {
    sendAuthOtp,
} = require('../src/integrations/bird/bird.service');
const {
    createOutboundMessage,
} = require('../src/integrations/bird/bird_outbound_messages.repository');
const BirdOutboundMessagesModel = require('../src/integrations/bird/bird_outbound_messages.model');
const {
    BIRD_INTEGRATION_KEY,
    BIRD_MESSAGE_TRIGGER_KEYS,
} = require('../src/integrations/bird/bird.constants');

const DESTINATION = '+15551230000';
const OTP = '482913';

function validatedInstallation() {
    return {
        config: {
            workspace_id: 'ws-123',
            message_triggers: {
                auth_otp: {
                    channel_id: 'ch-456',
                    template: { project_id: 'proj-789', locale: 'en' },
                },
            },
        },
        secrets: { access_key_ref: 'env:BIRD_ACCESS_KEY' },
        rules: {},
    };
}

function okFetch(body = { id: 'bird-msg-1', status: 'accepted' }) {
    return jest.fn().mockResolvedValue({
        ok: true,
        status: 202,
        json: jest.fn().mockResolvedValue(body),
    });
}

describe('bird.client.sendBirdAuthOtp', () => {
    const ENV_KEY = 'super-secret-access-key';

    beforeEach(() => {
        process.env.BIRD_ACCESS_KEY = ENV_KEY;
    });
    afterEach(() => {
        delete process.env.BIRD_ACCESS_KEY;
    });

    it('builds the exact Bird request from approved config', async () => {
        const fetchImpl = okFetch();
        const { config, secrets } = validatedInstallation();

        await sendBirdAuthOtp(
            { config, secrets, destination_phone: DESTINATION, otp_code: OTP },
            { fetchImpl },
        );

        expect(fetchImpl).toHaveBeenCalledTimes(1);
        const [url, init] = fetchImpl.mock.calls[0];
        expect(url).toBe(
            'https://api.bird.com/workspaces/ws-123/channels/ch-456/messages',
        );
        expect(init.method).toBe('POST');
        expect(init.headers['Content-Type']).toBe('application/json');
        expect(init.headers.Authorization).toBe(`AccessKey ${ENV_KEY}`);
        expect(JSON.parse(init.body)).toEqual({
            receiver: { contacts: [{ identifierValue: DESTINATION }] },
            template: {
                projectId: 'proj-789',
                locale: 'en',
                parameters: [{ type: 'string', key: 'otp', value: OTP }],
            },
        });
    });

    it('uses template.parameters with key "otp" and never template.variables', async () => {
        const fetchImpl = okFetch();
        const { config, secrets } = validatedInstallation();

        await sendBirdAuthOtp(
            { config, secrets, destination_phone: DESTINATION, otp_code: OTP },
            { fetchImpl },
        );

        const body = JSON.parse(fetchImpl.mock.calls[0][1].body);
        expect(body.template.parameters).toEqual([
            { type: 'string', key: 'otp', value: OTP },
        ]);
        expect(body.template).not.toHaveProperty('variables');
        expect(fetchImpl.mock.calls[0][1].body).not.toContain('variables');
    });

    it('includes template.version from the validated config', async () => {
        const fetchImpl = okFetch();
        const { config, secrets } = validatedInstallation();
        config.message_triggers.auth_otp.template.version = 'v-9';

        await sendBirdAuthOtp(
            { config, secrets, destination_phone: DESTINATION, otp_code: OTP },
            { fetchImpl },
        );

        expect(JSON.parse(fetchImpl.mock.calls[0][1].body).template.version).toBe(
            'v-9',
        );
    });

    it('resolves an env: access_key_ref from process.env at the provider edge', async () => {
        const fetchImpl = okFetch();
        const { config, secrets } = validatedInstallation();

        await sendBirdAuthOtp(
            { config, secrets, destination_phone: DESTINATION, otp_code: OTP },
            { fetchImpl },
        );

        expect(fetchImpl.mock.calls[0][1].headers.Authorization).toBe(
            `AccessKey ${ENV_KEY}`,
        );
    });

    it('returns provider message id and status on an accepted send', async () => {
        const fetchImpl = okFetch({ id: 'bird-msg-77', status: 'accepted' });
        const { config, secrets } = validatedInstallation();

        const result = await sendBirdAuthOtp(
            { config, secrets, destination_phone: DESTINATION, otp_code: OTP },
            { fetchImpl },
        );

        expect(result).toEqual({
            provider_message_id: 'bird-msg-77',
            status: 'accepted',
        });
    });

    it('fails closed when an accepted 2xx response has no id', async () => {
        const fetchImpl = okFetch({ status: 'accepted' });
        const { config, secrets } = validatedInstallation();

        await expect(
            sendBirdAuthOtp(
                { config, secrets, destination_phone: DESTINATION, otp_code: OTP },
                { fetchImpl },
            ),
        ).rejects.toMatchObject({
            message: 'bird_otp_send_failed',
            audit_status: 'send_failed',
        });
        expect(fetchImpl).toHaveBeenCalledTimes(1);
    });

    it('fails closed when an accepted 2xx response has a blank id', async () => {
        const fetchImpl = okFetch({ id: '   ', status: 'accepted' });
        const { config, secrets } = validatedInstallation();

        await expect(
            sendBirdAuthOtp(
                { config, secrets, destination_phone: DESTINATION, otp_code: OTP },
                { fetchImpl },
            ),
        ).rejects.toMatchObject({
            message: 'bird_otp_send_failed',
            audit_status: 'send_failed',
        });
    });

    it('fails closed when a 2xx response status is not accepted', async () => {
        const fetchImpl = okFetch({ id: 'bird-msg-1', status: 'queued' });
        const { config, secrets } = validatedInstallation();

        await expect(
            sendBirdAuthOtp(
                { config, secrets, destination_phone: DESTINATION, otp_code: OTP },
                { fetchImpl },
            ),
        ).rejects.toMatchObject({
            message: 'bird_otp_send_failed',
            audit_status: 'send_failed',
        });
    });

    it('fails closed when a 2xx response has no status field', async () => {
        const fetchImpl = okFetch({ id: 'bird-msg-1' });
        const { config, secrets } = validatedInstallation();

        await expect(
            sendBirdAuthOtp(
                { config, secrets, destination_phone: DESTINATION, otp_code: OTP },
                { fetchImpl },
            ),
        ).rejects.toMatchObject({
            message: 'bird_otp_send_failed',
            audit_status: 'send_failed',
        });
    });

    it('fails closed before HTTP for a non-env ref with no resolver', async () => {
        const fetchImpl = jest.fn();
        const { config } = validatedInstallation();
        const secrets = { access_key_ref: 'ssm:/shanoo/bird/key' };

        await expect(
            sendBirdAuthOtp(
                { config, secrets, destination_phone: DESTINATION, otp_code: OTP },
                { fetchImpl },
            ),
        ).rejects.toMatchObject({
            message: 'bird_otp_send_failed',
            audit_status: 'submit_failed',
        });
        expect(fetchImpl).not.toHaveBeenCalled();
    });

    it('resolves non-env refs through an injected resolveSecretRef', async () => {
        const fetchImpl = okFetch();
        const { config } = validatedInstallation();
        const secrets = { access_key_ref: 'ssm:/shanoo/bird/key' };
        const resolveSecretRef = jest.fn().mockResolvedValue('resolved-ssm-key');

        await sendBirdAuthOtp(
            { config, secrets, destination_phone: DESTINATION, otp_code: OTP },
            { fetchImpl, resolveSecretRef },
        );

        expect(resolveSecretRef).toHaveBeenCalledWith('ssm:/shanoo/bird/key');
        expect(fetchImpl.mock.calls[0][1].headers.Authorization).toBe(
            'AccessKey resolved-ssm-key',
        );
    });

    it('maps a non-2xx provider response to send_failed without leaking key/otp/sensitive payload', async () => {
        const logger = jest.fn();
        const fetchImpl = jest.fn().mockResolvedValue({
            ok: false,
            status: 422,
            statusText: 'Unprocessable Entity',
            json: jest
                .fn()
                .mockResolvedValue({ code: 'bad', message: 'nope', secretEcho: ENV_KEY }),
        });
        const { config, secrets } = validatedInstallation();

        let thrown;
        try {
            await sendBirdAuthOtp(
                { config, secrets, destination_phone: DESTINATION, otp_code: OTP },
                {
                    fetchImpl,
                    env: { BIRD_DEBUG_LOG_RESPONSES: 'true', NODE_ENV: 'development' },
                    logger,
                },
            );
        } catch (err) {
            thrown = err;
        }

        expect(thrown.message).toBe('bird_otp_send_failed');
        expect(thrown.audit_status).toBe('send_failed');
        const serialized = `${thrown.message} ${thrown.stack}`;
        expect(serialized).not.toContain(ENV_KEY);
        expect(serialized).not.toContain(OTP);
        expect(serialized).not.toContain('secretEcho');
        expect(logger).toHaveBeenCalledWith(
            'bird_provider_debug',
            JSON.stringify({
                component: 'bird.client',
                event: 'non_2xx_response',
                status: 422,
                status_text: 'Unprocessable Entity',
                ok: false,
                body: {
                    code: 'bad',
                    message: 'nope',
                    secretEcho: '<redacted>',
                },
            }),
        );
        expect(JSON.stringify(logger.mock.calls)).not.toContain(ENV_KEY);
        expect(JSON.stringify(logger.mock.calls)).not.toContain(OTP);
        expect(JSON.stringify(logger.mock.calls)).not.toContain(DESTINATION);
    });

    it('does not emit provider debug logs unless explicitly enabled', async () => {
        const logger = jest.fn();
        const fetchImpl = jest.fn().mockResolvedValue({
            ok: false,
            status: 401,
            json: jest.fn().mockResolvedValue({ message: 'unauthorized' }),
        });
        const { config, secrets } = validatedInstallation();

        await expect(
            sendBirdAuthOtp(
                { config, secrets, destination_phone: DESTINATION, otp_code: OTP },
                { fetchImpl, logger },
            ),
        ).rejects.toMatchObject({
            message: 'bird_otp_send_failed',
            audit_status: 'send_failed',
        });

        expect(logger).not.toHaveBeenCalled();
    });

    it('does not emit provider debug logs in production even when enabled', async () => {
        const logger = jest.fn();
        const fetchImpl = jest.fn().mockResolvedValue({
            ok: false,
            status: 401,
            json: jest.fn().mockResolvedValue({ message: 'unauthorized' }),
        });
        const { config, secrets } = validatedInstallation();

        await expect(
            sendBirdAuthOtp(
                { config, secrets, destination_phone: DESTINATION, otp_code: OTP },
                {
                    fetchImpl,
                    env: { BIRD_DEBUG_LOG_RESPONSES: 'true', NODE_ENV: 'production' },
                    logger,
                },
            ),
        ).rejects.toMatchObject({
            message: 'bird_otp_send_failed',
            audit_status: 'send_failed',
        });

        expect(logger).not.toHaveBeenCalled();
    });

    it('maps a transport error to send_failed', async () => {
        const fetchImpl = jest.fn().mockRejectedValue(new Error('network boom'));
        const { config, secrets } = validatedInstallation();

        await expect(
            sendBirdAuthOtp(
                { config, secrets, destination_phone: DESTINATION, otp_code: OTP },
                { fetchImpl },
            ),
        ).rejects.toMatchObject({
            message: 'bird_otp_send_failed',
            audit_status: 'send_failed',
        });
    });
});

describe('bird.service.sendAuthOtp', () => {
    function deps(overrides = {}) {
        return {
            resolveIntegration: jest.fn().mockResolvedValue({
                key: 'bird',
                default_scope: 'global',
                config: validatedInstallation().config,
                secrets: validatedInstallation().secrets,
            }),
            validateBirdInstallation: jest
                .fn()
                .mockReturnValue(validatedInstallation()),
            sendBirdAuthOtp: jest.fn().mockResolvedValue({
                provider_message_id: 'bird-msg-9',
                status: 'accepted',
            }),
            createOutboundMessage: jest.fn().mockResolvedValue({ _id: 'audit-1' }),
            ...overrides,
        };
    }

    it('resolves the bird integration with no account_id', async () => {
        const d = deps();
        await sendAuthOtp({ destination_phone: DESTINATION, otp_code: OTP }, d);

        expect(d.resolveIntegration).toHaveBeenCalledWith({ key: 'bird' });
        const arg = d.resolveIntegration.mock.calls[0][0];
        expect(arg).not.toHaveProperty('account_id');
    });

    it('validates the resolved installation before sending', async () => {
        const d = deps();
        await sendAuthOtp({ destination_phone: DESTINATION, otp_code: OTP }, d);

        expect(d.validateBirdInstallation).toHaveBeenCalledTimes(1);
        const order = [
            d.validateBirdInstallation.mock.invocationCallOrder[0],
            d.sendBirdAuthOtp.mock.invocationCallOrder[0],
        ];
        expect(order[0]).toBeLessThan(order[1]);
    });

    it('writes an accepted audit row with account_id null for auth_otp', async () => {
        const d = deps();
        const result = await sendAuthOtp(
            { destination_phone: DESTINATION, otp_code: OTP },
            d,
        );

        expect(d.createOutboundMessage).toHaveBeenCalledTimes(1);
        const row = d.createOutboundMessage.mock.calls[0][0];
        expect(row.account_id).toBeNull();
        expect(row.integration_key).toBe('bird');
        expect(row.message_trigger).toBe('auth_otp');
        expect(row.provider_status).toBe('accepted');
        expect(row.provider_message_id).toBe('bird-msg-9');
        expect(row.channel_id).toBe('ch-456');
        expect(row.destination_phone_hash).toBe(
            crypto.createHash('sha256').update(DESTINATION).digest('hex'),
        );
        expect(row.destination_phone_last4).toBe('0000');
        expect(row).not.toHaveProperty('destination_phone');
        expect(JSON.stringify(row)).not.toContain(DESTINATION);
        expect(JSON.stringify(row)).not.toContain(OTP);
        expect(result).toEqual({
            provider_message_id: 'bird-msg-9',
            provider_status: 'accepted',
        });
    });

    it('does not call the client or write audit when the integration is not configured', async () => {
        const d = deps({
            resolveIntegration: jest
                .fn()
                .mockRejectedValue(new Error('integration_not_configured')),
        });

        await expect(
            sendAuthOtp({ destination_phone: DESTINATION, otp_code: OTP }, d),
        ).rejects.toThrow('integration_not_configured');
        expect(d.sendBirdAuthOtp).not.toHaveBeenCalled();
        expect(d.createOutboundMessage).not.toHaveBeenCalled();
    });

    it('does not write audit when the integration is disabled', async () => {
        const d = deps({
            resolveIntegration: jest
                .fn()
                .mockRejectedValue(new Error('integration_disabled')),
        });

        await expect(
            sendAuthOtp({ destination_phone: DESTINATION, otp_code: OTP }, d),
        ).rejects.toThrow('integration_disabled');
        expect(d.createOutboundMessage).not.toHaveBeenCalled();
    });

    it('does not write audit when validation fails before channel_id is known', async () => {
        const d = deps({
            validateBirdInstallation: jest.fn(() => {
                throw new Error('bird_config_invalid');
            }),
        });

        await expect(
            sendAuthOtp({ destination_phone: DESTINATION, otp_code: OTP }, d),
        ).rejects.toThrow('bird_config_invalid');
        expect(d.sendBirdAuthOtp).not.toHaveBeenCalled();
        expect(d.createOutboundMessage).not.toHaveBeenCalled();
    });

    it('writes send_failed and rethrows stably on provider failure', async () => {
        const sendErr = Object.assign(new Error('bird_otp_send_failed'), {
            audit_status: 'send_failed',
        });
        const d = deps({
            sendBirdAuthOtp: jest.fn().mockRejectedValue(sendErr),
        });

        await expect(
            sendAuthOtp({ destination_phone: DESTINATION, otp_code: OTP }, d),
        ).rejects.toThrow('bird_otp_send_failed');

        const row = d.createOutboundMessage.mock.calls[0][0];
        expect(row.provider_status).toBe('send_failed');
        expect(row.account_id).toBeNull();
        expect(row.provider_message_id).toBeNull();
        expect(row.error_code).toBe('bird_otp_send_failed');
        expect(JSON.stringify(row)).not.toContain(OTP);
    });

    it('writes submit_failed when the failure happens before provider accepts', async () => {
        const preErr = Object.assign(new Error('bird_otp_send_failed'), {
            audit_status: 'submit_failed',
        });
        const d = deps({
            sendBirdAuthOtp: jest.fn().mockRejectedValue(preErr),
        });

        await expect(
            sendAuthOtp({ destination_phone: DESTINATION, otp_code: OTP }, d),
        ).rejects.toThrow('bird_otp_send_failed');
        expect(d.createOutboundMessage.mock.calls[0][0].provider_status).toBe(
            'submit_failed',
        );
    });
});

describe('bird_outbound_messages.model schema', () => {
    const indexes = BirdOutboundMessagesModel.schema.indexes();
    const paths = BirdOutboundMessagesModel.schema.paths;

    function hasIndex(predicate) {
        return indexes.some(([fields]) => predicate(fields));
    }

    it('is the integrations_bird_outbound_messages collection', () => {
        expect(BirdOutboundMessagesModel.collection.name).toBe(
            'integrations_bird_outbound_messages',
        );
    });

    it('declares the approved indexes', () => {
        expect(
            hasIndex((f) => f.message_trigger === 1 && f.created_at === -1),
        ).toBe(true);
        expect(hasIndex((f) => f.provider_message_id === 1)).toBe(true);
        expect(hasIndex((f) => f.account_id === 1 && f.created_at === -1)).toBe(
            true,
        );
    });

    it('constrains provider_status to the approved Slice 4 values', () => {
        expect(paths.provider_status.enumValues.sort()).toEqual(
            ['accepted', 'send_failed', 'submit_failed'].sort(),
        );
        expect(paths.provider_status.isRequired).toBe(true);
    });

    it('requires integration_key, message_trigger, destination_phone_hash, channel_id', () => {
        expect(paths.integration_key.isRequired).toBe(true);
        expect(paths.message_trigger.isRequired).toBe(true);
        expect(paths.destination_phone_hash.isRequired).toBe(true);
        expect(paths.channel_id.isRequired).toBe(true);
    });

    it('constrains integration_key to bird and message_trigger to auth_otp', () => {
        expect(paths.integration_key.enumValues).toEqual([
            BIRD_INTEGRATION_KEY,
        ]);
        expect(paths.message_trigger.enumValues).toEqual(
            BIRD_MESSAGE_TRIGGER_KEYS,
        );
        expect(BIRD_INTEGRATION_KEY).toBe('bird');
        expect(BIRD_MESSAGE_TRIGGER_KEYS).toEqual(['auth_otp']);
    });

    it('materializes account_id as an explicit null and never stores raw phone or otp', () => {
        // auth_otp has no account context: the row must carry account_id as
        // an explicit null, not a silently-absent untracked field.
        expect(paths.account_id).toBeDefined();
        expect(paths.account_id.defaultValue).toBeNull();
        expect(paths.destination_phone).toBeUndefined();
        expect(paths.otp_code).toBeUndefined();
        expect(paths.code).toBeUndefined();
    });

    function buildDoc(overrides = {}) {
        return new BirdOutboundMessagesModel({
            integration_key: BIRD_INTEGRATION_KEY,
            message_trigger: BIRD_MESSAGE_TRIGGER_KEYS[0],
            provider_status: 'accepted',
            provider_message_id: 'bird-msg-1',
            destination_phone_hash: 'hash',
            channel_id: 'ch-456',
            ...overrides,
        });
    }

    it('rejects a non-null account_id on an auth_otp row', () => {
        const err = buildDoc({
            account_id: new mongoose.Types.ObjectId(),
        }).validateSync();
        expect(err).toBeDefined();
        expect(err.errors.account_id).toBeDefined();
    });

    it('accepts a null account_id on an auth_otp row', () => {
        const err = buildDoc({ account_id: null }).validateSync();
        expect(err && err.errors && err.errors.account_id).toBeUndefined();
    });

    it('accepts an auth_otp row that omits account_id (defaults to null)', () => {
        const err = buildDoc().validateSync();
        expect(err && err.errors && err.errors.account_id).toBeUndefined();
    });

    it('stamps created_at and updated_at timestamps', () => {
        expect(BirdOutboundMessagesModel.schema.options.timestamps).toEqual({
            createdAt: 'created_at',
            updatedAt: 'updated_at',
        });
    });
});

describe('bird_outbound_messages.repository.createOutboundMessage', () => {
    it('delegates to the injected model create with the given record', async () => {
        const created = { _id: 'audit-1' };
        const model = { create: jest.fn().mockResolvedValue(created) };
        const record = {
            account_id: null,
            integration_key: 'bird',
            message_trigger: 'auth_otp',
            provider_status: 'accepted',
            provider_message_id: 'bird-msg-1',
            destination_phone_hash: 'hash',
            channel_id: 'ch-456',
        };

        const result = await createOutboundMessage(record, { model });

        expect(model.create).toHaveBeenCalledWith(record);
        expect(result).toBe(created);
    });
});
