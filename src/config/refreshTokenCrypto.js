const crypto = require('crypto');

const ALGORITHM = 'aes-256-gcm';
const KEY_BYTES = 32;
const IV_BYTES = 12;
const TAG_BYTES = 16;

function isRotationEnabled() {
    return process.env.REFRESH_TOKEN_ROTATION_ENABLED === 'true';
}

// Canonical base64 encoding of a 32-byte value is exactly 43 characters
// from the standard alphabet followed by a single '=' padding char.
// `Buffer.from(_, 'base64')` silently strips any character outside the
// alphabet (whitespace, embedded newlines, URL-safe '-' and '_'), so a
// typoed or copy-paste-mangled key with the right approximate length
// could otherwise decode to 32 bytes of mostly-zero junk and pass
// startup. The strict regex rejects those inputs at the source so the
// deployment-key validation actually validates what is configured.
const STRICT_BASE64_32_BYTES = /^[A-Za-z0-9+/]{43}=$/;

function parseKey() {
    const raw = process.env.REFRESH_TOKEN_SUCCESSOR_KEY;
    if (typeof raw !== 'string' || raw.length === 0) {
        return null;
    }
    if (!STRICT_BASE64_32_BYTES.test(raw)) {
        return null;
    }
    const decoded = Buffer.from(raw, 'base64');
    if (decoded.length !== KEY_BYTES) {
        return null;
    }
    return decoded;
}

// Called once at server startup. Whenever refresh-token rotation is
// enabled, the AES-GCM deployment key must be present and well-formed
// in every environment. Staging and dev must fail closed too, otherwise
// production discovers a broken key configuration late.
function assertRefreshTokenCryptoConfigured() {
    if (!isRotationEnabled()) {
        return;
    }
    const key = parseKey();
    if (key === null) {
        throw new Error(
            '[SECURITY] REFRESH_TOKEN_SUCCESSOR_KEY is missing or not a 32-byte base64 value '
            + 'but REFRESH_TOKEN_ROTATION_ENABLED is true. '
            + 'Generate a 32-byte key (e.g. `openssl rand -base64 32`) and set it before starting the server.'
        );
    }
}

function loadKey() {
    const key = parseKey();
    if (key === null) {
        throw new Error('refresh_token_crypto_unconfigured');
    }
    return key;
}

function encryptSuccessor(plaintext) {
    if (typeof plaintext !== 'string' || plaintext.length === 0) {
        throw new Error('refresh_token_crypto_empty_plaintext');
    }
    const key = loadKey();
    const iv = crypto.randomBytes(IV_BYTES);
    const cipher = crypto.createCipheriv(ALGORITHM, key, iv);
    const ciphertext = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
    const tag = cipher.getAuthTag();
    return Buffer.concat([iv, tag, ciphertext]).toString('base64');
}

function decryptSuccessor(ciphertextB64) {
    if (typeof ciphertextB64 !== 'string' || ciphertextB64.length === 0) {
        throw new Error('refresh_token_crypto_invalid_ciphertext');
    }
    const buffer = Buffer.from(ciphertextB64, 'base64');
    if (buffer.length < IV_BYTES + TAG_BYTES + 1) {
        throw new Error('refresh_token_crypto_invalid_ciphertext');
    }
    const iv = buffer.subarray(0, IV_BYTES);
    const tag = buffer.subarray(IV_BYTES, IV_BYTES + TAG_BYTES);
    const ciphertext = buffer.subarray(IV_BYTES + TAG_BYTES);
    const key = loadKey();
    const decipher = crypto.createDecipheriv(ALGORITHM, key, iv);
    decipher.setAuthTag(tag);
    let plaintext;
    try {
        plaintext = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
    } catch (_) {
        throw new Error('refresh_token_crypto_invalid_ciphertext');
    }
    return plaintext.toString('utf8');
}

module.exports = {
    assertRefreshTokenCryptoConfigured,
    encryptSuccessor,
    decryptSuccessor,
};
