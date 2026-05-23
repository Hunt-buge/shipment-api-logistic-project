// Generic Mongo error helpers. Knows nothing about specific collections,
// modules, or domain vocabulary — callers decide how to translate a
// duplicate-key error into their own typed error.
//
// The mongoose driver surfaces a duplicate-key violation as a
// `MongoServerError` (older drivers: `MongoError`) with `code: 11000`.
// Some shapes surface the same condition as a plain `Error` whose
// message includes `E11000` without a numeric `code`; covering both
// keeps callers safe regardless of which driver layer raised the error.

function isDuplicateKeyError(error) {
    if (!error) return false;
    if (error.code === 11000) return true;
    if (typeof error.message === 'string' && error.message.includes('E11000')) return true;
    return false;
}

// True when a duplicate-key error is for a specific field.
//
// `error.keyPattern` is the authoritative field signal when the driver
// provides it: it names the exact index columns that collided. The
// message text can mention other field names as context, so trusting
// the message over keyPattern would misclassify the conflict.
//
// When the driver omits `keyPattern` (message-only duplicate-key
// shapes), the function falls back to a word-bounded match against the
// surfaced text. The fallback is used only as a last resort.
function hasDuplicateKeyForField(error, fieldName) {
    if (!isDuplicateKeyError(error)) return false;
    if (!fieldName || typeof fieldName !== 'string') return false;

    const keyPattern = error && error.keyPattern;
    if (keyPattern && typeof keyPattern === 'object') {
        return Object.prototype.hasOwnProperty.call(keyPattern, fieldName);
    }

    if (typeof error.message === 'string') {
        const escaped = fieldName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        const pattern = new RegExp(`\\b${escaped}\\b`);
        return pattern.test(error.message);
    }

    return false;
}

module.exports = {
    isDuplicateKeyError,
    hasDuplicateKeyForField,
};
