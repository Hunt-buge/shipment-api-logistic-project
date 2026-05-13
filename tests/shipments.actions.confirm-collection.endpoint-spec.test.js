// Slice 2 own-network terminal action — POST
// /shipments/:id/actions/confirm-collection endpoint wiring + error
// mapping.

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
    performConfirmDeliveryAction: jest.fn(),
    performConfirmCollectionAction: jest.fn(),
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

function setOperationsContext() {
    mockAccountContext = {
        account: { _id: ACTIVE_ACCOUNT, account_type: 'logistics', is_active: true },
        activeMembership: { _id: '507f1f77bcf86cd799439503', role: 'operations' },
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

describe('POST /shipments/:id/actions/confirm-collection', () => {
    it('admin success — empty body returns 201 with the event envelope', async () => {
        setAdminContext();
        shipmentsService.performConfirmCollectionAction.mockResolvedValue({
            event: { _id: 'evt_cc', event_type: 'delivered', confirmation_state: 'reported' },
            projection: {
                current_status: 'delivered',
                current_account_id: ACTIVE_ACCOUNT,
                current_holder: { holder_type: 'recipient', acquired_at: new Date('2026-05-05T02:00:00Z') },
                last_event_at: new Date('2026-05-05T02:00:00Z'),
            },
        });

        const response = await request(app)
            .post(`/shipments/${SHIPMENT_ID}/actions/confirm-collection`)
            .send({});

        expect(response.status).toBe(201);
        expect(response.body.data.event.event_type).toBe('delivered');
        expect(response.body.data.event.confirmation_state).toBe('reported');
        expect(response.body.data.shipment_projection.current_status).toBe('delivered');
        expect(response.body.data.shipment_projection.current_account_id).toBe(ACTIVE_ACCOUNT);
        expect(shipmentsService.performConfirmCollectionAction).toHaveBeenCalledTimes(1);
    });

    it('operations success — empty body returns 201', async () => {
        setOperationsContext();
        shipmentsService.performConfirmCollectionAction.mockResolvedValue({
            event: { _id: 'evt_cc', event_type: 'delivered', confirmation_state: 'reported' },
            projection: {
                current_status: 'delivered',
                current_account_id: ACTIVE_ACCOUNT,
                current_holder: { holder_type: 'recipient', acquired_at: new Date() },
                last_event_at: new Date(),
            },
        });

        const response = await request(app)
            .post(`/shipments/${SHIPMENT_ID}/actions/confirm-collection`)
            .send({});

        expect(response.status).toBe(201);
        expect(shipmentsService.performConfirmCollectionAction).toHaveBeenCalledTimes(1);
    });

    it('rejects driver route access at the role gate — driver collection confirmation deferred in Slice 2', async () => {
        setDriverContext();
        mockRoleStatus = 'forbidden';

        const response = await request(app)
            .post(`/shipments/${SHIPMENT_ID}/actions/confirm-collection`)
            .send({});

        expect(response.status).toBe(403);
        expect(shipmentsService.performConfirmCollectionAction).not.toHaveBeenCalled();
    });

    it('rejects driver_user_id in the body at the validator', async () => {
        setAdminContext();
        const response = await request(app)
            .post(`/shipments/${SHIPMENT_ID}/actions/confirm-collection`)
            .send({ driver_user_id: '507f1f77bcf86cd799439055' });

        expect(response.status).toBe(400);
        expect(response.body.errors?.[0]?.message_key).toBe(
            'validation.shipment_action_field_not_allowed'
        );
        expect(shipmentsService.performConfirmCollectionAction).not.toHaveBeenCalled();
    });

    it('rejects location_id in the body at the validator', async () => {
        setAdminContext();
        const response = await request(app)
            .post(`/shipments/${SHIPMENT_ID}/actions/confirm-collection`)
            .send({ location_id: '507f1f77bcf86cd799439040' });

        expect(response.status).toBe(400);
        expect(response.body.errors?.[0]?.message_key).toBe(
            'validation.shipment_action_field_not_allowed'
        );
        expect(shipmentsService.performConfirmCollectionAction).not.toHaveBeenCalled();
    });

    it('rejects proof_url in the body at the validator (no recipient proof in this slice)', async () => {
        setAdminContext();
        const response = await request(app)
            .post(`/shipments/${SHIPMENT_ID}/actions/confirm-collection`)
            .send({ proof_url: 'https://example.com/photo.jpg' });

        expect(response.status).toBe(400);
        expect(response.body.errors?.[0]?.message_key).toBe(
            'validation.shipment_action_field_not_allowed'
        );
        expect(shipmentsService.performConfirmCollectionAction).not.toHaveBeenCalled();
    });

    it('rejects a notes body field at the validator', async () => {
        setAdminContext();
        const response = await request(app)
            .post(`/shipments/${SHIPMENT_ID}/actions/confirm-collection`)
            .send({ notes: 'Picked up by recipient' });

        expect(response.status).toBe(400);
        expect(response.body.errors?.[0]?.message_key).toBe(
            'validation.shipment_action_field_not_allowed'
        );
        expect(shipmentsService.performConfirmCollectionAction).not.toHaveBeenCalled();
    });

    it('maps shipment_confirm_collection_not_eligible to 400', async () => {
        setAdminContext();
        shipmentsService.performConfirmCollectionAction.mockRejectedValueOnce(
            new Error('shipment_confirm_collection_not_eligible')
        );

        const response = await request(app)
            .post(`/shipments/${SHIPMENT_ID}/actions/confirm-collection`)
            .send({});

        expect(response.status).toBe(400);
        expect(response.body.message_key).toBe(
            'validation.shipment_confirm_collection_not_eligible'
        );
    });

    it('maps shipment_confirm_collection_role_invalid to 403', async () => {
        setAdminContext();
        shipmentsService.performConfirmCollectionAction.mockRejectedValueOnce(
            new Error('shipment_confirm_collection_role_invalid')
        );

        const response = await request(app)
            .post(`/shipments/${SHIPMENT_ID}/actions/confirm-collection`)
            .send({});

        expect(response.status).toBe(403);
        expect(response.body.message_key).toBe(
            'validation.shipment_confirm_collection_role_invalid'
        );
    });

    it('maps shipment_confirm_collection_location_invalid to 400 (mirrors create-time collection_location precedent)', async () => {
        setAdminContext();
        shipmentsService.performConfirmCollectionAction.mockRejectedValueOnce(
            new Error('shipment_confirm_collection_location_invalid')
        );

        const response = await request(app)
            .post(`/shipments/${SHIPMENT_ID}/actions/confirm-collection`)
            .send({});

        expect(response.status).toBe(400);
        expect(response.body.message_key).toBe(
            'validation.shipment_confirm_collection_location_invalid'
        );
    });

    it('maps shipment_event_no_standing to 403', async () => {
        setAdminContext();
        shipmentsService.performConfirmCollectionAction.mockRejectedValueOnce(
            new Error('shipment_event_no_standing')
        );

        const response = await request(app)
            .post(`/shipments/${SHIPMENT_ID}/actions/confirm-collection`)
            .send({});

        expect(response.status).toBe(403);
    });

    it('maps shipment_not_found to 404', async () => {
        setAdminContext();
        shipmentsService.performConfirmCollectionAction.mockRejectedValueOnce(
            new Error('shipment_not_found')
        );

        const response = await request(app)
            .post(`/shipments/${SHIPMENT_ID}/actions/confirm-collection`)
            .send({});

        expect(response.status).toBe(404);
    });

    it('maps shipment_event_sequence_conflict to 409', async () => {
        setAdminContext();
        shipmentsService.performConfirmCollectionAction.mockRejectedValueOnce(
            new Error('shipment_event_sequence_conflict')
        );

        const response = await request(app)
            .post(`/shipments/${SHIPMENT_ID}/actions/confirm-collection`)
            .send({});

        expect(response.status).toBe(409);
    });

    it('rejects an invalid shipment id at the validator', async () => {
        setAdminContext();
        const response = await request(app)
            .post('/shipments/not-an-id/actions/confirm-collection')
            .send({});

        expect(response.status).toBe(400);
        expect(shipmentsService.performConfirmCollectionAction).not.toHaveBeenCalled();
    });

    it('forbids non-admin/operations role at the route gate (driver / customer / operator / sender / recipient)', async () => {
        setAdminContext();
        mockRoleStatus = 'forbidden';

        const response = await request(app)
            .post(`/shipments/${SHIPMENT_ID}/actions/confirm-collection`)
            .send({});

        expect(response.status).toBe(403);
        expect(shipmentsService.performConfirmCollectionAction).not.toHaveBeenCalled();
    });
});
