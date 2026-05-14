// Slice 2 of the Delivery Run lifecycle correction — service-level
// tests for the route-level driver action `start_delivery_run`.
//
// What this slice does:
//   - finds or creates one active delivery run per (account, driver);
//   - fans out the existing `out_for_delivery` event to every eligible
//     held shipment;
//   - skips ineligible held shipments with a typed reason;
//   - never mutates `route_chain`, never closes/cancels/supersedes
//     route hops, never adds a new event type;
//   - does NOT add a per-shipment `delivery_run_id` or membership table.
//
// What this slice does NOT do:
//   - admin/operations cannot call this action;
//   - drivers cannot start another driver's parcels;
//   - one bad shipment must not block the rest of the run.

jest.mock('../src/modules/shipments/shipments.repository', () => ({
    findById: jest.fn(),
    listShipmentsHeldByDriver: jest.fn(),
    updateShipmentRouteChain: jest.fn(),
}));
jest.mock('../src/modules/shipment_packages/shipment_packages.repository', () => ({
    findByShipmentId: jest.fn(),
}));
jest.mock('../src/modules/shipments/events/shipments.events.repository', () => ({
    getNextSequenceNo: jest.fn(),
    createShipmentEvent: jest.fn(),
    findByShipmentId: jest.fn(),
}));
jest.mock('../src/modules/user_roles/user_roles.repository', () => ({
    findUserRole: jest.fn(),
    findUserRolesByUserId: jest.fn(),
}));
jest.mock('../src/modules/delivery_runs/delivery_runs.repository', () => {
    const isDuplicateKeyError = (err) => {
        if (!err) return false;
        if (err.code === 11000) return true;
        if (typeof err.message === 'string' && err.message.includes('E11000')) return true;
        return false;
    };
    return {
        findCurrentRunByDriverAccount: jest.fn(),
        endRunIfNotEnded: jest.fn().mockResolvedValue({ matchedCount: 1, modifiedCount: 1 }),
        createRun: jest.fn(),
        isDuplicateKeyError,
    };
});

const shipmentsService = require('../src/modules/shipments/shipments.service');
const shipmentsRepository = require('../src/modules/shipments/shipments.repository');
const deliveryRunsRepository = require('../src/modules/delivery_runs/delivery_runs.repository');

const ACCOUNT_A = '507f1f77bcf86cd799439500';
const ACCOUNT_B = '507f1f77bcf86cd799439501';
const DRIVER_USER_ID = '507f1f77bcf86cd799439055';
const OTHER_DRIVER_USER_ID = '507f1f77bcf86cd799439056';
const ADMIN_USER_ID = '507f1f77bcf86cd799439011';
const PARTNER_ID = '507f1f77bcf86cd799439701';
const PICKUP_LOCATION_ID = '507f1f77bcf86cd799439901';

function driverContext(accountId, userId = DRIVER_USER_ID, controllingAccountId = null) {
    const targetAccountId = controllingAccountId || accountId;
    return {
        account: { _id: accountId, account_type: 'logistics' },
        user: { user_id: userId },
        userRoles: [
            {
                user_id: userId,
                account_id: targetAccountId,
                role: 'driver',
                is_active: true,
                is_deleted: false,
            },
        ],
        activeMembership: { role: 'driver' },
    };
}

function adminContext(accountId) {
    return {
        account: { _id: accountId, account_type: 'logistics' },
        user: { user_id: ADMIN_USER_ID },
        userRoles: [],
        activeMembership: { role: 'admin' },
    };
}

function buildEligibleShipment(overrides = {}) {
    return {
        _id: '507f1f77bcf86cd799439030',
        current_status: 'in_transit',
        delivery_type: 'to_address',
        origin_account_id: ACCOUNT_A,
        current_account_id: ACCOUNT_A,
        current_holder: { holder_type: 'driver', user_id: DRIVER_USER_ID },
        route_chain: { hops: [] },
        partner_id: null,
        collection_location_id: null,
        ...overrides,
    };
}

function buildActiveRun(overrides = {}) {
    const now = new Date();
    return {
        _id: '507f1f77bcf86cd799439ab1',
        account_id: ACCOUNT_A,
        driver_user_id: DRIVER_USER_ID,
        started_at: now,
        expires_at: new Date(now.getTime() + 60 * 60 * 1000),
        ended_at: null,
        ...overrides,
    };
}

function setupRecordSpy(impl) {
    return jest
        .spyOn(shipmentsService, 'recordShipmentEvent')
        .mockImplementation(
            impl
            || (async (shipmentId, payload) => ({
                event: { _id: `evt_${shipmentId}`, event_type: payload.event_type, confirmation_state: 'confirmed' },
                projection: {
                    current_status: 'out_for_delivery',
                    current_holder: payload.to_holder,
                    current_account_id: ACCOUNT_A,
                    last_event_at: new Date(),
                },
            }))
        );
}

beforeEach(() => {
    jest.clearAllMocks();
    deliveryRunsRepository.findCurrentRunByDriverAccount.mockResolvedValue(null);
    deliveryRunsRepository.endRunIfNotEnded.mockResolvedValue({ matchedCount: 1, modifiedCount: 1 });
    deliveryRunsRepository.createRun.mockImplementation(async ({ account_id, driver_user_id, started_at }) => ({
        _id: '507f1f77bcf86cd799439ab1',
        account_id,
        driver_user_id,
        started_at: started_at || new Date(),
        expires_at: new Date((started_at || new Date()).getTime() + 60 * 60 * 1000),
        ended_at: null,
    }));
});

afterEach(() => {
    jest.restoreAllMocks();
});

// =====================================================================
// Eligibility predicate
// =====================================================================
describe('isStartDeliveryRunShipmentEligible', () => {
    const { isStartDeliveryRunShipmentEligible: predicate, START_DELIVERY_RUN_SKIP_REASONS: REASONS } = shipmentsService;

    it('returns null for a clean to_address driver-held in_transit shipment', () => {
        expect(predicate(buildEligibleShipment(), ACCOUNT_A, DRIVER_USER_ID)).toBeNull();
    });

    it('skips when shipment is not held by the actor (account-held)', () => {
        const shipment = buildEligibleShipment({
            current_holder: { holder_type: 'account', account_id: ACCOUNT_A },
        });
        expect(predicate(shipment, ACCOUNT_A, DRIVER_USER_ID)).toBe(REASONS.NOT_HELD_BY_ACTOR);
    });

    it('skips when shipment is held by a different driver', () => {
        const shipment = buildEligibleShipment({
            current_holder: { holder_type: 'driver', user_id: OTHER_DRIVER_USER_ID },
        });
        expect(predicate(shipment, ACCOUNT_A, DRIVER_USER_ID)).toBe(REASONS.NOT_HELD_BY_ACTOR);
    });

    it('skips when shipment is in another account', () => {
        const shipment = buildEligibleShipment({ current_account_id: ACCOUNT_B });
        expect(predicate(shipment, ACCOUNT_A, DRIVER_USER_ID)).toBe(REASONS.NOT_HELD_BY_ACTOR);
    });

    it('skips when status is not in_transit', () => {
        const shipment = buildEligibleShipment({ current_status: 'out_for_delivery' });
        expect(predicate(shipment, ACCOUNT_A, DRIVER_USER_ID)).toBe(REASONS.NOT_HELD_BY_ACTOR);
    });

    it('skips when delivery_type is collection_location', () => {
        const shipment = buildEligibleShipment({ delivery_type: 'collection_location' });
        expect(predicate(shipment, ACCOUNT_A, DRIVER_USER_ID)).toBe(REASONS.NOT_TO_ADDRESS);
    });

    it('skips when there is a pending downstream account hop (route responsibility)', () => {
        const shipment = buildEligibleShipment({
            route_chain: { hops: [{ index: 0, type: 'account', account_id: ACCOUNT_B, status: 'pending', received_at: null }] },
        });
        expect(predicate(shipment, ACCOUNT_A, DRIVER_USER_ID)).toBe(REASONS.PENDING_ACCOUNT_HANDOFF);
    });

    it('skips when route_chain has a non-cancelled partner hop (partner-handoff shape)', () => {
        const shipment = buildEligibleShipment({
            route_chain: {
                hops: [
                    { index: 0, type: 'partner', partner_id: PARTNER_ID, status: 'pending' },
                ],
            },
        });
        expect(predicate(shipment, ACCOUNT_A, DRIVER_USER_ID)).toBe(REASONS.PENDING_PARTNER_HANDOFF);
    });

    it('skips when collection_location_id is set (planned location dropoff)', () => {
        const shipment = buildEligibleShipment({ collection_location_id: PICKUP_LOCATION_ID });
        expect(predicate(shipment, ACCOUNT_A, DRIVER_USER_ID)).toBe(REASONS.PENDING_LOCATION_DROPOFF);
    });
});

// =====================================================================
// Orchestrator — performStartDeliveryRunAction
// =====================================================================
describe('performStartDeliveryRunAction', () => {
    it('admin/operations cannot start a delivery run', async () => {
        await expect(
            shipmentsService.performStartDeliveryRunAction({}, adminContext(ACCOUNT_A))
        ).rejects.toThrow('shipment_start_delivery_run_role_invalid');
    });

    it('driver without an active driver role on the active account is rejected', async () => {
        const ctx = {
            account: { _id: ACCOUNT_A, account_type: 'logistics' },
            user: { user_id: DRIVER_USER_ID },
            userRoles: [],
            activeMembership: { role: 'driver' },
        };
        await expect(
            shipmentsService.performStartDeliveryRunAction({}, ctx)
        ).rejects.toThrow('shipment_start_delivery_run_not_eligible');
    });

    it('hostile body fields are rejected at the orchestrator', async () => {
        await expect(
            shipmentsService.performStartDeliveryRunAction(
                { driver_user_id: DRIVER_USER_ID },
                driverContext(ACCOUNT_A, DRIVER_USER_ID)
            )
        ).rejects.toThrow('shipment_action_field_not_allowed');
    });

    it('creates a new run when none exists, scoped to (account, driver)', async () => {
        shipmentsRepository.listShipmentsHeldByDriver.mockResolvedValue([]);
        const result = await shipmentsService.performStartDeliveryRunAction(
            {},
            driverContext(ACCOUNT_A, DRIVER_USER_ID)
        );

        expect(deliveryRunsRepository.findCurrentRunByDriverAccount).toHaveBeenCalledWith({
            account_id: ACCOUNT_A,
            driver_user_id: DRIVER_USER_ID,
        });
        expect(deliveryRunsRepository.createRun).toHaveBeenCalledTimes(1);
        const createArgs = deliveryRunsRepository.createRun.mock.calls[0][0];
        expect(createArgs.account_id).toBe(ACCOUNT_A);
        expect(createArgs.driver_user_id).toBe(DRIVER_USER_ID);
        expect(createArgs.started_at).toBeInstanceOf(Date);
        // No expired row to lazy-end when nothing existed.
        expect(deliveryRunsRepository.endRunIfNotEnded).not.toHaveBeenCalled();

        expect(result.run_created).toBe(true);
        expect(result.run.account_id).toBe(ACCOUNT_A);
        expect(result.run.driver_user_id).toBe(DRIVER_USER_ID);
        expect(result.results).toEqual([]);
    });

    it('reuses an existing active, non-expired run', async () => {
        deliveryRunsRepository.findCurrentRunByDriverAccount.mockResolvedValueOnce(buildActiveRun());
        shipmentsRepository.listShipmentsHeldByDriver.mockResolvedValue([]);

        const result = await shipmentsService.performStartDeliveryRunAction(
            {},
            driverContext(ACCOUNT_A, DRIVER_USER_ID)
        );

        expect(deliveryRunsRepository.createRun).not.toHaveBeenCalled();
        expect(deliveryRunsRepository.endRunIfNotEnded).not.toHaveBeenCalled();
        expect(result.run_created).toBe(false);
    });

    it('starts eligible held shipments with status=started and records out_for_delivery per shipment', async () => {
        const shipmentA = buildEligibleShipment({ _id: '507f1f77bcf86cd799439111' });
        const shipmentB = buildEligibleShipment({ _id: '507f1f77bcf86cd799439112' });
        shipmentsRepository.listShipmentsHeldByDriver.mockResolvedValue([shipmentA, shipmentB]);
        const recordSpy = setupRecordSpy();

        const result = await shipmentsService.performStartDeliveryRunAction(
            {},
            driverContext(ACCOUNT_A, DRIVER_USER_ID)
        );

        expect(recordSpy).toHaveBeenCalledTimes(2);
        const eventTypes = recordSpy.mock.calls.map(([, payload]) => payload.event_type);
        expect(eventTypes).toEqual(['out_for_delivery', 'out_for_delivery']);

        // to_holder is the authenticated driver; current_account_id is
        // preserved (driver to_holder is non-account, so projection's
        // applyAccountResponsibility is a no-op).
        for (const [, payload] of recordSpy.mock.calls) {
            expect(payload.to_holder).toEqual({
                holder_type: 'driver',
                user_id: DRIVER_USER_ID,
            });
            expect(payload.from_holder).toEqual(
                expect.objectContaining({ holder_type: 'driver', user_id: DRIVER_USER_ID })
            );
        }

        expect(result.results).toEqual([
            expect.objectContaining({ shipment_id: '507f1f77bcf86cd799439111', status: 'started' }),
            expect.objectContaining({ shipment_id: '507f1f77bcf86cd799439112', status: 'started' }),
        ]);
    });

    it('skips ineligible shipments with typed reasons but does not block the run', async () => {
        const eligible = buildEligibleShipment({ _id: '507f1f77bcf86cd799439111' });
        const partnerShape = buildEligibleShipment({
            _id: '507f1f77bcf86cd799439112',
            route_chain: {
                hops: [
                    { index: 0, type: 'partner', partner_id: PARTNER_ID, status: 'pending' },
                ],
            },
        });
        const locationDropoff = buildEligibleShipment({
            _id: '507f1f77bcf86cd799439113',
            collection_location_id: PICKUP_LOCATION_ID,
        });
        const pendingHop = buildEligibleShipment({
            _id: '507f1f77bcf86cd799439114',
            route_chain: { hops: [{ index: 0, type: 'account', account_id: ACCOUNT_B, status: 'pending', received_at: null }] },
        });
        const collectionLocation = buildEligibleShipment({
            _id: '507f1f77bcf86cd799439115',
            delivery_type: 'collection_location',
        });
        shipmentsRepository.listShipmentsHeldByDriver.mockResolvedValue([
            eligible,
            partnerShape,
            locationDropoff,
            pendingHop,
            collectionLocation,
        ]);
        const recordSpy = setupRecordSpy();

        const result = await shipmentsService.performStartDeliveryRunAction(
            {},
            driverContext(ACCOUNT_A, DRIVER_USER_ID)
        );

        expect(recordSpy).toHaveBeenCalledTimes(1);
        expect(result.results).toEqual([
            expect.objectContaining({ shipment_id: '507f1f77bcf86cd799439111', status: 'started' }),
            expect.objectContaining({
                shipment_id: '507f1f77bcf86cd799439112',
                status: 'skipped',
                reason: 'pending_partner_handoff',
            }),
            expect.objectContaining({
                shipment_id: '507f1f77bcf86cd799439113',
                status: 'skipped',
                reason: 'pending_location_dropoff',
            }),
            expect.objectContaining({
                shipment_id: '507f1f77bcf86cd799439114',
                status: 'skipped',
                reason: 'pending_account_handoff',
            }),
            expect.objectContaining({
                shipment_id: '507f1f77bcf86cd799439115',
                status: 'skipped',
                reason: 'not_to_address',
            }),
        ]);
    });

    it('a per-shipment recordShipmentEvent failure does not block the rest of the run', async () => {
        const shipmentA = buildEligibleShipment({ _id: '507f1f77bcf86cd799439111' });
        const shipmentB = buildEligibleShipment({ _id: '507f1f77bcf86cd799439112' });
        shipmentsRepository.listShipmentsHeldByDriver.mockResolvedValue([shipmentA, shipmentB]);
        let call = 0;
        setupRecordSpy(async (shipmentId, payload) => {
            call += 1;
            if (call === 1) {
                throw new Error('shipment_event_sequence_conflict');
            }
            return {
                event: { _id: `evt_${shipmentId}`, event_type: payload.event_type, confirmation_state: 'confirmed' },
                projection: { current_status: 'out_for_delivery' },
            };
        });

        const result = await shipmentsService.performStartDeliveryRunAction(
            {},
            driverContext(ACCOUNT_A, DRIVER_USER_ID)
        );

        expect(result.results).toEqual([
            expect.objectContaining({
                shipment_id: '507f1f77bcf86cd799439111',
                status: 'error',
                reason: 'shipment_event_sequence_conflict',
            }),
            expect.objectContaining({
                shipment_id: '507f1f77bcf86cd799439112',
                status: 'started',
            }),
        ]);
    });

    it('does NOT mutate route_chain (no updateShipmentRouteChain call, no afterProjectionWrite hook)', async () => {
        const shipment = buildEligibleShipment();
        shipmentsRepository.listShipmentsHeldByDriver.mockResolvedValue([shipment]);
        const recordSpy = setupRecordSpy(async (_id, payload, opts = {}) => {
            expect(opts.afterProjectionWrite).toBeUndefined();
            return {
                event: { _id: 'evt_a', event_type: payload.event_type, confirmation_state: 'confirmed' },
                projection: { current_status: 'out_for_delivery' },
            };
        });

        await shipmentsService.performStartDeliveryRunAction(
            {},
            driverContext(ACCOUNT_A, DRIVER_USER_ID)
        );
        expect(shipmentsRepository.updateShipmentRouteChain).not.toHaveBeenCalled();
        expect(recordSpy).toHaveBeenCalledTimes(1);
    });

    it('listShipmentsHeldByDriver is scoped to the active account (no cross-account batching)', async () => {
        shipmentsRepository.listShipmentsHeldByDriver.mockResolvedValue([]);
        await shipmentsService.performStartDeliveryRunAction(
            {},
            driverContext(ACCOUNT_A, DRIVER_USER_ID)
        );
        expect(shipmentsRepository.listShipmentsHeldByDriver).toHaveBeenCalledWith({
            account_id: ACCOUNT_A,
            driver_user_id: DRIVER_USER_ID,
        });
    });

    it('returns the run envelope and an empty results list when no shipments are held', async () => {
        shipmentsRepository.listShipmentsHeldByDriver.mockResolvedValue([]);
        const result = await shipmentsService.performStartDeliveryRunAction(
            {},
            driverContext(ACCOUNT_A, DRIVER_USER_ID)
        );
        expect(result.results).toEqual([]);
        expect(result.run).toMatchObject({
            account_id: ACCOUNT_A,
            driver_user_id: DRIVER_USER_ID,
        });
    });
});

// =====================================================================
// Slice 2 fix — race-safety + lazy expired-run end on the active slot
// =====================================================================
//
// The active-slot uniqueness invariant ("at most one non-ended row per
// (account, driver) pair") is durably enforced by the partial unique
// index on `delivery_runs`. The service composes that with a tiny
// retry loop:
//   - concurrent inserters: loser catches E11000 and re-reads to find
//     the winner's row;
//   - expired-but-not-ended row: ended lazily before the new insert.
//
// The repository mock surfaces the duplicate-key shape so the tests
// exercise the same recovery path the production driver does.
describe('performStartDeliveryRunAction — Slice 2 fix: active-slot race-safety', () => {
    function buildE11000Error() {
        const err = new Error('E11000 duplicate key error');
        err.code = 11000;
        return err;
    }

    it('two sequential start attempts for the same (account, driver) reuse the active run', async () => {
        shipmentsRepository.listShipmentsHeldByDriver.mockResolvedValue([]);

        // First call: no current row → service creates a fresh run.
        const first = await shipmentsService.performStartDeliveryRunAction(
            {},
            driverContext(ACCOUNT_A, DRIVER_USER_ID)
        );
        expect(first.run_created).toBe(true);
        expect(deliveryRunsRepository.createRun).toHaveBeenCalledTimes(1);

        // Second call: repository now returns the run that the first
        // call inserted; service must reuse it without inserting again.
        const reused = buildActiveRun();
        deliveryRunsRepository.findCurrentRunByDriverAccount.mockResolvedValueOnce(reused);
        const second = await shipmentsService.performStartDeliveryRunAction(
            {},
            driverContext(ACCOUNT_A, DRIVER_USER_ID)
        );
        expect(second.run_created).toBe(false);
        expect(second.run.id).toBe(String(reused._id));
        expect(deliveryRunsRepository.createRun).toHaveBeenCalledTimes(1);
    });

    it('concurrent insert race: E11000 from createRun triggers a re-read that returns the winner row', async () => {
        shipmentsRepository.listShipmentsHeldByDriver.mockResolvedValue([]);

        // Round 1: read returns nothing (we lost the race-window read);
        // createRun throws E11000 because a concurrent caller inserted
        // first.
        // Round 2: read returns the winner's row; service reuses it.
        const winner = buildActiveRun();
        deliveryRunsRepository.findCurrentRunByDriverAccount
            .mockResolvedValueOnce(null)
            .mockResolvedValueOnce(winner);
        deliveryRunsRepository.createRun.mockRejectedValueOnce(buildE11000Error());

        const result = await shipmentsService.performStartDeliveryRunAction(
            {},
            driverContext(ACCOUNT_A, DRIVER_USER_ID)
        );

        expect(result.run_created).toBe(false);
        expect(result.run.id).toBe(String(winner._id));
        // createRun was attempted exactly once (first round) — second
        // round found the winner row and short-circuited.
        expect(deliveryRunsRepository.createRun).toHaveBeenCalledTimes(1);
    });

    it('concurrent insert race surfacing the legacy E11000 shape (Error with code-bearing message) is recovered', async () => {
        shipmentsRepository.listShipmentsHeldByDriver.mockResolvedValue([]);

        const winner = buildActiveRun();
        deliveryRunsRepository.findCurrentRunByDriverAccount
            .mockResolvedValueOnce(null)
            .mockResolvedValueOnce(winner);
        // Some toolchains surface E11000 as a plain Error whose
        // message includes "E11000" without a numeric `code`. The
        // service must recognise both shapes.
        const legacy = new Error('MongoServerError: E11000 duplicate key error collection: shanoo.delivery_runs');
        deliveryRunsRepository.createRun.mockRejectedValueOnce(legacy);

        const result = await shipmentsService.performStartDeliveryRunAction(
            {},
            driverContext(ACCOUNT_A, DRIVER_USER_ID)
        );
        expect(result.run_created).toBe(false);
    });

    it('expired-but-not-ended row is ended lazily before a fresh run is created', async () => {
        shipmentsRepository.listShipmentsHeldByDriver.mockResolvedValue([]);

        const expiredRunId = '507f1f77bcf86cd799439aa1';
        const expiredAt = new Date(Date.now() - 60 * 60 * 1000);
        deliveryRunsRepository.findCurrentRunByDriverAccount.mockResolvedValueOnce({
            _id: expiredRunId,
            account_id: ACCOUNT_A,
            driver_user_id: DRIVER_USER_ID,
            started_at: new Date(expiredAt.getTime() - 12 * 60 * 60 * 1000),
            expires_at: expiredAt,
            ended_at: null,
        });

        const result = await shipmentsService.performStartDeliveryRunAction(
            {},
            driverContext(ACCOUNT_A, DRIVER_USER_ID)
        );

        expect(deliveryRunsRepository.endRunIfNotEnded).toHaveBeenCalledTimes(1);
        const [endedRunId, endStamp] = deliveryRunsRepository.endRunIfNotEnded.mock.calls[0];
        expect(endedRunId).toBe(expiredRunId);
        expect(endStamp).toEqual(expiredAt);
        expect(deliveryRunsRepository.createRun).toHaveBeenCalledTimes(1);
        expect(result.run_created).toBe(true);
    });

    it('expired-row + lazy-end + concurrent-insert race converges via retry', async () => {
        shipmentsRepository.listShipmentsHeldByDriver.mockResolvedValue([]);

        const expiredRunId = '507f1f77bcf86cd799439aa1';
        const expiredAt = new Date(Date.now() - 60 * 60 * 1000);
        const expiredRow = {
            _id: expiredRunId,
            account_id: ACCOUNT_A,
            driver_user_id: DRIVER_USER_ID,
            started_at: new Date(expiredAt.getTime() - 12 * 60 * 60 * 1000),
            expires_at: expiredAt,
            ended_at: null,
        };
        const winner = buildActiveRun();
        // Round 1: read returns expired row → service ends it lazily,
        // tries to insert, gets E11000 (a competing caller inserted
        // first).
        // Round 2: read returns the winner row; service reuses it.
        deliveryRunsRepository.findCurrentRunByDriverAccount
            .mockResolvedValueOnce(expiredRow)
            .mockResolvedValueOnce(winner);
        deliveryRunsRepository.createRun.mockRejectedValueOnce(buildE11000Error());

        const result = await shipmentsService.performStartDeliveryRunAction(
            {},
            driverContext(ACCOUNT_A, DRIVER_USER_ID)
        );

        expect(deliveryRunsRepository.endRunIfNotEnded).toHaveBeenCalledTimes(1);
        expect(deliveryRunsRepository.createRun).toHaveBeenCalledTimes(1);
        expect(result.run_created).toBe(false);
        expect(result.run.id).toBe(String(winner._id));
    });

    it('non-duplicate-key createRun errors propagate without retry', async () => {
        shipmentsRepository.listShipmentsHeldByDriver.mockResolvedValue([]);
        deliveryRunsRepository.findCurrentRunByDriverAccount.mockResolvedValueOnce(null);
        const fatal = new Error('database_unreachable');
        deliveryRunsRepository.createRun.mockRejectedValueOnce(fatal);

        await expect(
            shipmentsService.performStartDeliveryRunAction(
                {},
                driverContext(ACCOUNT_A, DRIVER_USER_ID)
            )
        ).rejects.toThrow('database_unreachable');
        expect(deliveryRunsRepository.createRun).toHaveBeenCalledTimes(1);
    });

    it('persistent E11000 collisions exhaust retries and surface a typed error', async () => {
        shipmentsRepository.listShipmentsHeldByDriver.mockResolvedValue([]);
        // Pathological: every round the read returns nothing AND the
        // insert hits E11000. In production this is impossible (after
        // the first E11000 the next read sees the winner's row), but
        // we assert the retry budget is bounded so a runaway driver
        // request cannot loop forever.
        deliveryRunsRepository.findCurrentRunByDriverAccount.mockResolvedValue(null);
        deliveryRunsRepository.createRun.mockRejectedValue(buildE11000Error());

        await expect(
            shipmentsService.performStartDeliveryRunAction(
                {},
                driverContext(ACCOUNT_A, DRIVER_USER_ID)
            )
        ).rejects.toThrow('shipment_start_delivery_run_not_eligible');
    });
});
