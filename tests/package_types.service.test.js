jest.mock('../src/modules/package_types/package_types.repository', () => ({
    createPackageType: jest.fn(),
    findById: jest.fn(),
    findAll: jest.fn(),
    updateById: jest.fn(),
}));

const packageTypesService = require('../src/modules/package_types/package_types.service');
const packageTypesRepository = require('../src/modules/package_types/package_types.repository');

const TARGET_ID = '507f1f77bcf86cd799439040';

describe('package_types.service createPackageType duplicate-key write boundary', () => {
    const payload = {
        key: 'fragile',
        name: 'Fragile',
        name_ar: 'هش',
        name_plural: 'Fragile items',
        name_plural_ar: 'أصناف هشة',
    };

    beforeEach(() => {
        jest.clearAllMocks();
    });

    it('returns the persisted package type on happy path', async () => {
        packageTypesRepository.createPackageType.mockResolvedValue({
            _id: TARGET_ID,
            key: 'fragile',
            name: 'Fragile',
            name_ar: 'هش',
            name_plural: 'Fragile items',
            name_plural_ar: 'أصناف هشة',
            is_active: true,
        });

        const result = await packageTypesService.createPackageType(payload);

        expect(result).toMatchObject({ _id: TARGET_ID, key: 'fragile', name: 'Fragile' });
        expect(packageTypesRepository.createPackageType).toHaveBeenCalledWith(payload);
    });

    it('maps repository duplicate-key { code: 11000, keyPattern: { name } } to package_type_already_exists', async () => {
        const dupError = Object.assign(new Error('E11000 duplicate key error'), {
            code: 11000,
            name: 'MongoServerError',
            keyPattern: { name: 1 },
        });
        packageTypesRepository.createPackageType.mockRejectedValue(dupError);

        await expect(packageTypesService.createPackageType(payload)).rejects.toThrow('package_type_already_exists');
    });

    it('maps repository duplicate-key { code: 11000, keyPattern: { key } } to package_type_key_already_exists', async () => {
        const dupError = Object.assign(new Error('E11000 duplicate key error'), {
            code: 11000,
            name: 'MongoServerError',
            keyPattern: { key: 1 },
        });
        packageTypesRepository.createPackageType.mockRejectedValue(dupError);

        await expect(packageTypesService.createPackageType(payload)).rejects.toThrow('package_type_key_already_exists');
    });

    it('maps repository duplicate-key message-only shape to package_type_already_exists', async () => {
        const dupError = new Error('E11000 duplicate key error collection: shanoo.package_types index: name_1');
        packageTypesRepository.createPackageType.mockRejectedValue(dupError);

        await expect(packageTypesService.createPackageType(payload)).rejects.toThrow('package_type_already_exists');
    });

    it('propagates non-duplicate repository errors unchanged', async () => {
        packageTypesRepository.createPackageType.mockRejectedValue(new Error('database_unavailable'));

        await expect(packageTypesService.createPackageType(payload)).rejects.toThrow('database_unavailable');
    });
});

describe('package_types.service updatePackageType duplicate-key write boundary', () => {
    beforeEach(() => {
        jest.clearAllMocks();
    });

    it('returns the updated row on happy path', async () => {
        packageTypesRepository.updateById.mockResolvedValue({
            _id: TARGET_ID,
            name: 'Fragile',
            is_active: true,
        });

        const result = await packageTypesService.updatePackageType(TARGET_ID, { name: 'Fragile' });

        expect(result).toMatchObject({ _id: TARGET_ID });
    });

    it('maps repository duplicate-key on update to package_type_already_exists', async () => {
        const dupError = Object.assign(new Error('E11000 duplicate key error'), {
            code: 11000,
            name: 'MongoServerError',
            keyPattern: { name: 1 },
        });
        packageTypesRepository.updateById.mockRejectedValue(dupError);

        await expect(packageTypesService.updatePackageType(TARGET_ID, { name: 'Fragile' })).rejects.toThrow('package_type_already_exists');
    });

    it('maps repository duplicate-key on update with keyPattern: { key } to package_type_key_already_exists', async () => {
        const dupError = Object.assign(new Error('E11000 duplicate key error'), {
            code: 11000,
            name: 'MongoServerError',
            keyPattern: { key: 1 },
        });
        packageTypesRepository.updateById.mockRejectedValue(dupError);

        await expect(packageTypesService.updatePackageType(TARGET_ID, { key: 'fragile' })).rejects.toThrow('package_type_key_already_exists');
    });

    it('propagates non-duplicate update errors unchanged', async () => {
        packageTypesRepository.updateById.mockRejectedValue(new Error('database_unavailable'));

        await expect(packageTypesService.updatePackageType(TARGET_ID, { name: 'Fragile' })).rejects.toThrow('database_unavailable');
    });
});
