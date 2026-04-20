const express = require('express');
const request = require('supertest');

jest.mock('../src/middleware/auth.middleware', () => (req, res, next) => {
    req.user = { user_id: 'test-user-id' };
    next();
});

jest.mock('../src/middleware/requireOperatorAdmin', () => (req, res, next) => next());

jest.mock('../src/modules/pickup_locations/pickup_locations.service', () => ({
    createPickupLocation: jest.fn(),
    listPickupLocations: jest.fn(),
    getPickupLocationById: jest.fn(),
    updatePickupLocation: jest.fn(),
    deactivatePickupLocation: jest.fn(),
}));

const pickupLocationsService = require('../src/modules/pickup_locations/pickup_locations.service');
const pickupLocationsRoutes = require('../src/modules/pickup_locations/pickup_locations.routes');

function buildApp() {
    const app = express();
    app.use(express.json());
    app.use('/pickup-locations', pickupLocationsRoutes);
    return app;
}

const VALID_ID = '507f1f77bcf86cd799439011';
const ACCOUNT_ID = '507f1f77bcf86cd799439012';
const DEST_ID = '507f1f77bcf86cd799439013';

const MOCK_PICKUP_LOCATION = {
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

describe('Pickup Locations endpoint requirements (spec suite)', () => {
    let app;

    beforeEach(() => {
        app = buildApp();
        jest.clearAllMocks();
        pickupLocationsService.createPickupLocation.mockResolvedValue(MOCK_PICKUP_LOCATION);
        pickupLocationsService.listPickupLocations.mockResolvedValue([MOCK_PICKUP_LOCATION]);
        pickupLocationsService.getPickupLocationById.mockResolvedValue(MOCK_PICKUP_LOCATION);
        pickupLocationsService.updatePickupLocation.mockResolvedValue({ ...MOCK_PICKUP_LOCATION, name: 'Updated Warehouse' });
        pickupLocationsService.deactivatePickupLocation.mockResolvedValue(undefined);
    });

    // ─── POST /pickup-locations ───────────────────────────────────────────

    describe('POST /pickup-locations', () => {
        const validPayload = {
            account_id: ACCOUNT_ID,
            name: 'Main Warehouse',
            destination_id: DEST_ID,
        };

        it('REQ: returns 201 with pickup location data on success', async () => {
            const res = await request(app)
                .post('/pickup-locations')
                .send(validPayload);

            expect(res.status).toBe(201);
            expect(res.body.message_key).toBe('success.pickup_location_created');
            expect(res.body.data).toMatchObject({
                name: 'Main Warehouse',
                account_id: ACCOUNT_ID,
                is_active: true,
            });
        });

        it('REQ: returns 400 with message_key when account not found', async () => {
            pickupLocationsService.createPickupLocation.mockRejectedValue(new Error('account_not_found'));

            const res = await request(app).post('/pickup-locations').send(validPayload);

            expect(res.status).toBe(400);
            expect(res.body.message_key).toBe('validation.account_not_found');
        });

        it('REQ: returns 400 with message_key when account is not logistics type', async () => {
            pickupLocationsService.createPickupLocation.mockRejectedValue(new Error('account_not_logistics'));

            const res = await request(app).post('/pickup-locations').send(validPayload);

            expect(res.status).toBe(400);
            expect(res.body.message_key).toBe('validation.account_not_logistics');
        });

        it('REQ: returns 400 with message_key when destination not found', async () => {
            pickupLocationsService.createPickupLocation.mockRejectedValue(new Error('destination_not_found'));

            const res = await request(app).post('/pickup-locations').send(validPayload);

            expect(res.status).toBe(400);
            expect(res.body.message_key).toBe('validation.destination_not_found');
        });

        it('REQ: returns 400 with message_key when pickup location name already exists for account', async () => {
            pickupLocationsService.createPickupLocation.mockRejectedValue(new Error('pickup_location_already_exists'));

            const res = await request(app).post('/pickup-locations').send(validPayload);

            expect(res.status).toBe(400);
            expect(res.body.message_key).toBe('validation.pickup_location_already_exists');
        });
    });

    // ─── GET /pickup-locations ────────────────────────────────────────────

    describe('GET /pickup-locations', () => {
        it('REQ: returns 200 with array of pickup locations', async () => {
            const res = await request(app).get('/pickup-locations');

            expect(res.status).toBe(200);
            expect(res.body.message_key).toBe('success.pickup_locations_fetched');
            expect(Array.isArray(res.body.data)).toBe(true);
            expect(res.body.data[0]).toMatchObject({ name: 'Main Warehouse' });
        });

        it('REQ: forwards account_id and destination_id query filters to service', async () => {
            await request(app).get(`/pickup-locations?account_id=${ACCOUNT_ID}&destination_id=${DEST_ID}`);

            expect(pickupLocationsService.listPickupLocations).toHaveBeenCalledWith({
                account_id: ACCOUNT_ID,
                destination_id: DEST_ID,
            });
        });
    });

    // ─── GET /pickup-locations/:id ────────────────────────────────────────

    describe('GET /pickup-locations/:id', () => {
        it('REQ: returns 200 with pickup location data for valid id', async () => {
            const res = await request(app).get(`/pickup-locations/${VALID_ID}`);

            expect(res.status).toBe(200);
            expect(res.body.message_key).toBe('success.pickup_location_fetched');
            expect(res.body.data).toMatchObject({ name: 'Main Warehouse' });
        });

        it('REQ: returns 404 when pickup location not found', async () => {
            pickupLocationsService.getPickupLocationById.mockResolvedValue(null);

            const res = await request(app).get(`/pickup-locations/507f1f77bcf86cd799439099`);

            expect(res.status).toBe(404);
            expect(res.body.message).toBe('pickup_location_not_found');
        });
    });

    // ─── PATCH /pickup-locations/:id ──────────────────────────────────────

    describe('PATCH /pickup-locations/:id', () => {
        it('REQ: returns 200 with updated pickup location on success', async () => {
            const res = await request(app)
                .patch(`/pickup-locations/${VALID_ID}`)
                .send({ name: 'Updated Warehouse' });

            expect(res.status).toBe(200);
            expect(res.body.message_key).toBe('success.pickup_location_updated');
            expect(res.body.data.name).toBe('Updated Warehouse');
        });
    });

    // ─── PATCH /pickup-locations/:id/deactivate ───────────────────────────

    describe('PATCH /pickup-locations/:id/deactivate', () => {
        it('REQ: returns 200 with deactivated message_key', async () => {
            const res = await request(app).patch(`/pickup-locations/${VALID_ID}/deactivate`);

            expect(res.status).toBe(200);
            expect(res.body.message_key).toBe('success.pickup_location_deactivated');
        });
    });
});
