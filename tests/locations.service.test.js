jest.mock('../src/modules/locations/locations.repository', () => ({
    createLocation: jest.fn(),
    findById: jest.fn(),
    findAll: jest.fn(),
    findByAccountAndName: jest.fn(),
    countActiveByAccountId: jest.fn(),
    updateById: jest.fn(),
}));

jest.mock('../src/modules/accounts/accounts.service', () => ({
    getAccountById: jest.fn(),
}));

jest.mock('../src/modules/destinations/destinations.service', () => ({
    getDestinationById: jest.fn(),
}));

const locationsService = require('../src/modules/locations/locations.service');
const locationsRepository = require('../src/modules/locations/locations.repository');
const accountsService = require('../src/modules/accounts/accounts.service');
const destinationsService = require('../src/modules/destinations/destinations.service');

const ACCOUNT_ID = '507f1f77bcf86cd799439012';
const DEST_ID = '507f1f77bcf86cd799439013';

describe('locations.service', () => {
    beforeEach(() => {
        jest.clearAllMocks();
        locationsRepository.findAll.mockResolvedValue([]);
        locationsRepository.findByAccountAndName.mockResolvedValue(null);
        locationsRepository.createLocation.mockResolvedValue({ _id: '507f1f77bcf86cd799439021' });
        locationsRepository.countActiveByAccountId.mockResolvedValue(0);
        accountsService.getAccountById.mockResolvedValue({
            _id: ACCOUNT_ID,
            account_type: 'customer',
        });
        destinationsService.getDestinationById.mockResolvedValue({ _id: DEST_ID, type: 'city', is_active: true });
    });

    describe('listLocations', () => {
        it('forwards is_active=true by default', async () => {
            await locationsService.listLocations({ account_id: ACCOUNT_ID, destination_id: DEST_ID });

            expect(locationsRepository.findAll).toHaveBeenCalledWith({
                account_id: ACCOUNT_ID,
                destination_id: DEST_ID,
                is_active: true,
            });
        });

        it('forwards is_active undefined when include_inactive=true', async () => {
            await locationsService.listLocations({ account_id: ACCOUNT_ID, include_inactive: true });

            expect(locationsRepository.findAll).toHaveBeenCalledWith({
                account_id: ACCOUNT_ID,
                destination_id: undefined,
                is_active: undefined,
            });
        });
    });

    describe('createLocation', () => {
        it('allows business account to create replacement location when active count is zero', async () => {
            const payload = {
                account_id: ACCOUNT_ID,
                name: 'Replacement Warehouse',
                destination_id: DEST_ID,
            };

            await locationsService.createLocation(payload);

            expect(locationsRepository.countActiveByAccountId).toHaveBeenCalledWith(ACCOUNT_ID);
            expect(locationsRepository.createLocation).toHaveBeenCalledWith(
                expect.objectContaining({
                    account_id: ACCOUNT_ID,
                    name: 'Replacement Warehouse',
                    destination_id: DEST_ID,
                })
            );
        });
    });

    describe('createLocation duplicate-key write boundary', () => {
        const payload = {
            account_id: ACCOUNT_ID,
            name: 'Main Warehouse',
            destination_id: DEST_ID,
        };

        it('maps repository duplicate-key { code: 11000, keyPattern } to location_already_exists', async () => {
            const dupError = Object.assign(new Error('E11000 duplicate key error'), {
                code: 11000,
                name: 'MongoServerError',
                keyPattern: { account_id: 1, name: 1 },
            });
            locationsRepository.createLocation.mockRejectedValue(dupError);

            await expect(locationsService.createLocation(payload)).rejects.toThrow('location_already_exists');
        });

        it('maps repository duplicate-key message-only shape to location_already_exists', async () => {
            const dupError = new Error('E11000 duplicate key error collection: shanoo.locations');
            locationsRepository.createLocation.mockRejectedValue(dupError);

            await expect(locationsService.createLocation(payload)).rejects.toThrow('location_already_exists');
        });

        it('propagates non-duplicate repository errors unchanged', async () => {
            locationsRepository.createLocation.mockRejectedValue(new Error('database_unavailable'));

            await expect(locationsService.createLocation(payload)).rejects.toThrow('database_unavailable');
        });
    });

    describe('updateLocation duplicate-key write boundary', () => {
        const LOC_ID = '507f1f77bcf86cd799439030';

        beforeEach(() => {
            locationsRepository.findById.mockResolvedValue({
                _id: LOC_ID,
                account_id: ACCOUNT_ID,
                name: 'Old Name',
            });
        });

        it('maps repository duplicate-key on update to location_already_exists', async () => {
            const dupError = Object.assign(new Error('E11000 duplicate key error'), {
                code: 11000,
                name: 'MongoServerError',
                keyPattern: { account_id: 1, name: 1 },
            });
            locationsRepository.updateById.mockRejectedValue(dupError);

            await expect(locationsService.updateLocation(LOC_ID, { name: 'New Name' })).rejects.toThrow('location_already_exists');
        });

        it('propagates non-duplicate update errors unchanged', async () => {
            locationsRepository.updateById.mockRejectedValue(new Error('database_unavailable'));

            await expect(locationsService.updateLocation(LOC_ID, { name: 'New Name' })).rejects.toThrow('database_unavailable');
        });
    });
});
