const { buildSearchOrClauses } = require('../src/modules/shipments/shipments.repository');

// These tests pin the freeform-search contract used by GET /shipments. The
// contract itself is documented in the comment above buildSearchOrClauses.
describe('buildSearchOrClauses — freeform shipments search rules', () => {
    function fieldsOf(clauses) {
        return clauses.map((clause) => Object.keys(clause)[0]);
    }
    function patternOf(clauses, field) {
        const match = clauses.find((clause) => Object.keys(clause)[0] === field);
        return match ? match[field] : null;
    }

    describe('letters present → name-only search', () => {
        it('matches sender.name and recipient.name when input contains letters', () => {
            const clauses = buildSearchOrClauses('Layla');
            expect(fieldsOf(clauses)).toEqual(['sender.name', 'recipient.name']);
        });

        it('still treats mixed alphanumeric input as a name (skips tracking/phone)', () => {
            const clauses = buildSearchOrClauses('Apt 12B Layla');
            expect(fieldsOf(clauses)).toEqual(['sender.name', 'recipient.name']);
        });

        it('handles Arabic letters as a name search', () => {
            const clauses = buildSearchOrClauses('ليلى');
            expect(fieldsOf(clauses)).toEqual(['sender.name', 'recipient.name']);
        });

        it('escapes regex metacharacters in the name pattern', () => {
            const clauses = buildSearchOrClauses('a.b*c');
            const pattern = patternOf(clauses, 'sender.name');
            expect(pattern).toBeInstanceOf(RegExp);
            expect(pattern.flags).toContain('i');
            expect(pattern.test('a.b*c')).toBe(true);
            // Without escaping, "." would match anything — confirm that's fixed.
            expect(pattern.test('aXbYc')).toBe(false);
        });
    });

    describe('numeric input → phone + tracking partial match (≥ 4 digits)', () => {
        it('matches sender.phone, recipient.phone and tracking_id for ≥ 4 digits', () => {
            const clauses = buildSearchOrClauses('5878');
            expect(fieldsOf(clauses)).toEqual(['sender.phone', 'recipient.phone', 'tracking_id']);
        });

        it('does any-substring partial matching on tracking_id', () => {
            const clauses = buildSearchOrClauses('5878');
            const pattern = patternOf(clauses, 'tracking_id');
            expect(pattern).toBeInstanceOf(RegExp);
            expect(pattern.test('132117255878')).toBe(true);
            expect(pattern.test('999800005878000')).toBe(true);
            expect(pattern.test('132117255879')).toBe(false);
        });

        it('strips non-digits before checking length and matching', () => {
            // "+963 90" → 5 digits → fires.
            const clauses = buildSearchOrClauses('+963 90');
            expect(fieldsOf(clauses)).toEqual(['sender.phone', 'recipient.phone', 'tracking_id']);
            const pattern = patternOf(clauses, 'sender.phone');
            expect(pattern.test('+963900111222')).toBe(true);
        });

        it('returns no clauses when the digit substring is shorter than 4', () => {
            expect(buildSearchOrClauses('123')).toEqual([]);
            expect(buildSearchOrClauses('12')).toEqual([]);
            expect(buildSearchOrClauses('+1 2')).toEqual([]);
        });
    });

    it('returns no clauses for empty / whitespace input', () => {
        expect(buildSearchOrClauses('')).toEqual([]);
        expect(buildSearchOrClauses('   ')).toEqual([]);
        expect(buildSearchOrClauses(null)).toEqual([]);
        expect(buildSearchOrClauses(undefined)).toEqual([]);
    });
});
