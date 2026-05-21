const UserRolesModel = require('../src/modules/user_roles/user_roles.model');

function indexEntryFor(model, predicate) {
    return model.schema.indexes().find(([, options]) => predicate({ options }));
}

describe('user_roles model schema indexes', () => {
    it('declares a unique partial index on (user_id, account_id) limited to is_deleted: false', () => {
        const indexes = UserRolesModel.schema.indexes();
        const match = indexes.find(([key, options]) => (
            options
            && options.name === 'uniq_user_roles_user_account_non_deleted'
            && key.user_id === 1
            && key.account_id === 1
            && Object.keys(key).length === 2
            && options.unique === true
            && options.partialFilterExpression
            && options.partialFilterExpression.is_deleted === false
            && Object.keys(options.partialFilterExpression).length === 1
        ));

        expect(match).toBeDefined();
    });

    it('does not declare a unique index on (user_id, account_id, role) anymore', () => {
        const indexes = UserRolesModel.schema.indexes();
        const legacy = indexes.find(([key, options]) => (
            options
            && options.unique === true
            && key.user_id === 1
            && key.account_id === 1
            && key.role === 1
        ));

        expect(legacy).toBeUndefined();
    });

    it('keeps the (account_id, default_location_id) lookup index', () => {
        const indexes = UserRolesModel.schema.indexes();
        const match = indexes.find(([key]) => (
            key.account_id === 1
            && key.default_location_id === 1
            && Object.keys(key).length === 2
        ));

        expect(match).toBeDefined();
    });
});
