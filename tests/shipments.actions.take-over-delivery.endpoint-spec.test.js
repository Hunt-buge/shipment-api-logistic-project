// Slice 4 — POST /shipments/:id/actions/take-over-delivery endpoint
// wiring + error mapping. Driver-only action: admin/ops are blocked
// at the route gate. Body must be empty.

const express = require('express');
const request = require('supertest');

let mockAccountContext;

jest.mock('../src/middleware/auth.middleware', () => (req, res, next) => {
    req.user = { user_id: '507f1f77bcf86cd799439011' };
    next();
});

jest.mock('../src/middleware/requireAccountContext', () => (req, res, next) => {
    if (!mockAccountContext) {
        return res.status(400).json({ message: 'no_account_context' });
    }
    req.account = mockAccountContext.account;
    req.activeMembership = mockAccountContext.activeMembership;
    req.userRoles = mockAccountContext.userRoles;
    next();
});

let mockRoleStatus = 'ok';
jest.mock('../src/middleware/requireAccountRoles', () => () => (req, res, next) => {
    if (mockRoleStatus === 'forbidden') {
        return res.status(403).json({ message_key: 'auth.forbidden', message: 'Forbidden' });
    }
    next();
});

jest.mock('../src/modules/shipments/shipments.service', () => ({
    createShipment: jest.fn(),
    generateLabels: jest.fn(),
    getShipmentById: jest.fn(),
    getShipmentByTrackingId: jest.fn(),
    getShipmentViewById: jest.fn(),
    listShipments: jest.fn(),
    resolveScannerAction: jest.fn(),
    resolveShipmentNextAction: jest.fn(),
    performPickupAction: jest.fn(),
    performTransferToAccountAction: jest.fn(),
    performReceiveFromAccountAction: jest.fn(),
    performReportDeliveredAction: jest.fn(),
    performReportHandoverAction: jest.fn(),
    performTransferToPartnerAction: jest.fn(),
    performDispatchToDriverAction: jest.fn(),
    performTakeOverDeliveryAction: jest.fn(),
    performStartDeliveryRunAction: jest.fn(),
}));

const shipmentsRoutes = require('../src/modules/shipments/shipments.routes');
const shipmentsService = require('../src/modules/shipments/shipments.service');

function buildApp() {
    const app = express();
    app.use(express.json());
    app.use('/shipments', shipmentsRoutes);
    return app;
}

const SHIPMENT_ID = '507f1f77bcf86cd799439030';
const ACTIVE_ACCOUNT = '507f1f77bcf86cd799439500';
const AUTH_DRIVER_USER_ID = '507f1f77bcf86cd799439011';
const PREVIOUS_DRIVER_USER_ID = '507f1f77bcf86cd799439056';

function setDriverContext() {
    mockAccountContext = {
        account: { _id: ACTIVE_ACCOUNT, account_type: 'logistics', is_active: true },
        activeMembership: { _id: '507f1f77bcf86cd799439502', role: 'driver' },
        userRoles: [
            {
                user_id: AUTH_DRIVER_USER_ID,
                account_id: ACTIVE_ACCOUNT,
                role: 'driver',
                is_active: true,
                is_deleted: false,
            },
        ],
    };
}

const app = buildApp();

beforeEach(() => {
    mockAccountContext = null;
    mockRoleStatus = 'ok';
    jest.clearAllMocks();
});

describe('POST /shipments/:id/actions/take-over-delivery', () => {
    it('driver success — empty body returns 201 with a transferred event preserving out_for_delivery', async () => {
        setDriverContext();
        shipmentsService.performTakeOverDeliveryAction.mockResolvedValue({
            event: { _id: 'evt_to', event_type: 'transferred', confirmation_state: 'confirmed' },
            projection: {
                current_status: 'out_for_delivery',
                current_account_id: ACTIVE_ACCOUNT,
                current_holder: { holder_type: 'driver', user_id: AUTH_DRIVER_USER_ID, acquired_at: new Date() },
                last_event_at: new Date(),
            },
        });

        const response = await request(app)
            .post(`/shipments/${SHIPMENT_ID}/actions/take-over-delivery`)
            .send({});

        expect(response.status).toBe(201);
        expect(response.body.message_key).toBe('success.shipment_delivery_taken_over');
        expect(response.body.data.event.event_type).toBe('transferred');
        expect(response.body.data.shipment_projection.current_status).toBe('out_for_delivery');
        expect(response.body.data.shipment_projection.current_holder.user_id).toBe(AUTH_DRIVER_USER_ID);
        expect(shipmentsService.performTakeOverDeliveryAction).toHaveBeenCalledTimes(1);
    });

    it('admin/ops actor is blocked at the route gate (driver-only)', async () => {
        // Production gate is driver-only; force the mocked
        // requireAccountRoles to forbidden to mirror that path.
        setDriverContext();
        mockRoleStatus = 'forbidden';

        const response = await request(app)
            .post(`/shipments/${SHIPMENT_ID}/actions/take-over-delivery`)
            .send({});

        expect(response.status).toBe(403);
        expect(shipmentsService.performTakeOverDeliveryAction).not.toHaveBeenCalled();
    });

    it('hostile body field is rejected at the validator with shipment_action_field_not_allowed (400)', async () => {
        setDriverContext();
        const response = await request(app)
            .post(`/shipments/${SHIPMENT_ID}/actions/take-over-delivery`)
            .send({ driver_user_id: PREVIOUS_DRIVER_USER_ID });

        expect(response.status).toBe(400);
        expect(response.body.errors?.[0]?.message_key).toBe(
            'validation.shipment_action_field_not_allowed'
        );
        expect(shipmentsService.performTakeOverDeliveryAction).not.toHaveBeenCalled();
    });

    it('shipment_take_over_delivery_role_invalid maps to 403', async () => {
        setDriverContext();
        shipmentsService.performTakeOverDeliveryAction.mockRejectedValueOnce(
            new Error('shipment_take_over_delivery_role_invalid')
        );

        const response = await request(app)
            .post(`/shipments/${SHIPMENT_ID}/actions/take-over-delivery`)
            .send({});

        expect(response.status).toBe(403);
        expect(response.body.message_key).toBe(
            'validation.shipment_take_over_delivery_role_invalid'
        );
    });

    it('shipment_take_over_delivery_not_eligible maps to 400', async () => {
        setDriverContext();
        shipmentsService.performTakeOverDeliveryAction.mockRejectedValueOnce(
            new Error('shipment_take_over_delivery_not_eligible')
        );

        const response = await request(app)
            .post(`/shipments/${SHIPMENT_ID}/actions/take-over-delivery`)
            .send({});

        expect(response.status).toBe(400);
        expect(response.body.message_key).toBe(
            'validation.shipment_take_over_delivery_not_eligible'
        );
    });

    it('shipment_event_no_standing maps to 403', async () => {
        setDriverContext();
        shipmentsService.performTakeOverDeliveryAction.mockRejectedValueOnce(
            new Error('shipment_event_no_standing')
        );

        const response = await request(app)
            .post(`/shipments/${SHIPMENT_ID}/actions/take-over-delivery`)
            .send({});

        expect(response.status).toBe(403);
    });

    it('shipment_not_found maps to 404', async () => {
        setDriverContext();
        shipmentsService.performTakeOverDeliveryAction.mockRejectedValueOnce(
            new Error('shipment_not_found')
        );

        const response = await request(app)
            .post(`/shipments/${SHIPMENT_ID}/actions/take-over-delivery`)
            .send({});

        expect(response.status).toBe(404);
    });

    it('shipment_event_sequence_conflict maps to 409', async () => {
        setDriverContext();
        shipmentsService.performTakeOverDeliveryAction.mockRejectedValueOnce(
            new Error('shipment_event_sequence_conflict')
        );

        const response = await request(app)
            .post(`/shipments/${SHIPMENT_ID}/actions/take-over-delivery`)
            .send({});

        expect(response.status).toBe(409);
    });

    it('rejects an invalid shipment id at the validator', async () => {
        setDriverContext();
        const response = await request(app)
            .post('/shipments/not-an-id/actions/take-over-delivery')
            .send({});

        expect(response.status).toBe(400);
        expect(shipmentsService.performTakeOverDeliveryAction).not.toHaveBeenCalled();
    });
});
