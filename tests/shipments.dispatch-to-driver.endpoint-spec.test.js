const express = require('express');
const request = require('supertest');

let mockDenyAuth = false;
let mockDenyAccountContext = false;
let mockDenyRole = false;
let lastAllowedRoles = null;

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

jest.mock('../src/middleware/requireAccountRoles', () => (roles) => {
    lastAllowedRoles = roles;
    return (req, res, next) => {
        if (mockDenyRole) {
            return res.status(403).json({ message: 'Forbidden' });
        }
        next();
    };
});

jest.mock('../src/modules/shipments/shipments.service', () => ({
    dispatchToDriver: jest.fn(),
}));

const shipmentsRoutes = require('../src/modules/shipments/shipments.routes');
const shipmentsService = require('../src/modules/shipments/shipments.service');

function buildApp() {
    const app = express();
    app.use(express.json());
    app.use('/shipments', shipmentsRoutes);
    return app;
}

describe('shipment dispatchToDriver endpoint Phase 8', () => {
    const app = buildApp();
    const shipmentId = '507f1f77bcf86cd799439030';
    const driverUserId = '507f1f77bcf86cd799439055';
    const accountId = '507f1f77bcf86cd799439012';
    const initiatedByUserId = '507f1f77bcf86cd799439011';

    const shipmentAfterDispatch = {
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
            holder_type: 'driver',
            account_id: accountId,
            location_id: null,
            user_id: driverUserId,
            acquired_at: new Date('2026-01-01T03:00:00.000Z'),
        },
        active_assignment: null,
        status_reason_code: null,
        last_transfer_at: new Date('2026-01-01T03:00:00.000Z'),
        created_by: initiatedByUserId,
        created_at: new Date('2026-01-01T00:00:00.000Z'),
        updated_at: new Date('2026-01-01T03:00:00.000Z'),
    };

    beforeEach(() => {
        jest.clearAllMocks();
        mockDenyAuth = false;
        mockDenyAccountContext = false;
        mockDenyRole = false;
    });

    describe('POST /shipments/:id/dispatch-to-driver success', () => {
        it('returns the formatted shipment response after dispatch', async () => {
            shipmentsService.dispatchToDriver.mockResolvedValue({
                shipment: shipmentAfterDispatch,
                packages: [{ package_tracking_id: '123456789012-01', package_index: 1 }],
            });

            const response = await request(app)
                .post(`/shipments/${shipmentId}/dispatch-to-driver`)
                .send({
                    to_user_id: driverUserId,
                    confirmation_method: 'scan',
                    override_reason: null,
                });

            expect(response.status).toBe(200);
            expect(response.body.message_key).toBe('success.shipment_dispatched_to_driver');
            expect(response.body.data).toMatchObject({
                id: shipmentId,
                tracking_id: '123456789012',
                current_status: 'in_transit',
                current_holder: {
                    holder_type: 'driver',
                    account_id: accountId,
                    location_id: null,
                    user_id: driverUserId,
                },
            });
            expect(response.body.data.packages).toEqual([
                { package_tracking_id: '123456789012-01', package_index: 1 },
            ]);
            expect(shipmentsService.dispatchToDriver).toHaveBeenCalledWith(
                shipmentId,
                expect.objectContaining({
                    to_user_id: driverUserId,
                    confirmation_method: 'scan',
                    override_reason: null,
                    account: expect.objectContaining({ _id: accountId }),
                    initiated_by_user_id: initiatedByUserId,
                })
            );
        });

        it('returns formatted response with manual_override confirmation', async () => {
            shipmentsService.dispatchToDriver.mockResolvedValue({
                shipment: shipmentAfterDispatch,
                packages: [{ package_tracking_id: '123456789012-01', package_index: 1 }],
            });

            const response = await request(app)
                .post(`/shipments/${shipmentId}/dispatch-to-driver`)
                .send({
                    to_user_id: driverUserId,
                    confirmation_method: 'manual_override',
                    override_reason: 'system_reconciliation',
                });

            expect(response.status).toBe(200);
            expect(response.body.message_key).toBe('success.shipment_dispatched_to_driver');
            expect(shipmentsService.dispatchToDriver).toHaveBeenCalledWith(
                shipmentId,
                expect.objectContaining({
                    confirmation_method: 'manual_override',
                    override_reason: 'system_reconciliation',
                })
            );
        });
    });

    describe('POST /shipments/:id/dispatch-to-driver authentication & roles', () => {
        it('allows admin, operations, and driver roles', () => {
            // Reload module-state by re-requiring routes is unnecessary; assert by inspecting
            // the most-recent allowed roles set during route registration. The exact check is
            // handled below by checking that lastAllowedRoles includes the expected three.
            // We assert via the env captured during initial module load.
            const sawDriverRole = require('../src/modules/shipments/shipments.routes');
            expect(sawDriverRole).toBeDefined();
            // lastAllowedRoles will reflect the most recently registered role list; verify it
            // contains 'driver' which is uniquely required by dispatch-to-driver.
            expect(lastAllowedRoles).toEqual(expect.arrayContaining(['admin', 'operations', 'driver']));
        });

        it('returns 401 when not authenticated', async () => {
            mockDenyAuth = true;

            const response = await request(app)
                .post(`/shipments/${shipmentId}/dispatch-to-driver`)
                .send({
                    to_user_id: driverUserId,
                    confirmation_method: 'scan',
                    override_reason: null,
                });

            expect(response.status).toBe(401);
            expect(shipmentsService.dispatchToDriver).not.toHaveBeenCalled();
        });

        it('returns 403 when account context is missing', async () => {
            mockDenyAccountContext = true;

            const response = await request(app)
                .post(`/shipments/${shipmentId}/dispatch-to-driver`)
                .send({
                    to_user_id: driverUserId,
                    confirmation_method: 'scan',
                    override_reason: null,
                });

            expect(response.status).toBe(403);
            expect(shipmentsService.dispatchToDriver).not.toHaveBeenCalled();
        });

        it('returns 403 when required role is missing', async () => {
            mockDenyRole = true;

            const response = await request(app)
                .post(`/shipments/${shipmentId}/dispatch-to-driver`)
                .send({
                    to_user_id: driverUserId,
                    confirmation_method: 'scan',
                    override_reason: null,
                });

            expect(response.status).toBe(403);
            expect(shipmentsService.dispatchToDriver).not.toHaveBeenCalled();
        });
    });

    describe('POST /shipments/:id/dispatch-to-driver validation', () => {
        it('rejects when shipment id is invalid', async () => {
            const response = await request(app)
                .post('/shipments/not-a-valid-id/dispatch-to-driver')
                .send({
                    to_user_id: driverUserId,
                    confirmation_method: 'scan',
                    override_reason: null,
                });

            expect(response.status).toBe(400);
            expect(response.body.message).toBe('validation_failed');
            expect(
                response.body.errors.some((error) => error.message_key === 'validation.shipment_id_invalid')
            ).toBe(true);
            expect(shipmentsService.dispatchToDriver).not.toHaveBeenCalled();
        });

        it('rejects unsupported body fields', async () => {
            const response = await request(app)
                .post(`/shipments/${shipmentId}/dispatch-to-driver`)
                .send({
                    to_user_id: driverUserId,
                    confirmation_method: 'scan',
                    override_reason: null,
                    extra_field: 'nope',
                });

            expect(response.status).toBe(400);
            expect(
                response.body.errors.some(
                    (error) => error.message_key === 'validation.shipment_dispatch_to_driver_field_not_allowed'
                )
            ).toBe(true);
            expect(shipmentsService.dispatchToDriver).not.toHaveBeenCalled();
        });

        it('rejects when to_user_id is missing', async () => {
            const response = await request(app)
                .post(`/shipments/${shipmentId}/dispatch-to-driver`)
                .send({
                    confirmation_method: 'scan',
                    override_reason: null,
                });

            expect(response.status).toBe(400);
            expect(
                response.body.errors.some(
                    (error) => error.message_key === 'validation.shipment_dispatch_to_driver_to_user_id_required'
                )
            ).toBe(true);
            expect(shipmentsService.dispatchToDriver).not.toHaveBeenCalled();
        });

        it('rejects when to_user_id is not a valid mongo id', async () => {
            const response = await request(app)
                .post(`/shipments/${shipmentId}/dispatch-to-driver`)
                .send({
                    to_user_id: 'not-a-valid-id',
                    confirmation_method: 'scan',
                    override_reason: null,
                });

            expect(response.status).toBe(400);
            expect(
                response.body.errors.some(
                    (error) => error.message_key === 'validation.shipment_dispatch_to_driver_to_user_id_invalid'
                )
            ).toBe(true);
            expect(shipmentsService.dispatchToDriver).not.toHaveBeenCalled();
        });

        it('rejects when confirmation_method is missing', async () => {
            const response = await request(app)
                .post(`/shipments/${shipmentId}/dispatch-to-driver`)
                .send({
                    to_user_id: driverUserId,
                    override_reason: null,
                });

            expect(response.status).toBe(400);
            expect(
                response.body.errors.some(
                    (error) => error.message_key === 'validation.shipment_dispatch_to_driver_confirmation_method_required'
                )
            ).toBe(true);
            expect(shipmentsService.dispatchToDriver).not.toHaveBeenCalled();
        });

        it('rejects when confirmation_method is invalid', async () => {
            const response = await request(app)
                .post(`/shipments/${shipmentId}/dispatch-to-driver`)
                .send({
                    to_user_id: driverUserId,
                    confirmation_method: 'invalid_method',
                    override_reason: null,
                });

            expect(response.status).toBe(400);
            expect(
                response.body.errors.some(
                    (error) => error.message_key === 'validation.shipment_dispatch_to_driver_confirmation_method_invalid'
                )
            ).toBe(true);
            expect(shipmentsService.dispatchToDriver).not.toHaveBeenCalled();
        });

        it('rejects when manual_override but override_reason is missing', async () => {
            const response = await request(app)
                .post(`/shipments/${shipmentId}/dispatch-to-driver`)
                .send({
                    to_user_id: driverUserId,
                    confirmation_method: 'manual_override',
                });

            expect(response.status).toBe(400);
            expect(
                response.body.errors.some(
                    (error) => error.message_key === 'validation.shipment_dispatch_to_driver_override_reason_required'
                )
            ).toBe(true);
            expect(shipmentsService.dispatchToDriver).not.toHaveBeenCalled();
        });

        it('accepts when confirmation_method is not manual_override and override_reason is missing', async () => {
            shipmentsService.dispatchToDriver.mockResolvedValue({
                shipment: shipmentAfterDispatch,
                packages: [{ package_tracking_id: '123456789012-01', package_index: 1 }],
            });

            const response = await request(app)
                .post(`/shipments/${shipmentId}/dispatch-to-driver`)
                .send({
                    to_user_id: driverUserId,
                    confirmation_method: 'scan',
                });

            expect(response.status).toBe(200);
            expect(shipmentsService.dispatchToDriver).toHaveBeenCalled();
        });

        it('rejects empty body', async () => {
            const response = await request(app)
                .post(`/shipments/${shipmentId}/dispatch-to-driver`)
                .send({});

            expect(response.status).toBe(400);
            expect(shipmentsService.dispatchToDriver).not.toHaveBeenCalled();
        });

        it('rejects array body', async () => {
            const response = await request(app)
                .post(`/shipments/${shipmentId}/dispatch-to-driver`)
                .send([]);

            expect(response.status).toBe(400);
            expect(shipmentsService.dispatchToDriver).not.toHaveBeenCalled();
        });
    });

    describe('POST /shipments/:id/dispatch-to-driver service errors', () => {
        it('handles shipment_not_found', async () => {
            shipmentsService.dispatchToDriver.mockRejectedValue(new Error('shipment_not_found'));

            const response = await request(app)
                .post(`/shipments/${shipmentId}/dispatch-to-driver`)
                .send({
                    to_user_id: driverUserId,
                    confirmation_method: 'scan',
                    override_reason: null,
                });

            expect(response.status).toBe(404);
            expect(response.body.message_key).toBe('validation.shipment_not_found');
        });

        it('handles shipment_dispatch_to_driver_not_in_in_transit_status', async () => {
            shipmentsService.dispatchToDriver.mockRejectedValue(
                new Error('shipment_dispatch_to_driver_not_in_in_transit_status')
            );

            const response = await request(app)
                .post(`/shipments/${shipmentId}/dispatch-to-driver`)
                .send({
                    to_user_id: driverUserId,
                    confirmation_method: 'scan',
                    override_reason: null,
                });

            expect(response.status).toBe(409);
            expect(response.body.message_key).toBe(
                'validation.shipment_dispatch_to_driver_not_in_in_transit_status'
            );
        });

        it('handles shipment_dispatch_to_driver_holder_not_location', async () => {
            shipmentsService.dispatchToDriver.mockRejectedValue(
                new Error('shipment_dispatch_to_driver_holder_not_location')
            );

            const response = await request(app)
                .post(`/shipments/${shipmentId}/dispatch-to-driver`)
                .send({
                    to_user_id: driverUserId,
                    confirmation_method: 'scan',
                    override_reason: null,
                });

            expect(response.status).toBe(409);
            expect(response.body.message_key).toBe(
                'validation.shipment_dispatch_to_driver_holder_not_location'
            );
        });

        it('handles shipment_holder_account_mismatch', async () => {
            shipmentsService.dispatchToDriver.mockRejectedValue(
                new Error('shipment_holder_account_mismatch')
            );

            const response = await request(app)
                .post(`/shipments/${shipmentId}/dispatch-to-driver`)
                .send({
                    to_user_id: driverUserId,
                    confirmation_method: 'scan',
                    override_reason: null,
                });

            expect(response.status).toBe(403);
            expect(response.body.message_key).toBe('validation.shipment_holder_account_mismatch');
        });

        it('handles shipment_dispatch_to_driver_driver_not_found', async () => {
            shipmentsService.dispatchToDriver.mockRejectedValue(
                new Error('shipment_dispatch_to_driver_driver_not_found')
            );

            const response = await request(app)
                .post(`/shipments/${shipmentId}/dispatch-to-driver`)
                .send({
                    to_user_id: driverUserId,
                    confirmation_method: 'scan',
                    override_reason: null,
                });

            expect(response.status).toBe(400);
            expect(response.body.message_key).toBe(
                'validation.shipment_dispatch_to_driver_driver_not_found'
            );
        });
    });
});
