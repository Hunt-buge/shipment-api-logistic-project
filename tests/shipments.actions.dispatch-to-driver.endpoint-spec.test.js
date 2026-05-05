// V1 last-mile dispatch — POST /shipments/:id/actions/dispatch-to-driver
// endpoint wiring + error mapping.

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
const DRIVER_USER_ID = '507f1f77bcf86cd799439055';
const OTHER_DRIVER_USER_ID = '507f1f77bcf86cd799439056';

function setAdminContext() {
    mockAccountContext = {
        account: { _id: ACTIVE_ACCOUNT, account_type: 'logistics', is_active: true },
        activeMembership: { _id: '507f1f77bcf86cd799439501', role: 'admin' },
        userRoles: [],
    };
}

function setDriverContext() {
    mockAccountContext = {
        account: { _id: ACTIVE_ACCOUNT, account_type: 'logistics', is_active: true },
        activeMembership: { _id: '507f1f77bcf86cd799439502', role: 'driver' },
        userRoles: [],
    };
}

const app = buildApp();

beforeEach(() => {
    mockAccountContext = null;
    mockRoleStatus = 'ok';
    jest.clearAllMocks();
});

describe('POST /shipments/:id/actions/dispatch-to-driver', () => {
    it('admin success — returns 201 with the event envelope', async () => {
        setAdminContext();
        shipmentsService.performDispatchToDriverAction.mockResolvedValue({
            event: { _id: 'evt_d', event_type: 'out_for_delivery', confirmation_state: 'reported' },
            projection: {
                current_status: 'out_for_delivery',
                current_account_id: ACTIVE_ACCOUNT,
                current_holder: { holder_type: 'driver', user_id: DRIVER_USER_ID, acquired_at: new Date() },
                last_event_at: new Date('2026-05-04T01:00:00Z'),
            },
        });

        const response = await request(app)
            .post(`/shipments/${SHIPMENT_ID}/actions/dispatch-to-driver`)
            .send({ driver_user_id: DRIVER_USER_ID });

        expect(response.status).toBe(201);
        expect(response.body.data.event.event_type).toBe('out_for_delivery');
        expect(response.body.data.shipment_projection.current_status).toBe('out_for_delivery');
        expect(response.body.data.shipment_projection.current_account_id).toBe(ACTIVE_ACCOUNT);
        expect(shipmentsService.performDispatchToDriverAction).toHaveBeenCalledTimes(1);
    });

    it('driver success — empty body returns 201', async () => {
        setDriverContext();
        shipmentsService.performDispatchToDriverAction.mockResolvedValue({
            event: { _id: 'evt_d', event_type: 'out_for_delivery', confirmation_state: 'confirmed' },
            projection: {
                current_status: 'out_for_delivery',
                current_account_id: ACTIVE_ACCOUNT,
                current_holder: { holder_type: 'driver', user_id: '507f1f77bcf86cd799439011', acquired_at: new Date() },
                last_event_at: new Date(),
            },
        });

        const response = await request(app)
            .post(`/shipments/${SHIPMENT_ID}/actions/dispatch-to-driver`)
            .send({});

        expect(response.status).toBe(201);
        expect(response.body.data.event.confirmation_state).toBe('confirmed');
    });

    it('admin missing driver_user_id → 400 mapped to shipment_dispatch_driver_user_id_required', async () => {
        setAdminContext();
        shipmentsService.performDispatchToDriverAction.mockRejectedValueOnce(
            new Error('shipment_dispatch_driver_user_id_required')
        );

        const response = await request(app)
            .post(`/shipments/${SHIPMENT_ID}/actions/dispatch-to-driver`)
            .send({});

        expect(response.status).toBe(400);
        expect(response.body.message_key).toBe(
            'validation.shipment_dispatch_driver_user_id_required'
        );
    });

    it('invalid driver id at validator → 400', async () => {
        setAdminContext();
        const response = await request(app)
            .post(`/shipments/${SHIPMENT_ID}/actions/dispatch-to-driver`)
            .send({ driver_user_id: 'not-an-id' });

        expect(response.status).toBe(400);
        expect(shipmentsService.performDispatchToDriverAction).not.toHaveBeenCalled();
    });

    it('role invalid via gate → 403', async () => {
        setDriverContext();
        mockRoleStatus = 'forbidden';

        const response = await request(app)
            .post(`/shipments/${SHIPMENT_ID}/actions/dispatch-to-driver`)
            .send({});

        expect(response.status).toBe(403);
    });

    it('shipment_dispatch_to_driver_role_invalid maps to 403', async () => {
        setAdminContext();
        shipmentsService.performDispatchToDriverAction.mockRejectedValueOnce(
            new Error('shipment_dispatch_to_driver_role_invalid')
        );

        const response = await request(app)
            .post(`/shipments/${SHIPMENT_ID}/actions/dispatch-to-driver`)
            .send({ driver_user_id: DRIVER_USER_ID });

        expect(response.status).toBe(403);
        expect(response.body.message_key).toBe(
            'validation.shipment_dispatch_to_driver_role_invalid'
        );
    });

    it('shipment_event_no_standing maps to 403', async () => {
        setAdminContext();
        shipmentsService.performDispatchToDriverAction.mockRejectedValueOnce(
            new Error('shipment_event_no_standing')
        );

        const response = await request(app)
            .post(`/shipments/${SHIPMENT_ID}/actions/dispatch-to-driver`)
            .send({ driver_user_id: DRIVER_USER_ID });

        expect(response.status).toBe(403);
    });

    it('shipment_not_found maps to 404', async () => {
        setAdminContext();
        shipmentsService.performDispatchToDriverAction.mockRejectedValueOnce(
            new Error('shipment_not_found')
        );

        const response = await request(app)
            .post(`/shipments/${SHIPMENT_ID}/actions/dispatch-to-driver`)
            .send({ driver_user_id: DRIVER_USER_ID });

        expect(response.status).toBe(404);
    });

    it('shipment_event_sequence_conflict maps to 409', async () => {
        setAdminContext();
        shipmentsService.performDispatchToDriverAction.mockRejectedValueOnce(
            new Error('shipment_event_sequence_conflict')
        );

        const response = await request(app)
            .post(`/shipments/${SHIPMENT_ID}/actions/dispatch-to-driver`)
            .send({ driver_user_id: DRIVER_USER_ID });

        expect(response.status).toBe(409);
    });

    it('shipment_dispatch_driver_invalid maps to 400 (driver cannot dispatch another driver)', async () => {
        setDriverContext();
        shipmentsService.performDispatchToDriverAction.mockRejectedValueOnce(
            new Error('shipment_dispatch_driver_invalid')
        );

        const response = await request(app)
            .post(`/shipments/${SHIPMENT_ID}/actions/dispatch-to-driver`)
            .send({ driver_user_id: OTHER_DRIVER_USER_ID });

        expect(response.status).toBe(400);
        expect(response.body.message_key).toBe(
            'validation.shipment_dispatch_driver_invalid'
        );
    });

    it('rejects an invalid shipment id at the validator', async () => {
        setAdminContext();
        const response = await request(app)
            .post('/shipments/not-an-id/actions/dispatch-to-driver')
            .send({ driver_user_id: DRIVER_USER_ID });

        expect(response.status).toBe(400);
        expect(shipmentsService.performDispatchToDriverAction).not.toHaveBeenCalled();
    });
});
