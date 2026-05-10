const localLabelStorage = require('./localLabelStorage');
const s3LabelStorage = require('./s3LabelStorage');

function resolveDriver() {
    return (process.env.LABEL_STORAGE_DRIVER || 'local').toLowerCase();
}

function getStorageDriver() {
    const driver = resolveDriver();
    if (driver === 's3') {
        return s3LabelStorage;
    }
    return localLabelStorage;
}

async function putPdf(buffer, key) {
    const storage = getStorageDriver();
    return storage.putPdf(buffer, key);
}

async function putPreview(buffer, key) {
    const storage = getStorageDriver();
    return storage.putPreview(buffer, key);
}

async function getObjectUrl(key) {
    const storage = getStorageDriver();
    return storage.getObjectUrl(key);
}

async function objectExists(key) {
    const storage = getStorageDriver();
    return storage.objectExists(key);
}

async function deleteObject(key) {
    const storage = getStorageDriver();
    return storage.deleteObject(key);
}

module.exports = {
    putPdf,
    putPreview,
    getObjectUrl,
    objectExists,
    deleteObject,
};
