// Slice 5 — POST /shipments/:id/actions/origin-last-mile-handoff
// endpoint wiring + error mapping. Driver-only action: admin/ops are
// blocked at the route gate. Body must be empty.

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
    performOriginLastMileHandoffAction: jest.fn(),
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
const ORIGIN_ACCOUNT = '507f1f77bcf86cd799439500';
const AUTH_DRIVER_USER_ID = '507f1f77bcf86cd799439011';

function setOriginDriverContext() {
    mockAccountContext = {
        account: { _id: ORIGIN_ACCOUNT, account_type: 'logistics', is_active: true },
        activeMembership: { _id: '507f1f77bcf86cd799439502', role: 'driver' },
        userRoles: [
            {
                user_id: AUTH_DRIVER_USER_ID,
                account_id: ORIGIN_ACCOUNT,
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

describe('POST /shipments/:id/actions/origin-last-mile-handoff', () => {
    it('origin driver success — empty body returns 201 with a transferred event preserving in_transit', async () => {
        setOriginDriverContext();
        shipmentsService.performOriginLastMileHandoffAction.mockResolvedValue({
            event: { _id: 'evt_olmh', event_type: 'transferred', confirmation_state: 'confirmed' },
            projection: {
                current_status: 'in_transit',
                current_account_id: ORIGIN_ACCOUNT,
                current_holder: { holder_type: 'driver', user_id: AUTH_DRIVER_USER_ID, acquired_at: new Date() },
                last_event_at: new Date(),
            },
        });

        const response = await request(app)
            .post(`/shipments/${SHIPMENT_ID}/actions/origin-last-mile-handoff`)
            .send({});

        expect(response.status).toBe(201);
        expect(response.body.message_key).toBe('success.shipment_origin_last_mile_handoff_accepted');
        expect(response.body.data.event.event_type).toBe('transferred');
        expect(response.body.data.shipment_projection.current_status).toBe('in_transit');
        expect(response.body.data.shipment_projection.current_account_id).toBe(ORIGIN_ACCOUNT);
        expect(response.body.data.shipment_projection.current_holder.user_id).toBe(AUTH_DRIVER_USER_ID);
        expect(shipmentsService.performOriginLastMileHandoffAction).toHaveBeenCalledTimes(1);
    });

    it('out_for_delivery is preserved across the action', async () => {
        setOriginDriverContext();
        shipmentsService.performOriginLastMileHandoffAction.mockResolvedValue({
            event: { _id: 'evt_olmh2', event_type: 'transferred', confirmation_state: 'confirmed' },
            projection: {
                current_status: 'out_for_delivery',
                current_account_id: ORIGIN_ACCOUNT,
                current_holder: { holder_type: 'driver', user_id: AUTH_DRIVER_USER_ID, acquired_at: new Date() },
                last_event_at: new Date(),
            },
        });

        const response = await request(app)
            .post(`/shipments/${SHIPMENT_ID}/actions/origin-last-mile-handoff`)
            .send({});

        expect(response.status).toBe(201);
        expect(response.body.data.shipment_projection.current_status).toBe('out_for_delivery');
    });

    it('admin/ops actor is blocked at the route gate (driver-only)', async () => {
        setOriginDriverContext();
        mockRoleStatus = 'forbidden';

        const response = await request(app)
            .post(`/shipments/${SHIPMENT_ID}/actions/origin-last-mile-handoff`)
            .send({});

        expect(response.status).toBe(403);
        expect(shipmentsService.performOriginLastMileHandoffAction).not.toHaveBeenCalled();
    });

    it('hostile body field is rejected at the validator with shipment_action_field_not_allowed (400)', async () => {
        setOriginDriverContext();
        const response = await request(app)
            .post(`/shipments/${SHIPMENT_ID}/actions/origin-last-mile-handoff`)
            .send({ driver_user_id: AUTH_DRIVER_USER_ID });

        expect(response.status).toBe(400);
        expect(response.body.errors?.[0]?.message_key).toBe(
            'validation.shipment_action_field_not_allowed'
        );
        expect(shipmentsService.performOriginLastMileHandoffAction).not.toHaveBeenCalled();
    });

    it('shipment_origin_last_mile_handoff_role_invalid maps to 403', async () => {
        setOriginDriverContext();
        shipmentsService.performOriginLastMileHandoffAction.mockRejectedValueOnce(
            new Error('shipment_origin_last_mile_handoff_role_invalid')
        );

        const response = await request(app)
            .post(`/shipments/${SHIPMENT_ID}/actions/origin-last-mile-handoff`)
            .send({});

        expect(response.status).toBe(403);
        expect(response.body.message_key).toBe(
            'validation.shipment_origin_last_mile_handoff_role_invalid'
        );
    });

    it('shipment_origin_last_mile_handoff_not_eligible maps to 400', async () => {
        setOriginDriverContext();
        shipmentsService.performOriginLastMileHandoffAction.mockRejectedValueOnce(
            new Error('shipment_origin_last_mile_handoff_not_eligible')
        );

        const response = await request(app)
            .post(`/shipments/${SHIPMENT_ID}/actions/origin-last-mile-handoff`)
            .send({});

        expect(response.status).toBe(400);
        expect(response.body.message_key).toBe(
            'validation.shipment_origin_last_mile_handoff_not_eligible'
        );
    });

    it('shipment_event_no_standing maps to 403', async () => {
        setOriginDriverContext();
        shipmentsService.performOriginLastMileHandoffAction.mockRejectedValueOnce(
            new Error('shipment_event_no_standing')
        );

        const response = await request(app)
            .post(`/shipments/${SHIPMENT_ID}/actions/origin-last-mile-handoff`)
            .send({});

        expect(response.status).toBe(403);
    });

    it('shipment_not_found maps to 404', async () => {
        setOriginDriverContext();
        shipmentsService.performOriginLastMileHandoffAction.mockRejectedValueOnce(
            new Error('shipment_not_found')
        );

        const response = await request(app)
            .post(`/shipments/${SHIPMENT_ID}/actions/origin-last-mile-handoff`)
            .send({});

        expect(response.status).toBe(404);
    });

    it('shipment_event_sequence_conflict maps to 409', async () => {
        setOriginDriverContext();
        shipmentsService.performOriginLastMileHandoffAction.mockRejectedValueOnce(
            new Error('shipment_event_sequence_conflict')
        );

        const response = await request(app)
            .post(`/shipments/${SHIPMENT_ID}/actions/origin-last-mile-handoff`)
            .send({});

        expect(response.status).toBe(409);
    });

    it('rejects an invalid shipment id at the validator', async () => {
        setOriginDriverContext();
        const response = await request(app)
            .post('/shipments/not-an-id/actions/origin-last-mile-handoff')
            .send({});

        expect(response.status).toBe(400);
        expect(shipmentsService.performOriginLastMileHandoffAction).not.toHaveBeenCalled();
    });
});
