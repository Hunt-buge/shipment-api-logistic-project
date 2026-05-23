// Slice 2 — POST /shipments/actions/start-delivery-run endpoint wiring +
// error mapping. Route-level driver action: no shipment id at the URL,
// the request scopes the run to (active account, authenticated driver).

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
    performStartDeliveryRunAction: jest.fn(),
}));

const shipmentsRoutes = require('../src/modules/shipments/shipments.routes');
const shipmentsService = require('../src/modules/shipments/shipments.service');
const { mapReadableMessage } = require('../src/utils/responseMessages');
const messageKeys = require('../src/config/messageKeys.shared.json');

function buildApp() {
    const app = express();
    app.use(express.json());
    app.use('/shipments', shipmentsRoutes);
    return app;
}

const ACTIVE_ACCOUNT = '507f1f77bcf86cd799439500';
const DRIVER_USER_ID = '507f1f77bcf86cd799439011';

function setDriverContext() {
    mockAccountContext = {
        account: { _id: ACTIVE_ACCOUNT, account_type: 'logistics', is_active: true },
        activeMembership: { _id: '507f1f77bcf86cd799439502', role: 'driver' },
        userRoles: [
            {
                user_id: DRIVER_USER_ID,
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

describe('POST /shipments/actions/start-delivery-run', () => {
    it('driver success — empty body returns 201 with run state and per-shipment results', async () => {
        setDriverContext();
        shipmentsService.performStartDeliveryRunAction.mockResolvedValue({
            run: {
                id: '507f1f77bcf86cd799439ab1',
                account_id: ACTIVE_ACCOUNT,
                driver_user_id: DRIVER_USER_ID,
                started_at: new Date('2026-05-08T08:00:00Z'),
                expires_at: new Date('2026-05-08T20:00:00Z'),
                ended_at: null,
            },
            run_created: true,
            results: [
                { shipment_id: 's1', status: 'started', event_id: 'evt1' },
                { shipment_id: 's2', status: 'skipped', reason: 'pending_partner_handoff' },
            ],
        });

        const response = await request(app)
            .post('/shipments/actions/start-delivery-run')
            .send({});

        expect(response.status).toBe(201);
        expect(response.body.message_key).toBe('success.shipment_delivery_run_started');
        expect(response.body.data.delivery_run.account_id).toBe(ACTIVE_ACCOUNT);
        expect(response.body.data.delivery_run.driver_user_id).toBe(DRIVER_USER_ID);
        expect(response.body.data.run_created).toBe(true);
        expect(response.body.data.results).toHaveLength(2);
        expect(shipmentsService.performStartDeliveryRunAction).toHaveBeenCalledTimes(1);
    });

    it('admin/ops actor is blocked at the route gate (driver-only)', async () => {
        // The mocked requireAccountRoles accepts any role pattern by
        // default, but the production gate is driver-only. Force the
        // gate to forbidden to mirror the production rejection path.
        setDriverContext();
        mockRoleStatus = 'forbidden';

        const response = await request(app)
            .post('/shipments/actions/start-delivery-run')
            .send({});

        expect(response.status).toBe(403);
        expect(shipmentsService.performStartDeliveryRunAction).not.toHaveBeenCalled();
    });

    it('hostile body field is rejected at the validator with shipment_action_field_not_allowed (400)', async () => {
        setDriverContext();
        const response = await request(app)
            .post('/shipments/actions/start-delivery-run')
            .send({ driver_user_id: DRIVER_USER_ID });

        expect(response.status).toBe(400);
        expect(response.body.errors?.[0]?.message_key).toBe(
            'validation.shipment_action_field_not_allowed'
        );
        expect(shipmentsService.performStartDeliveryRunAction).not.toHaveBeenCalled();
    });

    it('shipment_start_delivery_run_role_invalid maps to 403', async () => {
        setDriverContext();
        shipmentsService.performStartDeliveryRunAction.mockRejectedValueOnce(
            new Error('shipment_start_delivery_run_role_invalid')
        );

        const response = await request(app)
            .post('/shipments/actions/start-delivery-run')
            .send({});

        expect(response.status).toBe(403);
        expect(response.body.message_key).toBe(
            'validation.shipment_start_delivery_run_role_invalid'
        );
    });

    it('shipment_start_delivery_run_not_eligible maps to 403', async () => {
        setDriverContext();
        shipmentsService.performStartDeliveryRunAction.mockRejectedValueOnce(
            new Error('shipment_start_delivery_run_not_eligible')
        );

        const response = await request(app)
            .post('/shipments/actions/start-delivery-run')
            .send({});

        expect(response.status).toBe(403);
        expect(response.body.message_key).toBe(
            'validation.shipment_start_delivery_run_not_eligible'
        );
    });

    it('shipment_event_no_standing maps to 403', async () => {
        setDriverContext();
        shipmentsService.performStartDeliveryRunAction.mockRejectedValueOnce(
            new Error('shipment_event_no_standing')
        );

        const response = await request(app)
            .post('/shipments/actions/start-delivery-run')
            .send({});

        expect(response.status).toBe(403);
    });

    it('shipment_action_field_not_allowed bubbled from the service maps to 400', async () => {
        setDriverContext();
        shipmentsService.performStartDeliveryRunAction.mockRejectedValueOnce(
            new Error('shipment_action_field_not_allowed')
        );

        const response = await request(app)
            .post('/shipments/actions/start-delivery-run')
            .send({});

        expect(response.status).toBe(400);
        expect(response.body.message_key).toBe(
            'validation.shipment_action_field_not_allowed'
        );
    });

    it('default locale (no Accept-Language) — shipment_start_delivery_run_role_invalid emits the English readable message', async () => {
        setDriverContext();
        shipmentsService.performStartDeliveryRunAction.mockRejectedValueOnce(
            new Error('shipment_start_delivery_run_role_invalid')
        );

        const response = await request(app)
            .post('/shipments/actions/start-delivery-run')
            .send({});

        expect(response.status).toBe(403);
        expect(response.body.message_key).toBe(
            'validation.shipment_start_delivery_run_role_invalid'
        );
        expect(response.body.message).toBe(
            mapReadableMessage(messageKeys.validation.shipmentStartDeliveryRunRoleInvalid, 'en')
        );
    });

    it('Accept-Language: ar — shipment_start_delivery_run_role_invalid emits the Arabic readable message', async () => {
        setDriverContext();
        shipmentsService.performStartDeliveryRunAction.mockRejectedValueOnce(
            new Error('shipment_start_delivery_run_role_invalid')
        );

        const response = await request(app)
            .post('/shipments/actions/start-delivery-run')
            .set('Accept-Language', 'ar')
            .send({});

        expect(response.status).toBe(403);
        expect(response.body.message_key).toBe(
            'validation.shipment_start_delivery_run_role_invalid'
        );
        expect(response.body.message).toBe(
            mapReadableMessage(messageKeys.validation.shipmentStartDeliveryRunRoleInvalid, 'ar')
        );
        expect(response.body.message).not.toBe(
            mapReadableMessage(messageKeys.validation.shipmentStartDeliveryRunRoleInvalid, 'en')
        );
    });

    it('default locale (no Accept-Language) — shipment_start_delivery_run_not_eligible emits the English readable message', async () => {
        setDriverContext();
        shipmentsService.performStartDeliveryRunAction.mockRejectedValueOnce(
            new Error('shipment_start_delivery_run_not_eligible')
        );

        const response = await request(app)
            .post('/shipments/actions/start-delivery-run')
            .send({});

        expect(response.status).toBe(403);
        expect(response.body.message_key).toBe(
            'validation.shipment_start_delivery_run_not_eligible'
        );
        expect(response.body.message).toBe(
            mapReadableMessage(messageKeys.validation.shipmentStartDeliveryRunNotEligible, 'en')
        );
    });

    it('Accept-Language: ar — shipment_start_delivery_run_not_eligible emits the Arabic readable message', async () => {
        setDriverContext();
        shipmentsService.performStartDeliveryRunAction.mockRejectedValueOnce(
            new Error('shipment_start_delivery_run_not_eligible')
        );

        const response = await request(app)
            .post('/shipments/actions/start-delivery-run')
            .set('Accept-Language', 'ar')
            .send({});

        expect(response.status).toBe(403);
        expect(response.body.message_key).toBe(
            'validation.shipment_start_delivery_run_not_eligible'
        );
        expect(response.body.message).toBe(
            mapReadableMessage(messageKeys.validation.shipmentStartDeliveryRunNotEligible, 'ar')
        );
        expect(response.body.message).not.toBe(
            mapReadableMessage(messageKeys.validation.shipmentStartDeliveryRunNotEligible, 'en')
        );
    });

    it('Accept-Language: ar — driver success emits the Arabic success message for shipment_delivery_run_started', async () => {
        setDriverContext();
        shipmentsService.performStartDeliveryRunAction.mockResolvedValueOnce({
            run: {
                id: '507f1f77bcf86cd799439ab1',
                account_id: ACTIVE_ACCOUNT,
                driver_user_id: DRIVER_USER_ID,
                started_at: new Date('2026-05-08T08:00:00Z'),
                expires_at: new Date('2026-05-08T20:00:00Z'),
                ended_at: null,
            },
            run_created: true,
            results: [],
        });

        const response = await request(app)
            .post('/shipments/actions/start-delivery-run')
            .set('Accept-Language', 'ar')
            .send({});

        expect(response.status).toBe(201);
        expect(response.body.message_key).toBe('success.shipment_delivery_run_started');
        expect(response.body.message).toBe(
            mapReadableMessage(messageKeys.success.shipmentDeliveryRunStarted, 'ar')
        );
        expect(response.body.message).not.toBe(
            mapReadableMessage(messageKeys.success.shipmentDeliveryRunStarted, 'en')
        );
    });

    it('does NOT collide with /:id/actions/* — the path has no shipment id segment', async () => {
        setDriverContext();
        shipmentsService.performStartDeliveryRunAction.mockResolvedValue({
            run: {
                id: 'r1',
                account_id: ACTIVE_ACCOUNT,
                driver_user_id: DRIVER_USER_ID,
                started_at: new Date(),
                expires_at: new Date(),
                ended_at: null,
            },
            run_created: false,
            results: [],
        });

        const response = await request(app)
            .post('/shipments/actions/start-delivery-run')
            .send({});

        // A 201 here proves Express matched the route-level handler and
        // did NOT route the request through `/:id/actions/...` (which
        // would have produced a 400 via the dispatch validator).
        expect(response.status).toBe(201);
    });
});
