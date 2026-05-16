// F1A — shipment lifecycle transition integrity, service orchestration.
//
// `recordShipmentEvent` must re-read the shipment INSIDE the transaction
// using the active session and derive projection + the expected
// `lifecycle_version` from that in-transaction read — on every retry
// attempt, not from the pre-transaction baseline. A repository
// `shipment_lifecycle_conflict` (stale CAS) must surface through the same
// stable bounded-retry conflict path as a sequence conflict, never a
// generic error.

jest.mock('mongoose', () => {
    const actual = jest.requireActual('mongoose');
    return { ...actual, startSession: jest.fn(), isValidObjectId: () => true };
});

jest.mock('../src/modules/shipments/shipments.repository', () => ({
    findById: jest.fn(),
    updateShipmentProjection: jest.fn(),
    updateShipmentRouteChain: jest.fn(),
    updateShipmentCurrentAccountId: jest.fn(),
}));

jest.mock('../src/modules/shipments/events/shipments.events.repository', () => ({
    getNextSequenceNo: jest.fn(),
    createShipmentEvent: jest.fn(),
    findByShipmentId: jest.fn(),
}));

jest.mock('../src/modules/locations/locations.repository', () => ({
    findById: jest.fn(),
}));

const mongoose = require('mongoose');
const shipmentsService = require('../src/modules/shipments/shipments.service');
const shipmentsRepository = require('../src/modules/shipments/shipments.repository');
const shipmentEventsRepository = require('../src/modules/shipments/events/shipments.events.repository');

const SHIPMENT_ID = '507f1f77bcf86cd799439030';
const ACCOUNT_ID = '507f1f77bcf86cd799439001';
const PRE_TX_ACCOUNT_ID = '507f1f77bcf86cd799439777';
const IN_TX_ACCOUNT_ID = '507f1f77bcf86cd799439888';
const DRIVER_USER_ID = '507f1f77bcf86cd799439011';
const USER_ID = '507f1f77bcf86cd799439010';

function buildShipment(overrides = {}) {
    return {
        _id: SHIPMENT_ID,
        origin_account_id: ACCOUNT_ID,
        current_account_id: ACCOUNT_ID,
        route_chain: { hops: [] },
        current_status: 'in_transit',
        current_holder: { holder_type: 'account', account_id: ACCOUNT_ID },
        lifecycle_version: 0,
        ...overrides,
    };
}

function buildContext() {
    return {
        account: { _id: ACCOUNT_ID, account_type: 'logistics', is_active: true },
        initiated_by_user_id: USER_ID,
    };
}

function buildPickedUpPayload() {
    return {
        event_type: 'picked_up',
        confirmation_state: 'reported',
        from_holder: { holder_type: 'sender' },
        to_holder: { holder_type: 'driver', user_id: DRIVER_USER_ID },
    };
}

describe('recordShipmentEvent — in-transaction re-read drives projection + CAS', () => {
    let session;

    beforeEach(() => {
        jest.clearAllMocks();
        session = {
            withTransaction: jest.fn(async (fn) => fn()),
            endSession: jest.fn(async () => undefined),
        };
        mongoose.startSession.mockResolvedValue(session);
        shipmentEventsRepository.getNextSequenceNo.mockResolvedValue(2);
        shipmentEventsRepository.createShipmentEvent.mockImplementation(async (data) => ({
            _id: '507f1f77bcf86cd799439040',
            created_at: new Date('2026-05-01T12:00:00.000Z'),
            ...data,
        }));
        shipmentEventsRepository.findByShipmentId.mockImplementation(async () => {
            const last = shipmentEventsRepository.createShipmentEvent.mock.results.at(-1)?.value;
            const resolved = last ? await last : null;
            return resolved ? [resolved] : [];
        });
        shipmentsRepository.updateShipmentProjection.mockImplementation(
            async (id, projection) => ({ _id: id, ...projection }),
        );
    });

    it('computes projection from the in-transaction read, not the pre-transaction baseline', async () => {
        shipmentsRepository.findById
            .mockResolvedValueOnce(buildShipment({ current_account_id: PRE_TX_ACCOUNT_ID, lifecycle_version: 0 }))
            .mockResolvedValue(buildShipment({ current_account_id: IN_TX_ACCOUNT_ID, lifecycle_version: 7 }));

        const { projection } = await shipmentsService.recordShipmentEvent(
            SHIPMENT_ID,
            buildPickedUpPayload(),
            buildContext(),
        );

        // picked_up to a driver preserves current_account_id, so the
        // projected value proves which read fed projection.
        expect(projection.current_account_id).toBe(IN_TX_ACCOUNT_ID);

        const [, , options] = shipmentsRepository.updateShipmentProjection.mock.calls[0];
        expect(options.session).toBe(session);
        expect(options.expectedLifecycleVersion).toBe(7);
    });

    it('re-reads the shipment inside the transaction on the sequence-conflict retry attempt', async () => {
        shipmentsRepository.findById.mockResolvedValue(buildShipment({ lifecycle_version: 3 }));

        let attempt = 0;
        shipmentEventsRepository.createShipmentEvent.mockImplementation(async (data) => {
            attempt += 1;
            if (attempt === 1) {
                const err = new Error('E11000 duplicate key');
                err.code = 11000;
                err.keyPattern = { sequence_no: 1 };
                throw err;
            }
            return {
                _id: '507f1f77bcf86cd799439040',
                created_at: new Date('2026-05-01T12:00:00.000Z'),
                ...data,
            };
        });

        await shipmentsService.recordShipmentEvent(
            SHIPMENT_ID,
            buildPickedUpPayload(),
            buildContext(),
        );

        // 1 pre-transaction standing read + 1 in-transaction read per
        // attempt (attempt 1 fails on sequence, attempt 2 succeeds).
        expect(shipmentsRepository.findById.mock.calls.length).toBe(3);
        expect(shipmentsRepository.findById.mock.calls[1][1]).toEqual({ session });
        expect(shipmentsRepository.findById.mock.calls[2][1]).toEqual({ session });
    });

    it('maps a repository shipment_lifecycle_conflict onto the stable bounded-retry conflict path', async () => {
        shipmentsRepository.findById.mockResolvedValue(buildShipment({ lifecycle_version: 0 }));
        shipmentsRepository.updateShipmentProjection.mockRejectedValue(
            new Error('shipment_lifecycle_conflict'),
        );

        await expect(
            shipmentsService.recordShipmentEvent(
                SHIPMENT_ID,
                buildPickedUpPayload(),
                buildContext(),
            ),
        ).rejects.toThrow('shipment_event_sequence_conflict');
    });
});

// F1B — action afterProjectionWrite hooks must recompute route-chain /
// current-account mutations from the transaction-scoped shipment the
// F1A re-read supplies, never from a pre-transaction precompute. A stale
// baseline that the in-transaction re-check rejects must fail closed
// through the existing conflict path and never persist stale hops.
describe('F1B — afterProjectionWrite recomputes from the transaction-scoped shipment', () => {
    const {
        applyTransferToAccountAdvance,
    } = require('../src/modules/shipments/route_chain/shipments.route_chain.custody');

    const CONTROLLER_ID = '507f1f77bcf86cd799439001';
    const RECEIVER_ID = '507f1f77bcf86cd799439055';
    const OTHER_ID = '507f1f77bcf86cd799439066';
    const HOLDER_DRIVER = '507f1f77bcf86cd799439011';

    function transferShipment(hops) {
        return {
            _id: SHIPMENT_ID,
            tracking_id: '123456789012',
            current_status: 'in_transit',
            origin_account_id: CONTROLLER_ID,
            current_account_id: CONTROLLER_ID,
            current_holder: { holder_type: 'driver', user_id: HOLDER_DRIVER },
            route_chain: { hops },
            partner_id: null,
        };
    }

    function adminContext() {
        return {
            account: { _id: CONTROLLER_ID, account_type: 'logistics' },
            user: { user_id: '507f1f77bcf86cd799439010' },
            userRoles: [],
            activeMembership: { role: 'admin' },
            initiated_by_user_id: '507f1f77bcf86cd799439010',
        };
    }

    let session;

    beforeEach(() => {
        jest.clearAllMocks();
        session = {
            withTransaction: jest.fn(async (fn) => fn()),
            endSession: jest.fn(async () => undefined),
        };
        mongoose.startSession.mockResolvedValue(session);
        shipmentEventsRepository.getNextSequenceNo.mockResolvedValue(2);
        shipmentEventsRepository.createShipmentEvent.mockImplementation(async (data) => ({
            _id: '507f1f77bcf86cd799439040',
            created_at: new Date('2026-05-01T12:00:00.000Z'),
            ...data,
        }));
        shipmentEventsRepository.findByShipmentId.mockResolvedValue([]);
        shipmentsRepository.updateShipmentProjection.mockImplementation(
            async (id, projection) => ({ _id: id, ...projection }),
        );
        shipmentsRepository.updateShipmentRouteChain.mockImplementation(
            async (_id, hops) => ({ _id: _id, route_chain: { hops } }),
        );
    });

    it('persists route-chain hops recomputed from the in-transaction shipment, not the pre-transaction one', async () => {
        const preHops = [
            { index: 0, type: 'account', account_id: RECEIVER_ID, status: 'pending', received_at: null },
        ];
        // Same eligible expected receiver, but the in-transaction chain
        // carries an extra cancelled hop the pre-transaction snapshot did
        // not. The persisted hops must reflect the in-transaction chain.
        const txHops = [
            { index: 0, type: 'account', account_id: RECEIVER_ID, status: 'pending', received_at: null },
            { index: 1, type: 'account', account_id: OTHER_ID, status: 'cancelled', received_at: null },
        ];

        shipmentsRepository.findById
            .mockResolvedValueOnce(transferShipment(preHops)) // action eligibility
            .mockResolvedValueOnce(transferShipment(preHops)) // recordShipmentEvent pre-tx standing
            .mockResolvedValue(transferShipment(txHops));      // in-transaction re-read

        await shipmentsService.performTransferToAccountAction(
            SHIPMENT_ID,
            {},
            adminContext(),
        );

        expect(shipmentsRepository.updateShipmentRouteChain).toHaveBeenCalledTimes(1);
        const persistedHops = shipmentsRepository.updateShipmentRouteChain.mock.calls[0][1];
        const expectedFromTx = applyTransferToAccountAdvance(
            { hops: txHops },
            { fromAccountId: CONTROLLER_ID, toAccountId: RECEIVER_ID },
        ).hops;
        expect(persistedHops).toEqual(expectedFromTx);
        // Proof it is the tx recompute, not the pre-tx one (2 hops vs 1).
        expect(persistedHops).toHaveLength(2);
    });

    it('fails closed and never persists stale hops when the in-transaction baseline diverges', async () => {
        const preHops = [
            { index: 0, type: 'account', account_id: RECEIVER_ID, status: 'pending', received_at: null },
        ];
        // In-transaction chain: the receiver hop is already active — a
        // concurrent transfer advanced past this command. No pending
        // account receiver remains, so the in-transaction eligibility
        // re-check must reject.
        const txHopsDiverged = [
            { index: 0, type: 'account', account_id: RECEIVER_ID, status: 'active', received_at: null },
        ];

        shipmentsRepository.findById
            .mockResolvedValueOnce(transferShipment(preHops))
            .mockResolvedValueOnce(transferShipment(preHops))
            .mockResolvedValue(transferShipment(txHopsDiverged));

        await expect(
            shipmentsService.performTransferToAccountAction(
                SHIPMENT_ID,
                {},
                adminContext(),
            ),
        ).rejects.toThrow('shipment_event_sequence_conflict');

        expect(shipmentsRepository.updateShipmentRouteChain).not.toHaveBeenCalled();
    });
});
