// V1 account-custody actions — atomicity regression test.
//
// performTransferToAccountAction and performReceiveFromAccountAction MUST
// run their event append, projection write, and route_chain advancement
// inside ONE transaction so that a failure on the route_chain write
// rolls back the event/projection too. The previous slice wrote
// route_chain in a separate, post-event call, which left the receiver
// stuck without a `receive_from_account` next_action when route_chain
// drifted (current_account_id moved, hop status stayed pending).
//
// This file uses the real `recordShipmentEvent` (not a spy) so it can
// observe transaction boundaries through repository mocks. mongoose's
// `withTransaction(fn)` is mocked to call `fn` and propagate thrown
// errors — production semantics: an uncaught throw inside `fn` aborts
// the transaction, so writes inside `fn` do not commit.

jest.mock('mongoose', () => {
    const actual = jest.requireActual('mongoose');
    return {
        ...actual,
        startSession: jest.fn(),
        isValidObjectId: () => true,
    };
});

jest.mock('../src/modules/shipments/shipments.repository', () => ({
    findById: jest.fn(),
    updateShipmentProjection: jest.fn(),
    updateShipmentRouteChain: jest.fn(),
}));
jest.mock('../src/modules/shipments/events/shipments.events.repository', () => ({
    getNextSequenceNo: jest.fn(),
    createShipmentEvent: jest.fn(),
    findByShipmentId: jest.fn(),
}));
jest.mock('../src/modules/shipment_packages/shipment_packages.repository', () => ({
    findByShipmentId: jest.fn(),
}));
jest.mock('../src/modules/user_roles/user_roles.repository', () => ({
    findUserRole: jest.fn(),
    findUserRolesByUserId: jest.fn(),
}));
jest.mock('../src/modules/locations/locations.repository', () => ({
    findById: jest.fn(),
}));

const mongoose = require('mongoose');
const shipmentsService = require('../src/modules/shipments/shipments.service');
const shipmentsRepository = require('../src/modules/shipments/shipments.repository');
const shipmentEventsRepository = require('../src/modules/shipments/events/shipments.events.repository');

const SHIPMENT_ID = '507f1f77bcf86cd799439030';
const ORIGIN_CUSTOMER = '507f1f77bcf86cd799439500';
const HOP_A = '507f1f77bcf86cd799439801';
const HOP_B = '507f1f77bcf86cd799439802';
const ADMIN_USER = '507f1f77bcf86cd799439011';

function buildShipmentReadyForTransfer(overrides = {}) {
    return {
        _id: SHIPMENT_ID,
        tracking_id: '123456789012',
        current_status: 'in_transit',
        origin_account_id: ORIGIN_CUSTOMER,
        current_account_id: ORIGIN_CUSTOMER,
        current_holder: { holder_type: 'driver', user_id: '507f1f77bcf86cd799439055' },
        route_chain: {
            hops: [
                { index: 0, type: 'account', account_id: HOP_A, status: 'pending', received_at: null },
                { index: 1, type: 'account', account_id: HOP_B, status: 'pending', received_at: null },
            ],
        },
        partner_id: null,
        ...overrides,
    };
}

function buildShipmentReadyForReceive(overrides = {}) {
    return {
        _id: SHIPMENT_ID,
        tracking_id: '123456789012',
        current_status: 'in_transit',
        origin_account_id: ORIGIN_CUSTOMER,
        current_account_id: HOP_A,
        current_holder: { holder_type: 'account', account_id: HOP_A },
        route_chain: {
            hops: [
                { index: 0, type: 'account', account_id: HOP_A, status: 'active', received_at: null },
                { index: 1, type: 'account', account_id: HOP_B, status: 'pending', received_at: null },
            ],
        },
        partner_id: null,
        ...overrides,
    };
}

function adminContext(accountId) {
    return {
        account: { _id: accountId, account_type: 'logistics' },
        user: { user_id: ADMIN_USER },
        userRoles: [],
        activeMembership: { role: 'admin' },
    };
}

// Mock session that mirrors mongoose semantics: withTransaction(fn) runs
// fn and propagates errors. Track how many times the inner function
// threw so tests can prove the abort path was taken.
function makeTrackedSession() {
    const sentinel = { id: 'tracked-session', _aborts: 0 };
    sentinel.withTransaction = async (fn) => {
        try {
            return await fn();
        } catch (err) {
            sentinel._aborts += 1;
            throw err; // production: aborted transaction propagates the error
        }
    };
    sentinel.endSession = jest.fn(async () => undefined);
    return sentinel;
}

beforeEach(() => {
    jest.clearAllMocks();
    shipmentEventsRepository.getNextSequenceNo.mockResolvedValue(2);
    shipmentEventsRepository.createShipmentEvent.mockImplementation(async (data) => ({
        ...data,
        _id: 'evt_persisted',
        created_at: new Date('2026-05-04T00:00:00Z'),
    }));
    shipmentEventsRepository.findByShipmentId.mockResolvedValue([]);
    shipmentsRepository.updateShipmentProjection.mockResolvedValue({});
    shipmentsRepository.updateShipmentRouteChain.mockResolvedValue({});
});

describe('performTransferToAccountAction — atomic event/projection/route_chain', () => {
    it('aborts the entire transaction (no committed event, no projection write success leaks) when the route_chain write fails', async () => {
        const session = makeTrackedSession();
        mongoose.startSession.mockResolvedValue(session);

        shipmentsRepository.findById.mockResolvedValue(buildShipmentReadyForTransfer());
        // Force the route_chain advancement to fail. Real mongo would abort
        // the transaction; the tracked session mock propagates the error.
        const boom = new Error('route_chain_persist_failed');
        shipmentsRepository.updateShipmentRouteChain.mockRejectedValueOnce(boom);

        await expect(
            shipmentsService.performTransferToAccountAction(
                SHIPMENT_ID,
                {},
                adminContext(ORIGIN_CUSTOMER)
            )
        ).rejects.toThrow('route_chain_persist_failed');

        // Atomicity contract:
        //   1. The route_chain write was attempted INSIDE withTransaction.
        //   2. The thrown error propagated OUT of withTransaction (mock aborted).
        //   3. The event append happened in the same transaction body, so a
        //      real mongo abort would discard it. We assert the within-tx
        //      invocation order so the contract is observable in tests.
        expect(session._aborts).toBe(1);
        expect(shipmentsRepository.updateShipmentRouteChain).toHaveBeenCalledTimes(1);
        expect(shipmentEventsRepository.createShipmentEvent).toHaveBeenCalledTimes(1);
        expect(shipmentsRepository.updateShipmentProjection).toHaveBeenCalledTimes(1);

        // Order: event → projection → route_chain (which throws)
        const eventOrder = shipmentEventsRepository.createShipmentEvent.mock.invocationCallOrder[0];
        const projectionOrder = shipmentsRepository.updateShipmentProjection.mock.invocationCallOrder[0];
        const routeChainOrder = shipmentsRepository.updateShipmentRouteChain.mock.invocationCallOrder[0];
        expect(eventOrder).toBeLessThan(projectionOrder);
        expect(projectionOrder).toBeLessThan(routeChainOrder);

        // Every write shared the SAME session — proves they were inside one
        // withTransaction. Without this, a partial commit could leave the
        // receiver without `receive_from_account` because the hop status
        // stayed pending while current_account_id moved.
        const eventCallSession = shipmentEventsRepository.createShipmentEvent.mock.calls[0][1].session;
        const projectionCallSession = shipmentsRepository.updateShipmentProjection.mock.calls[0][2].session;
        const routeChainCallSession = shipmentsRepository.updateShipmentRouteChain.mock.calls[0][2].session;
        expect(eventCallSession).toBe(session);
        expect(projectionCallSession).toBe(session);
        expect(routeChainCallSession).toBe(session);
    });

    it('runs all three writes inside the same transactional session on the happy path', async () => {
        const session = makeTrackedSession();
        mongoose.startSession.mockResolvedValue(session);

        shipmentsRepository.findById.mockResolvedValue(buildShipmentReadyForTransfer());

        await shipmentsService.performTransferToAccountAction(
            SHIPMENT_ID,
            {},
            adminContext(ORIGIN_CUSTOMER)
        );

        expect(session._aborts).toBe(0);
        expect(shipmentEventsRepository.createShipmentEvent.mock.calls[0][1].session).toBe(session);
        expect(shipmentsRepository.updateShipmentProjection.mock.calls[0][2].session).toBe(session);
        expect(shipmentsRepository.updateShipmentRouteChain.mock.calls[0][2].session).toBe(session);

        // The receiver hop transition (pending → active) reaches the
        // persisted route_chain.hops, so the receiver's
        // `receive_from_account` next_action is still recoverable next
        // page-load — exactly the contract that broke before this fix.
        const persistedHops = shipmentsRepository.updateShipmentRouteChain.mock.calls[0][1];
        const receiverHop = persistedHops.find((h) => String(h.account_id) === HOP_A);
        expect(receiverHop.status).toBe('active');
    });
});

describe('performReceiveFromAccountAction — atomic event/projection/route_chain', () => {
    it('aborts the transaction when the route_chain stamping fails', async () => {
        const session = makeTrackedSession();
        mongoose.startSession.mockResolvedValue(session);

        shipmentsRepository.findById.mockResolvedValue(buildShipmentReadyForReceive());
        shipmentsRepository.updateShipmentRouteChain.mockRejectedValueOnce(
            new Error('route_chain_persist_failed')
        );

        await expect(
            shipmentsService.performReceiveFromAccountAction(
                SHIPMENT_ID,
                {},
                adminContext(HOP_A)
            )
        ).rejects.toThrow('route_chain_persist_failed');

        expect(session._aborts).toBe(1);

        // Same-session contract: event/projection/route_chain were all
        // executed inside one withTransaction so a real abort discards
        // them all together — the receiver does not lose
        // `receive_from_account` because received_at was never observably
        // set with an unrolled-back projection.
        const eventCallSession = shipmentEventsRepository.createShipmentEvent.mock.calls[0][1].session;
        const projectionCallSession = shipmentsRepository.updateShipmentProjection.mock.calls[0][2].session;
        const routeChainCallSession = shipmentsRepository.updateShipmentRouteChain.mock.calls[0][2].session;
        expect(eventCallSession).toBe(session);
        expect(projectionCallSession).toBe(session);
        expect(routeChainCallSession).toBe(session);
    });
});

describe('performReportHandoverAction — atomic event/projection/route_chain', () => {
    it('aborts the transaction when the route_chain advance fails', async () => {
        const session = makeTrackedSession();
        mongoose.startSession.mockResolvedValue(session);

        // Same shipment shape as buildShipmentReadyForReceive: HOP_A
        // active+null (stuck), HOP_B pending downstream. Origin (accepted
        // custody) is the actor.
        shipmentsRepository.findById.mockResolvedValue(buildShipmentReadyForReceive());
        shipmentsRepository.updateShipmentRouteChain.mockRejectedValueOnce(
            new Error('route_chain_persist_failed')
        );

        await expect(
            shipmentsService.performReportHandoverAction(
                SHIPMENT_ID,
                {},
                adminContext(ORIGIN_CUSTOMER)
            )
        ).rejects.toThrow('route_chain_persist_failed');

        expect(session._aborts).toBe(1);

        // All three writes used the SAME session — the report_handover
        // orchestrator persists route_chain inside the recordShipmentEvent
        // transaction via afterProjectionWrite, so the abort discards the
        // event/projection too.
        const eventCallSession = shipmentEventsRepository.createShipmentEvent.mock.calls[0][1].session;
        const projectionCallSession = shipmentsRepository.updateShipmentProjection.mock.calls[0][2].session;
        const routeChainCallSession = shipmentsRepository.updateShipmentRouteChain.mock.calls[0][2].session;
        expect(eventCallSession).toBe(session);
        expect(projectionCallSession).toBe(session);
        expect(routeChainCallSession).toBe(session);
    });

    it('runs all three writes inside the same transactional session on the happy path', async () => {
        const session = makeTrackedSession();
        mongoose.startSession.mockResolvedValue(session);

        shipmentsRepository.findById.mockResolvedValue(buildShipmentReadyForReceive());

        await shipmentsService.performReportHandoverAction(
            SHIPMENT_ID,
            {},
            adminContext(ORIGIN_CUSTOMER)
        );

        expect(session._aborts).toBe(0);
        expect(shipmentEventsRepository.createShipmentEvent.mock.calls[0][1].session).toBe(session);
        expect(shipmentsRepository.updateShipmentProjection.mock.calls[0][2].session).toBe(session);
        expect(shipmentsRepository.updateShipmentRouteChain.mock.calls[0][2].session).toBe(session);

        // The advancement: stuck active hop completed (received_at stays
        // null), next pending hop activated.
        const persistedHops = shipmentsRepository.updateShipmentRouteChain.mock.calls[0][1];
        const stuck = persistedHops.find((h) => String(h.account_id) === HOP_A);
        const next = persistedHops.find((h) => String(h.account_id) === HOP_B);
        expect(stuck.status).toBe('completed');
        expect(stuck.received_at).toBeNull();
        expect(next.status).toBe('active');
    });
});
