const crypto = require('crypto');

// A valid 32-byte base64 key for round-trip and boot tests.
const VALID_KEY_B64 = crypto.randomBytes(32).toString('base64');

function loadFreshCryptoModule(env) {
    jest.resetModules();
    const previousEnv = {
        REFRESH_TOKEN_ROTATION_ENABLED: process.env.REFRESH_TOKEN_ROTATION_ENABLED,
        REFRESH_TOKEN_SUCCESSOR_KEY: process.env.REFRESH_TOKEN_SUCCESSOR_KEY,
    };
    for (const [k, v] of Object.entries(env)) {
        if (v === undefined) {
            delete process.env[k];
        } else {
            process.env[k] = v;
        }
    }
    const mod = require('../src/config/refreshTokenCrypto');
    return { mod, restore: () => {
        for (const [k, v] of Object.entries(previousEnv)) {
            if (v === undefined) {
                delete process.env[k];
            } else {
                process.env[k] = v;
            }
        }
        jest.resetModules();
    } };
}

describe('refreshTokenCrypto.assertRefreshTokenCryptoConfigured', () => {
    it('does nothing when rotation is disabled, even without a key', () => {
        const { mod, restore } = loadFreshCryptoModule({
            REFRESH_TOKEN_ROTATION_ENABLED: 'false',
            REFRESH_TOKEN_SUCCESSOR_KEY: undefined,
        });
        try {
            expect(() => mod.assertRefreshTokenCryptoConfigured()).not.toThrow();
        } finally {
            restore();
        }
    });

    it('refuses to start when rotation is enabled and the key is missing (any env)', () => {
        const { mod, restore } = loadFreshCryptoModule({
            REFRESH_TOKEN_ROTATION_ENABLED: 'true',
            REFRESH_TOKEN_SUCCESSOR_KEY: undefined,
        });
        try {
            expect(() => mod.assertRefreshTokenCryptoConfigured()).toThrow(
                /REFRESH_TOKEN_SUCCESSOR_KEY/
            );
        } finally {
            restore();
        }
    });

    it('refuses to start when the key is not 32 bytes after base64 decode', () => {
        const shortKey = crypto.randomBytes(16).toString('base64');
        const { mod, restore } = loadFreshCryptoModule({
            REFRESH_TOKEN_ROTATION_ENABLED: 'true',
            REFRESH_TOKEN_SUCCESSOR_KEY: shortKey,
        });
        try {
            expect(() => mod.assertRefreshTokenCryptoConfigured()).toThrow(
                /REFRESH_TOKEN_SUCCESSOR_KEY/
            );
        } finally {
            restore();
        }
    });

    it('passes when rotation is enabled and the key is a 32-byte base64 value', () => {
        const { mod, restore } = loadFreshCryptoModule({
            REFRESH_TOKEN_ROTATION_ENABLED: 'true',
            REFRESH_TOKEN_SUCCESSOR_KEY: VALID_KEY_B64,
        });
        try {
            expect(() => mod.assertRefreshTokenCryptoConfigured()).not.toThrow();
        } finally {
            restore();
        }
    });

    // Codex review #5: `Buffer.from(_, 'base64')` silently drops any
    // character outside the standard alphabet (whitespace, embedded
    // newlines, URL-safe '-' and '_'), so a typoed or copy-paste-
    // mangled key with the right approximate length could otherwise
    // decode to 32 bytes of mostly-zero junk and pass startup. The
    // parse layer now requires the canonical 32-byte form: exactly
    // 43 base64 chars followed by a single '=' padding char.
    describe('strict base64 validation', () => {
        it('rejects a key with leading/trailing whitespace even when the inner bytes would decode to 32', () => {
            const padded = ` ${VALID_KEY_B64} `;
            const { mod, restore } = loadFreshCryptoModule({
                REFRESH_TOKEN_ROTATION_ENABLED: 'true',
                REFRESH_TOKEN_SUCCESSOR_KEY: padded,
            });
            try {
                expect(() => mod.assertRefreshTokenCryptoConfigured()).toThrow(
                    /REFRESH_TOKEN_SUCCESSOR_KEY/
                );
            } finally {
                restore();
            }
        });

        it('rejects a key with embedded newlines even when inner bytes would decode to 32', () => {
            const head = VALID_KEY_B64.slice(0, 20);
            const tail = VALID_KEY_B64.slice(20);
            const mangled = `${head}\n${tail}`;
            const { mod, restore } = loadFreshCryptoModule({
                REFRESH_TOKEN_ROTATION_ENABLED: 'true',
                REFRESH_TOKEN_SUCCESSOR_KEY: mangled,
            });
            try {
                expect(() => mod.assertRefreshTokenCryptoConfigured()).toThrow(
                    /REFRESH_TOKEN_SUCCESSOR_KEY/
                );
            } finally {
                restore();
            }
        });

        it('rejects a URL-safe base64 variant (-/_ alphabet) even when the decoded length is 32', () => {
            // Construct a 44-char string in the canonical 32-byte
            // base64 layout (43 alphabet chars + '=') but with at
            // least one '-' and one '_' so the URL-safe alphabet is
            // unambiguously exercised. A randomly-generated buffer
            // can encode without ever producing '+' or '/' bytes, so
            // the URL-safe `.replace` would be a no-op and the
            // resulting value would silently pass the standard
            // regex — hence the deterministic literal here.
            const urlSafeKey = `${'A'.repeat(20)}-${'A'.repeat(21)}_=`;
            expect(urlSafeKey).toHaveLength(44);
            expect(urlSafeKey).toMatch(/[-_]/);

            const { mod, restore } = loadFreshCryptoModule({
                REFRESH_TOKEN_ROTATION_ENABLED: 'true',
                REFRESH_TOKEN_SUCCESSOR_KEY: urlSafeKey,
            });
            try {
                expect(() => mod.assertRefreshTokenCryptoConfigured()).toThrow(
                    /REFRESH_TOKEN_SUCCESSOR_KEY/
                );
            } finally {
                restore();
            }
        });

        it('rejects a key with the right approximate length but stuffed with whitespace inside', () => {
            // 44 chars total but with spaces sprinkled — Buffer.from
            // would silently drop the spaces and decode whatever
            // remained.
            const mangled = VALID_KEY_B64.slice(0, 10) + '   ' + VALID_KEY_B64.slice(10);
            const { mod, restore } = loadFreshCryptoModule({
                REFRESH_TOKEN_ROTATION_ENABLED: 'true',
                REFRESH_TOKEN_SUCCESSOR_KEY: mangled,
            });
            try {
                expect(() => mod.assertRefreshTokenCryptoConfigured()).toThrow(
                    /REFRESH_TOKEN_SUCCESSOR_KEY/
                );
            } finally {
                restore();
            }
        });
    });
});

describe('refreshTokenCrypto encrypt/decrypt round trip', () => {
    it('decryptSuccessor recovers the original plaintext from encryptSuccessor output', () => {
        const { mod, restore } = loadFreshCryptoModule({
            REFRESH_TOKEN_ROTATION_ENABLED: 'true',
            REFRESH_TOKEN_SUCCESSOR_KEY: VALID_KEY_B64,
        });
        try {
            const plaintext = 'f'.repeat(64);
            const ciphertext = mod.encryptSuccessor(plaintext);
            expect(typeof ciphertext).toBe('string');
            expect(ciphertext).not.toContain(plaintext);
            const recovered = mod.decryptSuccessor(ciphertext);
            expect(recovered).toBe(plaintext);
        } finally {
            restore();
        }
    });

    it('encryptSuccessor produces a different ciphertext each call (random IV)', () => {
        const { mod, restore } = loadFreshCryptoModule({
            REFRESH_TOKEN_ROTATION_ENABLED: 'true',
            REFRESH_TOKEN_SUCCESSOR_KEY: VALID_KEY_B64,
        });
        try {
            const plaintext = 'abc';
            const a = mod.encryptSuccessor(plaintext);
            const b = mod.encryptSuccessor(plaintext);
            expect(a).not.toBe(b);
        } finally {
            restore();
        }
    });

    it('decryptSuccessor throws a typed error when the ciphertext tag is corrupted', () => {
        const { mod, restore } = loadFreshCryptoModule({
            REFRESH_TOKEN_ROTATION_ENABLED: 'true',
            REFRESH_TOKEN_SUCCESSOR_KEY: VALID_KEY_B64,
        });
        try {
            const ciphertext = mod.encryptSuccessor('payload');
            const buf = Buffer.from(ciphertext, 'base64');
            // Flip a byte inside the tag region (bytes 12..27).
            buf[15] = buf[15] ^ 0xff;
            const corrupted = buf.toString('base64');
            expect(() => mod.decryptSuccessor(corrupted)).toThrow(
                /refresh_token_crypto_invalid_ciphertext/
            );
        } finally {
            restore();
        }
    });

    it('decryptSuccessor throws on an obviously short ciphertext', () => {
        const { mod, restore } = loadFreshCryptoModule({
            REFRESH_TOKEN_ROTATION_ENABLED: 'true',
            REFRESH_TOKEN_SUCCESSOR_KEY: VALID_KEY_B64,
        });
        try {
            expect(() => mod.decryptSuccessor('YWJj')).toThrow(
                /refresh_token_crypto_invalid_ciphertext/
            );
        } finally {
            restore();
        }
    });
});
