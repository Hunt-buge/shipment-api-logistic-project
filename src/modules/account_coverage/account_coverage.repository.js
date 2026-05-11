const AccountCoverageModel = require('./account_coverage.model');

async function findAll({ account_id, is_active } = {}) {
    const query = { account_id };

    if (is_active !== undefined) {
        query.is_active = is_active;
    }

    return await AccountCoverageModel.find(query);
}

async function findByAccountAndDestination(account_id, destination_id) {
    return await AccountCoverageModel.findOne({ account_id, destination_id });
}

async function findActiveByAccountIdsAndDestinations(
    { account_ids, destination_ids } = {},
    options = {}
) {
    if (!Array.isArray(account_ids) || account_ids.length === 0) return [];
    if (!Array.isArray(destination_ids) || destination_ids.length === 0) return [];

    return await AccountCoverageModel.find({
        account_id: { $in: account_ids },
        destination_id: { $in: destination_ids },
        is_active: true,
    }).session(options.session || null);
}

async function upsertCoverage({ account_id, destination_id, can_ship_from, can_deliver_to }) {
    return await AccountCoverageModel.findOneAndUpdate(
        { account_id, destination_id },
        {
            $set: {
                can_ship_from,
                can_deliver_to,
                is_active: true,
            },
        },
        { upsert: true, returnDocument: 'after' }
    );
}

async function deactivateMissingRows({ account_id, keepDestinationIds }) {
    const query = {
        account_id,
        is_active: true,
    };

    if (keepDestinationIds.length > 0) {
        query.destination_id = { $nin: keepDestinationIds };
    }

    return await AccountCoverageModel.updateMany(query, {
        $set: { is_active: false },
    });
}

module.exports = {
    findAll,
    findByAccountAndDestination,
    findActiveByAccountIdsAndDestinations,
    upsertCoverage,
    deactivateMissingRows,
};
