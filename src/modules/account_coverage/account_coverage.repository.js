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
    upsertCoverage,
    deactivateMissingRows,
};
