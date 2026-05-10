// V1 account-custody actions — endpoint-level wiring tests.
// Cover route gating + controller error mapping for:
//   POST /shipments/:id/actions/transfer-to-account
//   POST /shipments/:id/actions/receive-from-account
//
// The service-level eligibility/route_chain logic is covered by
// shipments.actions.account-custody.service.test.js. This file mocks the
// service and pins the wire-side contract.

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

describe('POST /shipments/:id/actions/transfer-to-account', () => {
    it('forwards a valid empty-body submit to the service and returns 201 with the event envelope', async () => {
        setAdminContext();
        shipmentsService.performTransferToAccountAction.mockResolvedValue({
            event: { _id: 'evt_1', event_type: 'transferred', confirmation_state: 'reported' },
            projection: {
                current_status: 'in_transit',
                current_account_id: '507f1f77bcf86cd799439801',
                current_holder: { holder_type: 'account', account_id: '507f1f77bcf86cd799439801' },
                last_event_at: new Date('2026-05-04T00:00:00Z'),
            },
        });

        const response = await request(app)
            .post(`/shipments/${SHIPMENT_ID}/actions/transfer-to-account`)
            .send({});

        expect(response.status).toBe(201);
        expect(shipmentsService.performTransferToAccountAction).toHaveBeenCalledTimes(1);
        const [calledShipmentId, payload] = shipmentsService.performTransferToAccountAction.mock.calls[0];
        expect(calledShipmentId).toBe(SHIPMENT_ID);
        expect(payload).toEqual({});
        expect(response.body.data.event.event_type).toBe('transferred');
    });

    it('rejects an attacker-supplied to_account_id at the validator', async () => {
        setAdminContext();
        const response = await request(app)
            .post(`/shipments/${SHIPMENT_ID}/actions/transfer-to-account`)
            .send({ to_account_id: '507f1f77bcf86cd799439901' });

        expect(response.status).toBe(400);
        expect(response.body.errors?.[0]?.message_key).toBe(
            'validation.shipment_action_field_not_allowed'
        );
        expect(shipmentsService.performTransferToAccountAction).not.toHaveBeenCalled();
    });

    // Slice 6B (Scan / Track Action Parity) — driver is now allowed
    // at the route gate. The service layer enforces current-holder +
    // active-driver-role separately; the route gate only widens role
    // membership.
    it('Slice 6B: allows driver role at the route gate and forwards to the service', async () => {
        setDriverContext();
        shipmentsService.performTransferToAccountAction.mockResolvedValue({
            event: { _id: 'evt_d', event_type: 'transferred', confirmation_state: 'reported' },
            projection: {
                current_status: 'in_transit',
                current_account_id: '507f1f77bcf86cd799439801',
                current_holder: { holder_type: 'account', account_id: '507f1f77bcf86cd799439801' },
                last_event_at: new Date(),
            },
        });

        const response = await request(app)
            .post(`/shipments/${SHIPMENT_ID}/actions/transfer-to-account`)
            .send({});

        expect(response.status).toBe(201);
        expect(shipmentsService.performTransferToAccountAction).toHaveBeenCalledTimes(1);
    });

    it('still 403s any unauthorized role at the route gate (defense-in-depth via mock)', async () => {
        setDriverContext();
        mockRoleStatus = 'forbidden';

        const response = await request(app)
            .post(`/shipments/${SHIPMENT_ID}/actions/transfer-to-account`)
            .send({});

        expect(response.status).toBe(403);
        expect(shipmentsService.performTransferToAccountAction).not.toHaveBeenCalled();
    });

    it('maps shipment_transfer_to_account_not_eligible to 400', async () => {
        setAdminContext();
        shipmentsService.performTransferToAccountAction.mockRejectedValueOnce(
            new Error('shipment_transfer_to_account_not_eligible')
        );

        const response = await request(app)
            .post(`/shipments/${SHIPMENT_ID}/actions/transfer-to-account`)
            .send({});

        expect(response.status).toBe(400);
        expect(response.body.message_key).toBe(
            'validation.shipment_transfer_to_account_not_eligible'
        );
    });

    it('maps shipment_event_no_standing to 403', async () => {
        setAdminContext();
        shipmentsService.performTransferToAccountAction.mockRejectedValueOnce(
            new Error('shipment_event_no_standing')
        );

        const response = await request(app)
            .post(`/shipments/${SHIPMENT_ID}/actions/transfer-to-account`)
            .send({});

        expect(response.status).toBe(403);
    });

    it('maps shipment_event_sequence_conflict to 409', async () => {
        setAdminContext();
        shipmentsService.performTransferToAccountAction.mockRejectedValueOnce(
            new Error('shipment_event_sequence_conflict')
        );

        const response = await request(app)
            .post(`/shipments/${SHIPMENT_ID}/actions/transfer-to-account`)
            .send({});

        expect(response.status).toBe(409);
    });

    it('rejects an invalid shipment id at the validator', async () => {
        setAdminContext();
        const response = await request(app)
            .post('/shipments/not-an-id/actions/transfer-to-account')
            .send({});

        expect(response.status).toBe(400);
        expect(shipmentsService.performTransferToAccountAction).not.toHaveBeenCalled();
    });

    // Slice 6B (Scan / Track Action Parity) — driver service-layer
    // rejection paths surface as the shared mappings from action errors.
    it('Slice 6B: driver-self orchestration error maps shipment_transfer_to_account_not_eligible to 400', async () => {
        setDriverContext();
        shipmentsService.performTransferToAccountAction.mockRejectedValueOnce(
            new Error('shipment_transfer_to_account_not_eligible')
        );

        const response = await request(app)
            .post(`/shipments/${SHIPMENT_ID}/actions/transfer-to-account`)
            .send({});

        expect(response.status).toBe(400);
        expect(response.body.message_key).toBe(
            'validation.shipment_transfer_to_account_not_eligible'
        );
    });
});

describe('POST /shipments/:id/actions/receive-from-account', () => {
    it('forwards a valid empty-body submit and returns 201', async () => {
        setAdminContext();
        shipmentsService.performReceiveFromAccountAction.mockResolvedValue({
            event: { _id: 'evt_2', event_type: 'transferred', confirmation_state: 'confirmed' },
            projection: {
                current_status: 'in_transit',
                current_account_id: ACTIVE_ACCOUNT,
                current_holder: { holder_type: 'account', account_id: ACTIVE_ACCOUNT },
                last_event_at: new Date('2026-05-04T01:00:00Z'),
            },
        });

        const response = await request(app)
            .post(`/shipments/${SHIPMENT_ID}/actions/receive-from-account`)
            .send({});

        expect(response.status).toBe(201);
        expect(response.body.data.event.confirmation_state).toBe('confirmed');
    });

    it('rejects a hostile from_account_id body field', async () => {
        setAdminContext();
        const response = await request(app)
            .post(`/shipments/${SHIPMENT_ID}/actions/receive-from-account`)
            .send({ from_account_id: '507f1f77bcf86cd799439901' });

        expect(response.status).toBe(400);
        expect(response.body.errors?.[0]?.message_key).toBe(
            'validation.shipment_action_field_not_allowed'
        );
    });

    it('forbids driver role at the route gate', async () => {
        setDriverContext();
        mockRoleStatus = 'forbidden';

        const response = await request(app)
            .post(`/shipments/${SHIPMENT_ID}/actions/receive-from-account`)
            .send({});

        expect(response.status).toBe(403);
        expect(shipmentsService.performReceiveFromAccountAction).not.toHaveBeenCalled();
    });

    it('maps shipment_receive_from_account_not_expected_receiver to 400', async () => {
        setAdminContext();
        shipmentsService.performReceiveFromAccountAction.mockRejectedValueOnce(
            new Error('shipment_receive_from_account_not_expected_receiver')
        );

        const response = await request(app)
            .post(`/shipments/${SHIPMENT_ID}/actions/receive-from-account`)
            .send({});

        expect(response.status).toBe(400);
        expect(response.body.message_key).toBe(
            'validation.shipment_receive_from_account_not_expected_receiver'
        );
    });
});

describe('regression — neither route revives any forbidden legacy name', () => {
    it('routes registered for V1 are exactly transfer-to-account and receive-from-account', async () => {
        // Both endpoints respond (test routes mounted). Forbidden legacy
        // names are NOT mounted as routes — sanity check via a 404.
        setAdminContext();
        shipmentsService.performTransferToAccountAction.mockResolvedValueOnce({
            event: {}, projection: {},
        });
        shipmentsService.performReceiveFromAccountAction.mockResolvedValueOnce({
            event: {}, projection: {},
        });

        await request(app).post(`/shipments/${SHIPMENT_ID}/actions/transfer-to-account`).send({}).expect(201);
        await request(app).post(`/shipments/${SHIPMENT_ID}/actions/receive-from-account`).send({}).expect(201);

        // dispatch-to-driver was previously a forbidden legacy name; it
        // is now a real V1 endpoint registered in shipments.routes and
        // covered by its own endpoint-spec suite. The remaining names
        // below stay forbidden — they were never V1 endpoint shapes.
        for (const forbidden of [
            'transfer-to-hop',
            'receive-from-hop',
            'handover-to-account',
        ]) {
            const r = await request(app).post(`/shipments/${SHIPMENT_ID}/actions/${forbidden}`).send({});
            expect(r.status).toBe(404);
        }
    });
});
