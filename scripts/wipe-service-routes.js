require('dotenv').config();

const mongoose = require('mongoose');

const COLLECTION_NAME = 'service_routes';
const CONFIRMATION_ENV = 'CONFIRM_WIPE_SERVICE_ROUTES';
const DATABASE_CONFIRMATION_ENV = 'CONFIRM_WIPE_SERVICE_ROUTES_DATABASE';
const EXPECTED_CONFIRMATION = 'wipe_service_routes';

function isExecuteMode(argv = process.argv) {
    return argv.includes('--execute');
}

function redactMongoUri(uri) {
    return uri.replace(/(mongodb(?:\+srv)?:\/\/)([^@/]+)@/i, '$1<credentials>@');
}

async function runWipe({ db, execute = false, confirmation = null, databaseConfirmation = null, logger = console } = {}) {
    if (!db) {
        throw new Error('runWipe requires a db handle');
    }

    const databaseName = db.databaseName;
    if (execute && confirmation !== EXPECTED_CONFIRMATION) {
        throw new Error(
            `Execute mode requires ${CONFIRMATION_ENV}=${EXPECTED_CONFIRMATION}`,
        );
    }
    if (execute && databaseConfirmation !== databaseName) {
        throw new Error(
            `Execute mode requires ${DATABASE_CONFIRMATION_ENV}=${databaseName}`,
        );
    }

    const existingCollections = await db.listCollections({}, { nameOnly: true }).toArray();
    const exists = existingCollections.some((collection) => collection.name === COLLECTION_NAME);
    const before = exists ? await db.collection(COLLECTION_NAME).countDocuments({}) : 'missing';

    logger.log(`[wipe service_routes] mode: ${execute ? 'EXECUTE' : 'DRY-RUN'}`);
    logger.log(`[wipe service_routes] database: ${databaseName}`);
    logger.log(`[wipe service_routes] before: ${COLLECTION_NAME}=${before}`);

    let deleted = 0;
    if (execute && exists) {
        const result = await db.collection(COLLECTION_NAME).deleteMany({});
        deleted = result.deletedCount || 0;
    } else if (!execute) {
        logger.log('[wipe service_routes] dry-run: no documents deleted (pass --execute to apply)');
    }

    const after = exists ? await db.collection(COLLECTION_NAME).countDocuments({}) : 'missing';
    logger.log(`[wipe service_routes] deleted: ${deleted}`);
    logger.log(`[wipe service_routes] after: ${COLLECTION_NAME}=${after}`);

    return {
        execute,
        databaseName,
        before,
        after,
        deleted,
    };
}

async function main() {
    const mongoUri = process.env.MONGO_URI;
    if (!mongoUri) {
        throw new Error('MONGO_URI is not defined');
    }

    const execute = isExecuteMode();
    console.log(`[wipe service_routes] uri: ${redactMongoUri(mongoUri)}`);

    await mongoose.connect(mongoUri);
    try {
        await runWipe({
            db: mongoose.connection.db,
            execute,
            confirmation: process.env[CONFIRMATION_ENV] || null,
            databaseConfirmation: process.env[DATABASE_CONFIRMATION_ENV] || null,
        });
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
    COLLECTION_NAME,
    CONFIRMATION_ENV,
    DATABASE_CONFIRMATION_ENV,
    EXPECTED_CONFIRMATION,
    isExecuteMode,
    redactMongoUri,
    runWipe,
};
