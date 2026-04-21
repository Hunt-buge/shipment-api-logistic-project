const accountCoverageService = require('./account_coverage.service');
const { messageKeys } = require('../../config/messageKeys');
const { mapReadableMessage } = require('../../utils/responseMessages');

function formatRow(row) {
    return {
        id: row._id,
        account_id: row.account_id,
        destination_id: row.destination_id,
        can_ship_from: row.can_ship_from,
        can_deliver_to: row.can_deliver_to,
        is_active: row.is_active,
    };
}

async function listCoverage(req, res) {
    try {
        const { account_id, include_inactive } = req.query;

        const rows = await accountCoverageService.listCoverage({
            account_id,
            include_inactive: include_inactive === 'true',
        });

        return res.status(200).json({
            message_key: messageKeys.success.accountCoverageFetched,
            message: mapReadableMessage(messageKeys.success.accountCoverageFetched),
            data: rows.map(formatRow),
        });
    } catch (error) {
        return res.status(400).json({ message: error.message });
    }
}

async function syncCoverage(req, res) {
    try {
        const { account_id, ship_from_city_ids, deliver_to_city_ids } = req.body;

        const rows = await accountCoverageService.syncCoverage({
            account_id,
            ship_from_city_ids,
            deliver_to_city_ids,
        });

        return res.status(200).json({
            message_key: messageKeys.success.accountCoverageSynced,
            message: mapReadableMessage(messageKeys.success.accountCoverageSynced),
            data: rows.map(formatRow),
        });
    } catch (error) {
        const msg = error.message || '';

        if (msg === 'coverage_account_not_found') {
            return res.status(400).json({
                message_key: messageKeys.validation.accountNotFound,
                message: mapReadableMessage(messageKeys.validation.accountNotFound),
            });
        }

        if (msg === 'coverage_account_type_not_allowed') {
            return res.status(400).json({
                message_key: messageKeys.validation.coverageAccountTypeNotAllowed,
                message: mapReadableMessage(messageKeys.validation.coverageAccountTypeNotAllowed),
            });
        }

        if (msg.startsWith('coverage_destination_not_found:')) {
            return res.status(400).json({
                message_key: messageKeys.validation.coverageDestinationNotFound,
                message: mapReadableMessage(messageKeys.validation.coverageDestinationNotFound),
            });
        }

        if (msg.startsWith('coverage_destination_not_city:')) {
            return res.status(400).json({
                message_key: messageKeys.validation.coverageDestinationNotCity,
                message: mapReadableMessage(messageKeys.validation.coverageDestinationNotCity),
            });
        }

        if (msg.startsWith('coverage_destination_not_active:')) {
            return res.status(400).json({
                message_key: messageKeys.validation.coverageDestinationNotActive,
                message: mapReadableMessage(messageKeys.validation.coverageDestinationNotActive),
            });
        }

        if (msg === 'coverage_duplicate_ship_from_ids') {
            return res.status(400).json({
                message_key: messageKeys.validation.coverageDuplicateShipFromIds,
                message: mapReadableMessage(messageKeys.validation.coverageDuplicateShipFromIds),
            });
        }

        if (msg === 'coverage_duplicate_deliver_to_ids') {
            return res.status(400).json({
                message_key: messageKeys.validation.coverageDuplicateDeliverToIds,
                message: mapReadableMessage(messageKeys.validation.coverageDuplicateDeliverToIds),
            });
        }

        return res.status(400).json({ message: error.message });
    }
}

module.exports = {
    listCoverage,
    syncCoverage,
};
