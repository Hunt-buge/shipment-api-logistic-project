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
const locationsService = require('../src/modules/locations/locations.service');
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
        handover_method: 'drop_off',
        fulfillment_type: 'private',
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

describe('shipments.service.createShipment Phase 1 contract surface', () => {
    let session;

    beforeEach(() => {
        jest.clearAllMocks();

        shipmentsRepository.existsByTrackingId.mockReset();
        shipmentsRepository.createShipment.mockReset();
        shipmentPackagesRepository.createMany.mockReset();
        accountsService.getAccountById.mockReset();
        destinationsRepository.findById.mockReset();
        packageTypesService.getPackageTypeById.mockReset();
        locationsService.getLocationById.mockReset();
        accountCoverageRepository.findByAccountAndDestination.mockReset();

        session = {
            withTransaction: jest.fn(async (fn) => fn()),
            endSession: jest.fn(async () => { }),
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
        const persistedShipment = shipmentsRepository.createShipment.mock.calls[0][0];

        expect(result.shipment).toBeTruthy();
        expect(persistedShipment).toEqual(
            expect.objectContaining({
                fulfillment_account_id: '507f1f77bcf86cd799439012',
                fulfillment_type: 'private',
                from_city_id: '507f1f77bcf86cd799439020',
                to_city_id: '507f1f77bcf86cd799439021',
                current_status: 'created',
                delivery_type: 'to_address',
                handover_method: 'drop_off',
                owner_account_id: null,
                operator_account_id: null,
                pickup_location_id: null,
            })
        );
    });

    it('ignores client-provided current_status, current_holder, and active_assignment fields', async () => {
        await shipmentsService.createShipment(
            buildBasePayload({
                current_status: 'delivered',
                current_holder: {
                    holder_type: 'driver',
                    account_id: '507f1f77bcf86cd799439099',
                    user_id: '507f1f77bcf86cd799439098',
                    acquired_at: new Date('2026-01-01T00:00:00.000Z'),
                },
                active_assignment: {
                    driver_user_id: '507f1f77bcf86cd799439098',
                    account_id: '507f1f77bcf86cd799439099',
                    assignment_type: 'delivery',
                    assigned_by: '507f1f77bcf86cd799439011',
                    assigned_at: new Date('2026-01-01T00:00:00.000Z'),
                },
            }),
            buildContext()
        );

        const persistedShipment = shipmentsRepository.createShipment.mock.calls[0][0];
        expect(persistedShipment.current_status).toBe('created');
        expect(Object.prototype.hasOwnProperty.call(persistedShipment, 'current_holder')).toBe(false);
        expect(Object.prototype.hasOwnProperty.call(persistedShipment, 'active_assignment')).toBe(false);
    });

    it('creates pickup_location shipments with renamed delivery and handover values', async () => {
        locationsService.getLocationById.mockResolvedValue({
            _id: '507f1f77bcf86cd799439023',
            account_id: '507f1f77bcf86cd799439012',
            destination_id: '507f1f77bcf86cd799439021',
            is_active: true,
        });

        await shipmentsService.createShipment(
            buildBasePayload({
                delivery_type: 'pickup_location',
                handover_method: 'request_pickup',
                pickup_location_id: '507f1f77bcf86cd799439023',
            }),
            buildContext()
        );

        expect(shipmentsRepository.createShipment).toHaveBeenCalledWith(
            expect.objectContaining({
                delivery_type: 'pickup_location',
                handover_method: 'request_pickup',
                pickup_location_id: '507f1f77bcf86cd799439023',
                fulfillment_account_id: '507f1f77bcf86cd799439012',
            }),
            expect.any(Object)
        );
    });
});
