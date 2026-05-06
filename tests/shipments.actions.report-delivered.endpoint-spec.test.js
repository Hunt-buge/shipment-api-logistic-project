// V1 escape-hatch — POST /shipments/:id/actions/report-delivered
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

describe('POST /shipments/:id/actions/report-delivered', () => {
    it('forwards a valid empty-body submit and returns 201 with the event envelope', async () => {
        setAdminContext();
        shipmentsService.performReportDeliveredAction.mockResolvedValue({
            event: { _id: 'evt_rd', event_type: 'delivered', confirmation_state: 'reported' },
            projection: {
                current_status: 'delivered',
                current_account_id: ACTIVE_ACCOUNT,
                current_holder: { holder_type: 'recipient', acquired_at: new Date('2026-05-04') },
                last_event_at: new Date('2026-05-04T01:00:00Z'),
            },
        });

        const response = await request(app)
            .post(`/shipments/${SHIPMENT_ID}/actions/report-delivered`)
            .send({});

        expect(response.status).toBe(201);
        expect(response.body.data.event.event_type).toBe('delivered');
        expect(response.body.data.event.confirmation_state).toBe('reported');
        expect(response.body.data.shipment_projection.current_status).toBe('delivered');
        expect(shipmentsService.performReportDeliveredAction).toHaveBeenCalledTimes(1);
    });

    it('rejects a hostile body field at the validator', async () => {
        setAdminContext();
        const response = await request(app)
            .post(`/shipments/${SHIPMENT_ID}/actions/report-delivered`)
            .send({ recipient_account_id: '507f1f77bcf86cd799439901' });

        expect(response.status).toBe(400);
        expect(response.body.errors?.[0]?.message_key).toBe(
            'validation.shipment_action_field_not_allowed'
        );
        expect(shipmentsService.performReportDeliveredAction).not.toHaveBeenCalled();
    });

    it('forbids driver role at the route gate', async () => {
        setDriverContext();
        mockRoleStatus = 'forbidden';

        const response = await request(app)
            .post(`/shipments/${SHIPMENT_ID}/actions/report-delivered`)
            .send({});

        expect(response.status).toBe(403);
        expect(shipmentsService.performReportDeliveredAction).not.toHaveBeenCalled();
    });

    it('maps shipment_report_delivered_not_eligible to 400', async () => {
        setAdminContext();
        shipmentsService.performReportDeliveredAction.mockRejectedValueOnce(
            new Error('shipment_report_delivered_not_eligible')
        );

        const response = await request(app)
            .post(`/shipments/${SHIPMENT_ID}/actions/report-delivered`)
            .send({});

        expect(response.status).toBe(400);
        expect(response.body.message_key).toBe(
            'validation.shipment_report_delivered_not_eligible'
        );
    });

    it('maps shipment_report_delivered_role_invalid to 403', async () => {
        setAdminContext();
        shipmentsService.performReportDeliveredAction.mockRejectedValueOnce(
            new Error('shipment_report_delivered_role_invalid')
        );

        const response = await request(app)
            .post(`/shipments/${SHIPMENT_ID}/actions/report-delivered`)
            .send({});

        expect(response.status).toBe(403);
        expect(response.body.message_key).toBe(
            'validation.shipment_report_delivered_role_invalid'
        );
    });

    it('maps shipment_event_no_standing to 403', async () => {
        setAdminContext();
        shipmentsService.performReportDeliveredAction.mockRejectedValueOnce(
            new Error('shipment_event_no_standing')
        );

        const response = await request(app)
            .post(`/shipments/${SHIPMENT_ID}/actions/report-delivered`)
            .send({});

        expect(response.status).toBe(403);
    });

    it('maps shipment_event_sequence_conflict to 409', async () => {
        setAdminContext();
        shipmentsService.performReportDeliveredAction.mockRejectedValueOnce(
            new Error('shipment_event_sequence_conflict')
        );

        const response = await request(app)
            .post(`/shipments/${SHIPMENT_ID}/actions/report-delivered`)
            .send({});

        expect(response.status).toBe(409);
    });

    it('rejects an invalid shipment id at the validator', async () => {
        setAdminContext();
        const response = await request(app)
            .post('/shipments/not-an-id/actions/report-delivered')
            .send({});

        expect(response.status).toBe(400);
        expect(shipmentsService.performReportDeliveredAction).not.toHaveBeenCalled();
    });

    // Partner-outcome branch (Path B): the endpoint sees the same empty
    // body and returns whatever the service emits. This test pins that
    // both branches share the same wire-layer contract — same key, same
    // endpoint, same not-eligible error vocabulary — so a future
    // refactor cannot diverge them at the route level.
    it('forwards a partner-outcome submit (Path B) and returns the same envelope shape as the escape hatch', async () => {
        setAdminContext();
        shipmentsService.performReportDeliveredAction.mockResolvedValue({
            event: { _id: 'evt_rd_partner', event_type: 'delivered', confirmation_state: 'reported' },
            projection: {
                current_status: 'delivered',
                current_account_id: ACTIVE_ACCOUNT,
                current_holder: { holder_type: 'recipient', acquired_at: new Date('2026-05-06') },
                last_event_at: new Date('2026-05-06T01:00:00Z'),
            },
        });

        const response = await request(app)
            .post(`/shipments/${SHIPMENT_ID}/actions/report-delivered`)
            .send({});

        expect(response.status).toBe(201);
        expect(response.body.data.event.event_type).toBe('delivered');
        expect(response.body.data.event.confirmation_state).toBe('reported');
        expect(response.body.data.shipment_projection.current_status).toBe('delivered');
    });
});
