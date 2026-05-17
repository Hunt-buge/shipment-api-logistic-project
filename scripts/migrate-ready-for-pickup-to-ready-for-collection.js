require('dotenv').config();
const mongoose = require('mongoose');

// One-time cleanup for last-mile shipments persisted with
// current_status: 'ready_for_pickup'. The canonical persisted last-mile
// collection status is `ready_for_collection`; `ready_for_pickup` is no
// longer a member of SHIPMENT_STATUSES and is not recognized by any
// runtime path. Shipments still carrying `current_status:
// 'ready_for_pickup'` are non-actionable (confirm_collection, receive,
// report_delivered, workspace bucketing, and timeline all key off
// `ready_for_collection`); this script converts those rows. It is the
// only place that reads the old `ready_for_pickup` token, and only to
// convert it; no request or runtime code accepts both statuses.

const EXPECTED_CONFIRMATION = 'shanoo_migrate_ready_for_pickup_to_ready_for_collection';
const CONFIRMATION_ENV = 'CONFIRM_MIGRATE_READY_FOR_PICKUP_TO_READY_FOR_COLLECTION';

// Pure runner. `model` must expose `countDocuments(filter)` and
// `updateMany(filter, update, options)`. Dry-run by default: it never
// calls `updateMany` unless `execute` is true. Execute mode fails
// closed unless `confirmation` exactly matches EXPECTED_CONFIRMATION.
// The update sets only `current_status` and passes `timestamps: false`
// so `updated_at` is not rewritten by a bulk data-correction pass.
async function runMigration({ model, execute = false, confirmation = null, logger = console } = {}) {
    if (!model) {
        throw new Error('runMigration requires a model');
    }
    if (execute && confirmation !== EXPECTED_CONFIRMATION) {
        throw new Error(
            `Execute mode requires ${CONFIRMATION_ENV}=${EXPECTED_CONFIRMATION} (confirmation mismatch)`,
        );
    }

    const filter = { current_status: 'ready_for_pickup' };
    const update = { $set: { current_status: 'ready_for_collection' } };

    const totalReadyForPickupBefore = await model.countDocuments({ current_status: 'ready_for_pickup' });
    const totalReadyForCollectionBefore = await model.countDocuments({ current_status: 'ready_for_collection' });
    const matched = totalReadyForPickupBefore;

    logger.log(`[migrate ready_for_pickup->ready_for_collection] mode: ${execute ? 'EXECUTE' : 'DRY-RUN'}`);
    logger.log(`[migrate ready_for_pickup->ready_for_collection] before: ready_for_pickup=${totalReadyForPickupBefore} ready_for_collection=${totalReadyForCollectionBefore}`);
    logger.log(`[migrate ready_for_pickup->ready_for_collection] matched (current_status=ready_for_pickup): ${matched}`);

    let modified = 0;
    if (execute) {
        const result = await model.updateMany(filter, update, { timestamps: false });
        modified = (result && (result.modifiedCount ?? result.nModified)) || 0;
        const totalReadyForPickupAfter = await model.countDocuments({ current_status: 'ready_for_pickup' });
        const totalReadyForCollectionAfter = await model.countDocuments({ current_status: 'ready_for_collection' });
        logger.log(`[migrate ready_for_pickup->ready_for_collection] modified: ${modified}`);
        logger.log(`[migrate ready_for_pickup->ready_for_collection] after: ready_for_pickup=${totalReadyForPickupAfter} ready_for_collection=${totalReadyForCollectionAfter}`);
    } else {
        logger.log('[migrate ready_for_pickup->ready_for_collection] dry-run: no documents modified (pass --execute to apply)');
    }

    return {
        execute,
        matched,
        modified,
        totalReadyForPickupBefore,
        totalReadyForCollectionBefore,
    };
}

async function main() {
    const mongoUri = process.env.MONGO_URI;
    if (!mongoUri) {
        throw new Error('MONGO_URI is not defined');
    }

    const execute = process.argv.includes('--execute');
    const confirmation = process.env[CONFIRMATION_ENV] || null;

    if (execute && confirmation !== EXPECTED_CONFIRMATION) {
        throw new Error(
            `Execute mode requires ${CONFIRMATION_ENV}=${EXPECTED_CONFIRMATION}`,
        );
    }

    await mongoose.connect(mongoUri);
    try {
        const ShipmentsModel = require('../src/modules/shipments/shipments.model');
        await runMigration({ model: ShipmentsModel, execute, confirmation });
    } finally {
        await mongoose.disconnect();
    }
}

if (require.main === module) {
    main().catch((error) => {
        console.error(error.message);
        process.exitCode = 1;
    });
}

module.exports = {
    EXPECTED_CONFIRMATION,
    CONFIRMATION_ENV,
    runMigration,
};
