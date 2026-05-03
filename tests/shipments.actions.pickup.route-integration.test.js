// Route-level integration test for POST /shipments/:id/actions/pickup.
//
// Most of the pickup orchestrator's behavior is pinned in
// shipments.actions.pickup.service.test.js (service-level mocks). This
// file proves the route → controller → real performPickupAction path
// end to end so that, in particular, a driver-supplied `driver_user_id`
// in the request body never reaches the event payload that
// recordShipmentEvent observes. Lower boundary I/O (the shipments
// repository and recordShipmentEvent itself) is mocked so we don't need
// Mongo, but performPickupAction runs for real.

const express = require('express');
const request = require('supertest');

let mockAccountContext;

jest.mock('../src/middleware/auth.middleware', () => (req, res, next) => {
    req.user = { user_id: mockAccountContext?.userId || '507f1f77bcf86cd799439011' };
    next();
});

jest.mock('../src/middleware/requireAccountContext', () => (req, res, next) => {
    if (!mockAccountContext) return res.status(400).json({ message: 'no_account_context' });
    req.account = mockAccountContext.account;
    req.activeMembership = mockAccountContext.activeMembership;
    req.userRoles = mockAccountContext.userRoles || [];
    next();
});

// Real role guard would also pass through here for an active driver, but
// keeping it as a noop scopes this file to the route → controller →
// performPickupAction path. The role gate is exercised separately in the
// endpoint-spec test file.
jest.mock('../src/middleware/requireAccountRoles', () => () => (req, res, next) => next());
jest.mock('../src/middleware/requireOperatorAdmin', () => (req, res, next) => next());

jest.mock('../src/modules/shipments/shipments.repository', () => ({
    findById: jest.fn(),
    listShipments: jest.fn(),
    findByTrackingId: jest.fn(),
    existsByTrackingId: jest.fn(),
    createShipment: jest.fn(),
    updateShipmentAssignment: jest.fn(),
    updateShipmentCustodyTransfer: jest.fn(),
    updateShipmentProjection: jest.fn(),
    buildSearchOrClauses: jest.fn(),
    buildListQuery: jest.fn(),
}));

jest.mock('../src/modules/shipment_packages/shipment_packages.repository', () => ({
    findByShipmentId: jest.fn().mockResolvedValue([]),
}));

jest.mock('../src/modules/user_roles/user_roles.repository', () => ({
    findUserRolesByUserId: jest.fn(),
    findUserRole: jest.fn(),
    findUserRolesByAccountId: jest.fn(),
    findUserRoleById: jest.fn(),
}));

jest.mock('../src/modules/shipments/shipment_events.repository', () => ({
    getNextSequenceNo: jest.fn(),
    createShipmentEvent: jest.fn(),
    findByShipmentId: jest.fn(),
}));

const shipmentsRoutes = require('../src/modules/shipments/shipments.routes');
const shipmentsRepository = require('../src/modules/shipments/shipments.repository');
const userRolesRepository = require('../src/modules/user_roles/user_roles.repository');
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
const ATTACKER_USER_ID = '507f1f77bcf86cd799439999';

function setDriverContext() {
    mockAccountContext = {
        account: { _id: ACTIVE_ACCOUNT, account_type: 'customer', is_active: true },
        activeMembership: { _id: '507f1f77bcf86cd799439501', role: 'driver' },
        userId: DRIVER_USER_ID,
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

function buildShipmentInPickupState() {
    return {
        _id: SHIPMENT_ID,
        tracking_id: '123456789012',
        current_status: 'created',
        fulfillment_type: 'private',
        handover_method: 'drop_off',
        origin_account_id: ACTIVE_ACCOUNT,
        current_account_id: ACTIVE_ACCOUNT,
        planned_account_id: ACTIVE_ACCOUNT,
        current_holder: {
            holder_type: 'account',
            account_id: ACTIVE_ACCOUNT,
        },
    };
}

describe('POST /shipments/:id/actions/pickup — route integration: driver path', () => {
    let recordShipmentEventSpy;
    const app = buildApp();

    beforeEach(() => {
        jest.clearAllMocks();
        // Spy on recordShipmentEvent through the exports object so the
        // production performPickupAction code path (which calls
        // module.exports.recordShipmentEvent) is intercepted. This lets us
        // observe the exact payload the existing event-recording path
        // would receive WITHOUT actually opening a Mongo session.
        recordShipmentEventSpy = jest
            .spyOn(shipmentsService, 'recordShipmentEvent')
            .mockResolvedValue({ event: { _id: 'evt_1', sequence_no: 1 }, projection: { current_status: 'in_transit' } });
        shipmentsRepository.findById.mockResolvedValue(buildShipmentInPickupState());
    });

    afterEach(() => {
        recordShipmentEventSpy.mockRestore();
    });

    it('uses the authenticated driver user_id and IGNORES a hostile body driver_user_id', async () => {
        setDriverContext();

        const response = await request(app)
            .post(`/shipments/${SHIPMENT_ID}/actions/pickup`)
            // Hostile body — try to make the event holder a different user.
            .send({ driver_user_id: ATTACKER_USER_ID });

        expect(response.status).toBe(201);
        expect(recordShipmentEventSpy).toHaveBeenCalledTimes(1);

        const [calledShipmentId, calledPayload, calledContext] = recordShipmentEventSpy.mock.calls[0];
        expect(calledShipmentId).toBe(SHIPMENT_ID);
        expect(calledPayload.event_type).toBe('picked_up');
        // The driver-provided id MUST NOT become the event actor / holder.
        expect(calledPayload.to_holder.holder_type).toBe('driver');
        expect(calledPayload.to_holder.user_id).toBe(DRIVER_USER_ID);
        expect(calledPayload.to_holder.user_id).not.toBe(ATTACKER_USER_ID);
        // The initiator id is also the authenticated user, not the body.
        expect(calledContext.initiated_by_user_id).toBe(DRIVER_USER_ID);
        // And drivers don't go through the userRolesRepository — the
        // in-memory userRoles attached by requireAccountContext is the
        // source of truth.
        expect(userRolesRepository.findUserRole).not.toHaveBeenCalled();
    });

    it('does not duplicate confirmation-state derivation — payload to recordShipmentEvent has no confirmation_state', async () => {
        setDriverContext();

        await request(app)
            .post(`/shipments/${SHIPMENT_ID}/actions/pickup`)
            .send({});

        const [, calledPayload] = recordShipmentEventSpy.mock.calls[0];
        // The pickup endpoint MUST NOT decide reported vs confirmed —
        // the existing recordShipmentEvent / deriveConfirmationState path
        // is the single authority. Forwarding without confirmation_state
        // proves we don't duplicate that logic.
        expect(calledPayload).not.toHaveProperty('confirmation_state');
    });

    it('rejects a driver without an active driver role in the controlling account (no event recorded)', async () => {
        mockAccountContext = {
            account: { _id: ACTIVE_ACCOUNT, account_type: 'customer', is_active: true },
            activeMembership: { _id: '507f1f77bcf86cd799439501', role: 'driver' },
            userId: DRIVER_USER_ID,
            // Driver role exists but on a DIFFERENT account.
            userRoles: [
                {
                    user_id: DRIVER_USER_ID,
                    account_id: '507f1f77bcf86cd799439888',
                    role: 'driver',
                    is_active: true,
                    is_deleted: false,
                },
            ],
        };

        const response = await request(app)
            .post(`/shipments/${SHIPMENT_ID}/actions/pickup`)
            .send({});

        expect(response.status).toBe(400);
        expect(response.body.message_key).toBe('validation.shipment_pickup_driver_invalid');
        expect(recordShipmentEventSpy).not.toHaveBeenCalled();
    });
});
