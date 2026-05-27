jest.mock('../src/modules/sessions/sessions.repository', () => ({
    createSession: jest.fn(),
    findByRefreshTokenHash: jest.fn(),
    findByRefreshTokenHashOrPrevious: jest.fn(),
    rotateRefreshTokenAtomic: jest.fn(),
    markRevokedById: jest.fn(),
    markAllUserSessionsRevoked: jest.fn(),
    touchLastUsedById: jest.fn(),
}));

jest.mock('../src/modules/users/users.repository', () => ({
    findById: jest.fn(),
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
const usersRepository = require('../src/modules/users/users.repository');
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
        usersRepository.findById.mockResolvedValue({ _id: 'user-123', is_active: true });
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

        // SHA-51: new access tokens are minted with both the user id
        // and the persisted session id so a later bound logout can
        // assert exact same-session ownership.
        expect(generateAccessToken).toHaveBeenCalledWith({
            user_id: 'user-123',
            session_id: 'session-123',
        });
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

    // SHA-55: the deactivated-user gate must fire on the
    // non-rotation refresh path before any mint or `last_used_at`
    // touch. Missing user and `is_active !== true` collapse into the
    // existing `invalid_refresh_token` domain error so the wire
    // surface (401 invalid-or-expired-token) is unchanged.
    it('rejects with invalid_refresh_token when the session user has is_active=false (no mint, no touch)', async () => {
        sessionsRepository.findByRefreshTokenHash.mockResolvedValue(liveSession());
        usersRepository.findById.mockResolvedValue({ _id: 'user-123', is_active: false });

        await expect(sessionsService.refreshAccessToken(RAW_REFRESH_TOKEN))
            .rejects.toThrow('invalid_refresh_token');

        expect(usersRepository.findById).toHaveBeenCalledWith('user-123');
        expect(generateAccessToken).not.toHaveBeenCalled();
        expect(sessionsRepository.touchLastUsedById).not.toHaveBeenCalled();
    });

    it('rejects with invalid_refresh_token when the session user row is missing (no mint, no touch)', async () => {
        sessionsRepository.findByRefreshTokenHash.mockResolvedValue(liveSession());
        usersRepository.findById.mockResolvedValue(null);

        await expect(sessionsService.refreshAccessToken(RAW_REFRESH_TOKEN))
            .rejects.toThrow('invalid_refresh_token');

        expect(usersRepository.findById).toHaveBeenCalledWith('user-123');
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
        // The refresh-time `users.is_active` gate loads the session
        // user by indexed `_id` before any mint/rotate/successor
        // return. Default to an active user across both `user-123`
        // (current-hash winner branch fixture) and `user-rot`
        // (rotated-session in-grace fixture) so happy-path tests do
        // not have to set this up explicitly.
        usersRepository.findById.mockImplementation(async (id) => ({ _id: id, is_active: true }));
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
        // SHA-51: rotation-success mint carries session_id so the
        // client receives a session-bound access token.
        expect(generateAccessToken).toHaveBeenCalledWith({
            user_id: 'user-123',
            session_id: 'session-123',
        });
    });

    it('in-grace retry on the previous token returns the same successor refresh and a freshly minted access', async () => {
        sessionsRepository.findByRefreshTokenHashOrPrevious.mockResolvedValue(
            rotatedSession({ rotated_at: new Date(Date.now() - 5000) })
        );

        const result = await sessionsService.refreshAccessToken(RAW_REFRESH_TOKEN, {});

        expect(refreshTokenCrypto.decryptSuccessor).toHaveBeenCalledWith(ENCRYPTED_SUCCESSOR);
        expect(result.refreshToken).toBe(NEW_REFRESH_TOKEN);
        expect(result.accessToken).toBe('new-access-token');
        // SHA-51: in-grace successor mint also carries session_id so
        // the client that lost the rotation response still receives a
        // session-bound access token.
        expect(generateAccessToken).toHaveBeenCalledWith({
            user_id: 'user-rot',
            session_id: 'session-rot',
        });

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

    // SHA-55: the deactivated-user gate must fire on the
    // rotation-enabled "current hash winner" branch BEFORE the CAS
    // rotation, the new-pair mint, the successor encrypt, and the
    // `last_used_at` touch.
    it('rotation winner branch: inactive user rejects with invalid_refresh_token, no CAS, no mint, no encrypt, no touch', async () => {
        sessionsRepository.findByRefreshTokenHashOrPrevious.mockResolvedValue(
            liveSession({ refresh_token_hash: EXPECTED_HASH })
        );
        usersRepository.findById.mockResolvedValue({ _id: 'user-123', is_active: false });

        await expect(sessionsService.refreshAccessToken(RAW_REFRESH_TOKEN, {}))
            .rejects.toThrow('invalid_refresh_token');

        expect(usersRepository.findById).toHaveBeenCalledWith('user-123');
        expect(sessionsRepository.rotateRefreshTokenAtomic).not.toHaveBeenCalled();
        expect(refreshTokenCrypto.encryptSuccessor).not.toHaveBeenCalled();
        expect(generateAccessToken).not.toHaveBeenCalled();
        expect(sessionsRepository.touchLastUsedById).not.toHaveBeenCalled();
    });

    // SHA-55: the deactivated-user gate must fire on the
    // rotation-enabled "previous hash in grace" branch BEFORE the
    // successor refresh token is decrypted and BEFORE a successor
    // access token is minted. The replay-detection beyond-grace path
    // is intentionally NOT gated so a deactivated user's replay still
    // produces the security log and full-account revocation.
    it('in-grace successor branch: inactive user rejects with invalid_refresh_token, no decrypt, no mint, no successor return', async () => {
        sessionsRepository.findByRefreshTokenHashOrPrevious.mockResolvedValue(
            rotatedSession({ rotated_at: new Date(Date.now() - 5000) })
        );
        usersRepository.findById.mockResolvedValue({ _id: 'user-rot', is_active: false });

        await expect(sessionsService.refreshAccessToken(RAW_REFRESH_TOKEN, {}))
            .rejects.toThrow('invalid_refresh_token');

        expect(usersRepository.findById).toHaveBeenCalledWith('user-rot');
        expect(refreshTokenCrypto.decryptSuccessor).not.toHaveBeenCalled();
        expect(generateAccessToken).not.toHaveBeenCalled();
        expect(sessionsRepository.markAllUserSessionsRevoked).not.toHaveBeenCalled();
    });

    it('rotation winner branch: missing user row rejects with invalid_refresh_token, no CAS, no mint', async () => {
        sessionsRepository.findByRefreshTokenHashOrPrevious.mockResolvedValue(
            liveSession({ refresh_token_hash: EXPECTED_HASH })
        );
        usersRepository.findById.mockResolvedValue(null);

        await expect(sessionsService.refreshAccessToken(RAW_REFRESH_TOKEN, {}))
            .rejects.toThrow('invalid_refresh_token');

        expect(sessionsRepository.rotateRefreshTokenAtomic).not.toHaveBeenCalled();
        expect(generateAccessToken).not.toHaveBeenCalled();
    });

    it('in-grace branch: missing user row rejects with invalid_refresh_token, no decrypt, no mint', async () => {
        sessionsRepository.findByRefreshTokenHashOrPrevious.mockResolvedValue(
            rotatedSession({ rotated_at: new Date(Date.now() - 5000) })
        );
        usersRepository.findById.mockResolvedValue(null);

        await expect(sessionsService.refreshAccessToken(RAW_REFRESH_TOKEN, {}))
            .rejects.toThrow('invalid_refresh_token');

        expect(refreshTokenCrypto.decryptSuccessor).not.toHaveBeenCalled();
        expect(generateAccessToken).not.toHaveBeenCalled();
    });
});

// SHA-51: bound-logout flow. Logout no longer revokes by hash alone.
// It loads the live session row, lets the caller assert bearer
// ownership against that loaded row, and revokes by `_id` so the
// revocation cannot drift onto a different session if the row
// changes between load and write. Tests prove the load → assert →
// revoke ordering and that the ownership assertion gates the write.
describe('sessions.service revokeSessionBound', () => {
    beforeEach(() => {
        jest.clearAllMocks();
    });

    it('returns no_session and does not write when the refresh token does not match any row', async () => {
        sessionsRepository.findByRefreshTokenHash.mockResolvedValue(null);

        const result = await sessionsService.revokeSessionBound({
            refreshToken: RAW_REFRESH_TOKEN,
        });

        expect(result).toEqual({ outcome: 'no_session' });
        expect(sessionsRepository.findByRefreshTokenHash).toHaveBeenCalledWith(EXPECTED_HASH);
        expect(sessionsRepository.markRevokedById).not.toHaveBeenCalled();
    });

    it('returns no_session and does not write when the matched session is already revoked', async () => {
        sessionsRepository.findByRefreshTokenHash.mockResolvedValue(
            liveSession({ revoked_at: new Date(Date.now() - 1000) })
        );

        const result = await sessionsService.revokeSessionBound({
            refreshToken: RAW_REFRESH_TOKEN,
        });

        expect(result.outcome).toBe('no_session');
        expect(sessionsRepository.markRevokedById).not.toHaveBeenCalled();
    });

    it('with no ownership assertion: revokes by session _id', async () => {
        const session = liveSession();
        sessionsRepository.findByRefreshTokenHash.mockResolvedValue(session);

        const result = await sessionsService.revokeSessionBound({
            refreshToken: RAW_REFRESH_TOKEN,
        });

        expect(result.outcome).toBe('revoked');
        expect(result.session).toBe(session);
        expect(sessionsRepository.markRevokedById).toHaveBeenCalledTimes(1);
        const [id, revokedAt] = sessionsRepository.markRevokedById.mock.calls[0];
        expect(id).toBe('session-123');
        expect(revokedAt).toBeInstanceOf(Date);
    });

    it('returns mismatch and does not write when the ownership assertion rejects the loaded session', async () => {
        sessionsRepository.findByRefreshTokenHash.mockResolvedValue(liveSession());

        const result = await sessionsService.revokeSessionBound({
            refreshToken: RAW_REFRESH_TOKEN,
            assertOwnership: () => false,
        });

        expect(result.outcome).toBe('mismatch');
        expect(sessionsRepository.markRevokedById).not.toHaveBeenCalled();
    });

    it('revokes when the ownership assertion accepts the loaded session', async () => {
        const session = liveSession();
        sessionsRepository.findByRefreshTokenHash.mockResolvedValue(session);
        const assertOwnership = jest.fn(() => true);

        const result = await sessionsService.revokeSessionBound({
            refreshToken: RAW_REFRESH_TOKEN,
            assertOwnership,
        });

        expect(assertOwnership).toHaveBeenCalledWith(session);
        expect(result.outcome).toBe('revoked');
        expect(sessionsRepository.markRevokedById).toHaveBeenCalledTimes(1);
        expect(sessionsRepository.markRevokedById.mock.calls[0][0]).toBe('session-123');
    });

    it.each([
        ['undefined', undefined],
        ['null', null],
        ['empty string', ''],
        ['non-string', 42],
    ])('returns no_session and does not touch the repo for %s refresh token input', async (_label, value) => {
        const result = await sessionsService.revokeSessionBound({ refreshToken: value });
        expect(result).toEqual({ outcome: 'no_session' });
        expect(sessionsRepository.findByRefreshTokenHash).not.toHaveBeenCalled();
        expect(sessionsRepository.markRevokedById).not.toHaveBeenCalled();
    });
});

// SHA-55: operator-admin deactivation calls into this service to
// revoke every live session for the user. The service is a thin,
// validated delegate to `sessionsRepository.markAllUserSessionsRevoked`
// so deactivation handlers cannot accidentally bypass the
// `revoked_at: null` filter that makes the underlying write
// idempotent.
describe('sessions.service revokeAllSessionsForUser', () => {
    const VALID_USER_ID = '507f1f77bcf86cd799439abc';

    beforeEach(() => {
        jest.clearAllMocks();
    });

    it('delegates to markAllUserSessionsRevoked with the user_id and a fresh Date and returns the modified count', async () => {
        sessionsRepository.markAllUserSessionsRevoked.mockResolvedValue({
            matchedCount: 3,
            modifiedCount: 2,
        });

        const result = await sessionsService.revokeAllSessionsForUser(VALID_USER_ID);

        expect(sessionsRepository.markAllUserSessionsRevoked).toHaveBeenCalledTimes(1);
        const [userId, revokedAt] = sessionsRepository.markAllUserSessionsRevoked.mock.calls[0];
        expect(userId).toBe(VALID_USER_ID);
        expect(revokedAt).toBeInstanceOf(Date);
        expect(result.revokedCount).toBe(2);
        expect(result.revokedAt).toBeInstanceOf(Date);
    });

    it('returns revokedCount=0 when no live sessions matched (idempotent retry case)', async () => {
        sessionsRepository.markAllUserSessionsRevoked.mockResolvedValue({
            matchedCount: 0,
            modifiedCount: 0,
        });

        const result = await sessionsService.revokeAllSessionsForUser(VALID_USER_ID);

        expect(result.revokedCount).toBe(0);
    });

    it.each([
        ['null', null],
        ['undefined', undefined],
        ['empty string', ''],
        ['non-objectid string', 'user-xyz'],
        ['short hex string', 'abc123'],
        ['number', 42],
    ])('throws invalid_user_id for %s without touching the repo', async (_label, value) => {
        await expect(sessionsService.revokeAllSessionsForUser(value))
            .rejects.toThrow('invalid_user_id');
        expect(sessionsRepository.markAllUserSessionsRevoked).not.toHaveBeenCalled();
    });
});
