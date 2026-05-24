const express = require('express');
const request = require('supertest');

jest.mock('../src/middleware/auth.middleware', () => (req, res, next) => {
    req.user = { user_id: 'test-user-id' };
    next();
});

jest.mock('../src/middleware/requireOperatorAdmin', () => {
    const middleware = jest.fn((req, res, next) => next());
    return middleware;
});

jest.mock('../src/modules/package_types/package_types.service', () => ({
    createPackageType: jest.fn(),
    listPackageTypes: jest.fn(),
    getPackageTypeById: jest.fn(),
    updatePackageType: jest.fn(),
    deactivatePackageType: jest.fn(),
}));

const packageTypesService = require('../src/modules/package_types/package_types.service');
const packageTypesRoutes = require('../src/modules/package_types/package_types.routes');
const requireOperatorAdmin = require('../src/middleware/requireOperatorAdmin');

function buildApp() {
    const app = express();
    app.use(express.json());
    app.use('/package-types', packageTypesRoutes);
    return app;
}

const VALID_ID = '507f1f77bcf86cd799439011';

const MOCK_PACKAGE_TYPE = {
    _id: VALID_ID,
    name: 'Fragile',
    name_ar: 'هش',
    is_active: true,
};

describe('Package Types endpoint requirements (spec suite)', () => {
    let app;

    beforeEach(() => {
        app = buildApp();
        jest.clearAllMocks();
        packageTypesService.createPackageType.mockResolvedValue(MOCK_PACKAGE_TYPE);
        packageTypesService.listPackageTypes.mockResolvedValue([MOCK_PACKAGE_TYPE]);
        packageTypesService.getPackageTypeById.mockResolvedValue(MOCK_PACKAGE_TYPE);
        packageTypesService.updatePackageType.mockResolvedValue({ ...MOCK_PACKAGE_TYPE, name: 'Updated' });
        packageTypesService.deactivatePackageType.mockResolvedValue(undefined);
    });

    // ─── POST /package-types ──────────────────────────────────────────────

    describe('POST /package-types', () => {
        it('REQ: returns 201 with package type data on success', async () => {
            const res = await request(app)
                .post('/package-types')
                .send({ name: 'Fragile', name_ar: 'هش' });

            expect(res.status).toBe(201);
            expect(res.body.message_key).toBe('success.package_type_created');
            expect(res.body.data).toMatchObject({
                name: 'Fragile',
                name_ar: 'هش',
                is_active: true,
            });
        });

        it('REQ: forwards name and name_ar to service', async () => {
            await request(app)
                .post('/package-types')
                .send({ name: 'Fragile', name_ar: 'هش' });

            expect(packageTypesService.createPackageType).toHaveBeenCalledWith({
                name: 'Fragile',
                name_ar: 'هش',
            });
        });

        it('REQ: returns typed message_key with no raw Mongo text when package type already exists', async () => {
            packageTypesService.createPackageType.mockRejectedValue(new Error('package_type_already_exists'));

            const res = await request(app)
                .post('/package-types')
                .send({ name: 'Fragile' });

            expect(res.status).toBe(400);
            expect(res.body.message_key).toBe('validation.package_type_already_exists');
            const body = JSON.stringify(res.body);
            expect(body).not.toMatch(/E11000/);
            expect(body).not.toMatch(/duplicate key/i);
            expect(body).not.toMatch(/ObjectId\(/);
            expect(body).not.toMatch(/shanoo\.package_types/);
            expect(body).not.toMatch(/index:/);
        });
    });

    // ─── GET /package-types ───────────────────────────────────────────────

    describe('GET /package-types', () => {
        it('REQ: returns 200 with array of package types', async () => {
            const res = await request(app).get('/package-types');

            expect(res.status).toBe(200);
            expect(res.body.message_key).toBe('success.package_types_fetched');
            expect(Array.isArray(res.body.data)).toBe(true);
            expect(res.body.data[0]).toMatchObject({ name: 'Fragile' });
            expect(packageTypesService.listPackageTypes).toHaveBeenCalledWith({
                is_active: true,
            });
            expect(requireOperatorAdmin).toHaveBeenCalled();
        });

        it('REQ: returns 403 when requester is not operator-admin', async () => {
            requireOperatorAdmin.mockImplementationOnce((req, res) => {
                res.status(403).json({ message: 'forbidden' });
            });

            const res = await request(app).get('/package-types');

            expect(res.status).toBe(403);
        });

        it('REQ: includes inactive package types when requested', async () => {
            const res = await request(app).get('/package-types?include_inactive=true');

            expect(res.status).toBe(200);
            expect(packageTypesService.listPackageTypes).toHaveBeenCalledWith({
                is_active: undefined,
            });
        });
    });

    // ─── GET /package-types/:id ───────────────────────────────────────────

    describe('GET /package-types/:id', () => {
        it('REQ: returns 200 with package type data for valid id', async () => {
            const res = await request(app).get(`/package-types/${VALID_ID}`);

            expect(res.status).toBe(200);
            expect(res.body.message_key).toBe('success.package_type_fetched');
            expect(res.body.data).toMatchObject({ name: 'Fragile' });
            expect(requireOperatorAdmin).toHaveBeenCalled();
        });

        it('REQ: returns 403 when requester is not operator-admin', async () => {
            requireOperatorAdmin.mockImplementationOnce((req, res) => {
                res.status(403).json({ message: 'forbidden' });
            });

            const res = await request(app).get(`/package-types/${VALID_ID}`);

            expect(res.status).toBe(403);
        });

        it('REQ: returns 404 when package type not found', async () => {
            packageTypesService.getPackageTypeById.mockResolvedValue(null);

            const res = await request(app).get(`/package-types/507f1f77bcf86cd799439012`);

            expect(res.status).toBe(404);
            expect(res.body.message).toBe('package_type_not_found');
        });
    });

    // ─── PATCH /package-types/:id ─────────────────────────────────────────

    describe('PATCH /package-types/:id', () => {
        it('REQ: returns 200 with updated package type on success', async () => {
            const res = await request(app)
                .patch(`/package-types/${VALID_ID}`)
                .send({ name: 'Updated' });

            expect(res.status).toBe(200);
            expect(res.body.message_key).toBe('success.package_type_updated');
            expect(res.body.data.name).toBe('Updated');
        });

        it('REQ: returns typed message_key with no raw Mongo text when update collides with another package type', async () => {
            packageTypesService.updatePackageType.mockRejectedValue(new Error('package_type_already_exists'));

            const res = await request(app)
                .patch(`/package-types/${VALID_ID}`)
                .send({ name: 'Fragile' });

            expect(res.status).toBe(400);
            expect(res.body.message_key).toBe('validation.package_type_already_exists');
            const body = JSON.stringify(res.body);
            expect(body).not.toMatch(/E11000/);
            expect(body).not.toMatch(/duplicate key/i);
            expect(body).not.toMatch(/ObjectId\(/);
            expect(body).not.toMatch(/shanoo\.package_types/);
            expect(body).not.toMatch(/index:/);
        });
    });

    // ─── PATCH /package-types/:id/deactivate ──────────────────────────────

    describe('PATCH /package-types/:id/deactivate', () => {
        it('REQ: returns 200 with deactivated message_key', async () => {
            const res = await request(app).patch(`/package-types/${VALID_ID}/deactivate`);

            expect(res.status).toBe(200);
            expect(res.body.message_key).toBe('success.package_type_deactivated');
        });
    });
});
