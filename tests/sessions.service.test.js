jest.mock('../src/modules/sessions/sessions.repository', () => ({
    createSession: jest.fn(),
    findByRefreshTokenHash: jest.fn(),
    markRevokedByRefreshTokenHash: jest.fn(),
    touchLastUsedById: jest.fn(),
}));

jest.mock('../src/utils/jwt', () => ({
    generateAccessToken: jest.fn(),
}));

const crypto = require('crypto');
const sessionsRepository = require('../src/modules/sessions/sessions.repository');
const { generateAccessToken } = require('../src/utils/jwt');
const sessionsService = require('../src/modules/sessions/sessions.service');

const RAW_REFRESH_TOKEN = 'a'.repeat(64);
const EXPECTED_HASH = crypto
    .createHash('sha256')
    .update(RAW_REFRESH_TOKEN)
    .digest('hex');

function liveSession(overrides = {}) {
    return {
        _id: 'session-123',
        user_id: 'user-123',
        expires_at: new Date(Date.now() + 60 * 60 * 1000),
        revoked_at: null,
        ...overrides,
    };
}

describe('sessions.service refreshAccessToken', () => {
    beforeEach(() => {
        jest.clearAllMocks();
        generateAccessToken.mockReturnValue('new-access-token');
        sessionsRepository.touchLastUsedById.mockResolvedValue({ matchedCount: 1 });
    });

    it('looks the session up by the SHA-256 hash of the refresh token, never the raw token', async () => {
        sessionsRepository.findByRefreshTokenHash.mockResolvedValue(liveSession());

        await sessionsService.refreshAccessToken(RAW_REFRESH_TOKEN);

        expect(sessionsRepository.findByRefreshTokenHash).toHaveBeenCalledWith(EXPECTED_HASH);
        expect(sessionsRepository.findByRefreshTokenHash).not.toHaveBeenCalledWith(RAW_REFRESH_TOKEN);
    });

    it('returns a freshly generated access token for the session user on a live session', async () => {
        sessionsRepository.findByRefreshTokenHash.mockResolvedValue(liveSession());

        const result = await sessionsService.refreshAccessToken(RAW_REFRESH_TOKEN);

        expect(generateAccessToken).toHaveBeenCalledWith({ user_id: 'user-123' });
        expect(result).toEqual({ accessToken: 'new-access-token' });
    });

    it('does not return a refresh token (refresh tokens are stable, not rotated)', async () => {
        sessionsRepository.findByRefreshTokenHash.mockResolvedValue(liveSession());

        const result = await sessionsService.refreshAccessToken(RAW_REFRESH_TOKEN);

        expect(result).not.toHaveProperty('refreshToken');
        expect(result).not.toHaveProperty('refresh_token');
    });

    it('updates last_used_at on the session when the refresh succeeds', async () => {
        sessionsRepository.findByRefreshTokenHash.mockResolvedValue(liveSession());

        await sessionsService.refreshAccessToken(RAW_REFRESH_TOKEN);

        expect(sessionsRepository.touchLastUsedById).toHaveBeenCalledTimes(1);
        const [sessionId, lastUsedAt] = sessionsRepository.touchLastUsedById.mock.calls[0];
        expect(sessionId).toBe('session-123');
        expect(lastUsedAt).toBeInstanceOf(Date);
    });

    it('rejects with invalid_refresh_token when no session matches the hash', async () => {
        sessionsRepository.findByRefreshTokenHash.mockResolvedValue(null);

        await expect(sessionsService.refreshAccessToken(RAW_REFRESH_TOKEN))
            .rejects.toThrow('invalid_refresh_token');
        expect(generateAccessToken).not.toHaveBeenCalled();
        expect(sessionsRepository.touchLastUsedById).not.toHaveBeenCalled();
    });

    it('rejects with invalid_refresh_token when the session is revoked', async () => {
        sessionsRepository.findByRefreshTokenHash.mockResolvedValue(
            liveSession({ revoked_at: new Date(Date.now() - 1000) })
        );

        await expect(sessionsService.refreshAccessToken(RAW_REFRESH_TOKEN))
            .rejects.toThrow('invalid_refresh_token');
        expect(generateAccessToken).not.toHaveBeenCalled();
        expect(sessionsRepository.touchLastUsedById).not.toHaveBeenCalled();
    });

    it('rejects with invalid_refresh_token when the session has expired', async () => {
        sessionsRepository.findByRefreshTokenHash.mockResolvedValue(
            liveSession({ expires_at: new Date(Date.now() - 1000) })
        );

        await expect(sessionsService.refreshAccessToken(RAW_REFRESH_TOKEN))
            .rejects.toThrow('invalid_refresh_token');
        expect(generateAccessToken).not.toHaveBeenCalled();
        expect(sessionsRepository.touchLastUsedById).not.toHaveBeenCalled();
    });
});

describe('sessions.service createSession duplicate-key hardening', () => {
    function buildDuplicateKeyError({ withCode = true } = {}) {
        const message =
            'E11000 duplicate key error collection: shanoo.sessions index: refresh_token_hash_1 ' +
            'dup key: { refresh_token_hash: "abc" }';
        const err = new Error(message);
        if (withCode) {
            err.code = 11000;
            err.name = 'MongoServerError';
            err.keyPattern = { refresh_token_hash: 1 };
        }
        return err;
    }

    beforeEach(() => {
        jest.clearAllMocks();
    });

    it('returns the created session and a refresh token on the first attempt', async () => {
        sessionsRepository.createSession.mockResolvedValueOnce({ _id: 's-1', user_id: 'u-1' });

        const result = await sessionsService.createSession({
            user_id: 'u-1',
            login_method: 'whatsapp_otp',
        });

        expect(result.session).toEqual({ _id: 's-1', user_id: 'u-1' });
        expect(typeof result.refreshToken).toBe('string');
        expect(result.refreshToken.length).toBeGreaterThan(0);
        expect(sessionsRepository.createSession).toHaveBeenCalledTimes(1);
    });

    // The unique `refresh_token_hash` index can surface a duplicate-key
    // error in extreme cases (degraded random source, manual reuse). The
    // service generates a fresh refresh token on each attempt, so a
    // single retry is statistically sufficient to converge — the
    // service must never let raw Mongo text reach callers.
    it('regenerates the refresh token and retries once on a duplicate-key error', async () => {
        sessionsRepository.createSession
            .mockRejectedValueOnce(buildDuplicateKeyError())
            .mockResolvedValueOnce({ _id: 's-2', user_id: 'u-1' });

        const result = await sessionsService.createSession({
            user_id: 'u-1',
            login_method: 'whatsapp_otp',
        });

        expect(result.session).toEqual({ _id: 's-2', user_id: 'u-1' });
        expect(typeof result.refreshToken).toBe('string');
        expect(sessionsRepository.createSession).toHaveBeenCalledTimes(2);

        // The retry uses a freshly generated token, so the two
        // persisted hashes must differ.
        const firstHash = sessionsRepository.createSession.mock.calls[0][0].refresh_token_hash;
        const retryHash = sessionsRepository.createSession.mock.calls[1][0].refresh_token_hash;
        expect(typeof firstHash).toBe('string');
        expect(typeof retryHash).toBe('string');
        expect(firstHash).not.toBe(retryHash);
    });

    it('handles a message-only duplicate-key shape on the first attempt the same way', async () => {
        sessionsRepository.createSession
            .mockRejectedValueOnce(buildDuplicateKeyError({ withCode: false }))
            .mockResolvedValueOnce({ _id: 's-3', user_id: 'u-1' });

        const result = await sessionsService.createSession({
            user_id: 'u-1',
            login_method: 'sms_otp',
        });

        expect(result.session._id).toBe('s-3');
        expect(sessionsRepository.createSession).toHaveBeenCalledTimes(2);
    });

    it('throws the typed session_token_collision on a persistent duplicate-key collision', async () => {
        sessionsRepository.createSession
            .mockRejectedValueOnce(buildDuplicateKeyError())
            .mockRejectedValueOnce(buildDuplicateKeyError());

        let thrown;
        try {
            await sessionsService.createSession({
                user_id: 'u-1',
                login_method: 'whatsapp_otp',
            });
        } catch (error) {
            thrown = error;
        }

        expect(thrown).toBeDefined();
        expect(thrown.message).toBe('session_token_collision');
        // Raw Mongo text must not be in the typed error.
        expect(thrown.message).not.toMatch(/E11000/);
        expect(thrown.message).not.toMatch(/duplicate key/);
        expect(thrown.message).not.toMatch(/refresh_token_hash_/);
        expect(sessionsRepository.createSession).toHaveBeenCalledTimes(2);
    });

    it('does not retry or translate unrelated repository errors', async () => {
        sessionsRepository.createSession.mockRejectedValueOnce(new Error('database_unavailable'));

        await expect(
            sessionsService.createSession({ user_id: 'u-1', login_method: 'whatsapp_otp' })
        ).rejects.toThrow('database_unavailable');

        expect(sessionsRepository.createSession).toHaveBeenCalledTimes(1);
    });
});

describe('sessions.service revokeSession', () => {
    beforeEach(() => {
        jest.clearAllMocks();
    });

    it('revokes the session matching the SHA-256 hash of the refresh token, never the raw token', async () => {
        sessionsRepository.markRevokedByRefreshTokenHash.mockResolvedValue({
            matchedCount: 1,
            modifiedCount: 1,
        });

        await sessionsService.revokeSession(RAW_REFRESH_TOKEN);

        expect(sessionsRepository.markRevokedByRefreshTokenHash).toHaveBeenCalledTimes(1);
        const [hash, revokedAt] = sessionsRepository.markRevokedByRefreshTokenHash.mock.calls[0];
        expect(hash).toBe(EXPECTED_HASH);
        expect(hash).not.toBe(RAW_REFRESH_TOKEN);
        expect(revokedAt).toBeInstanceOf(Date);
    });

    it('resolves without throwing when no live session matches (unknown or already-revoked token)', async () => {
        sessionsRepository.markRevokedByRefreshTokenHash.mockResolvedValue({
            matchedCount: 0,
            modifiedCount: 0,
        });

        await expect(sessionsService.revokeSession(RAW_REFRESH_TOKEN)).resolves.not.toThrow();
    });
});
