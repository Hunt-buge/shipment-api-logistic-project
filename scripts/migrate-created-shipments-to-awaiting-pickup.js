require('dotenv').config();
const mongoose = require('mongoose');

// One-time cleanup for pre-pickup shipments persisted with
// current_status: 'created'. Shipment creation persists the first-mile
// operational status `awaiting_pickup`; `created` is the birth/timeline
// event only and is not pickup-eligible in any runtime path. Shipments
// still carrying `current_status: 'created'` are non-actionable; this
// script converts those rows to `awaiting_pickup`. It is the only place
// that reads `created` rows for conversion; no request or runtime code
// accepts both statuses.

const EXPECTED_CONFIRMATION = 'shanoo_migrate_created_to_awaiting_pickup';
const CONFIRMATION_ENV = 'CONFIRM_MIGRATE_CREATED_TO_AWAITING_PICKUP';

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

    const filter = { current_status: 'created' };
    const update = { $set: { current_status: 'awaiting_pickup' } };

    const totalCreatedBefore = await model.countDocuments({ current_status: 'created' });
    const totalAwaitingPickupBefore = await model.countDocuments({ current_status: 'awaiting_pickup' });
    const matched = totalCreatedBefore;

    logger.log(`[migrate created->awaiting_pickup] mode: ${execute ? 'EXECUTE' : 'DRY-RUN'}`);
    logger.log(`[migrate created->awaiting_pickup] before: created=${totalCreatedBefore} awaiting_pickup=${totalAwaitingPickupBefore}`);
    logger.log(`[migrate created->awaiting_pickup] matched (current_status=created): ${matched}`);

    let modified = 0;
    if (execute) {
        const result = await model.updateMany(filter, update, { timestamps: false });
        modified = (result && (result.modifiedCount ?? result.nModified)) || 0;
        const totalCreatedAfter = await model.countDocuments({ current_status: 'created' });
        const totalAwaitingPickupAfter = await model.countDocuments({ current_status: 'awaiting_pickup' });
        logger.log(`[migrate created->awaiting_pickup] modified: ${modified}`);
        logger.log(`[migrate created->awaiting_pickup] after: created=${totalCreatedAfter} awaiting_pickup=${totalAwaitingPickupAfter}`);
    } else {
        logger.log('[migrate created->awaiting_pickup] dry-run: no documents modified (pass --execute to apply)');
    }

    return {
        execute,
        matched,
        modified,
        totalCreatedBefore,
        totalAwaitingPickupBefore,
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
