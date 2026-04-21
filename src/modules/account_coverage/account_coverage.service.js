const accountCoverageRepository = require('./account_coverage.repository');
const accountsService = require('../accounts/accounts.service');
const destinationsRepository = require('../destinations/destinations.repository');

const ELIGIBLE_ACCOUNT_TYPES = ['logistics', 'operator'];

async function listCoverage({ account_id, include_inactive }) {
    const is_active = include_inactive === true ? undefined : true;
    return await accountCoverageRepository.findAll({ account_id, is_active });
}

async function syncCoverage({ account_id, ship_from_city_ids, deliver_to_city_ids }) {
    // validate account
    const account = await accountsService.getAccountById(account_id);

    if (!account) {
        throw new Error('coverage_account_not_found');
    }

    if (!ELIGIBLE_ACCOUNT_TYPES.includes(account.account_type)) {
        throw new Error('coverage_account_type_not_allowed');
    }

    // reject duplicate IDs before deduplication
    const shipFromRaw = ship_from_city_ids.map(String);
    const deliverToRaw = deliver_to_city_ids.map(String);

    if (shipFromRaw.length !== new Set(shipFromRaw).size) {
        throw new Error('coverage_duplicate_ship_from_ids');
    }

    if (deliverToRaw.length !== new Set(deliverToRaw).size) {
        throw new Error('coverage_duplicate_deliver_to_ids');
    }

    // deduplicate each array
    const shipFromSet = [...new Set(shipFromRaw)];
    const deliverToSet = [...new Set(deliverToRaw)];

    // validate every submitted city
    const allCityIds = [...new Set([...shipFromSet, ...deliverToSet])];

    for (const cityId of allCityIds) {
        const destination = await destinationsRepository.findById(cityId);

        if (!destination) {
            throw new Error(`coverage_destination_not_found:${cityId}`);
        }

        if (destination.type !== 'city') {
            throw new Error(`coverage_destination_not_city:${cityId}`);
        }

        if (!destination.is_active) {
            throw new Error(`coverage_destination_not_active:${cityId}`);
        }
    }

    // upsert active rows in union
    for (const cityId of allCityIds) {
        await accountCoverageRepository.upsertCoverage({
            account_id,
            destination_id: cityId,
            can_ship_from: shipFromSet.includes(cityId),
            can_deliver_to: deliverToSet.includes(cityId),
        });
    }

    // deactivate rows no longer in the union
    await accountCoverageRepository.deactivateMissingRows({
        account_id,
        keepDestinationIds: allCityIds,
    });

    return await accountCoverageRepository.findAll({ account_id, is_active: true });
}

module.exports = {
    listCoverage,
    syncCoverage,
};
