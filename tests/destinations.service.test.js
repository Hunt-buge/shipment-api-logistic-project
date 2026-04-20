jest.mock('../src/modules/destinations/destinations.repository', () => ({
    createDestination: jest.fn(),
    findById: jest.fn(),
    findAll: jest.fn(),
    updateById: jest.fn(),
}));

const destinationsService = require('../src/modules/destinations/destinations.service');
const destinationsRepository = require('../src/modules/destinations/destinations.repository');

describe('destinations.service listDestinations', () => {
    beforeEach(() => {
        jest.clearAllMocks();
        destinationsRepository.findAll.mockResolvedValue([]);
    });

    it('forwards is_active=true when explicitly requested', async () => {
        await destinationsService.listDestinations({ type: 'city', is_active: true });

        expect(destinationsRepository.findAll).toHaveBeenCalledWith({
            parent_id: undefined,
            type: 'city',
            is_active: true,
        });
    });

    it('forwards is_active undefined for include-inactive flows', async () => {
        await destinationsService.listDestinations({ type: 'city', is_active: undefined });

        expect(destinationsRepository.findAll).toHaveBeenCalledWith({
            parent_id: undefined,
            type: 'city',
            is_active: undefined,
        });
    });
});