// Pre-Slice 6 — GET /shipments/driver-workspace endpoint wiring +
// error mapping. Driver-only read model: returns active run state plus
// pre-bucketed held shipments. Read-only.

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

jest.mock('../src/middleware/requireOperatorAdmin', () => (req, res, next) => next());

jest.mock('../src/modules/shipments/shipments.service', () => ({
    createShipment: jest.fn(),
    assignShipment: jest.fn(),
    unassignShipment: jest.fn(),
    generateLabels: jest.fn(),
    getShipmentById: jest.fn(),
    getShipmentByTrackingId: jest.fn(),
    getShipmentDetailView: jest.fn(),
    getShipmentScannerResultByTrackingId: jest.fn(),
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
    performConfirmDeliveryAction: jest.fn(),
    performConfirmCollectionAction: jest.fn(),
    performTransferToLocationAction: jest.fn(),
    recordShipmentEvent: jest.fn(),
    getDriverWorkspace: jest.fn(),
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

describe('GET /shipments/driver-workspace', () => {
    it('happy path — 200 with active_run and bucket envelope', async () => {
        setDriverContext();
        const shipmentWithDisplay = {
            id: '507f1f77bcf86cd799439111',
            tracking_id: 'TRK-1',
            current_status: 'out_for_delivery',
            task: { type: 'deliver', label: mapReadableMessage(messageKeys.shipmentWorkspace.taskDeliver), enabled: true, disabled_reason: null },
            display: {
                customer: { label: 'Acme Co', kind: 'business' },
                destination_city: { id: '507f1f77bcf86cd799439801', name: 'Riyadh', name_ar: 'الرياض', label: 'Riyadh' },
                drop_off_target: null,
            },
        };
        shipmentsService.getDriverWorkspace.mockResolvedValueOnce({
            active_run: {
                id: '507f1f77bcf86cd799439ab1',
                account_id: ACTIVE_ACCOUNT,
                driver_user_id: DRIVER_USER_ID,
                started_at: new Date('2026-05-08T08:00:00Z'),
                expires_at: new Date('2026-05-08T20:00:00Z'),
                ended_at: null,
            },
            buckets: {
                in_custody: [],
                on_route: [shipmentWithDisplay],
            },
        });

        const response = await request(app).get('/shipments/driver-workspace');

        expect(response.status).toBe(200);
        expect(response.body.message_key).toBe('success.shipments_driver_workspace_fetched');
        expect(response.body.data.active_run).toBeTruthy();
        expect(response.body.data.buckets.in_custody).toEqual([]);
        expect(response.body.data.buckets.on_route).toHaveLength(1);
        const returnedShipment = response.body.data.buckets.on_route[0];
        expect(returnedShipment.display.customer).toEqual({ label: 'Acme Co', kind: 'business' });
        expect(returnedShipment.display.destination_city.label).toBe('Riyadh');
        expect(returnedShipment.display.drop_off_target).toBeNull();
        expect(shipmentsService.getDriverWorkspace).toHaveBeenCalledTimes(1);
    });

    it('empty buckets — 200 with active_run=null when nothing held and no run', async () => {
        setDriverContext();
        shipmentsService.getDriverWorkspace.mockResolvedValueOnce({
            active_run: null,
            buckets: { in_custody: [], on_route: [] },
        });

        const response = await request(app).get('/shipments/driver-workspace');

        expect(response.status).toBe(200);
        expect(response.body.data.active_run).toBeNull();
        expect(response.body.data.buckets.in_custody).toEqual([]);
        expect(response.body.data.buckets.on_route).toEqual([]);
    });

    it('admin/operations is blocked at the route gate with 403 (driver-only)', async () => {
        setDriverContext();
        mockRoleStatus = 'forbidden';

        const response = await request(app).get('/shipments/driver-workspace');

        expect(response.status).toBe(403);
        expect(shipmentsService.getDriverWorkspace).not.toHaveBeenCalled();
    });

    it('shipment_driver_workspace_role_invalid maps to 403', async () => {
        setDriverContext();
        shipmentsService.getDriverWorkspace.mockRejectedValueOnce(
            new Error('shipment_driver_workspace_role_invalid')
        );

        const response = await request(app).get('/shipments/driver-workspace');

        expect(response.status).toBe(403);
        expect(response.body.message_key).toBe(
            'validation.shipment_driver_workspace_role_invalid'
        );
    });

    it('shipment_driver_workspace_not_eligible maps to 403', async () => {
        setDriverContext();
        shipmentsService.getDriverWorkspace.mockRejectedValueOnce(
            new Error('shipment_driver_workspace_not_eligible')
        );

        const response = await request(app).get('/shipments/driver-workspace');

        expect(response.status).toBe(403);
        expect(response.body.message_key).toBe(
            'validation.shipment_driver_workspace_not_eligible'
        );
    });

    it('does NOT collide with /:id — literal path is matched as the workspace, not as id="driver-workspace"', async () => {
        setDriverContext();
        shipmentsService.getDriverWorkspace.mockResolvedValueOnce({
            active_run: null,
            buckets: { in_custody: [], on_route: [] },
        });

        const response = await request(app).get('/shipments/driver-workspace');

        // A 200 here proves Express matched the literal `/driver-workspace`
        // route and did NOT fall through to `/:id` (which would have called
        // shipmentsService.getShipmentById and produced a different envelope).
        expect(response.status).toBe(200);
        expect(shipmentsService.getDriverWorkspace).toHaveBeenCalledTimes(1);
        expect(shipmentsService.getShipmentById).not.toHaveBeenCalled();
    });
});
