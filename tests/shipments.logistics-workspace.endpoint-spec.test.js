// GET /shipments/workspace/logistics endpoint wiring, auth/role/capability
// gate, route-order safety, and the stable empty bucket/count envelope.
//
// requireCapability and requireAccountRoles are the REAL middleware here so
// the route guard cannot drift from the capability matrix: a driver has no
// `shipments.view` capability and is rejected at the gate before the
// controller runs; admin/operations on a logistics account pass.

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

// Real authz stack — exercises the actual capability matrix and role gate.
jest.unmock('../src/middleware/requireCapability');
jest.unmock('../src/middleware/requireAccountRoles');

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
    performTakeCustodyAction: jest.fn(),
    performOriginLastMileHandoffAction: jest.fn(),
    performStartDeliveryRunAction: jest.fn(),
    performConfirmDeliveryAction: jest.fn(),
    performConfirmCollectionAction: jest.fn(),
    performTransferToLocationAction: jest.fn(),
    recordShipmentEvent: jest.fn(),
    getDriverWorkspace: jest.fn(),
    getLogisticsWorkspace: jest.fn(),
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
const USER_ID = '507f1f77bcf86cd799439011';

function setContext(account_type, role, is_active = true) {
    mockAccountContext = {
        account: { _id: ACTIVE_ACCOUNT, account_type, is_active },
        activeMembership: { _id: '507f1f77bcf86cd799439502', role },
        userRoles: [
            {
                user_id: USER_ID,
                account_id: { _id: ACTIVE_ACCOUNT },
                role,
                is_active: true,
                is_deleted: false,
            },
        ],
    };
}

const EMPTY_ENVELOPE = {
    buckets: { incoming: [], at_facility: [], on_route: [], last_mile: [], completed: [] },
    bucket_options: [
        { key: 'incoming', label: mapReadableMessage(messageKeys.shipmentWorkspace.bucketIncoming, 'en') },
        { key: 'at_facility', label: mapReadableMessage(messageKeys.shipmentWorkspace.bucketAtFacility, 'en') },
        { key: 'on_route', label: mapReadableMessage(messageKeys.shipmentWorkspace.bucketOnRoute, 'en') },
        { key: 'last_mile', label: mapReadableMessage(messageKeys.shipmentWorkspace.bucketLastMile, 'en') },
        { key: 'completed', label: mapReadableMessage(messageKeys.shipmentWorkspace.bucketCompleted, 'en') },
    ],
    counts: { incoming: 0, at_facility: 0, on_route: 0, last_mile: 0, completed: 0 },
};

const app = buildApp();

beforeEach(() => {
    mockAccountContext = null;
    jest.clearAllMocks();
});

describe('GET /shipments/workspace/logistics', () => {
    it('logistics admin — 200 with five empty buckets and five zero counts', async () => {
        setContext('logistics', 'admin');
        shipmentsService.getLogisticsWorkspace.mockResolvedValueOnce(EMPTY_ENVELOPE);

        const response = await request(app).get('/shipments/workspace/logistics');

        expect(response.status).toBe(200);
        expect(response.body.message_key).toBe('success.shipments_logistics_workspace_fetched');
        expect(response.body.data).toEqual(EMPTY_ENVELOPE);
        expect(shipmentsService.getLogisticsWorkspace).toHaveBeenCalledTimes(1);
        // Route resolved to the workspace handler, not getShipmentById.
        expect(shipmentsService.getShipmentById).not.toHaveBeenCalled();
    });

    it('passes through rows WITH task descriptors unchanged (no controller classification or task computation)', async () => {
        setContext('logistics', 'admin');
        const populated = {
            buckets: {
                incoming: [],
                at_facility: [],
                on_route: [],
                last_mile: [{
                    id: 's2',
                    tracking_id: 'T2',
                    bucket: { key: 'last_mile', label: 'Last Mile' },
                    attention: { key: 'receipt_pending', label: 'Receipt pending' },
                    // Backend-owned resolver descriptor — controller must
                    // emit it verbatim, never recompute or relabel it.
                    task: {
                        key: 'receive_from_account',
                        label: 'Confirm Receipt',
                        endpoint: '/shipments/s2/actions/receive-from-account',
                        method: 'POST',
                        requires: [],
                        enabled: true,
                        disabled_reason: null,
                    },
                }],
                completed: [{ id: 's3', tracking_id: 'T3', task: null, bucket: { key: 'completed', label: 'Completed' } }],
            },
            counts: { incoming: 0, at_facility: 0, on_route: 0, last_mile: 1, completed: 1 },
        };
        shipmentsService.getLogisticsWorkspace.mockResolvedValueOnce(populated);

        const response = await request(app).get('/shipments/workspace/logistics');

        expect(response.status).toBe(200);
        // Controller is a pass-through: body data is byte-for-byte the
        // service result, including the task descriptor and counts.
        expect(response.body.data).toEqual(populated);
        expect(response.body.data.buckets.last_mile[0].task.key).toBe('receive_from_account');
        expect(response.body.data.counts.completed).toBe(1);
    });

    it('logistics operations — allowed', async () => {
        setContext('logistics', 'operations');
        shipmentsService.getLogisticsWorkspace.mockResolvedValueOnce(EMPTY_ENVELOPE);

        const response = await request(app).get('/shipments/workspace/logistics');

        expect(response.status).toBe(200);
        expect(shipmentsService.getLogisticsWorkspace).toHaveBeenCalledTimes(1);
    });

    it('driver is forbidden at the route gate (no shipments.view capability)', async () => {
        setContext('logistics', 'driver');

        const response = await request(app).get('/shipments/workspace/logistics');

        expect(response.status).toBe(403);
        expect(shipmentsService.getLogisticsWorkspace).not.toHaveBeenCalled();
    });

    it('operator account is forbidden at the route gate (no shipments.view capability)', async () => {
        setContext('operator', 'admin');

        const response = await request(app).get('/shipments/workspace/logistics');

        expect(response.status).toBe(403);
        expect(shipmentsService.getLogisticsWorkspace).not.toHaveBeenCalled();
    });

    it('customer admin is forbidden at the route gate (logistics accounts only)', async () => {
        setContext('customer', 'admin');

        const response = await request(app).get('/shipments/workspace/logistics');

        expect(response.status).toBe(403);
        expect(shipmentsService.getLogisticsWorkspace).not.toHaveBeenCalled();
    });

    it('customer operations is forbidden at the route gate (logistics accounts only)', async () => {
        setContext('customer', 'operations');

        const response = await request(app).get('/shipments/workspace/logistics');

        expect(response.status).toBe(403);
        expect(shipmentsService.getLogisticsWorkspace).not.toHaveBeenCalled();
    });

    it('inactive logistics account passes the route gate and is rejected by service-level validation', async () => {
        setContext('logistics', 'admin', false);
        shipmentsService.getLogisticsWorkspace.mockRejectedValueOnce(
            new Error('shipment_logistics_workspace_not_eligible')
        );

        const response = await request(app).get('/shipments/workspace/logistics');

        expect(shipmentsService.getLogisticsWorkspace).toHaveBeenCalledTimes(1);
        expect(response.status).toBe(403);
        expect(response.body.message_key).toBe(
            'validation.shipment_logistics_workspace_not_eligible'
        );
    });

    it('Accept-Language: ar returns the Arabic success message', async () => {
        setContext('logistics', 'admin');
        shipmentsService.getLogisticsWorkspace.mockResolvedValueOnce(EMPTY_ENVELOPE);

        const response = await request(app)
            .get('/shipments/workspace/logistics')
            .set('Accept-Language', 'ar');

        expect(response.status).toBe(200);
        expect(response.body.message).toBe(
            mapReadableMessage(messageKeys.success.shipmentsLogisticsWorkspaceFetched, 'ar')
        );
        expect(response.body.message).not.toBe(
            mapReadableMessage(messageKeys.success.shipmentsLogisticsWorkspaceFetched, 'en')
        );
    });

    it('Accept-Language: ar returns the Arabic mapped validation message on error', async () => {
        setContext('logistics', 'admin');
        shipmentsService.getLogisticsWorkspace.mockRejectedValueOnce(
            new Error('shipment_logistics_workspace_role_invalid')
        );

        const response = await request(app)
            .get('/shipments/workspace/logistics')
            .set('Accept-Language', 'ar');

        expect(response.status).toBe(403);
        expect(response.body.message).toBe(
            mapReadableMessage(messageKeys.validation.shipmentLogisticsWorkspaceRoleInvalid, 'ar')
        );
    });

    it('missing account context fails via requireAccountContext (400)', async () => {
        mockAccountContext = null;

        const response = await request(app).get('/shipments/workspace/logistics');

        expect(response.status).toBe(400);
        expect(shipmentsService.getLogisticsWorkspace).not.toHaveBeenCalled();
    });

    it('controller passes active account/user/userRoles/activeMembership/locale to the service', async () => {
        setContext('logistics', 'admin');
        shipmentsService.getLogisticsWorkspace.mockResolvedValueOnce(EMPTY_ENVELOPE);

        await request(app)
            .get('/shipments/workspace/logistics')
            .set('Accept-Language', 'ar');

        expect(shipmentsService.getLogisticsWorkspace).toHaveBeenCalledTimes(1);
        const args = shipmentsService.getLogisticsWorkspace.mock.calls[0][0];
        expect(args.account).toEqual(mockAccountContext.account);
        expect(args.user).toEqual({ user_id: USER_ID });
        expect(args.userRoles).toEqual(mockAccountContext.userRoles);
        expect(args.activeMembership).toEqual(mockAccountContext.activeMembership);
        expect(args.locale).toBe('ar');
    });

    it('client-supplied account/visibility scope cannot widen scope (query is not forwarded)', async () => {
        setContext('logistics', 'admin');
        shipmentsService.getLogisticsWorkspace.mockResolvedValueOnce(EMPTY_ENVELOPE);

        await request(app)
            .get('/shipments/workspace/logistics')
            .query({ visibility_account_id: 'EVIL', account_id: 'EVIL', current_account_id: 'EVIL' });

        const args = shipmentsService.getLogisticsWorkspace.mock.calls[0][0];
        expect(args).not.toHaveProperty('visibility_account_id');
        expect(args).not.toHaveProperty('account_id');
        expect(args).not.toHaveProperty('current_account_id');
        // Only the server-injected context reaches the service.
        expect(Object.keys(args).sort()).toEqual(
            ['account', 'activeMembership', 'locale', 'user', 'userRoles'].sort()
        );
    });

    it('shipment_logistics_workspace_role_invalid maps to 403', async () => {
        setContext('logistics', 'admin');
        shipmentsService.getLogisticsWorkspace.mockRejectedValueOnce(
            new Error('shipment_logistics_workspace_role_invalid')
        );

        const response = await request(app).get('/shipments/workspace/logistics');

        expect(response.status).toBe(403);
        expect(response.body.message_key).toBe(
            'validation.shipment_logistics_workspace_role_invalid'
        );
    });

    it('shipment_logistics_workspace_not_eligible maps to 403', async () => {
        setContext('logistics', 'admin');
        shipmentsService.getLogisticsWorkspace.mockRejectedValueOnce(
            new Error('shipment_logistics_workspace_not_eligible')
        );

        const response = await request(app).get('/shipments/workspace/logistics');

        expect(response.status).toBe(403);
        expect(response.body.message_key).toBe(
            'validation.shipment_logistics_workspace_not_eligible'
        );
    });

    it('does NOT collide with /:id — literal path is matched as the workspace, not as id="workspace"', async () => {
        setContext('logistics', 'admin');
        shipmentsService.getLogisticsWorkspace.mockResolvedValueOnce(EMPTY_ENVELOPE);

        const response = await request(app).get('/shipments/workspace/logistics');

        // A 200 from the workspace service proves Express matched the
        // literal `/workspace/logistics` route and did NOT fall through to
        // `/:id` (which would have called getShipmentById).
        expect(response.status).toBe(200);
        expect(shipmentsService.getShipmentById).not.toHaveBeenCalled();
    });
});
