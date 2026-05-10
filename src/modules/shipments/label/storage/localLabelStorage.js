const fs = require('fs/promises');
const path = require('path');

const LABEL_STORAGE_ROOT = process.env.LABEL_STORAGE_LOCAL_ROOT || path.join(process.cwd(), 'storage', 'labels');
const PORT = process.env.PORT || 3000;
const LABEL_PUBLIC_BASE_URL = process.env.LABEL_PUBLIC_BASE_URL;

function getBaseUrl() {
    return (LABEL_PUBLIC_BASE_URL || `http://localhost:${PORT}`).replace(/\/$/, '');
}

function getObjectUrl(key) {
    return `${getBaseUrl()}/labels/${key.replace(/\\/g, '/')}`;
}

async function putPdf(buffer, key) {
    const normalizedKey = key.replace(/\\/g, '/');
    const outputPath = path.join(LABEL_STORAGE_ROOT, normalizedKey);
    await fs.mkdir(path.dirname(outputPath), { recursive: true });
    await fs.writeFile(outputPath, buffer);

    return {
        storage_key: normalizedKey,
        label_url: getObjectUrl(normalizedKey),
    };
}

async function putPreview(buffer, key) {
    const normalizedKey = key.replace(/\\/g, '/');
    const outputPath = path.join(LABEL_STORAGE_ROOT, normalizedKey);
    await fs.mkdir(path.dirname(outputPath), { recursive: true });
    await fs.writeFile(outputPath, buffer);

    return {
        storage_key: normalizedKey,
        preview_url: getObjectUrl(normalizedKey),
    };
}

async function objectExists(key) {
    try {
        await fs.access(path.join(LABEL_STORAGE_ROOT, key.replace(/\\/g, '/')));
        return true;
    } catch {
        return false;
    }
}

async function deleteObject(key) {
    const outputPath = path.join(LABEL_STORAGE_ROOT, key.replace(/\\/g, '/'));
    await fs.rm(outputPath, { force: true });
}

module.exports = {
    putPdf,
    putPreview,
    getObjectUrl,
    objectExists,
    deleteObject,
    LABEL_STORAGE_ROOT,
};
