const {
  formatAccountTypeDisplayValue,
} = require('../src/modules/accounts/accounts.display_values');

// Proves the backend-owned account_type DisplayValue resolves its label from
// the shared dictionary path (messageKeys + mapReadableMessage) in both
// English and Arabic, and never title-cases the raw enum.
describe('formatAccountTypeDisplayValue', () => {
  it('resolves English labels from the dictionary and keeps the raw enum as key', () => {
    expect(formatAccountTypeDisplayValue('customer', 'en')).toEqual({
      key: 'customer',
      label: 'Customer',
    });
    expect(formatAccountTypeDisplayValue('logistics', 'en')).toEqual({
      key: 'logistics',
      label: 'Logistics',
    });
    expect(formatAccountTypeDisplayValue('operator', 'en')).toEqual({
      key: 'operator',
      label: 'Operator',
    });
  });

  it('resolves Arabic labels from the dictionary', () => {
    expect(formatAccountTypeDisplayValue('customer', 'ar')).toEqual({
      key: 'customer',
      label: 'عميل',
    });
    expect(formatAccountTypeDisplayValue('logistics', 'ar')).toEqual({
      key: 'logistics',
      label: 'لوجستي',
    });
    expect(formatAccountTypeDisplayValue('operator', 'ar')).toEqual({
      key: 'operator',
      label: 'مشغّل',
    });
  });

  it('label comes from the dictionary, not a hardcoded/title-cased enum', () => {
    const ar = formatAccountTypeDisplayValue('customer', 'ar');
    expect(ar.key).toBe('customer');
    expect(ar.label).not.toBe('customer');
    expect(ar.label).not.toBe('Customer');
  });

  it('falls back to a safe unavailable DisplayValue for an unknown type (no title-casing)', () => {
    const dv = formatAccountTypeDisplayValue('manager', 'en');
    expect(dv.key).toBe('account_type.unavailable');
    expect(dv.label).toBe('Account type unavailable');
    expect(dv.label).not.toBe('Manager');
    expect(dv.label).not.toBe('manager');
  });

  it('falls back safely for an absent type', () => {
    const dv = formatAccountTypeDisplayValue(undefined, 'ar');
    expect(dv.key).toBe('account_type.unavailable');
    expect(dv.label).toBe('نوع الحساب غير متاح');
  });
});
