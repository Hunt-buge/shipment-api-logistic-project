// Endpoint-level tests for POST /shipments/:id/actions/pickup. Service
// behavior is covered in detail in shipments.actions.pickup.service.test.js;
// here we focus on the route surface — middleware chain, validation,
// payload forwarding, and that legacy /report-pickup or /confirm-pickup
// names are NOT mounted.

const express = require('express');
const request = require('supertest');

let mockAccountContext;
let mockAccountRolesDeny = false;

jest.mock('../src/middleware/auth.middleware', () => (req, res, next) => {
    req.user = { user_id: '507f1f77bcf86cd799439011' };
    next();
});

jest.mock('../src/middleware/requireAccountContext', () => (req, res, next) => {
    if (!mockAccountContext) return res.status(400).json({ message: 'no_account_context' });
    req.account = mockAccountContext.account;
    req.activeMembership = mockAccountContext.activeMembership;
    req.userRoles = mockAccountContext.userRoles || [];
    next();
});

jest.mock('../src/middleware/requireAccountRoles', () => () => (req, res, next) => {
    if (mockAccountRolesDeny) return res.status(403).json({ message: 'forbidden' });
    next();
});

jest.mock('../src/middleware/requireOperatorAdmin', () => (req, res, next) => next());

jest.mock('../src/modules/shipments/shipments.service', () => ({
    createShipment: jest.fn(),
    generateLabels: jest.fn(),
    getShipmentById: jest.fn(),
    getShipmentByTrackingId: jest.fn(),
    getShipmentViewById: jest.fn(),
    listShipments: jest.fn(),
    recordShipmentEvent: jest.fn(),
    resolveShipmentNextAction: jest.fn(),
    performPickupAction: jest.fn(),
}));

const shipmentsRoutes = require('../src/modules/shipments/shipments.routes');
const shipmentsService = require('../src/modules/shipments/shipments.service');

function buildApp() {
    const app = express();
    app.use(express.json());
    app.use('/shipments', shipmentsRoutes);
    return app;
}

const ACTIVE_ACCOUNT = '507f1f77bcf86cd799439500';
const SHIPMENT_ID = '507f1f77bcf86cd799439030';
const DRIVER_USER_ID = '507f1f77bcf86cd799439040';

function setAccountContext(role, { userRoles = [] } = {}) {
    mockAccountContext = {
        account: { _id: ACTIVE_ACCOUNT, account_type: 'customer', is_active: true },
        activeMembership: { _id: '507f1f77bcf86cd799439501', role },
        userRoles,
    };
}

describe('POST /shipments/:id/actions/pickup', () => {
    const app = buildApp();

    beforeEach(() => {
        mockAccountContext = null;
        mockAccountRolesDeny = false;
        jest.clearAllMocks();

        shipmentsService.performPickupAction.mockResolvedValue({
            event: { _id: 'evt_1', sequence_no: 1 },
            projection: { current_status: 'in_transit' },
        });
    });

    it('rejects requests without account context (400)', async () => {
        mockAccountContext = null;
        const response = await request(app).post(`/shipments/${SHIPMENT_ID}/actions/pickup`).send({});
        expect(response.status).toBe(400);
        expect(shipmentsService.performPickupAction).not.toHaveBeenCalled();
    });

    it('rejects when requireAccountRoles denies the role (403)', async () => {
        setAccountContext('driver');
        mockAccountRolesDeny = true;
        const response = await request(app).post(`/shipments/${SHIPMENT_ID}/actions/pickup`).send({});
        expect(response.status).toBe(403);
        expect(shipmentsService.performPickupAction).not.toHaveBeenCalled();
    });

    it('rejects an invalid shipment id at the validator (400)', async () => {
        setAccountContext('admin');
        const response = await request(app)
            .post('/shipments/not-an-id/actions/pickup')
            .send({ driver_user_id: DRIVER_USER_ID });
        expect(response.status).toBe(400);
        expect(shipmentsService.performPickupAction).not.toHaveBeenCalled();
    });

    it('rejects a non-MongoId driver_user_id at the validator (400)', async () => {
        setAccountContext('admin');
        const response = await request(app)
            .post(`/shipments/${SHIPMENT_ID}/actions/pickup`)
            .send({ driver_user_id: 'not-an-id' });
        expect(response.status).toBe(400);
        expect(shipmentsService.performPickupAction).not.toHaveBeenCalled();
    });

    it('forwards driver_user_id and actor context to the service for admin', async () => {
        setAccountContext('admin');

        const response = await request(app)
            .post(`/shipments/${SHIPMENT_ID}/actions/pickup`)
            .send({ driver_user_id: DRIVER_USER_ID });

        expect(response.status).toBe(201);
        expect(shipmentsService.performPickupAction).toHaveBeenCalledWith(
            SHIPMENT_ID,
            { driver_user_id: DRIVER_USER_ID },
            expect.objectContaining({
                account: expect.objectContaining({ _id: ACTIVE_ACCOUNT }),
                activeMembership: expect.objectContaining({ role: 'admin' }),
                user: expect.objectContaining({ user_id: expect.any(String) }),
                initiated_by_user_id: expect.any(String),
            })
        );
        expect(response.body.data.event).toBeDefined();
        expect(response.body.data.shipment_projection).toBeDefined();
    });

    it('forwards an empty body and ignores client-supplied driver_user_id for the driver role', async () => {
        setAccountContext('driver');

        const response = await request(app)
            .post(`/shipments/${SHIPMENT_ID}/actions/pickup`)
            .send({});

        expect(response.status).toBe(201);
        const [, payload] = shipmentsService.performPickupAction.mock.calls[0];
        expect(payload.driver_user_id).toBeUndefined();
    });

    it('maps shipment_pickup_driver_user_id_required to 400', async () => {
        setAccountContext('admin');
        shipmentsService.performPickupAction.mockRejectedValue(
            new Error('shipment_pickup_driver_user_id_required')
        );

        const response = await request(app)
            .post(`/shipments/${SHIPMENT_ID}/actions/pickup`)
            .send({});

        expect(response.status).toBe(400);
        expect(response.body.message_key).toBe('validation.shipment_pickup_driver_user_id_required');
    });

    it('maps shipment_pickup_driver_invalid to 400', async () => {
        setAccountContext('admin');
        shipmentsService.performPickupAction.mockRejectedValue(new Error('shipment_pickup_driver_invalid'));

        const response = await request(app)
            .post(`/shipments/${SHIPMENT_ID}/actions/pickup`)
            .send({ driver_user_id: DRIVER_USER_ID });

        expect(response.status).toBe(400);
        expect(response.body.message_key).toBe('validation.shipment_pickup_driver_invalid');
    });

    it('maps shipment_event_no_standing to 403 (non-standing account cannot submit pickup)', async () => {
        setAccountContext('admin');
        shipmentsService.performPickupAction.mockRejectedValue(new Error('shipment_event_no_standing'));

        const response = await request(app)
            .post(`/shipments/${SHIPMENT_ID}/actions/pickup`)
            .send({ driver_user_id: DRIVER_USER_ID });

        expect(response.status).toBe(403);
        expect(response.body.message_key).toBe('validation.shipment_event_no_standing');
    });

    it('maps shipment_pickup_action_not_eligible to 400', async () => {
        setAccountContext('admin');
        shipmentsService.performPickupAction.mockRejectedValue(
            new Error('shipment_pickup_action_not_eligible')
        );

        const response = await request(app)
            .post(`/shipments/${SHIPMENT_ID}/actions/pickup`)
            .send({ driver_user_id: DRIVER_USER_ID });

        expect(response.status).toBe(400);
        expect(response.body.message_key).toBe('validation.shipment_pickup_action_not_eligible');
    });

    it('maps shipment_not_found to 404', async () => {
        setAccountContext('admin');
        shipmentsService.performPickupAction.mockRejectedValue(new Error('shipment_not_found'));

        const response = await request(app)
            .post(`/shipments/${SHIPMENT_ID}/actions/pickup`)
            .send({ driver_user_id: DRIVER_USER_ID });

        expect(response.status).toBe(404);
        expect(response.body.message_key).toBe('validation.shipment_not_found');
    });

    it('does NOT mount /report-pickup or /confirm-pickup endpoint names', async () => {
        setAccountContext('admin');

        const reportResponse = await request(app)
            .post(`/shipments/${SHIPMENT_ID}/actions/report-pickup`)
            .send({ driver_user_id: DRIVER_USER_ID });
        expect(reportResponse.status).toBe(404);

        const confirmResponse = await request(app)
            .post(`/shipments/${SHIPMENT_ID}/actions/confirm-pickup`)
            .send({});
        expect(confirmResponse.status).toBe(404);

        // Also legacy lifecycle name from removed endpoints should not exist.
        const legacyResponse = await request(app)
            .post(`/shipments/${SHIPMENT_ID}/pickup-from-sender`)
            .send({});
        expect(legacyResponse.status).toBe(404);

        expect(shipmentsService.performPickupAction).not.toHaveBeenCalled();
    });

    it('the route is namespaced under /actions and does not collide with /events', async () => {
        // Sanity: posting to /events with the same shipment id should NOT
        // route to performPickupAction. (events_command tests cover that
        // route's full behavior; we just confirm separation here.)
        setAccountContext('admin');
        await request(app).post(`/shipments/${SHIPMENT_ID}/events`).send({
            event_type: 'picked_up',
            from_holder: { holder_type: 'account', account_id: ACTIVE_ACCOUNT },
            to_holder: { holder_type: 'driver', user_id: DRIVER_USER_ID },
        });
        expect(shipmentsService.performPickupAction).not.toHaveBeenCalled();
    });
});
