const { S3Client, PutObjectCommand, DeleteObjectCommand, HeadObjectCommand, GetObjectCommand } = require('@aws-sdk/client-s3');
const { getSignedUrl } = require('@aws-sdk/s3-request-presigner');

const bucket = process.env.LABEL_STORAGE_S3_BUCKET;
const region = process.env.LABEL_STORAGE_S3_REGION || process.env.AWS_REGION || 'us-east-1';
const DEFAULT_SIGNED_URL_TTL_SECONDS = 3600;

const s3Client = new S3Client({
    region,
    credentials: process.env.AWS_ACCESS_KEY_ID && process.env.AWS_SECRET_ACCESS_KEY
        ? {
            accessKeyId: process.env.AWS_ACCESS_KEY_ID,
            secretAccessKey: process.env.AWS_SECRET_ACCESS_KEY,
        }
        : undefined,
});

function getSignedUrlTtlSeconds() {
    const parsed = Number(process.env.LABEL_STORAGE_S3_SIGNED_URL_TTL_SECONDS || DEFAULT_SIGNED_URL_TTL_SECONDS);
    if (!Number.isFinite(parsed) || parsed <= 0) {
        return DEFAULT_SIGNED_URL_TTL_SECONDS;
    }
    return Math.floor(parsed);
}

function assertBucketConfigured() {
    if (!bucket) {
        throw new Error('shipment_label_storage_failed');
    }
}

async function getObjectUrl(key) {
    assertBucketConfigured();
    return getSignedUrl(
        s3Client,
        new GetObjectCommand({
            Bucket: bucket,
            Key: key,
        }),
        { expiresIn: getSignedUrlTtlSeconds() }
    );
}

async function putPdf(buffer, key) {
    assertBucketConfigured();

    await s3Client.send(
        new PutObjectCommand({
            Bucket: bucket,
            Key: key,
            Body: buffer,
            ContentType: 'application/pdf',
        })
    );

    return {
        storage_key: key,
        label_url: await getObjectUrl(key),
    };
}

async function putPreview(buffer, key) {
    assertBucketConfigured();

    await s3Client.send(
        new PutObjectCommand({
            Bucket: bucket,
            Key: key,
            Body: buffer,
            ContentType: 'image/png',
        })
    );

    return {
        storage_key: key,
        preview_url: await getObjectUrl(key),
    };
}

async function objectExists(key) {
    if (!bucket) {
        return false;
    }

    try {
        await s3Client.send(
            new HeadObjectCommand({
                Bucket: bucket,
                Key: key,
            })
        );
        return true;
    } catch {
        return false;
    }
}

async function deleteObject(key) {
    if (!bucket) {
        return;
    }

    await s3Client.send(
        new DeleteObjectCommand({
            Bucket: bucket,
            Key: key,
        })
    );
}

module.exports = {
    putPdf,
    putPreview,
    getObjectUrl,
    objectExists,
    deleteObject,
};
