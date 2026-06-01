const UsersModel = require('../src/modules/users/users.model');

describe('users.model schema', () => {
    const paths = UsersModel.schema.paths;

    it('does not declare a password_hash field', () => {
        expect(paths.password_hash).toBeUndefined();
    });

    it('declares the current identity paths', () => {
        expect(paths.phone_number).toBeTruthy();
        expect(paths.phone_number.options.required).toBe(true);
        expect(paths.phone_number.options.unique).toBe(true);

        expect(paths.is_phone_verified).toBeTruthy();
        expect(paths.is_phone_verified.instance).toBe('Boolean');

        expect(paths.email).toBeTruthy();
        expect(paths.is_email_verified).toBeTruthy();

        expect(paths.first_name).toBeTruthy();
        expect(paths.last_name).toBeTruthy();
        expect(paths.is_active).toBeTruthy();
    });

    it('requires first_name and last_name as trimmed strings', () => {
        expect(paths.first_name.instance).toBe('String');
        expect(paths.first_name.options.required).toBe(true);
        expect(paths.first_name.options.trim).toBe(true);

        expect(paths.last_name.instance).toBe('String');
        expect(paths.last_name.options.required).toBe(true);
        expect(paths.last_name.options.trim).toBe(true);
    });
});
