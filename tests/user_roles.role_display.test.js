const {
    formatRoleDisplayValue,
    getRoleDisplayOptions,
} = require('../src/modules/user_roles/user_roles.display_values');

// Proves the backend-owned role DisplayValue resolves its label from the
// shared dictionary path (messageKeys + mapReadableMessage) in both English
// and Arabic, never title-cases the raw enum, and exposes the selectable
// role options for the member create/edit picker as DisplayValues.
describe('formatRoleDisplayValue', () => {
    it('resolves English labels from the dictionary and keeps the raw enum as key', () => {
        expect(formatRoleDisplayValue('admin', 'en')).toEqual({ key: 'admin', label: 'Admin' });
        expect(formatRoleDisplayValue('operations', 'en')).toEqual({ key: 'operations', label: 'Operations' });
        expect(formatRoleDisplayValue('driver', 'en')).toEqual({ key: 'driver', label: 'Driver' });
    });

    it('resolves Arabic labels from the dictionary', () => {
        expect(formatRoleDisplayValue('admin', 'ar')).toEqual({ key: 'admin', label: 'مدير' });
        expect(formatRoleDisplayValue('operations', 'ar')).toEqual({ key: 'operations', label: 'العمليات' });
        expect(formatRoleDisplayValue('driver', 'ar')).toEqual({ key: 'driver', label: 'سائق' });
    });

    it('label comes from the dictionary, not a hardcoded/title-cased enum', () => {
        const ar = formatRoleDisplayValue('operations', 'ar');
        expect(ar.key).toBe('operations');
        expect(ar.label).not.toBe('operations');
        expect(ar.label).not.toBe('Operations');
    });

    it('falls back to a safe unavailable DisplayValue for an unknown role (no title-casing)', () => {
        const dv = formatRoleDisplayValue('superuser', 'en');
        expect(dv.key).toBe('role.unavailable');
        expect(dv.label).toBe('Role unavailable');
        expect(dv.label).not.toBe('Superuser');
        expect(dv.label).not.toBe('superuser');
    });

    it('falls back safely for an absent role', () => {
        const dv = formatRoleDisplayValue(undefined, 'ar');
        expect(dv.key).toBe('role.unavailable');
        expect(dv.label).toBe('الدور غير متاح');
    });
});

describe('getRoleDisplayOptions', () => {
    it('returns the three selectable roles in order, with labels from the dictionary', () => {
        expect(getRoleDisplayOptions('en')).toEqual([
            { key: 'admin', label: 'Admin' },
            { key: 'operations', label: 'Operations' },
            { key: 'driver', label: 'Driver' },
        ]);
    });

    it('localizes the option labels to Arabic from the dictionary', () => {
        expect(getRoleDisplayOptions('ar')).toEqual([
            { key: 'admin', label: 'مدير' },
            { key: 'operations', label: 'العمليات' },
            { key: 'driver', label: 'سائق' },
        ]);
    });

    it('never includes the unavailable fallback as a selectable option', () => {
        const keys = getRoleDisplayOptions('en').map((option) => option.key);
        expect(keys).toEqual(['admin', 'operations', 'driver']);
        expect(keys).not.toContain('role.unavailable');
    });
});
