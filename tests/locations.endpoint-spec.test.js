const express = require('express');
const request = require('supertest');

jest.mock('../src/middleware/auth.middleware', () => (req, res, next) => {
    req.user = { user_id: 'test-user-id' };
    next();
});

jest.mock('../src/middleware/requireOperatorAdmin', () => (req, res, next) => next());

jest.mock('../src/modules/locations/locations.service', () => ({
    createLocation: jest.fn(),
    listLocations: jest.fn(),
    getLocationById: jest.fn(),
    updateLocation: jest.fn(),
    deactivateLocation: jest.fn(),
}));

const locationsService = require('../src/modules/locations/locations.service');
const locationsRoutes = require('../src/modules/locations/locations.routes');

function buildApp() {
    const app = express();
    app.use(express.json());
    app.use('/locations', locationsRoutes);
    return app;
}

const VALID_ID = '507f1f77bcf86cd799439011';
const ACCOUNT_ID = '507f1f77bcf86cd799439012';
const DEST_ID = '507f1f77bcf86cd799439013';

const MOCK_LOCATION = {
    _id: VALID_ID,
    account_id: ACCOUNT_ID,
    name: 'Main Warehouse',
    name_ar: 'المستودع الرئيسي',
    destination_id: DEST_ID,
    latitude: 33.51,
    longitude: 36.29,
    address_line: 'Street 1, Damascus',
    contact_name: 'Ahmad',
    phone_number: '+963991234567',
    is_active: true,
};

const MOCK_INACTIVE_LOCATION = {
    ...MOCK_LOCATION,
    _id: '507f1f77bcf86cd799439099',
    name: 'Old Warehouse',
    is_active: false,
};

describe('Locations endpoint requirements (spec suite)', () => {
    let app;

    beforeEach(() => {
        app = buildApp();
        jest.clearAllMocks();
        locationsService.createLocation.mockResolvedValue(MOCK_LOCATION);
        locationsService.listLocations.mockResolvedValue([MOCK_LOCATION]);
        locationsService.getLocationById.mockResolvedValue(MOCK_LOCATION);
        locationsService.updateLocation.mockResolvedValue({ ...MOCK_LOCATION, name: 'Updated Warehouse' });
        locationsService.deactivateLocation.mockResolvedValue(undefined);
    });

    describe('POST /locations', () => {
        const validPayload = {
            account_id: ACCOUNT_ID,
            name: 'Main Warehouse',
            destination_id: DEST_ID,
        };

        it('REQ: returns 201 with location data on success', async () => {
            const res = await request(app)
                .post('/locations')
                .send(validPayload);

            expect(res.status).toBe(201);
            expect(res.body.message_key).toBe('success.location_created');
            expect(res.body.data).toMatchObject({
                name: 'Main Warehouse',
                account_id: ACCOUNT_ID,
                is_active: true,
            });
        });

        it('REQ: returns 400 with message_key when account not found', async () => {
            locationsService.createLocation.mockRejectedValue(new Error('account_not_found'));

            const res = await request(app).post('/locations').send(validPayload);

            expect(res.status).toBe(400);
            expect(res.body.message_key).toBe('validation.account_not_found');
        });

        it('REQ: returns 400 with message_key when customer account already has a location', async () => {
            locationsService.createLocation.mockRejectedValue(new Error('customer_account_location_limit_reached'));

            const res = await request(app).post('/locations').send(validPayload);

            expect(res.status).toBe(400);
            expect(res.body.message_key).toBe('validation.customer_account_location_limit_reached');
        });

        it('REQ: returns 400 with message_key when destination not found', async () => {
            locationsService.createLocation.mockRejectedValue(new Error('destination_not_found'));

            const res = await request(app).post('/locations').send(validPayload);

            expect(res.status).toBe(400);
            expect(res.body.message_key).toBe('validation.destination_not_found');
        });

        it('REQ: returns 400 with message_key when location name already exists for account', async () => {
            locationsService.createLocation.mockRejectedValue(new Error('location_already_exists'));

            const res = await request(app).post('/locations').send(validPayload);

            expect(res.status).toBe(400);
            expect(res.body.message_key).toBe('validation.location_already_exists');
        });

        it('REQ: duplicate-key response body contains no raw Mongo text', async () => {
            locationsService.createLocation.mockRejectedValue(new Error('location_already_exists'));

            const res = await request(app).post('/locations').send(validPayload);

            const body = JSON.stringify(res.body);
            expect(body).not.toMatch(/E11000/);
            expect(body).not.toMatch(/duplicate key/i);
            expect(body).not.toMatch(/ObjectId\(/);
            expect(body).not.toMatch(/shanoo\.locations/);
            expect(body).not.toMatch(/index:/);
        });
    });

    describe('GET /locations', () => {
        it('REQ: returns 200 with array of locations', async () => {
            const res = await request(app).get('/locations');

            expect(res.status).toBe(200);
            expect(res.body.message_key).toBe('success.locations_fetched');
            expect(Array.isArray(res.body.data)).toBe(true);
            expect(res.body.data[0]).toMatchObject({ name: 'Main Warehouse' });
        });

        it('REQ: forwards account_id and destination_id query filters to service', async () => {
            await request(app).get(`/locations?account_id=${ACCOUNT_ID}&destination_id=${DEST_ID}`);

            expect(locationsService.listLocations).toHaveBeenCalledWith({
                account_id: ACCOUNT_ID,
                destination_id: DEST_ID,
                include_inactive: false,
            });
        });

        it('REQ: include_inactive=true forwards flag and does not filter inactive rows from response', async () => {
            locationsService.listLocations.mockResolvedValue([MOCK_LOCATION, MOCK_INACTIVE_LOCATION]);

            const res = await request(app).get('/locations?include_inactive=true');

            expect(locationsService.listLocations).toHaveBeenCalledWith({
                account_id: undefined,
                destination_id: undefined,
                include_inactive: true,
            });

            expect(res.status).toBe(200);
            expect(res.body.data).toEqual(
                expect.arrayContaining([
                    expect.objectContaining({ name: 'Main Warehouse', is_active: true }),
                    expect.objectContaining({ name: 'Old Warehouse', is_active: false }),
                ])
            );
        });
    });

    describe('GET /locations/:id', () => {
        it('REQ: returns 200 with location data for valid id', async () => {
            const res = await request(app).get(`/locations/${VALID_ID}`);

            expect(res.status).toBe(200);
            expect(res.body.message_key).toBe('success.location_fetched');
            expect(res.body.data).toMatchObject({ name: 'Main Warehouse' });
        });

        it('REQ: returns 404 when location not found', async () => {
            locationsService.getLocationById.mockResolvedValue(null);

            const res = await request(app).get(`/locations/507f1f77bcf86cd799439099`);

            expect(res.status).toBe(404);
            expect(res.body.message).toBe('location_not_found');
        });
    });

    describe('PATCH /locations/:id', () => {
        it('REQ: returns 200 with updated location on success', async () => {
            const res = await request(app)
                .patch(`/locations/${VALID_ID}`)
                .send({ name: 'Updated Warehouse' });

            expect(res.status).toBe(200);
            expect(res.body.message_key).toBe('success.location_updated');
            expect(res.body.data.name).toBe('Updated Warehouse');
        });
    });

    describe('PATCH /locations/:id/deactivate', () => {
        it('REQ: returns 200 with deactivated message_key', async () => {
            const res = await request(app).patch(`/locations/${VALID_ID}/deactivate`);

            expect(res.status).toBe(200);
            expect(res.body.message_key).toBe('success.location_deactivated');
        });
    });
});