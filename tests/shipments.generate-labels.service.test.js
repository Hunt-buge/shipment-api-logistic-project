jest.mock('mongoose', () => ({
    isValidObjectId: jest.fn(() => true),
    startSession: jest.fn(),
}));

jest.mock('../src/modules/shipments/shipments.repository', () => ({
    findById: jest.fn(),
}));

jest.mock('../src/modules/shipment_packages/shipment_packages.repository', () => ({
    findByShipmentId: jest.fn(),
}));

jest.mock('../src/modules/shipment_labels/shipment_labels.repository', () => ({}));
jest.mock('../src/modules/accounts/accounts.service', () => ({}));
jest.mock('../src/modules/destinations/destinations.repository', () => ({}));
jest.mock('../src/modules/package_types/package_types.service', () => ({}));
jest.mock('../src/modules/locations/locations.service', () => ({}));
jest.mock('../src/modules/account_coverage/account_coverage.repository', () => ({}));
jest.mock('../src/modules/shipments/label/helpers/labelTemplateData', () => ({}));
jest.mock('../src/modules/shipments/label/helpers/barcode', () => ({}));
jest.mock('../src/modules/shipments/label/helpers/qrcode', () => ({}));
jest.mock('../src/modules/shipments/label/builders/buildShipmentLabelHtml', () => ({}));
jest.mock('../src/modules/shipments/label/renderers/renderShipmentLabel', () => ({}));
jest.mock('../src/modules/shipments/label/storage/labelStorageAdapter', () => ({}));

jest.mock('../src/modules/shipments/label/locks/shipment_label_lock.repository', () => ({
    acquireLock: jest.fn(),
    releaseLock: jest.fn(),
}));

const shipmentsService = require('../src/modules/shipments/shipments.service');
const shipmentsRepository = require('../src/modules/shipments/shipments.repository');
const shipmentPackagesRepository = require('../src/modules/shipment_packages/shipment_packages.repository');
const labelLockRepository = require('../src/modules/shipments/label/locks/shipment_label_lock.repository');

describe('shipments.service.generateLabels', () => {
    const shipmentId = '507f1f77bcf86cd799439100';
    const generated_by = '507f1f77bcf86cd799439011';
    const activeAccount = { _id: '507f1f77bcf86cd799439099' };

    beforeEach(() => {
        jest.clearAllMocks();
        labelLockRepository.acquireLock.mockResolvedValue(true);
        labelLockRepository.releaseLock.mockResolvedValue(true);
    });

    it('rejects cancelled shipments', async () => {
        shipmentsRepository.findById.mockResolvedValue({
            _id: shipmentId,
            logistics_account_id: activeAccount._id,
            status: 'cancelled',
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

    it('rejects shipments outside the active logistics account context', async () => {
        shipmentsRepository.findById.mockResolvedValue({
            _id: shipmentId,
            logistics_account_id: '507f1f77bcf86cd7994390aa',
            status: 'created',
            package_count: 1,
        });

        await expect(
            shipmentsService.generateLabels(shipmentId, { regenerate: false, generated_by, account: activeAccount })
        ).rejects.toThrow('shipment_logistics_account_context_mismatch');

        expect(shipmentPackagesRepository.findByShipmentId).not.toHaveBeenCalled();
        expect(labelLockRepository.releaseLock).toHaveBeenCalled();
    });
});
