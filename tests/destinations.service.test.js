jest.mock('../src/modules/destinations/destinations.repository', () => ({
    createDestination: jest.fn(),
    findById: jest.fn(),
    findByNameParentAndType: jest.fn(),
    findChildrenByParentId: jest.fn(),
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

describe('destinations.service createDestination duplicate-key write boundary', () => {
    const COUNTRY_ID = '507f1f77bcf86cd799439010';
    const GOVERNORATE_PAYLOAD = {
        name: 'Damascus',
        name_ar: 'دمشق',
        parent_id: COUNTRY_ID,
        type: 'governorate',
    };

    beforeEach(() => {
        jest.clearAllMocks();
        destinationsRepository.findByNameParentAndType.mockResolvedValue(null);
        destinationsRepository.findById.mockResolvedValue({
            _id: COUNTRY_ID,
            type: 'country',
        });
    });

    it('maps repository duplicate-key { code: 11000, keyPattern } to destination_already_exists', async () => {
        const dupError = Object.assign(new Error('E11000 duplicate key error'), {
            code: 11000,
            name: 'MongoServerError',
            keyPattern: { name: 1, parent_id: 1, type: 1 },
        });
        destinationsRepository.createDestination.mockRejectedValue(dupError);

        await expect(destinationsService.createDestination(GOVERNORATE_PAYLOAD)).rejects.toThrow('destination_already_exists');
    });

    it('maps repository duplicate-key message-only shape to destination_already_exists', async () => {
        const dupError = new Error('E11000 duplicate key error collection: shanoo.destinations');
        destinationsRepository.createDestination.mockRejectedValue(dupError);

        await expect(destinationsService.createDestination(GOVERNORATE_PAYLOAD)).rejects.toThrow('destination_already_exists');
    });

    it('propagates non-duplicate repository errors unchanged', async () => {
        destinationsRepository.createDestination.mockRejectedValue(new Error('database_unavailable'));

        await expect(destinationsService.createDestination(GOVERNORATE_PAYLOAD)).rejects.toThrow('database_unavailable');
    });

    it('also throws destination_already_exists from the pre-check when row exists', async () => {
        destinationsRepository.findByNameParentAndType.mockResolvedValue({ _id: 'pre-existing' });

        await expect(destinationsService.createDestination(GOVERNORATE_PAYLOAD)).rejects.toThrow('destination_already_exists');
        expect(destinationsRepository.createDestination).not.toHaveBeenCalled();
    });
});

describe('destinations.service updateDestination duplicate-key write boundary', () => {
    const TARGET_ID = '507f1f77bcf86cd799439020';
    const COUNTRY_ID = '507f1f77bcf86cd799439010';

    beforeEach(() => {
        jest.clearAllMocks();
        destinationsRepository.findById.mockImplementation(async (id) => {
            if (id === TARGET_ID) {
                return {
                    _id: TARGET_ID,
                    name: 'Old Name',
                    parent_id: COUNTRY_ID,
                    type: 'governorate',
                };
            }
            if (id === COUNTRY_ID) {
                return { _id: COUNTRY_ID, type: 'country' };
            }
            return null;
        });
        destinationsRepository.findByNameParentAndType.mockResolvedValue(null);
        destinationsRepository.findChildrenByParentId.mockResolvedValue([]);
    });

    it('maps repository duplicate-key on update to destination_already_exists', async () => {
        const dupError = Object.assign(new Error('E11000 duplicate key error'), {
            code: 11000,
            name: 'MongoServerError',
            keyPattern: { name: 1, parent_id: 1, type: 1 },
        });
        destinationsRepository.updateById.mockRejectedValue(dupError);

        await expect(destinationsService.updateDestination(TARGET_ID, { name: 'Damascus' })).rejects.toThrow('destination_already_exists');
    });

    it('propagates non-duplicate update errors unchanged', async () => {
        destinationsRepository.updateById.mockRejectedValue(new Error('database_unavailable'));

        await expect(destinationsService.updateDestination(TARGET_ID, { name: 'Damascus' })).rejects.toThrow('database_unavailable');
    });
});