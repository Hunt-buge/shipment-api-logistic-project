// Slice 3 own-location custody — POST
// /shipments/:id/actions/transfer-to-location endpoint wiring + error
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
    performTransferToLocationAction: jest.fn(),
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
const LOCATION_ID = '507f1f77bcf86cd799439040';
const DRIVER_USER_ID = '507f1f77bcf86cd799439055';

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

describe('POST /shipments/:id/actions/transfer-to-location', () => {
    function mockSuccess(confirmation = 'reported') {
        shipmentsService.performTransferToLocationAction.mockResolvedValue({
            event: { _id: 'evt_tl', event_type: 'transferred', confirmation_state: confirmation },
            projection: {
                current_status: 'in_transit',
                current_account_id: ACTIVE_ACCOUNT,
                current_holder: { holder_type: 'location', location_id: LOCATION_ID, acquired_at: new Date('2026-05-06T02:00:00Z') },
                last_event_at: new Date('2026-05-06T02:00:00Z'),
            },
        });
    }

    it('admin success — body { location_id } returns 201 with the event envelope', async () => {
        setAdminContext();
        mockSuccess('reported');

        const response = await request(app)
            .post(`/shipments/${SHIPMENT_ID}/actions/transfer-to-location`)
            .send({ location_id: LOCATION_ID });

        expect(response.status).toBe(201);
        expect(response.body.data.event.event_type).toBe('transferred');
        expect(response.body.data.event.confirmation_state).toBe('reported');
        expect(response.body.data.shipment_projection.current_status).toBe('in_transit');
        expect(response.body.data.shipment_projection.current_holder).toEqual(expect.objectContaining({
            holder_type: 'location',
            location_id: LOCATION_ID,
        }));
        expect(response.body.data.shipment_projection.current_account_id).toBe(ACTIVE_ACCOUNT);
        expect(shipmentsService.performTransferToLocationAction).toHaveBeenCalledTimes(1);
    });

    it('operations success — body { location_id } returns 201', async () => {
        setOperationsContext();
        mockSuccess('confirmed');

        const response = await request(app)
            .post(`/shipments/${SHIPMENT_ID}/actions/transfer-to-location`)
            .send({ location_id: LOCATION_ID });

        expect(response.status).toBe(201);
        expect(response.body.data.event.confirmation_state).toBe('confirmed');
        expect(shipmentsService.performTransferToLocationAction).toHaveBeenCalledTimes(1);
    });

    it('current driver success — body { location_id } returns 201', async () => {
        setDriverContext();
        mockSuccess('reported');

        const response = await request(app)
            .post(`/shipments/${SHIPMENT_ID}/actions/transfer-to-location`)
            .send({ location_id: LOCATION_ID });

        expect(response.status).toBe(201);
        expect(shipmentsService.performTransferToLocationAction).toHaveBeenCalledTimes(1);
    });

    it('rejects missing location_id at the validator', async () => {
        setAdminContext();
        const response = await request(app)
            .post(`/shipments/${SHIPMENT_ID}/actions/transfer-to-location`)
            .send({});

        expect(response.status).toBe(400);
        expect(response.body.errors?.[0]?.message_key).toBe(
            'validation.shipment_transfer_to_location_location_id_required'
        );
        expect(shipmentsService.performTransferToLocationAction).not.toHaveBeenCalled();
    });

    it('rejects an invalid location_id shape at the validator', async () => {
        setAdminContext();
        const response = await request(app)
            .post(`/shipments/${SHIPMENT_ID}/actions/transfer-to-location`)
            .send({ location_id: 'not-an-id' });

        expect(response.status).toBe(400);
        expect(response.body.errors?.[0]?.message_key).toBe(
            'validation.shipment_transfer_to_location_location_invalid'
        );
        expect(shipmentsService.performTransferToLocationAction).not.toHaveBeenCalled();
    });

    it('rejects a body that smuggles driver_user_id at the validator', async () => {
        setAdminContext();
        const response = await request(app)
            .post(`/shipments/${SHIPMENT_ID}/actions/transfer-to-location`)
            .send({ location_id: LOCATION_ID, driver_user_id: DRIVER_USER_ID });

        expect(response.status).toBe(400);
        expect(response.body.errors?.[0]?.message_key).toBe(
            'validation.shipment_action_field_not_allowed'
        );
        expect(shipmentsService.performTransferToLocationAction).not.toHaveBeenCalled();
    });

    it('rejects a body that smuggles from_location_id at the validator', async () => {
        setAdminContext();
        const response = await request(app)
            .post(`/shipments/${SHIPMENT_ID}/actions/transfer-to-location`)
            .send({ location_id: LOCATION_ID, from_location_id: '507f1f77bcf86cd799439041' });

        expect(response.status).toBe(400);
        expect(response.body.errors?.[0]?.message_key).toBe(
            'validation.shipment_action_field_not_allowed'
        );
    });

    it('rejects a body that smuggles account ownership context at the validator', async () => {
        setAdminContext();
        const response = await request(app)
            .post(`/shipments/${SHIPMENT_ID}/actions/transfer-to-location`)
            .send({ location_id: LOCATION_ID, account_id: '507f1f77bcf86cd799439999' });

        expect(response.status).toBe(400);
        expect(response.body.errors?.[0]?.message_key).toBe(
            'validation.shipment_action_field_not_allowed'
        );
    });

    it('rejects a proof_url body field at the validator', async () => {
        setAdminContext();
        const response = await request(app)
            .post(`/shipments/${SHIPMENT_ID}/actions/transfer-to-location`)
            .send({ location_id: LOCATION_ID, proof_url: 'https://example.com/photo.jpg' });

        expect(response.status).toBe(400);
        expect(response.body.errors?.[0]?.message_key).toBe(
            'validation.shipment_action_field_not_allowed'
        );
    });

    it('rejects a notes body field at the validator', async () => {
        setAdminContext();
        const response = await request(app)
            .post(`/shipments/${SHIPMENT_ID}/actions/transfer-to-location`)
            .send({ location_id: LOCATION_ID, notes: 'dropped at hub' });

        expect(response.status).toBe(400);
        expect(response.body.errors?.[0]?.message_key).toBe(
            'validation.shipment_action_field_not_allowed'
        );
    });

    it('maps shipment_transfer_to_location_not_eligible to 400', async () => {
        setAdminContext();
        shipmentsService.performTransferToLocationAction.mockRejectedValueOnce(
            new Error('shipment_transfer_to_location_not_eligible')
        );

        const response = await request(app)
            .post(`/shipments/${SHIPMENT_ID}/actions/transfer-to-location`)
            .send({ location_id: LOCATION_ID });

        expect(response.status).toBe(400);
        expect(response.body.message_key).toBe(
            'validation.shipment_transfer_to_location_not_eligible'
        );
    });

    it('maps shipment_transfer_to_location_role_invalid to 403', async () => {
        setAdminContext();
        shipmentsService.performTransferToLocationAction.mockRejectedValueOnce(
            new Error('shipment_transfer_to_location_role_invalid')
        );

        const response = await request(app)
            .post(`/shipments/${SHIPMENT_ID}/actions/transfer-to-location`)
            .send({ location_id: LOCATION_ID });

        expect(response.status).toBe(403);
        expect(response.body.message_key).toBe(
            'validation.shipment_transfer_to_location_role_invalid'
        );
    });

    it('maps shipment_transfer_to_location_location_invalid to 400 (mirrors create-time pickup_location precedent)', async () => {
        setAdminContext();
        shipmentsService.performTransferToLocationAction.mockRejectedValueOnce(
            new Error('shipment_transfer_to_location_location_invalid')
        );

        const response = await request(app)
            .post(`/shipments/${SHIPMENT_ID}/actions/transfer-to-location`)
            .send({ location_id: LOCATION_ID });

        expect(response.status).toBe(400);
        expect(response.body.message_key).toBe(
            'validation.shipment_transfer_to_location_location_invalid'
        );
    });

    it('maps shipment_event_no_standing to 403', async () => {
        setAdminContext();
        shipmentsService.performTransferToLocationAction.mockRejectedValueOnce(
            new Error('shipment_event_no_standing')
        );

        const response = await request(app)
            .post(`/shipments/${SHIPMENT_ID}/actions/transfer-to-location`)
            .send({ location_id: LOCATION_ID });

        expect(response.status).toBe(403);
    });

    it('maps shipment_not_found to 404', async () => {
        setAdminContext();
        shipmentsService.performTransferToLocationAction.mockRejectedValueOnce(
            new Error('shipment_not_found')
        );

        const response = await request(app)
            .post(`/shipments/${SHIPMENT_ID}/actions/transfer-to-location`)
            .send({ location_id: LOCATION_ID });

        expect(response.status).toBe(404);
    });

    it('maps shipment_event_sequence_conflict to 409', async () => {
        setAdminContext();
        shipmentsService.performTransferToLocationAction.mockRejectedValueOnce(
            new Error('shipment_event_sequence_conflict')
        );

        const response = await request(app)
            .post(`/shipments/${SHIPMENT_ID}/actions/transfer-to-location`)
            .send({ location_id: LOCATION_ID });

        expect(response.status).toBe(409);
    });

    it('rejects an invalid shipment id at the validator', async () => {
        setAdminContext();
        const response = await request(app)
            .post('/shipments/not-an-id/actions/transfer-to-location')
            .send({ location_id: LOCATION_ID });

        expect(response.status).toBe(400);
        expect(shipmentsService.performTransferToLocationAction).not.toHaveBeenCalled();
    });

    it('forbids non-admin/operations/driver role at the route gate', async () => {
        setAdminContext();
        mockRoleStatus = 'forbidden';

        const response = await request(app)
            .post(`/shipments/${SHIPMENT_ID}/actions/transfer-to-location`)
            .send({ location_id: LOCATION_ID });

        expect(response.status).toBe(403);
        expect(shipmentsService.performTransferToLocationAction).not.toHaveBeenCalled();
    });
});
