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
    assignShipment: jest.fn(),
    unassignShipment: jest.fn(),
}));

const shipmentsRoutes = require('../src/modules/shipments/shipments.routes');
const shipmentsService = require('../src/modules/shipments/shipments.service');

function buildApp() {
    const app = express();
    app.use(express.json());
    app.use('/shipments', shipmentsRoutes);
    return app;
}

describe('shipment assignment endpoints Phase 4', () => {
    const app = buildApp();
    const shipmentId = '507f1f77bcf86cd799439030';
    const driverId = '507f1f77bcf86cd799439055';
    const assignedById = '507f1f77bcf86cd799439011';
    const accountId = '507f1f77bcf86cd799439012';

    const assignedShipment = {
        _id: shipmentId,
        tracking_id: '123456789012',
        sender: { name: 'Sender', phone: '0931234567' },
        recipient: { name: 'Recipient', phone: '0937654321' },
        from_city_id: '507f1f77bcf86cd799439020',
        to_city_id: '507f1f77bcf86cd799439021',
        delivery_type: 'to_address',
        handover_method: 'drop_off',
        collection_location_id: null,
        area: 'Mazzeh',
        address: 'Street 1',
        package_type_id: '507f1f77bcf86cd799439022',
        package_count: 1,
        is_cod: false,
        cod_amount: 0,
        unit_price: null,
        total_amount: null,
        fulfillment_type: 'private',
        origin_account_id: accountId,
        current_account_id: null,
        route_chain: { hops: [] },
        partner_id: null,
        reference_number: null,
        current_status: 'in_transit',
        current_holder: {
            holder_type: 'location',
            account_id: accountId,
            location_id: '507f1f77bcf86cd799439024',
            user_id: null,
            acquired_at: new Date('2026-01-01T00:00:00.000Z'),
        },
        active_assignment: {
            driver_user_id: driverId,
            account_id: accountId,
            assignment_type: 'delivery',
            assigned_by: assignedById,
            assigned_at: new Date('2026-01-01T12:00:00.000Z'),
        },
        status_reason_code: 'handover_confirmed',
        last_event_at: new Date('2026-01-01T11:00:00.000Z'),
        created_by: assignedById,
        created_at: new Date('2026-01-01T00:00:00.000Z'),
        updated_at: new Date('2026-01-01T12:00:00.000Z'),
    };

    beforeEach(() => {
        jest.clearAllMocks();
        mockDenyAuth = false;
        mockDenyAccountContext = false;
        mockDenyRole = false;
    });

    it('POST /shipments/:id/assignments returns the formatted shipment response', async () => {
        shipmentsService.assignShipment.mockResolvedValue({
            shipment: assignedShipment,
            packages: [{ package_tracking_id: '123456789012-01', package_index: 1 }],
        });

        const response = await request(app)
            .post(`/shipments/${shipmentId}/assignments`)
            .send({
                driver_user_id: driverId,
                assignment_type: 'delivery',
            });

        expect(response.status).toBe(200);
        expect(response.body.message_key).toBe('success.shipment_assigned');
        expect(response.body.data).toMatchObject({
            id: shipmentId,
            tracking_id: '123456789012',
            current_status: 'in_transit',
            active_assignment: {
                driver_user_id: driverId,
                account_id: accountId,
                assignment_type: 'delivery',
                assigned_by: assignedById,
            },
        });
        expect(response.body.data.packages).toEqual([
            { package_tracking_id: '123456789012-01', package_index: 1 },
        ]);
        expect(shipmentsService.assignShipment).toHaveBeenCalledWith(
            shipmentId,
            expect.objectContaining({
                driver_user_id: driverId,
                assignment_type: 'delivery',
                assigned_by: assignedById,
                account: expect.objectContaining({ _id: accountId }),
            })
        );
    });

    it('POST /shipments/:id/assignments rejects unsupported body fields', async () => {
        const response = await request(app)
            .post(`/shipments/${shipmentId}/assignments`)
            .send({
                driver_user_id: driverId,
                assignment_type: 'delivery',
                assigned_at: '2026-01-01T12:00:00.000Z',
            });

        expect(response.status).toBe(400);
        expect(response.body.message).toBe('validation_failed');
        expect(
            response.body.errors.some((error) => error.message_key === 'validation.shipment_assignment_field_not_allowed')
        ).toBe(true);
        expect(shipmentsService.assignShipment).not.toHaveBeenCalled();
    });

    it('POST /shipments/:id/assignments maps assignment conflicts and forbidden errors', async () => {
        shipmentsService.assignShipment.mockRejectedValueOnce(new Error('shipment_terminal_not_assignable'));

        const conflictResponse = await request(app)
            .post(`/shipments/${shipmentId}/assignments`)
            .send({
                driver_user_id: driverId,
                assignment_type: 'delivery',
            });

        expect(conflictResponse.status).toBe(409);
        expect(conflictResponse.body.message_key).toBe('validation.shipment_terminal_not_assignable');

        shipmentsService.assignShipment.mockRejectedValueOnce(new Error('shipment_holder_account_mismatch'));

        const forbiddenResponse = await request(app)
            .post(`/shipments/${shipmentId}/assignments`)
            .send({
                driver_user_id: driverId,
                assignment_type: 'delivery',
            });

        expect(forbiddenResponse.status).toBe(403);
        expect(forbiddenResponse.body.message_key).toBe('validation.shipment_holder_account_mismatch');
    });

    it('DELETE /shipments/:id/assignments/current clears the assignment idempotently', async () => {
        shipmentsService.unassignShipment.mockResolvedValue({
            shipment: {
                ...assignedShipment,
                active_assignment: null,
            },
            packages: [],
        });

        const response = await request(app)
            .delete(`/shipments/${shipmentId}/assignments/current`);

        expect(response.status).toBe(200);
        expect(response.body.message_key).toBe('success.shipment_unassigned');
        expect(response.body.data.active_assignment).toBeNull();
        expect(shipmentsService.unassignShipment).toHaveBeenCalledWith(
            shipmentId,
            expect.objectContaining({
                account: expect.objectContaining({ _id: accountId }),
            })
        );
    });

    it('DELETE /shipments/:id/assignments/current maps not found errors', async () => {
        shipmentsService.unassignShipment.mockRejectedValue(new Error('shipment_not_found'));

        const response = await request(app)
            .delete(`/shipments/${shipmentId}/assignments/current`);

        expect(response.status).toBe(404);
        expect(response.body.message_key).toBe('validation.shipment_not_found');
    });

    describe('POST /shipments/:id/assignments validation', () => {
        it('rejects when shipment id is invalid (not mongo id)', async () => {
            const response = await request(app)
                .post('/shipments/not-a-valid-id/assignments')
                .send({
                    driver_user_id: driverId,
                    assignment_type: 'delivery',
                });

            expect(response.status).toBe(400);
            expect(response.body.message).toBe('validation_failed');
            expect(
                response.body.errors.some((error) => error.message_key === 'validation.shipment_id_invalid')
            ).toBe(true);
            expect(shipmentsService.assignShipment).not.toHaveBeenCalled();
        });

        it('rejects when driver_user_id is missing', async () => {
            const response = await request(app)
                .post(`/shipments/${shipmentId}/assignments`)
                .send({
                    assignment_type: 'delivery',
                });

            expect(response.status).toBe(400);
            expect(response.body.message).toBe('validation_failed');
            expect(
                response.body.errors.some(
                    (error) => error.message_key === 'validation.shipment_assignment_driver_user_id_required'
                )
            ).toBe(true);
            expect(shipmentsService.assignShipment).not.toHaveBeenCalled();
        });

        it('rejects when driver_user_id is invalid (not mongo id)', async () => {
            const response = await request(app)
                .post(`/shipments/${shipmentId}/assignments`)
                .send({
                    driver_user_id: 'not-a-valid-id',
                    assignment_type: 'delivery',
                });

            expect(response.status).toBe(400);
            expect(response.body.message).toBe('validation_failed');
            expect(
                response.body.errors.some(
                    (error) => error.message_key === 'validation.shipment_assignment_driver_user_id_invalid'
                )
            ).toBe(true);
            expect(shipmentsService.assignShipment).not.toHaveBeenCalled();
        });

        it('rejects when assignment_type is missing', async () => {
            const response = await request(app)
                .post(`/shipments/${shipmentId}/assignments`)
                .send({
                    driver_user_id: driverId,
                });

            expect(response.status).toBe(400);
            expect(response.body.message).toBe('validation_failed');
            expect(
                response.body.errors.some(
                    (error) => error.message_key === 'validation.shipment_assignment_type_required'
                )
            ).toBe(true);
            expect(shipmentsService.assignShipment).not.toHaveBeenCalled();
        });

        it('rejects when assignment_type is invalid', async () => {
            const response = await request(app)
                .post(`/shipments/${shipmentId}/assignments`)
                .send({
                    driver_user_id: driverId,
                    assignment_type: 'invalid_type',
                });

            expect(response.status).toBe(400);
            expect(response.body.message).toBe('validation_failed');
            expect(
                response.body.errors.some(
                    (error) => error.message_key === 'validation.shipment_assignment_type_invalid'
                )
            ).toBe(true);
            expect(shipmentsService.assignShipment).not.toHaveBeenCalled();
        });
    });

    describe('DELETE /shipments/:id/assignments/current validation', () => {
        it('rejects when shipment id is invalid (not mongo id)', async () => {
            const response = await request(app)
                .delete('/shipments/not-a-valid-id/assignments/current');

            expect(response.status).toBe(400);
            expect(response.body.message).toBe('validation_failed');
            expect(
                response.body.errors.some((error) => error.message_key === 'validation.shipment_id_invalid')
            ).toBe(true);
            expect(shipmentsService.unassignShipment).not.toHaveBeenCalled();
        });
    });

    describe('POST /shipments/:id/assignments auth and role enforcement', () => {
        it('returns 401 when auth middleware denies access', async () => {
            mockDenyAuth = true;
            const response = await request(app)
                .post(`/shipments/${shipmentId}/assignments`)
                .send({
                    driver_user_id: driverId,
                    assignment_type: 'delivery',
                });

            expect(response.status).toBe(401);
            expect(shipmentsService.assignShipment).not.toHaveBeenCalled();
        });

        it('returns 403 when account context middleware denies access', async () => {
            mockDenyAccountContext = true;
            const response = await request(app)
                .post(`/shipments/${shipmentId}/assignments`)
                .send({
                    driver_user_id: driverId,
                    assignment_type: 'delivery',
                });

            expect(response.status).toBe(403);
            expect(shipmentsService.assignShipment).not.toHaveBeenCalled();
        });

        it('returns 403 when role middleware denies access (driver forbidden)', async () => {
            mockDenyRole = true;
            const response = await request(app)
                .post(`/shipments/${shipmentId}/assignments`)
                .send({
                    driver_user_id: driverId,
                    assignment_type: 'delivery',
                });

            expect(response.status).toBe(403);
            expect(shipmentsService.assignShipment).not.toHaveBeenCalled();
        });

        it('allows request when all auth and role checks pass (admin role)', async () => {
            mockDenyRole = false;
            shipmentsService.assignShipment.mockResolvedValue({
                shipment: assignedShipment,
                packages: [{ package_tracking_id: '123456789012-01', package_index: 1 }],
            });

            const response = await request(app)
                .post(`/shipments/${shipmentId}/assignments`)
                .send({
                    driver_user_id: driverId,
                    assignment_type: 'delivery',
                });

            expect(response.status).toBe(200);
            expect(response.body.message_key).toBe('success.shipment_assigned');
            expect(shipmentsService.assignShipment).toHaveBeenCalled();
        });

        it('allows request when all auth and role checks pass (operations role)', async () => {
            mockDenyRole = false;
            shipmentsService.assignShipment.mockResolvedValue({
                shipment: assignedShipment,
                packages: [{ package_tracking_id: '123456789012-01', package_index: 1 }],
            });

            const response = await request(app)
                .post(`/shipments/${shipmentId}/assignments`)
                .send({
                    driver_user_id: driverId,
                    assignment_type: 'delivery',
                });

            expect(response.status).toBe(200);
            expect(response.body.message_key).toBe('success.shipment_assigned');
            expect(shipmentsService.assignShipment).toHaveBeenCalled();
        });
    });

    describe('DELETE /shipments/:id/assignments/current auth and role enforcement', () => {
        it('returns 401 when auth middleware denies access', async () => {
            mockDenyAuth = true;
            const response = await request(app)
                .delete(`/shipments/${shipmentId}/assignments/current`);

            expect(response.status).toBe(401);
            expect(shipmentsService.unassignShipment).not.toHaveBeenCalled();
        });

        it('returns 403 when account context middleware denies access', async () => {
            mockDenyAccountContext = true;
            const response = await request(app)
                .delete(`/shipments/${shipmentId}/assignments/current`);

            expect(response.status).toBe(403);
            expect(shipmentsService.unassignShipment).not.toHaveBeenCalled();
        });

        it('returns 403 when role middleware denies access (driver forbidden)', async () => {
            mockDenyRole = true;
            const response = await request(app)
                .delete(`/shipments/${shipmentId}/assignments/current`);

            expect(response.status).toBe(403);
            expect(shipmentsService.unassignShipment).not.toHaveBeenCalled();
        });
    });
});

