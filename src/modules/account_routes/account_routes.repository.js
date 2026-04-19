const AccountRoutesModel = require('./account_routes.model');

async function createAccountRoute(data) {
    return await AccountRoutesModel.create(data);
}
async function findById(id) {
    return await AccountRoutesModel.findById(id);
}
async function findAll({ account_id, route_id, is_active = true } = {}) {
    const query = {};

    if (account_id) {
        query.account_id = account_id;
    }

    if (route_id) {
        query.route_id = route_id;
    }

    if (is_active !== undefined) {
        query.is_active = is_active;
    }

    return await AccountRoutesModel.find(query);
}

async function findByAccountAndRoute(account_id, route_id) {
    return await AccountRoutesModel.findOne({
        account_id,
        route_id,
    });
}

async function updateById(id, update) {
    return await AccountRoutesModel.findByIdAndUpdate(id, update, {
        returnDocument: 'after',
    });
}

module.exports = {
    createAccountRoute,
    findById,
    findAll,
    findByAccountAndRoute,
    updateById,
};
