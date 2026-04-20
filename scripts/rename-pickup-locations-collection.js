require('dotenv').config();
const mongoose = require('mongoose');

async function renameCollection() {
    const mongoUri = process.env.MONGO_URI;

    if (!mongoUri) {
        throw new Error('MONGO_URI is not defined');
    }

    await mongoose.connect(mongoUri);

    const db = mongoose.connection.db;
    const collections = await db.listCollections({}, { nameOnly: true }).toArray();
    const collectionNames = new Set(collections.map((collection) => collection.name));

    const sourceName = 'pickup_locations';
    const targetName = 'locations';

    if (!collectionNames.has(sourceName) && collectionNames.has(targetName)) {
        console.log('Collection rename already applied.');
        return;
    }

    if (!collectionNames.has(sourceName)) {
        throw new Error('Source collection pickup_locations does not exist.');
    }

    if (collectionNames.has(targetName)) {
        throw new Error('Target collection locations already exists. Rename is operationally blocked.');
    }

    await db.collection(sourceName).rename(targetName);
    console.log('Renamed collection pickup_locations -> locations');
}

renameCollection()
    .catch((error) => {
        console.error(error.message);
        process.exitCode = 1;
    })
    .finally(async () => {
        await mongoose.disconnect();
    });