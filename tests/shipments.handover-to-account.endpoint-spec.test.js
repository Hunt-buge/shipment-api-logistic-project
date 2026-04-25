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
    handoverToAccount: jest.fn(),
}));

const shipmentsRoutes = require('../src/modules/shipments/shipments.routes');
const shipmentsService = require('../src/modules/shipments/shipments.service');

function buildApp() {
    const app = express();
    app.use(express.json());
    app.use('/shipments', shipmentsRoutes);
    return app;
}

describe('shipment handoverToAccount endpoint Phase 7', () => {
    const app = buildApp();
    const shipmentId = '507f1f77bcf86cd799439030';
    const receiverAccountId = '507f1f77bcf86cd799439088';
    const accountId = '507f1f77bcf86cd799439012';
    const initiatedByUserId = '507f1f77bcf86cd799439011';

    const shipmentAfterHandover = {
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
            holder_type: 'account',
            account_id: receiverAccountId,
            location_id: null,
            user_id: null,
            acquired_at: new Date('2026-01-01T02:00:00.000Z'),
        },
        active_assignment: null,
        status_reason_code: null,
        last_transfer_at: new Date('2026-01-01T02:00:00.000Z'),
        created_by: initiatedByUserId,
        created_at: new Date('2026-01-01T00:00:00.000Z'),
        updated_at: new Date('2026-01-01T02:00:00.000Z'),
    };

    beforeEach(() => {
        jest.clearAllMocks();
        mockDenyAuth = false;
        mockDenyAccountContext = false;
        mockDenyRole = false;
    });

    describe('POST /shipments/:id/handover-to-account success', () => {
        it('returns the formatted shipment response after handover to account', async () => {
            shipmentsService.handoverToAccount.mockResolvedValue({
                shipment: shipmentAfterHandover,
                packages: [{ package_tracking_id: '123456789012-01', package_index: 1 }],
            });

            const response = await request(app)
                .post(`/shipments/${shipmentId}/handover-to-account`)
                .send({
                    to_account_id: receiverAccountId,
                    confirmation_method: 'scan',
                    override_reason: null,
                });

            expect(response.status).toBe(200);
            expect(response.body.message_key).toBe('success.shipment_handed_over_to_account');
            expect(response.body.data).toMatchObject({
                id: shipmentId,
                tracking_id: '123456789012',
                current_status: 'in_transit',
                current_holder: {
                    holder_type: 'account',
                    account_id: receiverAccountId,
                    location_id: null,
                    user_id: null,
                },
                active_assignment: null,
            });
            expect(response.body.data.packages).toEqual([
                { package_tracking_id: '123456789012-01', package_index: 1 },
            ]);
            expect(shipmentsService.handoverToAccount).toHaveBeenCalledWith(
                shipmentId,
                expect.objectContaining({
                    to_account_id: receiverAccountId,
                    confirmation_method: 'scan',
                    override_reason: null,
                    account: expect.objectContaining({ _id: accountId }),
                    initiated_by_user_id: initiatedByUserId,
                })
            );
        });

        it('returns formatted response with manual_override confirmation', async () => {
            shipmentsService.handoverToAccount.mockResolvedValue({
                shipment: shipmentAfterHandover,
                packages: [{ package_tracking_id: '123456789012-01', package_index: 1 }],
            });

            const response = await request(app)
                .post(`/shipments/${shipmentId}/handover-to-account`)
                .send({
                    to_account_id: receiverAccountId,
                    confirmation_method: 'manual_override',
                    override_reason: 'system_reconciliation',
                });

            expect(response.status).toBe(200);
            expect(response.body.message_key).toBe('success.shipment_handed_over_to_account');
            expect(response.body.data.current_holder.holder_type).toBe('account');
            expect(shipmentsService.handoverToAccount).toHaveBeenCalledWith(
                shipmentId,
                expect.objectContaining({
                    confirmation_method: 'manual_override',
                    override_reason: 'system_reconciliation',
                })
            );
        });

        it('preserves null active_assignment in response', async () => {
            const shipmentWithNullAssignment = { ...shipmentAfterHandover, active_assignment: null };

            shipmentsService.handoverToAccount.mockResolvedValue({
                shipment: shipmentWithNullAssignment,
                packages: [{ package_tracking_id: '123456789012-01', package_index: 1 }],
            });

            const response = await request(app)
                .post(`/shipments/${shipmentId}/handover-to-account`)
                .send({
                    to_account_id: receiverAccountId,
                    confirmation_method: 'scan',
                    override_reason: null,
                });

            expect(response.status).toBe(200);
            expect(response.body.data.active_assignment).toBeNull();
        });

        it('returns multiple packages in response', async () => {
            shipmentsService.handoverToAccount.mockResolvedValue({
                shipment: shipmentAfterHandover,
                packages: [
                    { package_tracking_id: '123456789012-01', package_index: 1 },
                    { package_tracking_id: '123456789012-02', package_index: 2 },
                    { package_tracking_id: '123456789012-03', package_index: 3 },
                ],
            });

            const response = await request(app)
                .post(`/shipments/${shipmentId}/handover-to-account`)
                .send({
                    to_account_id: receiverAccountId,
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

    describe('POST /shipments/:id/handover-to-account authentication', () => {
        it('returns 401 when not authenticated', async () => {
            mockDenyAuth = true;

            const response = await request(app)
                .post(`/shipments/${shipmentId}/handover-to-account`)
                .send({
                    to_account_id: receiverAccountId,
                    confirmation_method: 'scan',
                    override_reason: null,
                });

            expect(response.status).toBe(401);
            expect(shipmentsService.handoverToAccount).not.toHaveBeenCalled();
        });

        it('returns 403 when account context is missing', async () => {
            mockDenyAccountContext = true;

            const response = await request(app)
                .post(`/shipments/${shipmentId}/handover-to-account`)
                .send({
                    to_account_id: receiverAccountId,
                    confirmation_method: 'scan',
                    override_reason: null,
                });

            expect(response.status).toBe(403);
            expect(shipmentsService.handoverToAccount).not.toHaveBeenCalled();
        });

        it('returns 403 when required role is missing', async () => {
            mockDenyRole = true;

            const response = await request(app)
                .post(`/shipments/${shipmentId}/handover-to-account`)
                .send({
                    to_account_id: receiverAccountId,
                    confirmation_method: 'scan',
                    override_reason: null,
                });

            expect(response.status).toBe(403);
            expect(shipmentsService.handoverToAccount).not.toHaveBeenCalled();
        });
    });

    describe('POST /shipments/:id/handover-to-account validation', () => {
        it('rejects when shipment id is invalid (not mongo id)', async () => {
            const response = await request(app)
                .post('/shipments/not-a-valid-id/handover-to-account')
                .send({
                    to_account_id: receiverAccountId,
                    confirmation_method: 'scan',
                    override_reason: null,
                });

            expect(response.status).toBe(400);
            expect(response.body.message).toBe('validation_failed');
            expect(
                response.body.errors.some((error) => error.message_key === 'validation.shipment_id_invalid')
            ).toBe(true);
            expect(shipmentsService.handoverToAccount).not.toHaveBeenCalled();
        });

        it('rejects unsupported body fields', async () => {
            const response = await request(app)
                .post(`/shipments/${shipmentId}/handover-to-account`)
                .send({
                    to_account_id: receiverAccountId,
                    confirmation_method: 'scan',
                    override_reason: null,
                    extra_field: 'should-not-be-here',
                });

            expect(response.status).toBe(400);
            expect(response.body.message).toBe('validation_failed');
            expect(
                response.body.errors.some(
                    (error) => error.message_key === 'validation.shipment_handover_to_account_field_not_allowed'
                )
            ).toBe(true);
            expect(shipmentsService.handoverToAccount).not.toHaveBeenCalled();
        });

        it('rejects when to_account_id is missing', async () => {
            const response = await request(app)
                .post(`/shipments/${shipmentId}/handover-to-account`)
                .send({
                    confirmation_method: 'scan',
                    override_reason: null,
                });

            expect(response.status).toBe(400);
            expect(response.body.message).toBe('validation_failed');
            expect(
                response.body.errors.some(
                    (error) => error.message_key === 'validation.shipment_handover_to_account_to_account_id_required'
                )
            ).toBe(true);
            expect(shipmentsService.handoverToAccount).not.toHaveBeenCalled();
        });

        it('rejects when to_account_id is not a valid mongo id', async () => {
            const response = await request(app)
                .post(`/shipments/${shipmentId}/handover-to-account`)
                .send({
                    to_account_id: 'not-a-valid-id',
                    confirmation_method: 'scan',
                    override_reason: null,
                });

            expect(response.status).toBe(400);
            expect(response.body.message).toBe('validation_failed');
            expect(
                response.body.errors.some(
                    (error) => error.message_key === 'validation.shipment_handover_to_account_to_account_id_invalid'
                )
            ).toBe(true);
            expect(shipmentsService.handoverToAccount).not.toHaveBeenCalled();
        });

        it('rejects when confirmation_method is missing', async () => {
            const response = await request(app)
                .post(`/shipments/${shipmentId}/handover-to-account`)
                .send({
                    to_account_id: receiverAccountId,
                    override_reason: null,
                });

            expect(response.status).toBe(400);
            expect(response.body.message).toBe('validation_failed');
            expect(
                response.body.errors.some(
                    (error) => error.message_key === 'validation.shipment_handover_to_account_confirmation_method_required'
                )
            ).toBe(true);
            expect(shipmentsService.handoverToAccount).not.toHaveBeenCalled();
        });

        it('rejects when confirmation_method is invalid', async () => {
            const response = await request(app)
                .post(`/shipments/${shipmentId}/handover-to-account`)
                .send({
                    to_account_id: receiverAccountId,
                    confirmation_method: 'invalid_method',
                    override_reason: null,
                });

            expect(response.status).toBe(400);
            expect(response.body.message).toBe('validation_failed');
            expect(
                response.body.errors.some(
                    (error) => error.message_key === 'validation.shipment_handover_to_account_confirmation_method_invalid'
                )
            ).toBe(true);
            expect(shipmentsService.handoverToAccount).not.toHaveBeenCalled();
        });

        it('rejects when confirmation_method is manual_override but override_reason is missing', async () => {
            const response = await request(app)
                .post(`/shipments/${shipmentId}/handover-to-account`)
                .send({
                    to_account_id: receiverAccountId,
                    confirmation_method: 'manual_override',
                });

            expect(response.status).toBe(400);
            expect(response.body.message).toBe('validation_failed');
            expect(
                response.body.errors.some(
                    (error) => error.message_key === 'validation.shipment_handover_to_account_override_reason_required'
                )
            ).toBe(true);
            expect(shipmentsService.handoverToAccount).not.toHaveBeenCalled();
        });

        it('accepts when confirmation_method is not manual_override and override_reason is missing', async () => {
            shipmentsService.handoverToAccount.mockResolvedValue({
                shipment: shipmentAfterHandover,
                packages: [{ package_tracking_id: '123456789012-01', package_index: 1 }],
            });

            const response = await request(app)
                .post(`/shipments/${shipmentId}/handover-to-account`)
                .send({
                    to_account_id: receiverAccountId,
                    confirmation_method: 'scan',
                });

            expect(response.status).toBe(200);
            expect(shipmentsService.handoverToAccount).toHaveBeenCalled();
        });

        it('rejects empty body', async () => {
            const response = await request(app)
                .post(`/shipments/${shipmentId}/handover-to-account`)
                .send({});

            expect(response.status).toBe(400);
            expect(response.body.message).toBe('validation_failed');
            expect(shipmentsService.handoverToAccount).not.toHaveBeenCalled();
        });

        it('rejects array body', async () => {
            const response = await request(app)
                .post(`/shipments/${shipmentId}/handover-to-account`)
                .send([]);

            expect(response.status).toBe(400);
            expect(response.body.message).toBe('validation_failed');
            expect(shipmentsService.handoverToAccount).not.toHaveBeenCalled();
        });
    });

    describe('POST /shipments/:id/handover-to-account service errors', () => {
        it('handles service error shipment_not_found', async () => {
            shipmentsService.handoverToAccount.mockRejectedValue(new Error('shipment_not_found'));

            const response = await request(app)
                .post(`/shipments/${shipmentId}/handover-to-account`)
                .send({
                    to_account_id: receiverAccountId,
                    confirmation_method: 'scan',
                    override_reason: null,
                });

            expect(response.status).toBe(404);
            expect(response.body.message_key).toBe('validation.shipment_not_found');
        });

        it('handles service error shipment_handover_to_account_not_in_transit', async () => {
            shipmentsService.handoverToAccount.mockRejectedValue(
                new Error('shipment_handover_to_account_not_in_transit')
            );

            const response = await request(app)
                .post(`/shipments/${shipmentId}/handover-to-account`)
                .send({
                    to_account_id: receiverAccountId,
                    confirmation_method: 'scan',
                    override_reason: null,
                });

            expect(response.status).toBe(409);
            expect(response.body.message_key).toBe(
                'validation.shipment_handover_to_account_not_in_transit'
            );
        });

        it('handles service error shipment_handover_to_account_holder_not_location', async () => {
            shipmentsService.handoverToAccount.mockRejectedValue(
                new Error('shipment_handover_to_account_holder_not_location')
            );

            const response = await request(app)
                .post(`/shipments/${shipmentId}/handover-to-account`)
                .send({
                    to_account_id: receiverAccountId,
                    confirmation_method: 'scan',
                    override_reason: null,
                });

            expect(response.status).toBe(409);
            expect(response.body.message_key).toBe(
                'validation.shipment_handover_to_account_holder_not_location'
            );
        });

        it('handles service error shipment_handover_to_account_receiver_not_found', async () => {
            shipmentsService.handoverToAccount.mockRejectedValue(
                new Error('shipment_handover_to_account_receiver_not_found')
            );

            const response = await request(app)
                .post(`/shipments/${shipmentId}/handover-to-account`)
                .send({
                    to_account_id: receiverAccountId,
                    confirmation_method: 'scan',
                    override_reason: null,
                });

            expect(response.status).toBe(400);
            expect(response.body.message_key).toBe(
                'validation.shipment_handover_to_account_receiver_not_found'
            );
        });

        it('handles service error shipment_handover_to_account_receiver_inactive', async () => {
            shipmentsService.handoverToAccount.mockRejectedValue(
                new Error('shipment_handover_to_account_receiver_inactive')
            );

            const response = await request(app)
                .post(`/shipments/${shipmentId}/handover-to-account`)
                .send({
                    to_account_id: receiverAccountId,
                    confirmation_method: 'scan',
                    override_reason: null,
                });

            expect(response.status).toBe(400);
            expect(response.body.message_key).toBe(
                'validation.shipment_handover_to_account_receiver_inactive'
            );
        });

        it('handles service error shipment_handover_to_account_receiver_same_as_holder', async () => {
            shipmentsService.handoverToAccount.mockRejectedValue(
                new Error('shipment_handover_to_account_receiver_same_as_holder')
            );

            const response = await request(app)
                .post(`/shipments/${shipmentId}/handover-to-account`)
                .send({
                    to_account_id: receiverAccountId,
                    confirmation_method: 'scan',
                    override_reason: null,
                });

            expect(response.status).toBe(403);
            expect(response.body.message_key).toBe(
                'validation.shipment_handover_to_account_receiver_same_as_holder'
            );
        });

        it('handles service error shipment_handover_to_account_receiver_not_linked', async () => {
            shipmentsService.handoverToAccount.mockRejectedValue(
                new Error('shipment_handover_to_account_receiver_not_linked')
            );

            const response = await request(app)
                .post(`/shipments/${shipmentId}/handover-to-account`)
                .send({
                    to_account_id: receiverAccountId,
                    confirmation_method: 'scan',
                    override_reason: null,
                });

            expect(response.status).toBe(403);
            expect(response.body.message_key).toBe(
                'validation.shipment_handover_to_account_receiver_not_linked'
            );
        });
    });
});
