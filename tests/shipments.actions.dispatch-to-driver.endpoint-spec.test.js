// Custody-handoff dispatch — POST /shipments/:id/actions/dispatch-to-driver
// endpoint wiring + error mapping. Both admin/ops and driver actors are
// accepted: admin/ops dispatch a selected driver; drivers self-pickup
// custody. Either way the recorded event is `transferred`, status stays
// `in_transit`, and the holder becomes the driver.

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
    it('admin success — returns 201 with a transferred event preserving in_transit', async () => {
        setAdminContext();
        shipmentsService.performDispatchToDriverAction.mockResolvedValue({
            event: { _id: 'evt_d', event_type: 'transferred', confirmation_state: 'reported' },
            projection: {
                current_status: 'in_transit',
                current_account_id: ACTIVE_ACCOUNT,
                current_holder: { holder_type: 'driver', user_id: DRIVER_USER_ID, acquired_at: new Date() },
                last_event_at: new Date('2026-05-04T01:00:00Z'),
            },
        });

        const response = await request(app)
            .post(`/shipments/${SHIPMENT_ID}/actions/dispatch-to-driver`)
            .send({ driver_user_id: DRIVER_USER_ID });

        expect(response.status).toBe(201);
        expect(response.body.data.event.event_type).toBe('transferred');
        expect(response.body.data.shipment_projection.current_status).toBe('in_transit');
        expect(response.body.data.shipment_projection.current_account_id).toBe(ACTIVE_ACCOUNT);
        expect(response.body.data.shipment_projection.current_holder.holder_type).toBe('driver');
        expect(shipmentsService.performDispatchToDriverAction).toHaveBeenCalledTimes(1);
    });

    it('driver self-pickup — empty body returns 201 with a transferred event preserving in_transit', async () => {
        setDriverContext();
        // Auth middleware sets req.user.user_id to '507f1f77bcf86cd799439011';
        // the driver picks up custody for themselves.
        const AUTH_DRIVER_USER_ID = '507f1f77bcf86cd799439011';
        shipmentsService.performDispatchToDriverAction.mockResolvedValue({
            event: { _id: 'evt_d', event_type: 'transferred', confirmation_state: 'confirmed' },
            projection: {
                current_status: 'in_transit',
                current_account_id: ACTIVE_ACCOUNT,
                current_holder: { holder_type: 'driver', user_id: AUTH_DRIVER_USER_ID, acquired_at: new Date() },
                last_event_at: new Date(),
            },
        });

        const response = await request(app)
            .post(`/shipments/${SHIPMENT_ID}/actions/dispatch-to-driver`)
            .send({});

        expect(response.status).toBe(201);
        expect(response.body.data.event.event_type).toBe('transferred');
        expect(response.body.data.shipment_projection.current_status).toBe('in_transit');
        expect(response.body.data.shipment_projection.current_holder.user_id).toBe(AUTH_DRIVER_USER_ID);
        expect(shipmentsService.performDispatchToDriverAction).toHaveBeenCalledTimes(1);
    });

    it('driver self-pickup with own user_id in body — returns 201 with a transferred event', async () => {
        setDriverContext();
        const AUTH_DRIVER_USER_ID = '507f1f77bcf86cd799439011';
        shipmentsService.performDispatchToDriverAction.mockResolvedValue({
            event: { _id: 'evt_d2', event_type: 'transferred', confirmation_state: 'confirmed' },
            projection: {
                current_status: 'in_transit',
                current_account_id: ACTIVE_ACCOUNT,
                current_holder: { holder_type: 'driver', user_id: AUTH_DRIVER_USER_ID, acquired_at: new Date() },
                last_event_at: new Date(),
            },
        });

        const response = await request(app)
            .post(`/shipments/${SHIPMENT_ID}/actions/dispatch-to-driver`)
            .send({ driver_user_id: AUTH_DRIVER_USER_ID });

        expect(response.status).toBe(201);
        expect(response.body.data.event.event_type).toBe('transferred');
    });

    it('driver supplying a different user_id maps to 400 shipment_dispatch_driver_invalid', async () => {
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

    it('shipment_dispatch_driver_invalid maps to 400 (admin supplied a non-driver user id)', async () => {
        setAdminContext();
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
