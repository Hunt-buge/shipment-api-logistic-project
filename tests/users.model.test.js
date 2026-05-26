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
});
