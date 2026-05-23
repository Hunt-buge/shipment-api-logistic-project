const {
    isDuplicateKeyError,
    hasDuplicateKeyForField,
} = require('../src/utils/mongoErrors');

// Builds a duplicate-key error with explicit control over which shape
// fields are present. `withCode: false` simulates a message-only error
// from a driver layer that did not surface `code` or `keyPattern`.
function buildError({ message, code = 11000, keyPattern, withCode = true } = {}) {
    const err = new Error(message);
    if (withCode) {
        err.code = code;
        err.name = 'MongoServerError';
    }
    if (keyPattern !== undefined) {
        err.keyPattern = keyPattern;
    }
    return err;
}

describe('mongoErrors.isDuplicateKeyError', () => {
    it('returns true for the modern shape with code:11000', () => {
        const err = buildError({
            message: 'E11000 duplicate key error collection: shanoo.users index: phone_number_1',
            keyPattern: { phone_number: 1 },
        });
        expect(isDuplicateKeyError(err)).toBe(true);
    });

    it('returns true for a message-only shape whose text contains E11000', () => {
        const err = buildError({
            message: 'MongoServerError: E11000 duplicate key error ...',
            withCode: false,
        });
        expect(isDuplicateKeyError(err)).toBe(true);
    });

    it('returns false for a non-duplicate error', () => {
        const err = new Error('database_unavailable');
        expect(isDuplicateKeyError(err)).toBe(false);
    });

    it('returns false for null and undefined', () => {
        expect(isDuplicateKeyError(null)).toBe(false);
        expect(isDuplicateKeyError(undefined)).toBe(false);
    });

    it('returns false for a non-Error object without code or message', () => {
        expect(isDuplicateKeyError({})).toBe(false);
    });
});

describe('mongoErrors.hasDuplicateKeyForField — keyPattern is authoritative when present', () => {
    it('classifies phone when keyPattern.phone_number is set, even if the message text mentions email', () => {
        const err = buildError({
            message:
                'E11000 duplicate key error collection: shanoo.users index: phone_number_1 ' +
                'dup key: { phone_number: "+963..." } -- email context tag',
            keyPattern: { phone_number: 1 },
        });
        expect(hasDuplicateKeyForField(err, 'phone_number')).toBe(true);
        // Must NOT misclassify as email — keyPattern is the source of truth.
        expect(hasDuplicateKeyForField(err, 'email')).toBe(false);
    });

    it('classifies email when keyPattern.email is set, even if the message text mentions phone_number', () => {
        const err = buildError({
            message:
                'E11000 duplicate key error collection: shanoo.users index: email_1 ' +
                'dup key: { email: "taken@example.com" } -- phone_number lookup tag',
            keyPattern: { email: 1 },
        });
        expect(hasDuplicateKeyForField(err, 'email')).toBe(true);
        expect(hasDuplicateKeyForField(err, 'phone_number')).toBe(false);
    });

    it('returns true for every column of a compound keyPattern', () => {
        const err = buildError({
            message:
                'E11000 duplicate key error collection: shanoo_dev.user_roles index: uniq_user_roles_user_account_non_deleted',
            keyPattern: { user_id: 1, account_id: 1 },
        });
        expect(hasDuplicateKeyForField(err, 'user_id')).toBe(true);
        expect(hasDuplicateKeyForField(err, 'account_id')).toBe(true);
        // A field outside the compound key must not match, even if the
        // message text happens to mention it.
        expect(hasDuplicateKeyForField(err, 'role')).toBe(false);
    });

    it('returns false for an unrelated field that is neither in keyPattern nor implied by the index', () => {
        const err = buildError({
            message: 'E11000 duplicate key error collection: shanoo.users index: phone_number_1',
            keyPattern: { phone_number: 1 },
        });
        expect(hasDuplicateKeyForField(err, 'external_id')).toBe(false);
        expect(hasDuplicateKeyForField(err, 'refresh_token_hash')).toBe(false);
    });

    it('does not fall back to message matching when keyPattern is an empty object', () => {
        // An empty `keyPattern` is still a present-but-non-matching
        // signal — the helper must trust the driver and return false
        // for any field, even if the message text mentions it.
        const err = buildError({
            message:
                'E11000 duplicate key error collection: shanoo.users index: phone_number_1 ' +
                'dup key: { phone_number: "+963..." }',
            keyPattern: {},
        });
        expect(hasDuplicateKeyForField(err, 'phone_number')).toBe(false);
        expect(hasDuplicateKeyForField(err, 'email')).toBe(false);
    });
});

describe('mongoErrors.hasDuplicateKeyForField — message fallback only when keyPattern is absent', () => {
    it('matches phone_number from a message-only E11000 error', () => {
        const err = buildError({
            message:
                'MongoServerError: E11000 duplicate key error collection: shanoo.users ' +
                'index: phone_number_1 dup key: { phone_number: "+963..." }',
            withCode: false,
        });
        // keyPattern is absent → message fallback applies.
        expect(hasDuplicateKeyForField(err, 'phone_number')).toBe(true);
        expect(hasDuplicateKeyForField(err, 'email')).toBe(false);
    });

    it('matches email from a message-only E11000 error', () => {
        const err = buildError({
            message:
                'MongoServerError: E11000 duplicate key error collection: shanoo.users ' +
                'index: email_1 dup key: { email: "taken@example.com" }',
            withCode: false,
        });
        expect(hasDuplicateKeyForField(err, 'email')).toBe(true);
        expect(hasDuplicateKeyForField(err, 'phone_number')).toBe(false);
    });

    it('uses word-bounded matching so partial matches do not classify', () => {
        const err = buildError({
            message:
                'MongoServerError: E11000 duplicate key error collection: shanoo.users ' +
                'index: emailable_lookup_1 dup key: { emailable: "x" }',
            withCode: false,
        });
        // `email` must not match `emailable` (word boundary).
        expect(hasDuplicateKeyForField(err, 'email')).toBe(false);
        expect(hasDuplicateKeyForField(err, 'emailable')).toBe(true);
    });

    it('returns false for a code:11000 error with no message and no keyPattern', () => {
        // Pathological shape: declares duplicate-key via `code` but
        // gives the caller no signal about which field collided. The
        // helper should be honest and return false so callers
        // re-throw rather than misclassify.
        const err = Object.assign(new Error(''), { code: 11000, name: 'MongoServerError' });
        expect(isDuplicateKeyError(err)).toBe(true);
        expect(hasDuplicateKeyForField(err, 'phone_number')).toBe(false);
        expect(hasDuplicateKeyForField(err, 'email')).toBe(false);
    });
});

describe('mongoErrors.hasDuplicateKeyForField — defensive arguments', () => {
    it('returns false for a non-duplicate error regardless of field requested', () => {
        const err = new Error('database_unavailable');
        expect(hasDuplicateKeyForField(err, 'phone_number')).toBe(false);
        expect(hasDuplicateKeyForField(err, 'email')).toBe(false);
    });

    it('returns false when the field name is missing or not a string', () => {
        const err = buildError({
            message: 'E11000 duplicate key error',
            keyPattern: { phone_number: 1 },
        });
        expect(hasDuplicateKeyForField(err, undefined)).toBe(false);
        expect(hasDuplicateKeyForField(err, null)).toBe(false);
        expect(hasDuplicateKeyForField(err, '')).toBe(false);
        expect(hasDuplicateKeyForField(err, 123)).toBe(false);
    });

    it('returns false for null and undefined error inputs', () => {
        expect(hasDuplicateKeyForField(null, 'phone_number')).toBe(false);
        expect(hasDuplicateKeyForField(undefined, 'phone_number')).toBe(false);
    });
});
