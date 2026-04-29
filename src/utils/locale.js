const SUPPORTED_LOCALES = new Set(['en', 'ar']);
const DEFAULT_LOCALE = 'en';

/**
 * Resolve a UI display locale from the Express request.
 *
 * Reads the `Accept-Language` header (case-insensitive), takes the first
 * supported primary language subtag, and falls back to English when the
 * header is missing or unsupported.
 *
 * Returned values are limited to {@link SUPPORTED_LOCALES} so downstream
 * label resolution stays predictable.
 */
function resolveLocale(req) {
    const raw = req && req.headers && (req.headers['accept-language'] || req.headers['Accept-Language']);
    if (!raw) {
        return DEFAULT_LOCALE;
    }

    const parts = String(raw).toLowerCase().split(',');
    for (const part of parts) {
        const tag = part.split(';')[0].trim().split('-')[0];
        if (SUPPORTED_LOCALES.has(tag)) {
            return tag;
        }
    }

    return DEFAULT_LOCALE;
}

module.exports = {
    resolveLocale,
    DEFAULT_LOCALE,
    SUPPORTED_LOCALES,
};
