const ContactsModel = require('../src/modules/contacts/contacts.model');

function findIndex(indexes, predicate) {
    return indexes.find(([fields]) => predicate(fields));
}

describe('contacts.model schema indexes', () => {
    const indexes = ContactsModel.schema.indexes();

    it('declares a unique account-scoped index on phone_number that includes soft-deleted rows', () => {
        const phoneIndex = findIndex(
            indexes,
            (fields) => fields.account_id === 1 && fields.phone_number === 1
        );

        expect(phoneIndex).toBeTruthy();
        expect(phoneIndex[1]).toEqual(expect.objectContaining({ unique: true }));
        // Must NOT scope to is_deleted: false — recreate-by-phone must collide
        // with a soft-deleted row so the service can restore it.
        expect(phoneIndex[1].partialFilterExpression).toBeUndefined();
    });

    it('does not declare a normalized_phone_number field or index (single normalized phone_number is the source of truth)', () => {
        const obscured = findIndex(
            indexes,
            (fields) => Object.prototype.hasOwnProperty.call(fields, 'normalized_phone_number')
        );
        expect(obscured).toBeUndefined();

        const paths = ContactsModel.schema.paths;
        expect(paths.normalized_phone_number).toBeUndefined();
        expect(paths.phone_number).toBeTruthy();
    });

    it('declares a partial unique index on (account_id, external_id) so external_id is unique per account when present', () => {
        const externalIdIndex = findIndex(
            indexes,
            (fields) => fields.account_id === 1 && fields.external_id === 1
        );

        expect(externalIdIndex).toBeTruthy();
        const [, options] = externalIdIndex;
        expect(options.unique).toBe(true);
        expect(options.partialFilterExpression).toEqual({ external_id: { $type: 'string' } });
    });

    it('does not store external_id as null when the field is omitted at creation', () => {
        const doc = new ContactsModel({
            account_id: '507f1f77bcf86cd799439001',
            name: 'Ali',
            phone_number: '0991234567',
            normalized_phone_number: '+963991234567',
        });

        // No default null. Mongoose should omit the field entirely so the
        // partial unique index above does not see it.
        expect(doc.external_id).toBeUndefined();
        const obj = doc.toObject();
        expect(Object.prototype.hasOwnProperty.call(obj, 'external_id')).toBe(false);
    });

    describe('address memory fields', () => {
        const paths = ContactsModel.schema.paths;

        it('declares city_id as an optional ObjectId reference to destinations (default null, not required)', () => {
            const cityIdPath = paths.city_id;
            expect(cityIdPath).toBeTruthy();
            expect(cityIdPath.instance).toBe('ObjectId');
            expect(cityIdPath.options.ref).toBe('destinations');
            expect(cityIdPath.options.required).toBeFalsy();
            expect(cityIdPath.defaultValue).toBeNull();
        });

        it('declares area as an optional trimmed string (default null, not required)', () => {
            const areaPath = paths.area;
            expect(areaPath).toBeTruthy();
            expect(areaPath.instance).toBe('String');
            expect(areaPath.options.required).toBeFalsy();
            expect(areaPath.options.trim).toBe(true);
            expect(areaPath.defaultValue).toBeNull();
        });

        it('declares address as an optional trimmed string (default null, not required)', () => {
            const addressPath = paths.address;
            expect(addressPath).toBeTruthy();
            expect(addressPath.instance).toBe('String');
            expect(addressPath.options.required).toBeFalsy();
            expect(addressPath.options.trim).toBe(true);
            expect(addressPath.defaultValue).toBeNull();
        });

        it('does not require any address-memory field at construction time', () => {
            const doc = new ContactsModel({
                account_id: '507f1f77bcf86cd799439001',
                name: 'Ali',
                phone_number: '0991234567',
            });

            const error = doc.validateSync();
            expect(error).toBeUndefined();
        });

        it('defaults city_id, area, and address to null when not provided', () => {
            const doc = new ContactsModel({
                account_id: '507f1f77bcf86cd799439001',
                name: 'Ali',
                phone_number: '0991234567',
            });

            expect(doc.city_id).toBeNull();
            expect(doc.area).toBeNull();
            expect(doc.address).toBeNull();
        });

        it('does not declare any uniqueness or partial index on the address-memory fields', () => {
            const addressIndex = findIndex(
                indexes,
                (fields) => Object.prototype.hasOwnProperty.call(fields, 'address')
                    || Object.prototype.hasOwnProperty.call(fields, 'area')
                    || Object.prototype.hasOwnProperty.call(fields, 'city_id')
            );
            expect(addressIndex).toBeUndefined();
        });
    });
});
