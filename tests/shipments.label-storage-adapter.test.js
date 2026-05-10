const mockSend = jest.fn();
const mockGetSignedUrl = jest.fn();

jest.mock('@aws-sdk/client-s3', () => {
    class S3Client {
        constructor(config) {
            this.config = config;
        }

        send(command) {
            return mockSend(command);
        }
    }

    class PutObjectCommand {
        constructor(input) {
            this.input = input;
        }
    }

    class DeleteObjectCommand {
        constructor(input) {
            this.input = input;
        }
    }

    class HeadObjectCommand {
        constructor(input) {
            this.input = input;
        }
    }

    class GetObjectCommand {
        constructor(input) {
            this.input = input;
        }
    }

    return {
        S3Client,
        PutObjectCommand,
        DeleteObjectCommand,
        HeadObjectCommand,
        GetObjectCommand,
    };
});

jest.mock('@aws-sdk/s3-request-presigner', () => ({
    getSignedUrl: (...args) => mockGetSignedUrl(...args),
}));

function resetStorageEnv(overrides = {}) {
    delete process.env.LABEL_STORAGE_S3_BUCKET;
    delete process.env.LABEL_STORAGE_S3_REGION;
    delete process.env.AWS_REGION;
    delete process.env.AWS_ACCESS_KEY_ID;
    delete process.env.AWS_SECRET_ACCESS_KEY;
    delete process.env.LABEL_STORAGE_S3_SIGNED_URL_TTL_SECONDS;
    Object.assign(process.env, overrides);
}

function loadS3Storage(env = {}) {
    jest.resetModules();
    resetStorageEnv(env);
    return require('../src/modules/shipments/label/storage/s3LabelStorage');
}

describe('s3LabelStorage', () => {
    beforeEach(() => {
        mockSend.mockReset();
        mockGetSignedUrl.mockReset();
    });

    it('uploads PDFs to a private bucket and returns a signed read URL', async () => {
        const storage = loadS3Storage({
            LABEL_STORAGE_S3_BUCKET: 'private-labels',
            LABEL_STORAGE_S3_REGION: 'eu-central-1',
            LABEL_STORAGE_S3_SIGNED_URL_TTL_SECONDS: '900',
        });
        mockSend.mockResolvedValueOnce({});
        mockGetSignedUrl.mockResolvedValueOnce('https://signed.example.test/pdf');

        const result = await storage.putPdf(
            Buffer.from('pdf'),
            'shipments/TRK/v1/TRK-shipment.pdf'
        );

        expect(mockSend).toHaveBeenCalledTimes(1);
        expect(mockSend.mock.calls[0][0].input).toEqual({
            Bucket: 'private-labels',
            Key: 'shipments/TRK/v1/TRK-shipment.pdf',
            Body: Buffer.from('pdf'),
            ContentType: 'application/pdf',
        });
        expect(mockGetSignedUrl).toHaveBeenCalledTimes(1);
        expect(mockGetSignedUrl.mock.calls[0][1].input).toEqual({
            Bucket: 'private-labels',
            Key: 'shipments/TRK/v1/TRK-shipment.pdf',
        });
        expect(mockGetSignedUrl.mock.calls[0][2]).toEqual({ expiresIn: 900 });
        expect(result).toEqual({
            storage_key: 'shipments/TRK/v1/TRK-shipment.pdf',
            label_url: 'https://signed.example.test/pdf',
        });
    });

    it('generates signed object URLs with the default TTL when config is invalid', async () => {
        const storage = loadS3Storage({
            LABEL_STORAGE_S3_BUCKET: 'private-labels',
            LABEL_STORAGE_S3_SIGNED_URL_TTL_SECONDS: 'not-a-number',
        });
        mockGetSignedUrl.mockResolvedValueOnce('https://signed.example.test/default');

        await expect(storage.getObjectUrl('shipments/TRK/v1/TRK-shipment.pdf'))
            .resolves.toBe('https://signed.example.test/default');

        expect(mockGetSignedUrl.mock.calls[0][2]).toEqual({ expiresIn: 3600 });
    });

    it('fails safely when S3 bucket config is missing', async () => {
        const storage = loadS3Storage();

        await expect(storage.putPdf(Buffer.from('pdf'), 'labels/a.pdf'))
            .rejects.toThrow('shipment_label_storage_failed');
        await expect(storage.getObjectUrl('labels/a.pdf'))
            .rejects.toThrow('shipment_label_storage_failed');
        await expect(storage.objectExists('labels/a.pdf')).resolves.toBe(false);
        await expect(storage.deleteObject('labels/a.pdf')).resolves.toBeUndefined();
    });
});
