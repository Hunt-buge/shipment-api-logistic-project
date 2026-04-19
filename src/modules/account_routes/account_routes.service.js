const accountRoutesRepository = require('./account_routes.repository');
const routesService = require('../routes/routes.service');
const accountsService = require('../accounts/accounts.service');

async function createAccountRoute({ account_id, route_id }) {
    // ensure account exists
    const account = await accountsService.getAccountById(account_id);

    if (!account) {
        throw new Error('account_not_found');
    }

    // enforce logistics-only rule
    if (account.account_type !== 'logistics') {
        throw new Error('account_not_logistics');
    }

    // ensure route exists
    const route = await routesService.getRouteById(route_id);

    if (!route) {
        throw new Error('route_not_found');
    }

    // prevent duplicate assignment
    const existing = await accountRoutesRepository.findByAccountAndRoute(
        account_id,
        route_id
    );

    if (existing) {
        throw new Error('account_route_already_exists');
    }

    return await accountRoutesRepository.createAccountRoute({
        account_id,
        route_id,
    });
}

async function getAccountRouteById(id) {
    return await accountRoutesRepository.findById(id);
}

async function listAccountRoutes({ account_id, route_id, is_active = true } = {}) {
    return await accountRoutesRepository.findAll({
        account_id,
        route_id,
        is_active,
    });
}

async function deactivateAccountRoute(id) {
    return await accountRoutesRepository.updateById(id, {
        is_active: false,
    });
}

module.exports = {
    createAccountRoute,
    getAccountRouteById,
    listAccountRoutes,
    deactivateAccountRoute,
};