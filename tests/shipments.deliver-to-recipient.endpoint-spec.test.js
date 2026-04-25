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
        account_type: 'logistics',
        is_active: true,
    };
    req.activeMembership = {
        _id: '507f1f77bcf86cd799439013',
        role: 'driver',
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
    deliverToRecipient: jest.fn(),
}));

const shipmentsRoutes = require('../src/modules/shipments/shipments.routes');
const shipmentsService = require('../src/modules/shipments/shipments.service');

function buildApp() {
    const app = express();
    app.use(express.json());
    app.use('/shipments', shipmentsRoutes);
    return app;
}

describe('shipment deliverToRecipient endpoint Phase 9', () => {
    const app = buildApp();
    const shipmentId = '507f1f77bcf86cd799439030';
    const accountId = '507f1f77bcf86cd799439012';
    const initiatedByUserId = '507f1f77bcf86cd799439011';

    const shipmentAfterDelivery = {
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
        current_status: 'delivered',
        current_holder: {
            holder_type: 'recipient',
            account_id: null,
            location_id: null,
            user_id: null,
            acquired_at: new Date('2026-01-01T04:00:00.000Z'),
        },
        active_assignment: null,
        status_reason_code: null,
        last_transfer_at: new Date('2026-01-01T04:00:00.000Z'),
        created_by: initiatedByUserId,
        created_at: new Date('2026-01-01T00:00:00.000Z'),
        updated_at: new Date('2026-01-01T04:00:00.000Z'),
    };

    beforeEach(() => {
        jest.clearAllMocks();
        mockDenyAuth = false;
        mockDenyAccountContext = false;
        mockDenyRole = false;
    });

    describe('POST /shipments/:id/deliver-to-recipient success', () => {
        it('returns the formatted shipment response after delivery', async () => {
            shipmentsService.deliverToRecipient.mockResolvedValue({
                shipment: shipmentAfterDelivery,
                packages: [{ package_tracking_id: '123456789012-01', package_index: 1 }],
            });

            const response = await request(app)
                .post(`/shipments/${shipmentId}/deliver-to-recipient`)
                .send({ confirmation_method: 'scan' });

            expect(response.status).toBe(200);
            expect(response.body.message_key).toBe('success.shipment_delivered_to_recipient');
            expect(response.body.data).toMatchObject({
                id: shipmentId,
                current_status: 'delivered',
                current_holder: {
                    holder_type: 'recipient',
                    account_id: null,
                    location_id: null,
                    user_id: null,
                },
            });
            expect(shipmentsService.deliverToRecipient).toHaveBeenCalledWith(
                shipmentId,
                expect.objectContaining({
                    confirmation_method: 'scan',
                    account: expect.objectContaining({ _id: accountId }),
                    initiated_by_user_id: initiatedByUserId,
                })
            );
        });

        it('accepts empty body (low-friction default)', async () => {
            shipmentsService.deliverToRecipient.mockResolvedValue({
                shipment: shipmentAfterDelivery,
                packages: [],
            });

            const response = await request(app)
                .post(`/shipments/${shipmentId}/deliver-to-recipient`)
                .send({});

            expect(response.status).toBe(200);
            expect(shipmentsService.deliverToRecipient).toHaveBeenCalled();
        });

        it('forwards proof_ref when provided', async () => {
            shipmentsService.deliverToRecipient.mockResolvedValue({
                shipment: shipmentAfterDelivery,
                packages: [],
            });

            const response = await request(app)
                .post(`/shipments/${shipmentId}/deliver-to-recipient`)
                .send({ proof_ref: 'photo://abc' });

            expect(response.status).toBe(200);
            expect(shipmentsService.deliverToRecipient).toHaveBeenCalledWith(
                shipmentId,
                expect.objectContaining({ proof_ref: 'photo://abc' })
            );
        });
    });

    describe('POST /shipments/:id/deliver-to-recipient authentication & roles', () => {
        it('allows admin, operations, and driver roles', () => {
            expect(lastAllowedRoles).toEqual(expect.arrayContaining(['admin', 'operations', 'driver']));
        });

        it('returns 401 when not authenticated', async () => {
            mockDenyAuth = true;

            const response = await request(app)
                .post(`/shipments/${shipmentId}/deliver-to-recipient`)
                .send({});

            expect(response.status).toBe(401);
            expect(shipmentsService.deliverToRecipient).not.toHaveBeenCalled();
        });

        it('returns 403 when account context is missing', async () => {
            mockDenyAccountContext = true;

            const response = await request(app)
                .post(`/shipments/${shipmentId}/deliver-to-recipient`)
                .send({});

            expect(response.status).toBe(403);
            expect(shipmentsService.deliverToRecipient).not.toHaveBeenCalled();
        });

        it('returns 403 when required role is missing', async () => {
            mockDenyRole = true;

            const response = await request(app)
                .post(`/shipments/${shipmentId}/deliver-to-recipient`)
                .send({});

            expect(response.status).toBe(403);
            expect(shipmentsService.deliverToRecipient).not.toHaveBeenCalled();
        });
    });

    describe('POST /shipments/:id/deliver-to-recipient validation', () => {
        it('rejects invalid shipment id', async () => {
            const response = await request(app)
                .post('/shipments/not-a-valid-id/deliver-to-recipient')
                .send({});

            expect(response.status).toBe(400);
            expect(
                response.body.errors.some((error) => error.message_key === 'validation.shipment_id_invalid')
            ).toBe(true);
            expect(shipmentsService.deliverToRecipient).not.toHaveBeenCalled();
        });

        it('rejects unsupported body fields', async () => {
            const response = await request(app)
                .post(`/shipments/${shipmentId}/deliver-to-recipient`)
                .send({ confirmation_method: 'scan', extra_field: 'nope' });

            expect(response.status).toBe(400);
            expect(
                response.body.errors.some(
                    (error) => error.message_key === 'validation.shipment_deliver_to_recipient_field_not_allowed'
                )
            ).toBe(true);
            expect(shipmentsService.deliverToRecipient).not.toHaveBeenCalled();
        });

        it('rejects invalid confirmation_method', async () => {
            const response = await request(app)
                .post(`/shipments/${shipmentId}/deliver-to-recipient`)
                .send({ confirmation_method: 'invalid_method' });

            expect(response.status).toBe(400);
            expect(
                response.body.errors.some(
                    (error) => error.message_key === 'validation.shipment_deliver_to_recipient_confirmation_method_invalid'
                )
            ).toBe(true);
            expect(shipmentsService.deliverToRecipient).not.toHaveBeenCalled();
        });

        it('rejects manual_override without override_reason', async () => {
            const response = await request(app)
                .post(`/shipments/${shipmentId}/deliver-to-recipient`)
                .send({ confirmation_method: 'manual_override' });

            expect(response.status).toBe(400);
            expect(
                response.body.errors.some(
                    (error) => error.message_key === 'validation.shipment_deliver_to_recipient_override_reason_required'
                )
            ).toBe(true);
            expect(shipmentsService.deliverToRecipient).not.toHaveBeenCalled();
        });

        it('accepts manual_override with override_reason', async () => {
            shipmentsService.deliverToRecipient.mockResolvedValue({
                shipment: shipmentAfterDelivery,
                packages: [],
            });

            const response = await request(app)
                .post(`/shipments/${shipmentId}/deliver-to-recipient`)
                .send({ confirmation_method: 'manual_override', override_reason: 'system_reconciliation' });

            expect(response.status).toBe(200);
        });

        it('accepts omitted confirmation_method', async () => {
            shipmentsService.deliverToRecipient.mockResolvedValue({
                shipment: shipmentAfterDelivery,
                packages: [],
            });

            const response = await request(app)
                .post(`/shipments/${shipmentId}/deliver-to-recipient`)
                .send({});

            expect(response.status).toBe(200);
        });

        it('rejects array body', async () => {
            const response = await request(app)
                .post(`/shipments/${shipmentId}/deliver-to-recipient`)
                .send([]);

            expect(response.status).toBe(400);
            expect(shipmentsService.deliverToRecipient).not.toHaveBeenCalled();
        });
    });

    describe('POST /shipments/:id/deliver-to-recipient service errors', () => {
        it('handles shipment_not_found', async () => {
            shipmentsService.deliverToRecipient.mockRejectedValue(new Error('shipment_not_found'));

            const response = await request(app)
                .post(`/shipments/${shipmentId}/deliver-to-recipient`)
                .send({});

            expect(response.status).toBe(404);
            expect(response.body.message_key).toBe('validation.shipment_not_found');
        });

        it('handles shipment_deliver_to_recipient_not_in_in_transit_status', async () => {
            shipmentsService.deliverToRecipient.mockRejectedValue(
                new Error('shipment_deliver_to_recipient_not_in_in_transit_status')
            );

            const response = await request(app)
                .post(`/shipments/${shipmentId}/deliver-to-recipient`)
                .send({});

            expect(response.status).toBe(409);
            expect(response.body.message_key).toBe(
                'validation.shipment_deliver_to_recipient_not_in_in_transit_status'
            );
        });

        it('handles shipment_deliver_to_recipient_holder_not_driver', async () => {
            shipmentsService.deliverToRecipient.mockRejectedValue(
                new Error('shipment_deliver_to_recipient_holder_not_driver')
            );

            const response = await request(app)
                .post(`/shipments/${shipmentId}/deliver-to-recipient`)
                .send({});

            expect(response.status).toBe(409);
            expect(response.body.message_key).toBe(
                'validation.shipment_deliver_to_recipient_holder_not_driver'
            );
        });

        it('handles shipment_deliver_to_recipient_delivery_type_not_to_address', async () => {
            shipmentsService.deliverToRecipient.mockRejectedValue(
                new Error('shipment_deliver_to_recipient_delivery_type_not_to_address')
            );

            const response = await request(app)
                .post(`/shipments/${shipmentId}/deliver-to-recipient`)
                .send({});

            expect(response.status).toBe(409);
            expect(response.body.message_key).toBe(
                'validation.shipment_deliver_to_recipient_delivery_type_not_to_address'
            );
        });

        it('handles shipment_holder_account_mismatch', async () => {
            shipmentsService.deliverToRecipient.mockRejectedValue(
                new Error('shipment_holder_account_mismatch')
            );

            const response = await request(app)
                .post(`/shipments/${shipmentId}/deliver-to-recipient`)
                .send({});

            expect(response.status).toBe(403);
            expect(response.body.message_key).toBe('validation.shipment_holder_account_mismatch');
        });

        it('handles shipment_deliver_to_recipient_override_reason_required from service layer', async () => {
            shipmentsService.deliverToRecipient.mockRejectedValue(
                new Error('shipment_deliver_to_recipient_override_reason_required')
            );

            const response = await request(app)
                .post(`/shipments/${shipmentId}/deliver-to-recipient`)
                .send({});

            expect(response.status).toBe(400);
            expect(response.body.message_key).toBe(
                'validation.shipment_deliver_to_recipient_override_reason_required'
            );
        });
    });
});
