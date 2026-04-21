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
            account_profile: 'business',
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
});
