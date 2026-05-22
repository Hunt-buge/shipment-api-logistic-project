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
