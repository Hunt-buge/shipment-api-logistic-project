// Mock mongoose with the minimum surface needed for the generate-labels
// service path (isValidObjectId / startSession) PLUS the schema surface that
// shipment_events.model.js + shipments.model.js need to load when
// shipments.service.js requires them transitively. The fake `Schema` is a
// no-op constructor that only needs to support the chained-method calls
// used at module load time (`.path(...).validate(...)`, `.index(...)`,
// `.indexes()`); none of these are exercised at runtime in this test.
jest.mock('mongoose', () => {
    function Schema() {
        return {
            path: () => ({ validate: () => undefined, schema: { paths: {}, path: () => ({ enumValues: [] }) }, enumValues: [] }),
            index: () => undefined,
            indexes: () => [],
            options: {},
            paths: {},
        };
    }
    Schema.Types = {
        ObjectId: 'ObjectId',
        Mixed: 'Mixed',
    };

    return {
        Schema,
        model: jest.fn(() => ({
            schema: {
                paths: {},
                path: () => ({ enumValues: [] }),
                indexes: () => [],
            },
            collection: { name: 'shipment_events' },
            create: jest.fn(),
            find: jest.fn(),
            findOne: jest.fn(),
            findById: jest.fn(),
            findByIdAndUpdate: jest.fn(),
            countDocuments: jest.fn(),
        })),
        isValidObjectId: jest.fn(() => true),
        startSession: jest.fn(),
    };
});

jest.mock('../src/modules/shipments/shipments.repository', () => ({
    findById: jest.fn(),
}));

jest.mock('../src/modules/shipment_packages/shipment_packages.repository', () => ({
    findByShipmentId: jest.fn(),
}));

jest.mock('../src/modules/shipment_labels/shipment_labels.repository', () => ({
    findActiveByShipmentId: jest.fn(),
    allocateNextVersion: jest.fn(),
    deactivateActiveByShipmentId: jest.fn(),
    insertManyForVersion: jest.fn(),
    countByShipmentIdAndVersion: jest.fn(),
    findByShipmentIdAndVersion: jest.fn(),
}));
jest.mock('../src/modules/accounts/accounts.service', () => ({}));
jest.mock('../src/modules/destinations/destinations.repository', () => ({
    findById: jest.fn(),
}));
jest.mock('../src/modules/package_types/package_types.service', () => ({}));
jest.mock('../src/modules/locations/locations.service', () => ({}));
jest.mock('../src/modules/account_coverage/account_coverage.repository', () => ({}));
jest.mock('../src/modules/shipments/label/helpers/labelTemplateData', () => ({
    buildShipmentLabelTemplateData: jest.fn(),
}));
jest.mock('../src/modules/shipments/label/helpers/barcode', () => ({
    generateCode128Svg: jest.fn(),
}));
jest.mock('../src/modules/shipments/label/helpers/qrcode', () => ({
    generateQrCodeSvg: jest.fn(),
}));
jest.mock('../src/modules/shipments/label/builders/buildShipmentLabelHtml', () => ({
    buildShipmentLabelHtml: jest.fn(),
}));
jest.mock('../src/modules/shipments/label/renderers/renderShipmentLabel', () => ({
    renderShipmentLabel: jest.fn(),
}));
jest.mock('../src/modules/shipments/label/storage/labelStorageAdapter', () => ({
    putPdf: jest.fn(),
    putPreview: jest.fn(),
    deleteObject: jest.fn(),
    objectExists: jest.fn(),
    getObjectUrl: jest.fn(),
}));

jest.mock('../src/modules/shipments/label/locks/shipment_label_lock.repository', () => ({
    acquireLock: jest.fn(),
    extendLock: jest.fn(),
    assertLockOwned: jest.fn(),
    releaseLock: jest.fn(),
}));

const mongoose = require('mongoose');
const shipmentsService = require('../src/modules/shipments/shipments.service');
const shipmentsRepository = require('../src/modules/shipments/shipments.repository');
const shipmentPackagesRepository = require('../src/modules/shipment_packages/shipment_packages.repository');
const shipmentLabelsRepository = require('../src/modules/shipment_labels/shipment_labels.repository');
const destinationsRepository = require('../src/modules/destinations/destinations.repository');
const { buildShipmentLabelTemplateData } = require('../src/modules/shipments/label/helpers/labelTemplateData');
const { generateCode128Svg } = require('../src/modules/shipments/label/helpers/barcode');
const { generateQrCodeSvg } = require('../src/modules/shipments/label/helpers/qrcode');
const { buildShipmentLabelHtml } = require('../src/modules/shipments/label/builders/buildShipmentLabelHtml');
const { renderShipmentLabel } = require('../src/modules/shipments/label/renderers/renderShipmentLabel');
const labelStorageAdapter = require('../src/modules/shipments/label/storage/labelStorageAdapter');
const labelLockRepository = require('../src/modules/shipments/label/locks/shipment_label_lock.repository');

describe.skip('shipments.service.generateLabels (Phase 7 label flow alignment)', () => {
    const shipmentId = '507f1f77bcf86cd799439100';
    const generated_by = '507f1f77bcf86cd799439011';
    const activeAccount = { _id: '507f1f77bcf86cd799439099' };

    beforeEach(() => {
        jest.clearAllMocks();
        labelLockRepository.acquireLock.mockResolvedValue(true);
        labelLockRepository.extendLock.mockResolvedValue(true);
        labelLockRepository.assertLockOwned.mockResolvedValue(true);
        labelLockRepository.releaseLock.mockResolvedValue(true);

        mongoose.startSession.mockResolvedValue({
            withTransaction: async (callback) => callback(),
            endSession: jest.fn(),
        });
    });

    it('rejects cancelled shipments', async () => {
        shipmentsRepository.findById.mockResolvedValue({
            _id: shipmentId,
            planned_account_id: activeAccount._id,
            current_status: 'cancelled',
            package_count: 1,
        });

        await expect(
            shipmentsService.generateLabels(shipmentId, { regenerate: false, generated_by, account: activeAccount })
        ).rejects.toThrow('shipment_labels_cancelled_not_allowed');

        expect(shipmentPackagesRepository.findByShipmentId).not.toHaveBeenCalled();
        expect(labelLockRepository.releaseLock).toHaveBeenCalled();
    });

    it('rejects package_indices in v1', async () => {
        await expect(
            shipmentsService.generateLabels(shipmentId, { regenerate: false, generated_by, package_indices: [1] })
        ).rejects.toThrow('shipment_labels_package_indices_not_supported');

        expect(labelLockRepository.acquireLock).not.toHaveBeenCalled();
    });

    it('rejects shipments outside the active planned account context', async () => {
        shipmentsRepository.findById.mockResolvedValue({
            _id: shipmentId,
            planned_account_id: '507f1f77bcf86cd7994390aa',
            current_status: 'created',
            package_count: 1,
        });

        await expect(
            shipmentsService.generateLabels(shipmentId, { regenerate: false, generated_by, account: activeAccount })
        ).rejects.toThrow('shipment_planned_account_context_mismatch');

        expect(shipmentPackagesRepository.findByShipmentId).not.toHaveBeenCalled();
        expect(labelLockRepository.releaseLock).toHaveBeenCalled();
    });

    it('keeps label generation successful when preview upload fails', async () => {
        const consoleErrorSpy = jest.spyOn(console, 'error').mockImplementation(() => { });

        shipmentsRepository.findById.mockResolvedValue({
            _id: shipmentId,
            tracking_id: 'TRK-1001',
            planned_account_id: activeAccount._id,
            current_status: 'created',
            package_count: 1,
            from_city_id: 'from-city',
            to_city_id: 'to-city',
        });
        shipmentPackagesRepository.findByShipmentId.mockResolvedValue([
            {
                _id: 'pkg-1',
                package_tracking_id: 'TRK-1001-01',
                package_index: 1,
            },
        ]);
        shipmentLabelsRepository.findActiveByShipmentId.mockResolvedValue([]);
        shipmentLabelsRepository.allocateNextVersion.mockResolvedValue(2);
        shipmentLabelsRepository.deactivateActiveByShipmentId.mockResolvedValue(undefined);
        shipmentLabelsRepository.insertManyForVersion.mockResolvedValue(undefined);
        shipmentLabelsRepository.countByShipmentIdAndVersion.mockResolvedValue(1);
        shipmentLabelsRepository.findByShipmentIdAndVersion.mockResolvedValue([
            {
                package_index: 1,
                package_tracking_id: 'TRK-1001-01',
                label_url: 'https://example.test/labels/TRK-1001-shipment.pdf',
            },
        ]);
        destinationsRepository.findById.mockResolvedValue({ name: 'City' });
        buildShipmentLabelTemplateData.mockReturnValue({ shipment_id: shipmentId });
        generateCode128Svg.mockReturnValue('<svg>barcode</svg>');
        generateQrCodeSvg.mockReturnValue('<svg>qr</svg>');
        buildShipmentLabelHtml.mockResolvedValue(`<!DOCTYPE html>
<html lang="ar">
<head>
    <style>.label-wrapper { width: 100mm; height: 150mm; }</style>
</head>
<body>
    <div class="label-wrapper">Label</div>
</body>
</html>`);
        renderShipmentLabel.mockResolvedValue({
            pdfBuffer: Buffer.from('pdf-buffer'),
            previewBuffer: Buffer.from('preview-buffer'),
        });
        labelStorageAdapter.putPdf.mockResolvedValue({
            storage_key: 'shipments/TRK-1001/v2/TRK-1001-shipment.pdf',
            label_url: 'https://example.test/labels/TRK-1001-shipment.pdf',
        });
        labelStorageAdapter.putPreview.mockRejectedValue(new Error('preview_upload_failed'));

        await expect(
            shipmentsService.generateLabels(shipmentId, { regenerate: true, generated_by, account: activeAccount })
        ).resolves.toEqual(
            expect.objectContaining({
                version: 2,
                shipment_label_url: 'https://example.test/labels/TRK-1001-shipment.pdf',
                shipment_label_preview_url: null,
            })
        );

        expect(labelStorageAdapter.putPdf).toHaveBeenCalledTimes(1);
        expect(labelStorageAdapter.putPreview).toHaveBeenCalledTimes(1);
        expect(labelStorageAdapter.deleteObject).not.toHaveBeenCalled();
        expect(consoleErrorSpy).toHaveBeenCalledWith(
            '[LABEL_PREVIEW_STORAGE_FAILED]',
            expect.objectContaining({
                error: 'preview_upload_failed',
            })
        );

        consoleErrorSpy.mockRestore();
    });
});
