require('dotenv').config();

const fs = require('fs/promises');
const path = require('path');
const mongoose = require('mongoose');

const CONFIRMATION_VALUE = 'shanoo_dev';

const SHIPMENT_OWNED_COLLECTIONS = [
    'shipment_labels',
    'shipment_label_versions',
    'shipment_label_locks',
    'shipment_packages',
    'shipment_events',
    'shipment_transfer_logs',
    'delivery_runs',
    'shipments',
];

function isExecuteMode() {
    return process.argv.includes('--execute');
}

function isDryRunMode() {
    return !isExecuteMode();
}

async function countCollections(db, collectionNames) {
    const existingCollections = await db.listCollections({}, { nameOnly: true }).toArray();
    const existingCollectionNames = new Set(existingCollections.map((collection) => collection.name));
    const counts = {};

    for (const name of collectionNames) {
        counts[name] = existingCollectionNames.has(name)
            ? await db.collection(name).countDocuments({})
            : 'missing';
    }

    return {
        counts,
        existingCollectionNames,
    };
}

async function resetShipmentData() {
    const mongoUri = process.env.MONGO_URI;
    const confirmedDatabase = process.env.CONFIRM_RESET_SHIPMENTS_DATA;
    const execute = isExecuteMode();

    if (!mongoUri) {
        throw new Error('MONGO_URI is not defined');
    }

    if (execute && confirmedDatabase !== CONFIRMATION_VALUE) {
        throw new Error(`Refusing reset without CONFIRM_RESET_SHIPMENTS_DATA=${CONFIRMATION_VALUE}`);
    }

    await mongoose.connect(mongoUri);
    const db = mongoose.connection.db;

    if (db.databaseName !== CONFIRMATION_VALUE) {
        throw new Error(`Refusing to reset non-dev database: ${db.databaseName}`);
    }

    const { counts: before, existingCollectionNames } = await countCollections(
        db,
        SHIPMENT_OWNED_COLLECTIONS
    );

    console.log(isDryRunMode() ? 'DRY RUN - no data deleted' : 'EXECUTE - deleting shipment-owned data');
    console.log('DATABASE', db.databaseName);
    console.log('BEFORE', JSON.stringify(before, null, 2));

    if (execute) {
        for (const name of SHIPMENT_OWNED_COLLECTIONS) {
            if (existingCollectionNames.has(name)) {
                await db.collection(name).deleteMany({});
            }
        }
    }

    const { counts: after } = await countCollections(db, SHIPMENT_OWNED_COLLECTIONS);
    console.log('AFTER', JSON.stringify(after, null, 2));

    if (execute && (process.env.LABEL_STORAGE_DRIVER || 'local').toLowerCase() === 'local') {
        const root = process.env.LABEL_STORAGE_LOCAL_ROOT || path.join(process.cwd(), 'storage', 'labels');
        const shipmentLabelDir = path.join(root, 'shipments');
        await fs.rm(shipmentLabelDir, { recursive: true, force: true });
        console.log('Deleted local shipment label dir:', shipmentLabelDir);
    }
}

resetShipmentData()
    .catch((error) => {
        console.error(error.message);
        process.exitCode = 1;
    })
    .finally(async () => {
        await mongoose.disconnect();
    });
