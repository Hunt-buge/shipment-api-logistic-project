jest.mock('../src/modules/shipments/shipments.repository', () => ({
    findById: jest.fn(),
    findByTrackingId: jest.fn(),
    listShipments: jest.fn(),
    existsByTrackingId: jest.fn(),
    createShipment: jest.fn(),
}));

jest.mock('../src/modules/shipment_packages/shipment_packages.repository', () => ({
    findByShipmentId: jest.fn(),
    createMany: jest.fn(),
}));

jest.mock('../src/modules/shipment_labels/shipment_labels.repository', () => ({}));
jest.mock('../src/modules/shipments/shipment_events.repository', () => ({
    createShipmentEvent: jest.fn(),
}));
jest.mock('../src/modules/accounts/accounts.service', () => ({
    getAccountById: jest.fn(),
}));
jest.mock('../src/modules/destinations/destinations.repository', () => ({
    findById: jest.fn(),
}));
jest.mock('../src/modules/package_types/package_types.service', () => ({
    getPackageTypeById: jest.fn(),
}));
jest.mock('../src/modules/locations/locations.service', () => ({
    getLocationById: jest.fn(),
}));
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
    releaseLock: jest.fn(),
}));

const shipmentsService = require('../src/modules/shipments/shipments.service');
const shipmentsRepository = require('../src/modules/shipments/shipments.repository');
const shipmentPackagesRepository = require('../src/modules/shipment_packages/shipment_packages.repository');
const destinationsRepository = require('../src/modules/destinations/destinations.repository');

describe('shipments.service read APIs Phase 3', () => {
    beforeEach(() => {
        jest.clearAllMocks();
        destinationsRepository.findById.mockReset();
    });

    it('getShipmentById returns null when shipment does not exist', async () => {
        shipmentsRepository.findById.mockResolvedValue(null);

        const result = await shipmentsService.getShipmentById('507f1f77bcf86cd799439030');

        expect(result).toBeNull();
        expect(shipmentPackagesRepository.findByShipmentId).not.toHaveBeenCalled();
    });

    it('getShipmentById returns shipment and packages when found', async () => {
        shipmentsRepository.findById.mockResolvedValue({
            _id: '507f1f77bcf86cd799439030',
            tracking_id: '123456789012',
            from_city_id: '507f1f77bcf86cd799439020',
            to_city_id: '507f1f77bcf86cd799439021',
        });
        shipmentPackagesRepository.findByShipmentId.mockResolvedValue([{ package_tracking_id: '123456789012-01', package_index: 1 }]);
        destinationsRepository.findById.mockImplementation(async (id) => {
            if (String(id) === '507f1f77bcf86cd799439020') {
                return { _id: id, name: 'Hama', name_ar: 'حماة' };
            }
            if (String(id) === '507f1f77bcf86cd799439021') {
                return { _id: id, name: 'Damascus', name_ar: 'دمشق' };
            }
            return null;
        });

        const result = await shipmentsService.getShipmentById('507f1f77bcf86cd799439030');

        expect(result.shipment).toEqual(expect.objectContaining({
            _id: '507f1f77bcf86cd799439030',
            tracking_id: '123456789012',
            from_city_id: '507f1f77bcf86cd799439020',
            to_city_id: '507f1f77bcf86cd799439021',
            from_city_name: 'Hama',
            from_city_name_ar: 'حماة',
            to_city_name: 'Damascus',
            to_city_name_ar: 'دمشق',
        }));
        expect(result.packages).toEqual([{ package_tracking_id: '123456789012-01', package_index: 1 }]);
        expect(shipmentPackagesRepository.findByShipmentId).toHaveBeenCalledWith('507f1f77bcf86cd799439030');
        expect(destinationsRepository.findById).toHaveBeenCalledTimes(2);
        expect(destinationsRepository.findById).toHaveBeenNthCalledWith(1, '507f1f77bcf86cd799439020');
        expect(destinationsRepository.findById).toHaveBeenNthCalledWith(2, '507f1f77bcf86cd799439021');
    });

    it('getShipmentById sets city names to null when destinations are not found', async () => {
        shipmentsRepository.findById.mockResolvedValue({
            _id: '507f1f77bcf86cd799439030',
            tracking_id: '123456789012',
            from_city_id: '507f1f77bcf86cd799439020',
            to_city_id: '507f1f77bcf86cd799439021',
        });
        shipmentPackagesRepository.findByShipmentId.mockResolvedValue([]);
        destinationsRepository.findById.mockResolvedValue(null);

        const result = await shipmentsService.getShipmentById('507f1f77bcf86cd799439030');

        expect(result.shipment.from_city_name).toBeNull();
        expect(result.shipment.from_city_name_ar).toBeNull();
        expect(result.shipment.to_city_name).toBeNull();
        expect(result.shipment.to_city_name_ar).toBeNull();
        expect(destinationsRepository.findById).toHaveBeenCalledTimes(2);
    });

    it('getShipmentByTrackingId returns null when shipment does not exist', async () => {
        shipmentsRepository.findByTrackingId.mockResolvedValue(null);

        const result = await shipmentsService.getShipmentByTrackingId('123456789012');

        expect(result).toBeNull();
        expect(shipmentPackagesRepository.findByShipmentId).not.toHaveBeenCalled();
    });

    it('getShipmentByTrackingId returns shipment and packages when found', async () => {
        shipmentsRepository.findByTrackingId.mockResolvedValue({
            _id: '507f1f77bcf86cd799439030',
            tracking_id: '123456789012',
            from_city_id: '507f1f77bcf86cd799439020',
            to_city_id: '507f1f77bcf86cd799439021',
        });
        shipmentPackagesRepository.findByShipmentId.mockResolvedValue([{ package_tracking_id: '123456789012-01', package_index: 1 }]);
        destinationsRepository.findById.mockImplementation(async (id) => {
            if (String(id) === '507f1f77bcf86cd799439020') {
                return { _id: id, name: 'Hama', name_ar: 'حماة' };
            }
            if (String(id) === '507f1f77bcf86cd799439021') {
                return { _id: id, name: 'Damascus', name_ar: 'دمشق' };
            }
            return null;
        });

        const result = await shipmentsService.getShipmentByTrackingId('123456789012');

        expect(result.shipment).toEqual(expect.objectContaining({
            _id: '507f1f77bcf86cd799439030',
            tracking_id: '123456789012',
            from_city_name: 'Hama',
            from_city_name_ar: 'حماة',
            to_city_name: 'Damascus',
            to_city_name_ar: 'دمشق',
        }));
        expect(result.packages).toEqual([{ package_tracking_id: '123456789012-01', package_index: 1 }]);
        expect(shipmentPackagesRepository.findByShipmentId).toHaveBeenCalledWith('507f1f77bcf86cd799439030');
        expect(destinationsRepository.findById).toHaveBeenCalledTimes(2);
        expect(destinationsRepository.findById).toHaveBeenNthCalledWith(1, '507f1f77bcf86cd799439020');
        expect(destinationsRepository.findById).toHaveBeenNthCalledWith(2, '507f1f77bcf86cd799439021');
    });

    it('getShipmentByTrackingId sets city names to null when destinations are not found', async () => {
        shipmentsRepository.findByTrackingId.mockResolvedValue({
            _id: '507f1f77bcf86cd799439030',
            tracking_id: '123456789012',
            from_city_id: '507f1f77bcf86cd799439020',
            to_city_id: '507f1f77bcf86cd799439021',
        });
        shipmentPackagesRepository.findByShipmentId.mockResolvedValue([]);
        destinationsRepository.findById.mockResolvedValue(null);

        const result = await shipmentsService.getShipmentByTrackingId('123456789012');

        expect(result.shipment.from_city_name).toBeNull();
        expect(result.shipment.from_city_name_ar).toBeNull();
        expect(result.shipment.to_city_name).toBeNull();
        expect(result.shipment.to_city_name_ar).toBeNull();
        expect(destinationsRepository.findById).toHaveBeenCalledTimes(2);
    });

    it('listShipments refuses calls without visibility_account_id (fail-closed)', async () => {
        await expect(shipmentsService.listShipments({})).rejects.toThrow(
            /visibility_account_id is required/
        );
    });

    it('listShipments forwards lifecycle-aware filters and pagination to repository', async () => {
        shipmentsRepository.listShipments.mockResolvedValue({
            items: [{ _id: '507f1f77bcf86cd799439030', tracking_id: '123456789012' }],
            total: 7,
        });

        const result = await shipmentsService.listShipments({
            visibility_account_id: '507f1f77bcf86cd799439500',
            tracking_id: '123456789012',
            current_status: 'in_transit',
            fulfillment_type: 'network',
            origin_account_id: '507f1f77bcf86cd799439012',
            current_account_id: '507f1f77bcf86cd799439088',
            planned_account_id: '507f1f77bcf86cd799439099',
            current_holder_type: 'location',
            current_holder_account_id: '507f1f77bcf86cd799439099',
            current_holder_location_id: '507f1f77bcf86cd799439024',
            current_holder_user_id: '507f1f77bcf86cd799439055',
            from_city_id: '507f1f77bcf86cd799439020',
            to_city_id: '507f1f77bcf86cd799439021',
            has_active_assignment: 'true',
            status_reason_code: 'handover_confirmed',
            page: '2',
            limit: '5',
        });

        expect(shipmentsRepository.listShipments).toHaveBeenCalledWith({
            filters: {
                visibility_account_id: '507f1f77bcf86cd799439500',
                tracking_id: '123456789012',
                current_status: 'in_transit',
                fulfillment_type: 'network',
                origin_account_id: '507f1f77bcf86cd799439012',
                current_account_id: '507f1f77bcf86cd799439088',
                planned_account_id: '507f1f77bcf86cd799439099',
                current_holder_type: 'location',
                current_holder_account_id: '507f1f77bcf86cd799439099',
                current_holder_location_id: '507f1f77bcf86cd799439024',
                current_holder_user_id: '507f1f77bcf86cd799439055',
                from_city_id: '507f1f77bcf86cd799439020',
                to_city_id: '507f1f77bcf86cd799439021',
                has_active_assignment: true,
                status_reason_code: 'handover_confirmed',
                q: undefined,
            },
            limit: 5,
            skip: 5,
        });
        expect(result.pagination).toEqual({
            page: 2,
            limit: 5,
            total: 7,
            total_pages: 2,
        });
        expect(result.items).toHaveLength(1);
    });

    it('listShipments defaults to page 1 and limit 20', async () => {
        shipmentsRepository.listShipments.mockResolvedValue({
            items: [],
            total: 0,
        });

        const result = await shipmentsService.listShipments({
            visibility_account_id: '507f1f77bcf86cd799439500',
        });

        expect(shipmentsRepository.listShipments).toHaveBeenCalledWith({
            filters: {
                visibility_account_id: '507f1f77bcf86cd799439500',
                planned_account_id: undefined,
                current_status: undefined,
                tracking_id: undefined,
                fulfillment_type: undefined,
                origin_account_id: undefined,
                current_account_id: undefined,
                current_holder_type: undefined,
                current_holder_account_id: undefined,
                current_holder_location_id: undefined,
                current_holder_user_id: undefined,
                from_city_id: undefined,
                to_city_id: undefined,
                has_active_assignment: undefined,
                status_reason_code: undefined,
                q: undefined,
            },
            limit: 20,
            skip: 0,
        });
        expect(result.pagination).toEqual({
            page: 1,
            limit: 20,
            total: 0,
            total_pages: 1,
        });
    });

    it('listShipments does NOT call destinationsRepository (no city-name lookup on list)', async () => {
        shipmentsRepository.listShipments.mockResolvedValue({
            items: [
                {
                    _id: '507f1f77bcf86cd799439030',
                    tracking_id: '123456789012',
                    from_city_id: '507f1f77bcf86cd799439020',
                    to_city_id: '507f1f77bcf86cd799439021',
                },
            ],
            total: 1,
        });

        await shipmentsService.listShipments({
            visibility_account_id: '507f1f77bcf86cd799439500',
        });

        expect(destinationsRepository.findById).not.toHaveBeenCalled();
    });
});
