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

jest.mock('../src/middleware/requireAccountRoles', () => () => (req, res, next) => {
    if (mockDenyRole) {
        return res.status(403).json({ message: 'Forbidden' });
    }
    next();
});

jest.mock('../src/modules/shipments/shipments.service', () => ({
    receiveAtLocation: jest.fn(),
}));

const shipmentsRoutes = require('../src/modules/shipments/shipments.routes');
const shipmentsService = require('../src/modules/shipments/shipments.service');

function buildApp() {
    const app = express();
    app.use(express.json());
    app.use('/shipments', shipmentsRoutes);
    return app;
}

describe('shipment receiveAtLocation endpoint Phase 6', () => {
    const app = buildApp();
    const shipmentId = '507f1f77bcf86cd799439030';
    const locationId = '507f1f77bcf86cd799439040';
    const driverId = '507f1f77bcf86cd799439055';
    const accountId = '507f1f77bcf86cd799439012';
    const initiatedByUserId = '507f1f77bcf86cd799439011';

    const shipmentAfterReceive = {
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
        status_reason_code: 'received_at_location',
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

    describe('POST /shipments/:id/receive-at-location success', () => {
        it('returns the formatted shipment response after receiving at location', async () => {
            shipmentsService.receiveAtLocation.mockResolvedValue({
                shipment: shipmentAfterReceive,
                packages: [{ package_tracking_id: '123456789012-01', package_index: 1 }],
            });

            const response = await request(app)
                .post(`/shipments/${shipmentId}/receive-at-location`)
                .send({
                    to_location_id: locationId,
                    confirmation_method: 'scan',
                    override_reason: null,
                });

            expect(response.status).toBe(200);
            expect(response.body.message_key).toBe('success.shipment_received_at_location');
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
                active_assignment: null,
            });
            expect(response.body.data.packages).toEqual([
                { package_tracking_id: '123456789012-01', package_index: 1 },
            ]);
            expect(shipmentsService.receiveAtLocation).toHaveBeenCalledWith(
                shipmentId,
                expect.objectContaining({
                    to_location_id: locationId,
                    confirmation_method: 'scan',
                    override_reason: null,
                    account: expect.objectContaining({ _id: accountId }),
                    initiated_by_user_id: initiatedByUserId,
                })
            );
        });

        it('returns formatted response with manual_override confirmation', async () => {
            shipmentsService.receiveAtLocation.mockResolvedValue({
                shipment: shipmentAfterReceive,
                packages: [{ package_tracking_id: '123456789012-01', package_index: 1 }],
            });

            const response = await request(app)
                .post(`/shipments/${shipmentId}/receive-at-location`)
                .send({
                    to_location_id: locationId,
                    confirmation_method: 'manual_override',
                    override_reason: 'driver_unable_to_proceed',
                });

            expect(response.status).toBe(200);
            expect(response.body.message_key).toBe('success.shipment_received_at_location');
            expect(response.body.data.current_holder.holder_type).toBe('location');
            expect(shipmentsService.receiveAtLocation).toHaveBeenCalledWith(
                shipmentId,
                expect.objectContaining({
                    confirmation_method: 'manual_override',
                    override_reason: 'driver_unable_to_proceed',
                })
            );
        });

        it('preserves null active_assignment in response', async () => {
            const shipmentWithNullAssignment = { ...shipmentAfterReceive, active_assignment: null };

            shipmentsService.receiveAtLocation.mockResolvedValue({
                shipment: shipmentWithNullAssignment,
                packages: [{ package_tracking_id: '123456789012-01', package_index: 1 }],
            });

            const response = await request(app)
                .post(`/shipments/${shipmentId}/receive-at-location`)
                .send({
                    to_location_id: locationId,
                    confirmation_method: 'scan',
                    override_reason: null,
                });

            expect(response.status).toBe(200);
            expect(response.body.data.active_assignment).toBeNull();
        });

        it('returns multiple packages in response', async () => {
            shipmentsService.receiveAtLocation.mockResolvedValue({
                shipment: shipmentAfterReceive,
                packages: [
                    { package_tracking_id: '123456789012-01', package_index: 1 },
                    { package_tracking_id: '123456789012-02', package_index: 2 },
                    { package_tracking_id: '123456789012-03', package_index: 3 },
                ],
            });

            const response = await request(app)
                .post(`/shipments/${shipmentId}/receive-at-location`)
                .send({
                    to_location_id: locationId,
                    confirmation_method: 'otp',
                    override_reason: null,
                });

            expect(response.status).toBe(200);
            expect(response.body.data.packages).toHaveLength(3);
            expect(response.body.data.packages[0].package_tracking_id).toBe('123456789012-01');
            expect(response.body.data.packages[1].package_tracking_id).toBe('123456789012-02');
            expect(response.body.data.packages[2].package_tracking_id).toBe('123456789012-03');
        });
    });

    describe('POST /shipments/:id/receive-at-location authentication', () => {
        it('returns 401 when not authenticated', async () => {
            mockDenyAuth = true;

            const response = await request(app)
                .post(`/shipments/${shipmentId}/receive-at-location`)
                .send({
                    to_location_id: locationId,
                    confirmation_method: 'scan',
                    override_reason: null,
                });

            expect(response.status).toBe(401);
            expect(shipmentsService.receiveAtLocation).not.toHaveBeenCalled();
        });

        it('returns 403 when account context is missing', async () => {
            mockDenyAccountContext = true;

            const response = await request(app)
                .post(`/shipments/${shipmentId}/receive-at-location`)
                .send({
                    to_location_id: locationId,
                    confirmation_method: 'scan',
                    override_reason: null,
                });

            expect(response.status).toBe(403);
            expect(shipmentsService.receiveAtLocation).not.toHaveBeenCalled();
        });

        it('returns 403 when required role is missing', async () => {
            mockDenyRole = true;

            const response = await request(app)
                .post(`/shipments/${shipmentId}/receive-at-location`)
                .send({
                    to_location_id: locationId,
                    confirmation_method: 'scan',
                    override_reason: null,
                });

            expect(response.status).toBe(403);
            expect(shipmentsService.receiveAtLocation).not.toHaveBeenCalled();
        });
    });

    describe('POST /shipments/:id/receive-at-location validation', () => {
        it('rejects when shipment id is invalid (not mongo id)', async () => {
            const response = await request(app)
                .post('/shipments/not-a-valid-id/receive-at-location')
                .send({
                    to_location_id: locationId,
                    confirmation_method: 'scan',
                    override_reason: null,
                });

            expect(response.status).toBe(400);
            expect(response.body.message).toBe('validation_failed');
            expect(
                response.body.errors.some((error) => error.message_key === 'validation.shipment_id_invalid')
            ).toBe(true);
            expect(shipmentsService.receiveAtLocation).not.toHaveBeenCalled();
        });

        it('rejects unsupported body fields', async () => {
            const response = await request(app)
                .post(`/shipments/${shipmentId}/receive-at-location`)
                .send({
                    to_location_id: locationId,
                    confirmation_method: 'scan',
                    override_reason: null,
                    extra_field: 'should-not-be-here',
                });

            expect(response.status).toBe(400);
            expect(response.body.message).toBe('validation_failed');
            expect(
                response.body.errors.some(
                    (error) => error.message_key === 'validation.shipment_receive_at_location_field_not_allowed'
                )
            ).toBe(true);
            expect(shipmentsService.receiveAtLocation).not.toHaveBeenCalled();
        });

        it('rejects when to_location_id is missing', async () => {
            const response = await request(app)
                .post(`/shipments/${shipmentId}/receive-at-location`)
                .send({
                    confirmation_method: 'scan',
                    override_reason: null,
                });

            expect(response.status).toBe(400);
            expect(response.body.message).toBe('validation_failed');
            expect(
                response.body.errors.some(
                    (error) => error.message_key === 'validation.shipment_receive_at_location_to_location_id_required'
                )
            ).toBe(true);
            expect(shipmentsService.receiveAtLocation).not.toHaveBeenCalled();
        });

        it('rejects when to_location_id is not a valid mongo id', async () => {
            const response = await request(app)
                .post(`/shipments/${shipmentId}/receive-at-location`)
                .send({
                    to_location_id: 'not-a-valid-id',
                    confirmation_method: 'scan',
                    override_reason: null,
                });

            expect(response.status).toBe(400);
            expect(response.body.message).toBe('validation_failed');
            expect(
                response.body.errors.some(
                    (error) => error.message_key === 'validation.shipment_receive_at_location_to_location_id_invalid'
                )
            ).toBe(true);
            expect(shipmentsService.receiveAtLocation).not.toHaveBeenCalled();
        });

        it('rejects when confirmation_method is missing', async () => {
            const response = await request(app)
                .post(`/shipments/${shipmentId}/receive-at-location`)
                .send({
                    to_location_id: locationId,
                    override_reason: null,
                });

            expect(response.status).toBe(400);
            expect(response.body.message).toBe('validation_failed');
            expect(
                response.body.errors.some(
                    (error) => error.message_key === 'validation.shipment_receive_at_location_confirmation_method_required'
                )
            ).toBe(true);
            expect(shipmentsService.receiveAtLocation).not.toHaveBeenCalled();
        });

        it('rejects when confirmation_method is invalid', async () => {
            const response = await request(app)
                .post(`/shipments/${shipmentId}/receive-at-location`)
                .send({
                    to_location_id: locationId,
                    confirmation_method: 'invalid_method',
                    override_reason: null,
                });

            expect(response.status).toBe(400);
            expect(response.body.message).toBe('validation_failed');
            expect(
                response.body.errors.some(
                    (error) => error.message_key === 'validation.shipment_receive_at_location_confirmation_method_invalid'
                )
            ).toBe(true);
            expect(shipmentsService.receiveAtLocation).not.toHaveBeenCalled();
        });

        it('rejects when confirmation_method is manual_override but override_reason is missing', async () => {
            const response = await request(app)
                .post(`/shipments/${shipmentId}/receive-at-location`)
                .send({
                    to_location_id: locationId,
                    confirmation_method: 'manual_override',
                });

            expect(response.status).toBe(400);
            expect(response.body.message).toBe('validation_failed');
            expect(
                response.body.errors.some(
                    (error) => error.message_key === 'validation.shipment_receive_at_location_override_reason_required'
                )
            ).toBe(true);
            expect(shipmentsService.receiveAtLocation).not.toHaveBeenCalled();
        });

        it('accepts when confirmation_method is not manual_override and override_reason is missing', async () => {
            shipmentsService.receiveAtLocation.mockResolvedValue({
                shipment: shipmentAfterReceive,
                packages: [{ package_tracking_id: '123456789012-01', package_index: 1 }],
            });

            const response = await request(app)
                .post(`/shipments/${shipmentId}/receive-at-location`)
                .send({
                    to_location_id: locationId,
                    confirmation_method: 'scan',
                });

            expect(response.status).toBe(200);
            expect(shipmentsService.receiveAtLocation).toHaveBeenCalled();
        });

        it('rejects empty body', async () => {
            const response = await request(app)
                .post(`/shipments/${shipmentId}/receive-at-location`)
                .send({});

            expect(response.status).toBe(400);
            expect(response.body.message).toBe('validation_failed');
            expect(shipmentsService.receiveAtLocation).not.toHaveBeenCalled();
        });

        it('rejects array body', async () => {
            const response = await request(app)
                .post(`/shipments/${shipmentId}/receive-at-location`)
                .send([]);

            expect(response.status).toBe(400);
            expect(response.body.message).toBe('validation_failed');
            expect(shipmentsService.receiveAtLocation).not.toHaveBeenCalled();
        });
    });

    describe('POST /shipments/:id/receive-at-location service errors', () => {
        it('handles service error shipment_not_found', async () => {
            shipmentsService.receiveAtLocation.mockRejectedValue(new Error('shipment_not_found'));

            const response = await request(app)
                .post(`/shipments/${shipmentId}/receive-at-location`)
                .send({
                    to_location_id: locationId,
                    confirmation_method: 'scan',
                    override_reason: null,
                });

            expect(response.status).toBe(404);
            expect(response.body.message_key).toBe('validation.shipment_not_found');
        });

        it('handles service error shipment_receive_at_location_not_in_transit', async () => {
            shipmentsService.receiveAtLocation.mockRejectedValue(
                new Error('shipment_receive_at_location_not_in_transit')
            );

            const response = await request(app)
                .post(`/shipments/${shipmentId}/receive-at-location`)
                .send({
                    to_location_id: locationId,
                    confirmation_method: 'scan',
                    override_reason: null,
                });

            expect(response.status).toBe(409);
            expect(response.body.message_key).toBe(
                'validation.shipment_receive_at_location_not_in_transit'
            );
        });

        it('handles service error shipment_receive_at_location_holder_not_driver', async () => {
            shipmentsService.receiveAtLocation.mockRejectedValue(
                new Error('shipment_receive_at_location_holder_not_driver')
            );

            const response = await request(app)
                .post(`/shipments/${shipmentId}/receive-at-location`)
                .send({
                    to_location_id: locationId,
                    confirmation_method: 'scan',
                    override_reason: null,
                });

            expect(response.status).toBe(409);
            expect(response.body.message_key).toBe(
                'validation.shipment_receive_at_location_holder_not_driver'
            );
        });

        it('handles service error shipment_receive_at_location_location_not_found', async () => {
            shipmentsService.receiveAtLocation.mockRejectedValue(
                new Error('shipment_receive_at_location_location_not_found')
            );

            const response = await request(app)
                .post(`/shipments/${shipmentId}/receive-at-location`)
                .send({
                    to_location_id: locationId,
                    confirmation_method: 'scan',
                    override_reason: null,
                });

            expect(response.status).toBe(400);
            expect(response.body.message_key).toBe(
                'validation.shipment_receive_at_location_location_not_found'
            );
        });

        it('handles service error shipment_receive_at_location_location_inactive', async () => {
            shipmentsService.receiveAtLocation.mockRejectedValue(
                new Error('shipment_receive_at_location_location_inactive')
            );

            const response = await request(app)
                .post(`/shipments/${shipmentId}/receive-at-location`)
                .send({
                    to_location_id: locationId,
                    confirmation_method: 'scan',
                    override_reason: null,
                });

            expect(response.status).toBe(400);
            expect(response.body.message_key).toBe(
                'validation.shipment_receive_at_location_location_inactive'
            );
        });

        it('handles service error shipment_receive_at_location_location_account_mismatch', async () => {
            shipmentsService.receiveAtLocation.mockRejectedValue(
                new Error('shipment_receive_at_location_location_account_mismatch')
            );

            const response = await request(app)
                .post(`/shipments/${shipmentId}/receive-at-location`)
                .send({
                    to_location_id: locationId,
                    confirmation_method: 'scan',
                    override_reason: null,
                });

            expect(response.status).toBe(403);
            expect(response.body.message_key).toBe(
                'validation.shipment_receive_at_location_location_account_mismatch'
            );
        });
    });
});
