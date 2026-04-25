const express = require('express');
const request = require('supertest');

// Module-level flags for auth/role testing
let mockDenyAuth = false;
let mockDenyAccountContext = false;
let mockDenyRole = false;

jest.mock('../src/middleware/auth.middleware', () => (req, res, next) => {
    if (mockDenyAuth) {
        return res.status(401).json({ message: 'Unauthorized' });
    }
    req.user = { user_id: '507f1f77bcf86cd799439011' };
    next();
});

jest.mock('../src/middleware/requireAccountContext', () => (req, res, next) => {
    if (mockDenyAccountContext) {
        return res.status(403).json({ message: 'Account context required' });
    }
    req.account = {
        _id: '507f1f77bcf86cd799439012',
        account_type: 'customer',
        is_active: true,
    };
    req.activeMembership = {
        _id: '507f1f77bcf86cd799439013',
        role: 'admin',
    };
    next();
});

jest.mock('../src/middleware/requireAccountRoles', () => {
    const captured = [];
    const factory = (...args) => {
        captured.push(args);
        return (req, res, next) => {
            if (mockDenyRole) {
                return res.status(403).json({ message: 'Forbidden' });
            }
            next();
        };
    };
    factory.__capturedCalls = captured;
    return factory;
});

jest.mock('../src/modules/shipments/shipments.service', () => ({
    pickupFromSender: jest.fn(),
}));

const shipmentsRoutes = require('../src/modules/shipments/shipments.routes');
const shipmentsService = require('../src/modules/shipments/shipments.service');

function buildApp() {
    const app = express();
    app.use(express.json());
    app.use('/shipments', shipmentsRoutes);
    return app;
}

describe('shipment pickupFromSender endpoint Phase 5', () => {
    const app = buildApp();
    const shipmentId = '507f1f77bcf86cd799439030';
    const locationId = '507f1f77bcf86cd799439040';
    const driverId = '507f1f77bcf86cd799439055';
    const accountId = '507f1f77bcf86cd799439012';
    const initiatedByUserId = '507f1f77bcf86cd799439011';

    const shipmentAfterPickup = {
        _id: shipmentId,
        tracking_id: '123456789012',
        sender: { name: 'Sender', phone: '0931234567' },
        recipient: { name: 'Recipient', phone: '0937654321' },
        from_city_id: '507f1f77bcf86cd799439020',
        to_city_id: '507f1f77bcf86cd799439021',
        delivery_type: 'to_address',
        handover_method: 'drop_off',
        pickup_location_id: null,
        area: 'Mazzeh',
        address: 'Street 1',
        package_type_id: '507f1f77bcf86cd799439022',
        package_count: 1,
        is_cod: false,
        cod_amount: 0,
        unit_price: null,
        total_amount: null,
        fulfillment_type: 'private',
        owner_account_id: accountId,
        operator_account_id: null,
        fulfillment_account_id: accountId,
        reference_number: null,
        current_status: 'in_transit',
        current_holder: {
            holder_type: 'location',
            account_id: accountId,
            location_id: locationId,
            user_id: null,
            acquired_at: new Date('2026-01-01T01:00:00.000Z'),
        },
        active_assignment: null,
        status_reason_code: 'pickup_initiated',
        last_transfer_at: new Date('2026-01-01T01:00:00.000Z'),
        created_by: initiatedByUserId,
        created_at: new Date('2026-01-01T00:00:00.000Z'),
        updated_at: new Date('2026-01-01T01:00:00.000Z'),
    };

    beforeEach(() => {
        jest.clearAllMocks();
        mockDenyAuth = false;
        mockDenyAccountContext = false;
        mockDenyRole = false;
    });

    describe('POST /shipments/:id/pickup-from-sender success', () => {
        it('returns the formatted shipment response after location pickup', async () => {
            shipmentsService.pickupFromSender.mockResolvedValue({
                shipment: shipmentAfterPickup,
                packages: [{ package_tracking_id: '123456789012-01', package_index: 1 }],
            });

            const response = await request(app)
                .post(`/shipments/${shipmentId}/pickup-from-sender`)
                .send({
                    to_holder_type: 'location',
                    to_location_id: locationId,
                    to_user_id: null,
                    confirmation_method: 'scan',
                    override_reason: null,
                });

            expect(response.status).toBe(200);
            expect(response.body.message_key).toBe('success.shipment_picked_up_from_sender');
            expect(response.body.data).toMatchObject({
                id: shipmentId,
                tracking_id: '123456789012',
                current_status: 'in_transit',
                current_holder: {
                    holder_type: 'location',
                    account_id: accountId,
                    location_id: locationId,
                    user_id: null,
                },
            });
            expect(response.body.data.packages).toEqual([
                { package_tracking_id: '123456789012-01', package_index: 1 },
            ]);
            expect(shipmentsService.pickupFromSender).toHaveBeenCalledWith(
                shipmentId,
                expect.objectContaining({
                    to_holder_type: 'location',
                    to_location_id: locationId,
                    to_user_id: null,
                    confirmation_method: 'scan',
                    override_reason: null,
                    account: expect.objectContaining({ _id: accountId }),
                    initiated_by_user_id: initiatedByUserId,
                })
            );
        });

        it('returns the formatted shipment response after driver pickup', async () => {
            const driverShipment = {
                ...shipmentAfterPickup,
                current_holder: {
                    holder_type: 'driver',
                    account_id: accountId,
                    location_id: null,
                    user_id: driverId,
                    acquired_at: new Date('2026-01-01T01:00:00.000Z'),
                },
            };

            shipmentsService.pickupFromSender.mockResolvedValue({
                shipment: driverShipment,
                packages: [
                    { package_tracking_id: '123456789012-01', package_index: 1 },
                    { package_tracking_id: '123456789012-02', package_index: 2 },
                ],
            });

            const response = await request(app)
                .post(`/shipments/${shipmentId}/pickup-from-sender`)
                .send({
                    to_holder_type: 'driver',
                    to_location_id: null,
                    to_user_id: driverId,
                    confirmation_method: 'otp',
                    override_reason: null,
                });

            expect(response.status).toBe(200);
            expect(response.body.message_key).toBe('success.shipment_picked_up_from_sender');
            expect(response.body.data.current_holder).toMatchObject({
                holder_type: 'driver',
                user_id: driverId,
                location_id: null,
            });
            expect(response.body.data.packages).toHaveLength(2);
            expect(shipmentsService.pickupFromSender).toHaveBeenCalledWith(
                shipmentId,
                expect.objectContaining({
                    to_holder_type: 'driver',
                    to_location_id: null,
                    to_user_id: driverId,
                    confirmation_method: 'otp',
                })
            );
        });
    });

    describe('POST /shipments/:id/pickup-from-sender validation', () => {
        it('rejects when shipment id is invalid (not mongo id)', async () => {
            const response = await request(app)
                .post('/shipments/not-a-valid-id/pickup-from-sender')
                .send({
                    to_holder_type: 'location',
                    to_location_id: locationId,
                    to_user_id: null,
                    confirmation_method: 'scan',
                    override_reason: null,
                });

            expect(response.status).toBe(400);
            expect(response.body.message).toBe('validation_failed');
            expect(
                response.body.errors.some((error) => error.message_key === 'validation.shipment_id_invalid')
            ).toBe(true);
            expect(shipmentsService.pickupFromSender).not.toHaveBeenCalled();
        });

        it('rejects unsupported body fields', async () => {
            const response = await request(app)
                .post(`/shipments/${shipmentId}/pickup-from-sender`)
                .send({
                    to_holder_type: 'location',
                    to_location_id: locationId,
                    to_user_id: null,
                    confirmation_method: 'scan',
                    override_reason: null,
                    extra_field: 'should-not-be-here',
                });

            expect(response.status).toBe(400);
            expect(response.body.message).toBe('validation_failed');
            expect(
                response.body.errors.some(
                    (error) => error.message_key === 'validation.shipment_pickup_from_sender_field_not_allowed'
                )
            ).toBe(true);
            expect(shipmentsService.pickupFromSender).not.toHaveBeenCalled();
        });

        it('rejects when to_holder_type is missing', async () => {
            const response = await request(app)
                .post(`/shipments/${shipmentId}/pickup-from-sender`)
                .send({
                    to_location_id: locationId,
                    to_user_id: null,
                    confirmation_method: 'scan',
                    override_reason: null,
                });

            expect(response.status).toBe(400);
            expect(response.body.message).toBe('validation_failed');
            expect(
                response.body.errors.some(
                    (error) => error.message_key === 'validation.shipment_pickup_from_sender_to_holder_type_required'
                )
            ).toBe(true);
            expect(shipmentsService.pickupFromSender).not.toHaveBeenCalled();
        });

        it('rejects when to_holder_type is invalid', async () => {
            const response = await request(app)
                .post(`/shipments/${shipmentId}/pickup-from-sender`)
                .send({
                    to_holder_type: 'invalid_type',
                    to_location_id: locationId,
                    to_user_id: null,
                    confirmation_method: 'scan',
                    override_reason: null,
                });

            expect(response.status).toBe(400);
            expect(response.body.message).toBe('validation_failed');
            expect(
                response.body.errors.some(
                    (error) => error.message_key === 'validation.shipment_pickup_from_sender_to_holder_type_invalid'
                )
            ).toBe(true);
            expect(shipmentsService.pickupFromSender).not.toHaveBeenCalled();
        });

        it('rejects when location branch but to_location_id is missing', async () => {
            const response = await request(app)
                .post(`/shipments/${shipmentId}/pickup-from-sender`)
                .send({
                    to_holder_type: 'location',
                    to_location_id: null,
                    to_user_id: null,
                    confirmation_method: 'scan',
                    override_reason: null,
                });

            expect(response.status).toBe(400);
            expect(response.body.message).toBe('validation_failed');
            expect(
                response.body.errors.some(
                    (error) => error.message_key === 'validation.shipment_pickup_from_sender_to_location_id_required'
                )
            ).toBe(true);
            expect(shipmentsService.pickupFromSender).not.toHaveBeenCalled();
        });

        it('rejects when location branch but to_location_id is invalid (not mongo id)', async () => {
            const response = await request(app)
                .post(`/shipments/${shipmentId}/pickup-from-sender`)
                .send({
                    to_holder_type: 'location',
                    to_location_id: 'not-a-valid-id',
                    to_user_id: null,
                    confirmation_method: 'scan',
                    override_reason: null,
                });

            expect(response.status).toBe(400);
            expect(response.body.message).toBe('validation_failed');
            // The isMongoId() validator returns "Invalid value" if .withMessage() is not applied
            // We check that there's an error for the to_location_id field
            const locationIdError = response.body.errors.find((error) => error.field === 'to_location_id');
            expect(locationIdError).toBeDefined();
            expect(shipmentsService.pickupFromSender).not.toHaveBeenCalled();
        });

        it('rejects when location branch but to_user_id is provided', async () => {
            const response = await request(app)
                .post(`/shipments/${shipmentId}/pickup-from-sender`)
                .send({
                    to_holder_type: 'location',
                    to_location_id: locationId,
                    to_user_id: driverId,
                    confirmation_method: 'scan',
                    override_reason: null,
                });

            expect(response.status).toBe(400);
            expect(response.body.message).toBe('validation_failed');
            expect(
                response.body.errors.some(
                    (error) => error.message_key === 'validation.shipment_pickup_from_sender_to_user_id_forbidden'
                )
            ).toBe(true);
            expect(shipmentsService.pickupFromSender).not.toHaveBeenCalled();
        });

        it('rejects when driver branch but to_user_id is missing', async () => {
            const response = await request(app)
                .post(`/shipments/${shipmentId}/pickup-from-sender`)
                .send({
                    to_holder_type: 'driver',
                    to_location_id: null,
                    to_user_id: null,
                    confirmation_method: 'scan',
                    override_reason: null,
                });

            expect(response.status).toBe(400);
            expect(response.body.message).toBe('validation_failed');
            expect(
                response.body.errors.some(
                    (error) => error.message_key === 'validation.shipment_pickup_from_sender_to_user_id_required'
                )
            ).toBe(true);
            expect(shipmentsService.pickupFromSender).not.toHaveBeenCalled();
        });

        it('rejects when driver branch but to_user_id is invalid (not mongo id)', async () => {
            const response = await request(app)
                .post(`/shipments/${shipmentId}/pickup-from-sender`)
                .send({
                    to_holder_type: 'driver',
                    to_location_id: null,
                    to_user_id: 'not-a-valid-id',
                    confirmation_method: 'scan',
                    override_reason: null,
                });

            expect(response.status).toBe(400);
            expect(response.body.message).toBe('validation_failed');
            expect(
                response.body.errors.some(
                    (error) => error.message_key === 'validation.shipment_pickup_from_sender_to_user_id_invalid'
                )
            ).toBe(true);
            expect(shipmentsService.pickupFromSender).not.toHaveBeenCalled();
        });

        it('rejects when driver branch but to_location_id is provided', async () => {
            const response = await request(app)
                .post(`/shipments/${shipmentId}/pickup-from-sender`)
                .send({
                    to_holder_type: 'driver',
                    to_location_id: locationId,
                    to_user_id: driverId,
                    confirmation_method: 'scan',
                    override_reason: null,
                });

            expect(response.status).toBe(400);
            expect(response.body.message).toBe('validation_failed');
            expect(
                response.body.errors.some(
                    (error) => error.message_key === 'validation.shipment_pickup_from_sender_to_location_id_forbidden'
                )
            ).toBe(true);
            expect(shipmentsService.pickupFromSender).not.toHaveBeenCalled();
        });

        it('rejects when confirmation_method is missing', async () => {
            const response = await request(app)
                .post(`/shipments/${shipmentId}/pickup-from-sender`)
                .send({
                    to_holder_type: 'location',
                    to_location_id: locationId,
                    to_user_id: null,
                    override_reason: null,
                });

            expect(response.status).toBe(400);
            expect(response.body.message).toBe('validation_failed');
            expect(
                response.body.errors.some(
                    (error) => error.message_key === 'validation.shipment_pickup_from_sender_confirmation_method_required'
                )
            ).toBe(true);
            expect(shipmentsService.pickupFromSender).not.toHaveBeenCalled();
        });

        it('rejects when confirmation_method is invalid', async () => {
            const response = await request(app)
                .post(`/shipments/${shipmentId}/pickup-from-sender`)
                .send({
                    to_holder_type: 'location',
                    to_location_id: locationId,
                    to_user_id: null,
                    confirmation_method: 'invalid_method',
                    override_reason: null,
                });

            expect(response.status).toBe(400);
            expect(response.body.message).toBe('validation_failed');
            expect(
                response.body.errors.some(
                    (error) => error.message_key === 'validation.shipment_pickup_from_sender_confirmation_method_invalid'
                )
            ).toBe(true);
            expect(shipmentsService.pickupFromSender).not.toHaveBeenCalled();
        });

        it('rejects when confirmation_method is manual_override but override_reason is missing', async () => {
            const response = await request(app)
                .post(`/shipments/${shipmentId}/pickup-from-sender`)
                .send({
                    to_holder_type: 'location',
                    to_location_id: locationId,
                    to_user_id: null,
                    confirmation_method: 'manual_override',
                    override_reason: null,
                });

            expect(response.status).toBe(400);
            expect(response.body.message).toBe('validation_failed');
            expect(
                response.body.errors.some(
                    (error) => error.message_key === 'validation.shipment_pickup_from_sender_override_reason_required'
                )
            ).toBe(true);
            expect(shipmentsService.pickupFromSender).not.toHaveBeenCalled();
        });

        it('maps service errors to appropriate HTTP status codes', async () => {
            shipmentsService.pickupFromSender.mockRejectedValueOnce(new Error('shipment_not_found'));

            const notFoundResponse = await request(app)
                .post(`/shipments/${shipmentId}/pickup-from-sender`)
                .send({
                    to_holder_type: 'location',
                    to_location_id: locationId,
                    to_user_id: null,
                    confirmation_method: 'scan',
                    override_reason: null,
                });

            expect(notFoundResponse.status).toBe(404);
            expect(notFoundResponse.body.message_key).toBe('validation.shipment_not_found');

            shipmentsService.pickupFromSender.mockRejectedValueOnce(
                new Error('shipment_pickup_from_sender_not_in_created_status')
            );

            const conflictResponse = await request(app)
                .post(`/shipments/${shipmentId}/pickup-from-sender`)
                .send({
                    to_holder_type: 'location',
                    to_location_id: locationId,
                    to_user_id: null,
                    confirmation_method: 'scan',
                    override_reason: null,
                });

            expect(conflictResponse.status).toBe(409);
            expect(conflictResponse.body.message_key).toBe('validation.shipment_pickup_from_sender_not_in_created_status');

            shipmentsService.pickupFromSender.mockRejectedValueOnce(
                new Error('shipment_holder_account_mismatch')
            );

            const forbiddenResponse = await request(app)
                .post(`/shipments/${shipmentId}/pickup-from-sender`)
                .send({
                    to_holder_type: 'location',
                    to_location_id: locationId,
                    to_user_id: null,
                    confirmation_method: 'scan',
                    override_reason: null,
                });

            expect(forbiddenResponse.status).toBe(403);
            expect(forbiddenResponse.body.message_key).toBe('validation.shipment_holder_account_mismatch');

            shipmentsService.pickupFromSender.mockRejectedValueOnce(
                new Error('shipment_pickup_from_sender_location_not_found')
            );

            const locationNotFoundResponse = await request(app)
                .post(`/shipments/${shipmentId}/pickup-from-sender`)
                .send({
                    to_holder_type: 'location',
                    to_location_id: locationId,
                    to_user_id: null,
                    confirmation_method: 'scan',
                    override_reason: null,
                });

            expect(locationNotFoundResponse.status).toBe(400);
            expect(locationNotFoundResponse.body.message_key).toBe('validation.shipment_pickup_from_sender_location_not_found');
        });
    });

    describe('POST /shipments/:id/pickup-from-sender auth and role enforcement', () => {
        it('returns 401 when auth middleware denies access', async () => {
            mockDenyAuth = true;
            const response = await request(app)
                .post(`/shipments/${shipmentId}/pickup-from-sender`)
                .send({
                    to_holder_type: 'location',
                    to_location_id: locationId,
                    to_user_id: null,
                    confirmation_method: 'scan',
                    override_reason: null,
                });

            expect(response.status).toBe(401);
            expect(shipmentsService.pickupFromSender).not.toHaveBeenCalled();
        });

        it('returns 403 when account context middleware denies access', async () => {
            mockDenyAccountContext = true;
            const response = await request(app)
                .post(`/shipments/${shipmentId}/pickup-from-sender`)
                .send({
                    to_holder_type: 'location',
                    to_location_id: locationId,
                    to_user_id: null,
                    confirmation_method: 'scan',
                    override_reason: null,
                });

            expect(response.status).toBe(403);
            expect(shipmentsService.pickupFromSender).not.toHaveBeenCalled();
        });

        it('returns 403 when role middleware denies access', async () => {
            mockDenyRole = true;
            const response = await request(app)
                .post(`/shipments/${shipmentId}/pickup-from-sender`)
                .send({
                    to_holder_type: 'location',
                    to_location_id: locationId,
                    to_user_id: null,
                    confirmation_method: 'scan',
                    override_reason: null,
                });

            expect(response.status).toBe(403);
            expect(shipmentsService.pickupFromSender).not.toHaveBeenCalled();
        });
    });

    describe('route role configuration', () => {
        it('allows fulfillment-side admin, operations and driver roles', () => {
            const requireAccountRoles = require('../src/middleware/requireAccountRoles');
            const callsWithDriver = requireAccountRoles.__capturedCalls.filter(
                (call) => Array.isArray(call[0]) && call[0].includes('driver')
            );

            expect(callsWithDriver.length).toBeGreaterThan(0);
            expect(callsWithDriver[0][0]).toEqual(
                expect.arrayContaining(['admin', 'operations', 'driver'])
            );
        });
    });
});
