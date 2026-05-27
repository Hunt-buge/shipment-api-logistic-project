jest.mock('../src/modules/sessions/sessions.repository', () => ({
    createSession: jest.fn(),
    findByRefreshTokenHash: jest.fn(),
    findByRefreshTokenHashOrPrevious: jest.fn(),
    rotateRefreshTokenAtomic: jest.fn(),
    markRevokedByRefreshTokenHash: jest.fn(),
    markAllUserSessionsRevoked: jest.fn(),
    touchLastUsedById: jest.fn(),
}));

jest.mock('../src/utils/jwt', () => ({
    generateAccessToken: jest.fn(),
}));

jest.mock('../src/config/refreshTokenCrypto', () => ({
    encryptSuccessor: jest.fn(),
    decryptSuccessor: jest.fn(),
    assertRefreshTokenCryptoConfigured: jest.fn(),
}));

const crypto = require('crypto');
const sessionsRepository = require('../src/modules/sessions/sessions.repository');
const { generateAccessToken } = require('../src/utils/jwt');
const refreshTokenCrypto = require('../src/config/refreshTokenCrypto');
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

    // Codex review #4: a missing or empty refresh token on logout
    // must not throw a raw TypeError from `hashRefreshToken(undefined)`
    // that the controller maps to a 500. Logout is best-effort and
    // the controller clears the client jar regardless, so a missing
    // input is a noop at the service layer.
    it.each([
        ['undefined', undefined],
        ['null', null],
        ['empty string', ''],
        ['non-string number', 42],
    ])('revokeSession with %s input resolves without touching the repo', async (_label, value) => {
        await expect(sessionsService.revokeSession(value)).resolves.toBeUndefined();
        expect(sessionsRepository.markRevokedByRefreshTokenHash).not.toHaveBeenCalled();
    });
});

describe('sessions.service refreshAccessToken — rotation enabled', () => {
    const NEW_REFRESH_TOKEN = 'b'.repeat(64);
    const NEW_HASH = crypto.createHash('sha256').update(NEW_REFRESH_TOKEN).digest('hex');
    const ENCRYPTED_SUCCESSOR = 'enc::dummy::base64';

    function rotatedSession(overrides = {}) {
        return {
            _id: 'session-rot',
            user_id: 'user-rot',
            refresh_token_hash: NEW_HASH,
            previous_refresh_token_hash: EXPECTED_HASH,
            successor_token_encrypted: ENCRYPTED_SUCCESSOR,
            rotated_at: new Date(),
            expires_at: new Date(Date.now() + 60 * 60 * 1000),
            revoked_at: null,
            ...overrides,
        };
    }

    let warnSpy;

    beforeEach(() => {
        jest.clearAllMocks();
        process.env.REFRESH_TOKEN_ROTATION_ENABLED = 'true';
        process.env.REFRESH_TOKEN_GRACE_MS = '30000';
        generateAccessToken.mockReturnValue('new-access-token');
        refreshTokenCrypto.encryptSuccessor.mockReturnValue(ENCRYPTED_SUCCESSOR);
        refreshTokenCrypto.decryptSuccessor.mockReturnValue(NEW_REFRESH_TOKEN);
        sessionsRepository.touchLastUsedById.mockResolvedValue({ matchedCount: 1 });
        sessionsRepository.markAllUserSessionsRevoked.mockResolvedValue({
            matchedCount: 1,
            modifiedCount: 1,
        });
        warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => {});
    });

    afterEach(() => {
        delete process.env.REFRESH_TOKEN_ROTATION_ENABLED;
        delete process.env.REFRESH_TOKEN_GRACE_MS;
        warnSpy.mockRestore();
    });

    it('looks the session up via findByRefreshTokenHashOrPrevious, never the non-rotation lookup', async () => {
        sessionsRepository.findByRefreshTokenHashOrPrevious.mockResolvedValue(
            liveSession({ refresh_token_hash: EXPECTED_HASH })
        );
        sessionsRepository.rotateRefreshTokenAtomic.mockResolvedValue(
            liveSession({ refresh_token_hash: NEW_HASH, previous_refresh_token_hash: EXPECTED_HASH })
        );

        await sessionsService.refreshAccessToken(RAW_REFRESH_TOKEN, { ip: '1.2.3.4', user_agent: 'ua' });

        expect(sessionsRepository.findByRefreshTokenHashOrPrevious).toHaveBeenCalledWith(EXPECTED_HASH);
        expect(sessionsRepository.findByRefreshTokenHash).not.toHaveBeenCalled();
    });

    it('first rotation: mints a new pair, atomically swaps current→previous, stores the encrypted successor', async () => {
        sessionsRepository.findByRefreshTokenHashOrPrevious.mockResolvedValue(
            liveSession({ refresh_token_hash: EXPECTED_HASH })
        );
        sessionsRepository.rotateRefreshTokenAtomic.mockResolvedValue(
            liveSession({ refresh_token_hash: NEW_HASH, previous_refresh_token_hash: EXPECTED_HASH })
        );

        const result = await sessionsService.refreshAccessToken(RAW_REFRESH_TOKEN, {});

        expect(refreshTokenCrypto.encryptSuccessor).toHaveBeenCalledTimes(1);
        expect(sessionsRepository.rotateRefreshTokenAtomic).toHaveBeenCalledTimes(1);
        const callArg = sessionsRepository.rotateRefreshTokenAtomic.mock.calls[0][0];
        expect(callArg.expected_current_hash).toBe(EXPECTED_HASH);
        expect(typeof callArg.new_hash).toBe('string');
        expect(callArg.new_hash).not.toBe(EXPECTED_HASH);
        expect(callArg.encrypted_successor).toBe(ENCRYPTED_SUCCESSOR);
        expect(callArg.rotated_at).toBeInstanceOf(Date);

        expect(result.accessToken).toBe('new-access-token');
        expect(typeof result.refreshToken).toBe('string');
        expect(result.refreshToken.length).toBeGreaterThan(0);
        expect(result.refreshToken).not.toBe(RAW_REFRESH_TOKEN);
    });

    it('in-grace retry on the previous token returns the same successor refresh and a freshly minted access', async () => {
        sessionsRepository.findByRefreshTokenHashOrPrevious.mockResolvedValue(
            rotatedSession({ rotated_at: new Date(Date.now() - 5000) })
        );

        const result = await sessionsService.refreshAccessToken(RAW_REFRESH_TOKEN, {});

        expect(refreshTokenCrypto.decryptSuccessor).toHaveBeenCalledWith(ENCRYPTED_SUCCESSOR);
        expect(result.refreshToken).toBe(NEW_REFRESH_TOKEN);
        expect(result.accessToken).toBe('new-access-token');
        expect(generateAccessToken).toHaveBeenCalledWith({ user_id: 'user-rot' });

        // No DB write on the in-grace path.
        expect(sessionsRepository.rotateRefreshTokenAtomic).not.toHaveBeenCalled();
        expect(sessionsRepository.touchLastUsedById).not.toHaveBeenCalled();
        expect(sessionsRepository.markAllUserSessionsRevoked).not.toHaveBeenCalled();
    });

    it('beyond-grace previous-token replay revokes every live session for the user and throws replay_detected', async () => {
        sessionsRepository.findByRefreshTokenHashOrPrevious.mockResolvedValue(
            rotatedSession({ rotated_at: new Date(Date.now() - 60_000) })
        );

        await expect(
            sessionsService.refreshAccessToken(RAW_REFRESH_TOKEN, { ip: '9.9.9.9', user_agent: 'test-ua' })
        ).rejects.toThrow('replay_detected');

        expect(sessionsRepository.markAllUserSessionsRevoked).toHaveBeenCalledWith(
            'user-rot',
            expect.any(Date)
        );
        expect(warnSpy).toHaveBeenCalledTimes(1);
    });

    it('replay security log carries session_id, user_id, ip, user_agent, delta_ms — and no token or hash material', async () => {
        const rotatedAt = new Date(Date.now() - 90_000);
        sessionsRepository.findByRefreshTokenHashOrPrevious.mockResolvedValue(
            rotatedSession({ rotated_at: rotatedAt })
        );

        await expect(
            sessionsService.refreshAccessToken(RAW_REFRESH_TOKEN, { ip: '9.9.9.9', user_agent: 'attacker-ua' })
        ).rejects.toThrow('replay_detected');

        const logLine = warnSpy.mock.calls[0].join(' ');
        expect(logLine).toContain('session_id=session-rot');
        expect(logLine).toContain('user_id=user-rot');
        expect(logLine).toContain('ip=9.9.9.9');
        expect(logLine).toContain('user_agent=attacker-ua');
        expect(logLine).toMatch(/delta_ms=\d+/);

        // No token bytes (raw or successor).
        expect(logLine).not.toContain(RAW_REFRESH_TOKEN);
        expect(logLine).not.toContain(NEW_REFRESH_TOKEN);
        // No hash bytes.
        expect(logLine).not.toContain(EXPECTED_HASH);
        expect(logLine).not.toContain(NEW_HASH);
        // No encrypted successor.
        expect(logLine).not.toContain(ENCRYPTED_SUCCESSOR);
    });

    // Codex review #3: caller-controlled values (ip via
    // X-Forwarded-For when trust proxy is on, user_agent) must be
    // sanitized before interpolation so an embedded CRLF cannot
    // forge new log lines that pollute the exact log a responder
    // is greping after a security event.
    it('replay log strips CR/LF from caller-controlled fields so attacker-controlled values cannot forge log lines', async () => {
        const rotatedAt = new Date(Date.now() - 90_000);
        sessionsRepository.findByRefreshTokenHashOrPrevious.mockResolvedValue(
            rotatedSession({ rotated_at: rotatedAt })
        );

        await expect(
            sessionsService.refreshAccessToken(RAW_REFRESH_TOKEN, {
                ip: '9.9.9.9\r\n[auth.refresh] forged-line',
                user_agent: 'evil-ua\nfake_warning=true',
            })
        ).rejects.toThrow('replay_detected');

        expect(warnSpy).toHaveBeenCalledTimes(1);
        // The threat being defended is *log-line forgery*: an embedded
        // CRLF would let the attacker write what looks like a fresh
        // entry on its own line. Stripping CRLF neutralizes that even
        // though the attacker's text content is still present on the
        // same line as the original warn (and visibly attached to the
        // ip / user_agent fields, which is fine — the responder can
        // still tell it is one entry).
        for (const arg of warnSpy.mock.calls[0]) {
            if (typeof arg !== 'string') continue;
            expect(arg).not.toMatch(/\r/);
            expect(arg).not.toMatch(/\n/);
        }
    });

    it('concurrent CAS race: when the atomic rotate loses, retries the lookup and resolves through the in-grace branch', async () => {
        sessionsRepository.findByRefreshTokenHashOrPrevious
            .mockResolvedValueOnce(liveSession({ refresh_token_hash: EXPECTED_HASH }))
            .mockResolvedValueOnce(rotatedSession({ rotated_at: new Date() }));
        // CAS loss on first attempt.
        sessionsRepository.rotateRefreshTokenAtomic.mockResolvedValueOnce(null);

        const result = await sessionsService.refreshAccessToken(RAW_REFRESH_TOKEN, {});

        expect(sessionsRepository.findByRefreshTokenHashOrPrevious).toHaveBeenCalledTimes(2);
        expect(sessionsRepository.rotateRefreshTokenAtomic).toHaveBeenCalledTimes(1);
        expect(refreshTokenCrypto.decryptSuccessor).toHaveBeenCalledWith(ENCRYPTED_SUCCESSOR);
        // The loser ends up holding the same successor pair that the winner minted.
        expect(result.refreshToken).toBe(NEW_REFRESH_TOKEN);
        expect(sessionsRepository.markAllUserSessionsRevoked).not.toHaveBeenCalled();
    });

    it('unknown/garbage refresh token (no match) throws invalid_refresh_token without revoking anything', async () => {
        sessionsRepository.findByRefreshTokenHashOrPrevious.mockResolvedValue(null);

        await expect(sessionsService.refreshAccessToken(RAW_REFRESH_TOKEN, {}))
            .rejects.toThrow('invalid_refresh_token');

        expect(sessionsRepository.markAllUserSessionsRevoked).not.toHaveBeenCalled();
        expect(warnSpy).not.toHaveBeenCalled();
    });

    it('revoked session matching the current hash is rejected as invalid_refresh_token, not classified as replay', async () => {
        sessionsRepository.findByRefreshTokenHashOrPrevious.mockResolvedValue(
            liveSession({ refresh_token_hash: EXPECTED_HASH, revoked_at: new Date(Date.now() - 1000) })
        );

        await expect(sessionsService.refreshAccessToken(RAW_REFRESH_TOKEN, {}))
            .rejects.toThrow('invalid_refresh_token');

        expect(sessionsRepository.markAllUserSessionsRevoked).not.toHaveBeenCalled();
        expect(sessionsRepository.rotateRefreshTokenAtomic).not.toHaveBeenCalled();
    });

    it('expired session matching the previous hash is rejected as invalid_refresh_token, not classified as replay', async () => {
        sessionsRepository.findByRefreshTokenHashOrPrevious.mockResolvedValue(
            rotatedSession({ expires_at: new Date(Date.now() - 1000), rotated_at: new Date(Date.now() - 60_000) })
        );

        await expect(sessionsService.refreshAccessToken(RAW_REFRESH_TOKEN, {}))
            .rejects.toThrow('invalid_refresh_token');

        expect(sessionsRepository.markAllUserSessionsRevoked).not.toHaveBeenCalled();
    });

    it('decryption failure on the encrypted successor throws successor_decrypt_failed (not replay)', async () => {
        refreshTokenCrypto.decryptSuccessor.mockImplementation(() => {
            throw new Error('refresh_token_crypto_invalid_ciphertext');
        });
        sessionsRepository.findByRefreshTokenHashOrPrevious.mockResolvedValue(
            rotatedSession({ rotated_at: new Date(Date.now() - 1000) })
        );

        await expect(sessionsService.refreshAccessToken(RAW_REFRESH_TOKEN, {}))
            .rejects.toThrow('successor_decrypt_failed');

        expect(sessionsRepository.markAllUserSessionsRevoked).not.toHaveBeenCalled();
        expect(warnSpy).not.toHaveBeenCalled();
    });

    // Codex review #4: a missing or empty refresh token must produce
    // the typed `invalid_refresh_token` (caller surfaces 401), not a
    // raw TypeError from `hashRefreshToken(undefined)` that would be
    // remapped to a 500 the user cannot recover from.
    it.each([
        ['undefined', undefined],
        ['null', null],
        ['empty string', ''],
        ['non-string number', 42],
        ['non-string object', { token: 'wrapped' }],
    ])('refreshAccessToken with %s input throws invalid_refresh_token without calling the repo', async (_label, value) => {
        await expect(sessionsService.refreshAccessToken(value, {}))
            .rejects.toThrow('invalid_refresh_token');
        expect(sessionsRepository.findByRefreshTokenHashOrPrevious).not.toHaveBeenCalled();
        expect(sessionsRepository.findByRefreshTokenHash).not.toHaveBeenCalled();
    });

    it('flag off path stays on the non-rotating lookup even when the new repo helpers are mocked', async () => {
        delete process.env.REFRESH_TOKEN_ROTATION_ENABLED;
        sessionsRepository.findByRefreshTokenHash.mockResolvedValue(liveSession());

        const result = await sessionsService.refreshAccessToken(RAW_REFRESH_TOKEN, {});

        expect(sessionsRepository.findByRefreshTokenHash).toHaveBeenCalledWith(EXPECTED_HASH);
        expect(sessionsRepository.findByRefreshTokenHashOrPrevious).not.toHaveBeenCalled();
        expect(sessionsRepository.rotateRefreshTokenAtomic).not.toHaveBeenCalled();
        expect(result).toEqual({ accessToken: 'new-access-token' });
        expect(result).not.toHaveProperty('refreshToken');
    });
});
