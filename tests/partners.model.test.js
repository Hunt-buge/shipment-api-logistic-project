const PartnersModel = require('../src/modules/partners/partners.model');

function findIndex(indexes, predicate) {
  return indexes.find(([fields]) => predicate(fields));
}

describe('partners.model schema', () => {
  const indexes = PartnersModel.schema.indexes();
  const paths = PartnersModel.schema.paths;

  it('declares the final v1 fields', () => {
    expect(paths.account_id).toBeTruthy();
    expect(paths.name).toBeTruthy();
    expect(paths.phone_number).toBeTruthy();
    expect(paths.city_id).toBeTruthy();
    expect(paths.linked_account_id).toBeTruthy();
    expect(paths.is_active).toBeTruthy();
    expect(paths.is_deleted).toBeTruthy();
    expect(paths.created_by).toBeTruthy();
  });

  it('declares phone_number as required (link-time evidence; soft-dropped, never nulled in the DB)', () => {
    expect(paths.phone_number).toBeTruthy();
    expect(paths.phone_number.options.required).toBe(true);
  });

  // SHA-110 D1: `name` is NOT required at the model level so a linked
  // partner's nickname can be cleared (update runs runValidators:true).
  // Required-at-create for off-platform partners is enforced in the service,
  // gated by linked status — not by the schema.
  it('does not declare name as required at the model level (service-gated nickname clearability)', () => {
    expect(paths.name).toBeTruthy();
    expect(paths.name.options.required).toBeFalsy();
  });

  it('does not declare a separate normalized_phone_number field (single phone_number is the source of truth)', () => {
    expect(paths.normalized_phone_number).toBeUndefined();
  });

  it('does not declare a normalized_name field', () => {
    expect(paths.normalized_name).toBeUndefined();
  });

  it('declares an account-scoped unique phone index (no partial filter — phone is required on every row)', () => {
    const phoneIndex = findIndex(
      indexes,
      (fields) => fields.account_id === 1 && fields.phone_number === 1,
    );

    expect(phoneIndex).toBeTruthy();
    const [, options] = phoneIndex;
    expect(options.unique).toBe(true);
    expect(options.partialFilterExpression).toBeUndefined();
  });

  it('declares the phone index without excluding soft-deleted rows', () => {
    const phoneIndex = findIndex(
      indexes,
      (fields) => fields.account_id === 1 && fields.phone_number === 1,
    );

    expect(phoneIndex).toBeTruthy();
    const [, options] = phoneIndex;
    // The unique index must include soft-deleted rows so same-account
    // same-normalized-phone restores the soft-deleted partner instead of
    // creating a new row.
    expect(options.partialFilterExpression).toBeUndefined();
  });

  it('declares created_by as required and immutable', () => {
    expect(paths.created_by).toBeTruthy();
    expect(paths.created_by.options.required).toBe(true);
    expect(paths.created_by.options.immutable).toBe(true);
  });

  it('declares timestamps mapped to created_at and updated_at', () => {
    const timestamps = PartnersModel.schema.options.timestamps;
    expect(timestamps).toBeTruthy();
    expect(timestamps.createdAt).toBe('created_at');
    expect(timestamps.updatedAt).toBe('updated_at');
  });

  it('does not declare a name uniqueness index', () => {
    const nameUnique = indexes.find(
      ([fields, options]) =>
        Object.prototype.hasOwnProperty.call(fields, 'name') && options && options.unique,
    );
    expect(nameUnique).toBeUndefined();
  });

  it('declares the (account_id, is_deleted, is_active, name) list index', () => {
    const listIndex = findIndex(
      indexes,
      (fields) =>
        fields.account_id === 1 &&
        fields.is_deleted === 1 &&
        fields.is_active === 1 &&
        fields.name === 1,
    );
    expect(listIndex).toBeTruthy();
  });

  it('declares the (account_id, linked_account_id) partial index', () => {
    const linkedIndex = findIndex(
      indexes,
      (fields) =>
        fields.account_id === 1 &&
        fields.linked_account_id === 1 &&
        !Object.prototype.hasOwnProperty.call(fields, 'is_deleted'),
    );

    expect(linkedIndex).toBeTruthy();
    const [, options] = linkedIndex;
    expect(options.partialFilterExpression).toEqual({
      linked_account_id: { $type: 'objectId' },
    });
  });

  it('fails schema validation when phone_number is missing', async () => {
    const doc = new PartnersModel({
      account_id: '507f1f77bcf86cd799439001',
      name: 'Acme',
      created_by: '507f1f77bcf86cd799439002',
    });

    const err = doc.validateSync();
    expect(err).toBeTruthy();
    expect(err.errors.phone_number).toBeTruthy();
  });
});
