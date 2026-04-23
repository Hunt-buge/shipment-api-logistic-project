const mongoose = require('mongoose');

jest.mock('../src/modules/shipments/shipments.repository', () => ({
    existsByTrackingId: jest.fn(),
    createShipment: jest.fn(),
}));

jest.mock('../src/modules/shipment_packages/shipment_packages.repository', () => ({
    createMany: jest.fn(),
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

jest.mock('../src/modules/account_coverage/account_coverage.repository', () => ({
    findByAccountAndDestination: jest.fn(),
}));

const shipmentsService = require('../src/modules/shipments/shipments.service');
const shipmentsRepository = require('../src/modules/shipments/shipments.repository');
const shipmentPackagesRepository = require('../src/modules/shipment_packages/shipment_packages.repository');
const accountsService = require('../src/modules/accounts/accounts.service');
const destinationsRepository = require('../src/modules/destinations/destinations.repository');
const packageTypesService = require('../src/modules/package_types/package_types.service');
const accountCoverageRepository = require('../src/modules/account_coverage/account_coverage.repository');

function buildBasePayload(overrides = {}) {
    return {
        sender: {
            name: 'Sender',
            phone: '0931234567',
        },
        recipient: {
            name: 'Recipient',
            phone: '0937654321',
        },
        to_city_id: '507f1f77bcf86cd799439021',
        delivery_type: 'to_address',
        handover_method: 'dropoff',
        package_type_id: '507f1f77bcf86cd799439022',
        package_count: 2,
        is_cod: false,
        cod_amount: 0,
        ...overrides,
    };
}

function buildContext(overrides = {}) {
    return {
        created_by: '507f1f77bcf86cd799439011',
        account: {
            _id: '507f1f77bcf86cd799439012',
            account_type: 'logistics',
            is_active: true,
        },
        membership: {
            _id: '507f1f77bcf86cd799439013',
            role: 'admin',
            default_ship_from_city_id: '507f1f77bcf86cd799439020',
        },
        ...overrides,
    };
}

describe('shipments.service.createShipment context-derived contract', () => {
    let session;

    beforeEach(() => {
        jest.clearAllMocks();

        session = {
            withTransaction: jest.fn(async (fn) => fn()),
            endSession: jest.fn(async () => {}),
        };

        jest.spyOn(mongoose, 'startSession').mockResolvedValue(session);

        shipmentsRepository.existsByTrackingId.mockResolvedValue(false);
        shipmentsRepository.createShipment.mockResolvedValue({
            _id: '507f1f77bcf86cd799439030',
            tracking_id: '123456789012',
        });
        shipmentPackagesRepository.createMany.mockResolvedValue([
            { _id: '507f1f77bcf86cd799439031', package_index: 1, package_tracking_id: '123456789012-01' },
            { _id: '507f1f77bcf86cd799439032', package_index: 2, package_tracking_id: '123456789012-02' },
        ]);

        accountsService.getAccountById.mockResolvedValue({
            _id: '507f1f77bcf86cd799439012',
            account_type: 'logistics',
            is_active: true,
        });

        destinationsRepository.findById
            .mockResolvedValueOnce({ _id: '507f1f77bcf86cd799439020', type: 'city', is_active: true })
            .mockResolvedValueOnce({ _id: '507f1f77bcf86cd799439021', type: 'city', is_active: true });

        packageTypesService.getPackageTypeById.mockResolvedValue({ _id: '507f1f77bcf86cd799439022', is_active: true });

        accountCoverageRepository.findByAccountAndDestination
            .mockResolvedValueOnce({ is_active: true, can_ship_from: true })
            .mockResolvedValueOnce({ is_active: true, can_deliver_to: true });
    });

    afterEach(() => {
        jest.restoreAllMocks();
    });

    it('creates shipment successfully when membership default ship-from city exists and is valid', async () => {
        const result = await shipmentsService.createShipment(buildBasePayload(), buildContext());

        expect(result.shipment).toBeTruthy();
        expect(shipmentsRepository.createShipment).toHaveBeenCalledWith(
            expect.objectContaining({
                logistics_account_id: '507f1f77bcf86cd799439012',
                from_city_id: '507f1f77bcf86cd799439020',
                to_city_id: '507f1f77bcf86cd799439021',
            }),
            expect.any(Object)
        );
    });

    it('blocks create when member default ship-from city is missing', async () => {
        await expect(
            shipmentsService.createShipment(
                buildBasePayload(),
                buildContext({ membership: { _id: '507f1f77bcf86cd799439013', role: 'admin', default_ship_from_city_id: null } })
            )
        ).rejects.toThrow('shipment_member_default_ship_from_city_required');
    });

    it('blocks create when member default ship-from city is invalid or inactive', async () => {
        destinationsRepository.findById.mockReset();
        destinationsRepository.findById.mockResolvedValueOnce({ _id: '507f1f77bcf86cd799439020', type: 'city', is_active: false });

        await expect(
            shipmentsService.createShipment(buildBasePayload(), buildContext())
        ).rejects.toThrow('shipment_member_default_ship_from_city_invalid_or_inactive');
    });

    it('blocks create when account coverage cannot ship from derived city', async () => {
        accountCoverageRepository.findByAccountAndDestination.mockReset();
        accountCoverageRepository.findByAccountAndDestination
            .mockResolvedValueOnce({ is_active: true, can_ship_from: false })
            .mockResolvedValueOnce({ is_active: true, can_deliver_to: true });

        await expect(
            shipmentsService.createShipment(buildBasePayload(), buildContext())
        ).rejects.toThrow('shipment_coverage_ship_from_not_allowed');
    });

    it('rejects client-provided from_city_id mismatch with membership default', async () => {
        await expect(
            shipmentsService.createShipment(
                buildBasePayload({ from_city_id: '507f1f77bcf86cd799439099' }),
                buildContext()
            )
        ).rejects.toThrow('shipment_from_city_context_mismatch');
    });

    it('rejects client-provided logistics_account_id mismatch with active account context', async () => {
        await expect(
            shipmentsService.createShipment(
                buildBasePayload({ logistics_account_id: '507f1f77bcf86cd799439099' }),
                buildContext()
            )
        ).rejects.toThrow('shipment_logistics_account_context_mismatch');
    });
});
