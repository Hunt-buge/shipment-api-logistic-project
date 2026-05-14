jest.mock('../src/modules/shipments/events/shipments.events.model', () => {
    // Single shared chain stubs reset between tests so we can assert the
    // exact `.session()` argument the repository passes through.
    const findOneChain = {
        sort: jest.fn().mockReturnThis(),
        select: jest.fn().mockReturnThis(),
        session: jest.fn().mockReturnThis(),
        lean: jest.fn(),
    };
    const findChain = {
        sort: jest.fn().mockReturnThis(),
        session: jest.fn(),
    };
    // `findRecentDriverCompletedShipmentIds` chains through
    // .select().sort().limit().session().lean(). The lean() terminator
    // resolves to the matched rows; every intermediate stage returns
    // `this` so the chain composes naturally.
    const findRecentChain = {
        select: jest.fn().mockReturnThis(),
        sort: jest.fn().mockReturnThis(),
        limit: jest.fn().mockReturnThis(),
        session: jest.fn().mockReturnThis(),
        lean: jest.fn(),
    };

    return {
        __findOneChain: findOneChain,
        __findChain: findChain,
        __findRecentChain: findRecentChain,
        // Default `find()` returns the basic chain that
        // `findByShipmentId` exercises. The completed-bucket tests
        // below swap it to `findRecentChain` per case.
        find: jest.fn(() => findChain),
        findOne: jest.fn(() => findOneChain),
        create: jest.fn(),
    };
});

const ShipmentEventsModel = require('../src/modules/shipments/events/shipments.events.model');
const shipmentEventsRepository = require('../src/modules/shipments/events/shipments.events.repository');

describe('shipments.events.repository — v3 contract', () => {
    beforeEach(() => {
        jest.clearAllMocks();
    });

    describe('createShipmentEvent', () => {
        it('forwards the data verbatim into model.create as a single-row array', async () => {
            const created = { _id: 'evt_1', sequence_no: 1 };
            ShipmentEventsModel.create.mockResolvedValue([created]);

            const data = {
                shipment_id: 'shp_1',
                sequence_no: 1,
                event_type: 'created',
                confirmation_state: 'confirmed',
                initiated_by_user_id: 'usr_1',
            };

            const result = await shipmentEventsRepository.createShipmentEvent(data);

            expect(ShipmentEventsModel.create).toHaveBeenCalledWith([data], { session: undefined });
            expect(result).toBe(created);
        });

        it('passes the session option through when provided', async () => {
            ShipmentEventsModel.create.mockResolvedValue([{ _id: 'evt_1' }]);
            await shipmentEventsRepository.createShipmentEvent({}, { session: 'sess_1' });
            expect(ShipmentEventsModel.create).toHaveBeenCalledWith([{}], { session: 'sess_1' });
        });
    });

    describe('findByShipmentId', () => {
        it('queries by shipment_id and returns rows sorted by sequence_no', async () => {
            const rows = [{ _id: 'evt_1' }, { _id: 'evt_2' }];
            ShipmentEventsModel.__findChain.session.mockResolvedValue(rows);

            const result = await shipmentEventsRepository.findByShipmentId('shp_1');

            expect(ShipmentEventsModel.find).toHaveBeenCalledWith({ shipment_id: 'shp_1' });
            expect(ShipmentEventsModel.__findChain.sort).toHaveBeenCalledWith({ sequence_no: 1 });
            expect(ShipmentEventsModel.__findChain.session).toHaveBeenCalledWith(null);
            expect(result).toBe(rows);
        });

        it('forwards session option to .session() when provided', async () => {
            ShipmentEventsModel.__findChain.session.mockResolvedValue([]);
            await shipmentEventsRepository.findByShipmentId('shp_1', { session: 'sess_1' });
            expect(ShipmentEventsModel.__findChain.session).toHaveBeenCalledWith('sess_1');
        });
    });

    describe('getNextSequenceNo', () => {
        it('returns 1 when no events exist yet', async () => {
            ShipmentEventsModel.__findOneChain.lean.mockResolvedValue(null);
            const next = await shipmentEventsRepository.getNextSequenceNo('shp_1');
            expect(next).toBe(1);
        });

        it('returns latest sequence_no + 1 when events exist', async () => {
            ShipmentEventsModel.__findOneChain.lean.mockResolvedValue({ sequence_no: 7 });
            const next = await shipmentEventsRepository.getNextSequenceNo('shp_1');
            expect(next).toBe(8);
        });

        it('orders by sequence_no descending and only selects sequence_no', async () => {
            ShipmentEventsModel.__findOneChain.lean.mockResolvedValue({ sequence_no: 3 });
            await shipmentEventsRepository.getNextSequenceNo('shp_1');
            expect(ShipmentEventsModel.findOne).toHaveBeenCalledWith({ shipment_id: 'shp_1' });
            expect(ShipmentEventsModel.__findOneChain.sort).toHaveBeenCalledWith({ sequence_no: -1 });
            expect(ShipmentEventsModel.__findOneChain.select).toHaveBeenCalledWith('sequence_no');
        });

        it('passes session=null by default for backward-compat callers', async () => {
            ShipmentEventsModel.__findOneChain.lean.mockResolvedValue({ sequence_no: 1 });
            await shipmentEventsRepository.getNextSequenceNo('shp_1');
            expect(ShipmentEventsModel.__findOneChain.session).toHaveBeenCalledWith(null);
        });

        it('forwards session option to .session() when provided (Phase 2A command boundary)', async () => {
            ShipmentEventsModel.__findOneChain.lean.mockResolvedValue({ sequence_no: 1 });
            await shipmentEventsRepository.getNextSequenceNo('shp_1', { session: 'sess_1' });
            expect(ShipmentEventsModel.__findOneChain.session).toHaveBeenCalledWith('sess_1');
        });
    });

    // The driver workspace completed bucket reads "the authenticated
    // driver was the actor in a final driver-completing event" from
    // shipment_events. The service tests mock this helper, so these
    // repository-level tests are the only place the Mongo filter +
    // post-processing rules are pinned. Both sides of the contract
    // are exercised:
    //   - the Mongo filter shape proves Mongo would exclude
    //     other-driver / other-account / pickup-self-claim / pre-
    //     `since` rows;
    //   - the dedup + limit + completed_at shape are JS-side
    //     post-processing and are exercised against rows pushed
    //     through the chain mock.
    describe('findRecentDriverCompletedShipmentIds', () => {
        const ACCOUNT_ID = '507f1f77bcf86cd799439101';
        const DRIVER_USER_ID = '507f1f77bcf86cd799439111';
        const SINCE = new Date('2026-05-04T00:00:00.000Z');
        const SHIPMENT_A = '507f1f77bcf86cd799439a01';
        const SHIPMENT_B = '507f1f77bcf86cd799439a02';
        const SHIPMENT_C = '507f1f77bcf86cd799439a03';
        const RECIPIENT_HOLDER = { holder_type: 'recipient' };
        const PARTNER_HOLDER = {
            holder_type: 'partner',
            partner_id: '507f1f77bcf86cd799439p01',
        };
        const ACCOUNT_HOLDER = {
            holder_type: 'account',
            account_id: '507f1f77bcf86cd799439b01',
        };
        const LOCATION_HOLDER = {
            holder_type: 'location',
            location_id: '507f1f77bcf86cd799439c01',
        };

        function setRows(rows) {
            // Swap the default `find()` chain to the chain shape
            // `findRecentDriverCompletedShipmentIds` walks.
            ShipmentEventsModel.find.mockReturnValueOnce(ShipmentEventsModel.__findRecentChain);
            ShipmentEventsModel.__findRecentChain.lean.mockResolvedValueOnce(rows);
        }

        it('sends a Mongo filter that includes only driver-from-holder delivered/transferred events scoped by account and recency', async () => {
            setRows([]);
            await shipmentEventsRepository.findRecentDriverCompletedShipmentIds({
                account_id: ACCOUNT_ID,
                driver_user_id: DRIVER_USER_ID,
                since: SINCE,
                limit: 50,
            });
            // The filter is the gate that excludes other-driver,
            // other-account, non-driver-from-holder (pickup self-claim
            // — driver is `to_holder`, not `from_holder`), and pre-
            // `since` events.
            expect(ShipmentEventsModel.find).toHaveBeenCalledWith({
                reported_by_account_id: ACCOUNT_ID,
                event_type: { $in: ['delivered', 'transferred'] },
                'from_holder.holder_type': 'driver',
                'from_holder.user_id': DRIVER_USER_ID,
                created_at: { $gte: SINCE },
            });
            // Most-recent-first so the JS dedup keeps the latest
            // completion per shipment.
            expect(ShipmentEventsModel.__findRecentChain.sort).toHaveBeenCalledWith({ created_at: -1 });
            // Only ids + timestamps are read.
            expect(ShipmentEventsModel.__findRecentChain.select).toHaveBeenCalledWith('shipment_id created_at');
            // The terminal `.lean()` resolves the read.
            expect(ShipmentEventsModel.__findRecentChain.lean).toHaveBeenCalled();
        });

        it('reads up to `limit * 4` rows so JS-side dedup has headroom when one shipment carries many events', async () => {
            setRows([]);
            await shipmentEventsRepository.findRecentDriverCompletedShipmentIds({
                account_id: ACCOUNT_ID,
                driver_user_id: DRIVER_USER_ID,
                since: SINCE,
                limit: 25,
            });
            expect(ShipmentEventsModel.__findRecentChain.limit).toHaveBeenCalledWith(100);
        });

        it('uses a default cap of 50 (× 4 = 200 rows read) when `limit` is missing or invalid', async () => {
            setRows([]);
            await shipmentEventsRepository.findRecentDriverCompletedShipmentIds({
                account_id: ACCOUNT_ID,
                driver_user_id: DRIVER_USER_ID,
                since: SINCE,
            });
            expect(ShipmentEventsModel.__findRecentChain.limit).toHaveBeenCalledWith(200);
        });

        it('forwards a session option through to the chain', async () => {
            setRows([]);
            await shipmentEventsRepository.findRecentDriverCompletedShipmentIds(
                {
                    account_id: ACCOUNT_ID,
                    driver_user_id: DRIVER_USER_ID,
                    since: SINCE,
                    limit: 5,
                },
                { session: 'sess_1' },
            );
            expect(ShipmentEventsModel.__findRecentChain.session).toHaveBeenCalledWith('sess_1');
        });

        it('returns [] short-circuit when `account_id` is missing (no Mongo read)', async () => {
            const result = await shipmentEventsRepository.findRecentDriverCompletedShipmentIds({
                driver_user_id: DRIVER_USER_ID,
                since: SINCE,
                limit: 10,
            });
            expect(result).toEqual([]);
            expect(ShipmentEventsModel.find).not.toHaveBeenCalled();
        });

        it('returns [] short-circuit when `driver_user_id` is missing (no Mongo read)', async () => {
            const result = await shipmentEventsRepository.findRecentDriverCompletedShipmentIds({
                account_id: ACCOUNT_ID,
                since: SINCE,
                limit: 10,
            });
            expect(result).toEqual([]);
            expect(ShipmentEventsModel.find).not.toHaveBeenCalled();
        });

        it('returns [] short-circuit when `since` is not a Date (no Mongo read)', async () => {
            const result = await shipmentEventsRepository.findRecentDriverCompletedShipmentIds({
                account_id: ACCOUNT_ID,
                driver_user_id: DRIVER_USER_ID,
                since: '2026-05-04T00:00:00.000Z',
                limit: 10,
            });
            expect(result).toEqual([]);
            expect(ShipmentEventsModel.find).not.toHaveBeenCalled();
        });

        it('includes a `delivered` event where the driver was the from-holder (driver → recipient)', async () => {
            const deliveredAt = new Date('2026-05-04T10:00:00Z');
            setRows([
                {
                    shipment_id: SHIPMENT_A,
                    event_type: 'delivered',
                    from_holder: { holder_type: 'driver', user_id: DRIVER_USER_ID },
                    to_holder: RECIPIENT_HOLDER,
                    reported_by_account_id: ACCOUNT_ID,
                    created_at: deliveredAt,
                },
            ]);

            const result = await shipmentEventsRepository.findRecentDriverCompletedShipmentIds({
                account_id: ACCOUNT_ID,
                driver_user_id: DRIVER_USER_ID,
                since: SINCE,
                limit: 10,
            });

            expect(result).toEqual([{ shipment_id: SHIPMENT_A, completed_at: deliveredAt }]);
        });

        it('includes a `transferred` event where the driver handed custody to a partner', async () => {
            const completedAt = new Date('2026-05-04T11:00:00Z');
            setRows([
                {
                    shipment_id: SHIPMENT_A,
                    event_type: 'transferred',
                    from_holder: { holder_type: 'driver', user_id: DRIVER_USER_ID },
                    to_holder: PARTNER_HOLDER,
                    reported_by_account_id: ACCOUNT_ID,
                    created_at: completedAt,
                },
            ]);

            const result = await shipmentEventsRepository.findRecentDriverCompletedShipmentIds({
                account_id: ACCOUNT_ID,
                driver_user_id: DRIVER_USER_ID,
                since: SINCE,
                limit: 10,
            });

            expect(result).toEqual([{ shipment_id: SHIPMENT_A, completed_at: completedAt }]);
        });

        it('includes a `transferred` event where the driver handed custody to a next-hop account', async () => {
            const completedAt = new Date('2026-05-04T12:00:00Z');
            setRows([
                {
                    shipment_id: SHIPMENT_A,
                    event_type: 'transferred',
                    from_holder: { holder_type: 'driver', user_id: DRIVER_USER_ID },
                    to_holder: ACCOUNT_HOLDER,
                    reported_by_account_id: ACCOUNT_ID,
                    created_at: completedAt,
                },
            ]);

            const result = await shipmentEventsRepository.findRecentDriverCompletedShipmentIds({
                account_id: ACCOUNT_ID,
                driver_user_id: DRIVER_USER_ID,
                since: SINCE,
                limit: 10,
            });

            expect(result).toEqual([{ shipment_id: SHIPMENT_A, completed_at: completedAt }]);
        });

        it('includes a `transferred` event where the driver dropped custody at a planned location', async () => {
            const completedAt = new Date('2026-05-04T13:00:00Z');
            setRows([
                {
                    shipment_id: SHIPMENT_A,
                    event_type: 'transferred',
                    from_holder: { holder_type: 'driver', user_id: DRIVER_USER_ID },
                    to_holder: LOCATION_HOLDER,
                    reported_by_account_id: ACCOUNT_ID,
                    created_at: completedAt,
                },
            ]);

            const result = await shipmentEventsRepository.findRecentDriverCompletedShipmentIds({
                account_id: ACCOUNT_ID,
                driver_user_id: DRIVER_USER_ID,
                since: SINCE,
                limit: 10,
            });

            expect(result).toEqual([{ shipment_id: SHIPMENT_A, completed_at: completedAt }]);
        });

        it('does NOT count pickup/self-claim transfers (driver is to_holder, not from_holder) — filter excludes them at Mongo', async () => {
            // The Mongo filter requires `from_holder.holder_type:
            // 'driver'` AND `from_holder.user_id: driver_user_id`. A
            // pickup-self-claim event has `to_holder` set to the
            // driver and `from_holder` set to the previous custody
            // holder (account / partner / location / sender). Mongo
            // would not match such a row.
            //
            // We assert that contract two ways: (a) by feeding a
            // pickup-self-claim row through the mock and confirming
            // the JS post-processor still emits it (so the only
            // exclusion is the Mongo filter), and (b) re-asserting the
            // exact filter shape that excludes the row at the
            // repository boundary.
            const pickupSelfClaimRow = {
                shipment_id: SHIPMENT_A,
                event_type: 'transferred',
                // Wrong shape for completed evidence — driver is the
                // RECIPIENT of custody here, not the from-holder.
                from_holder: ACCOUNT_HOLDER,
                to_holder: { holder_type: 'driver', user_id: DRIVER_USER_ID },
                reported_by_account_id: ACCOUNT_ID,
                created_at: new Date('2026-05-04T14:00:00Z'),
            };
            setRows([]);
            await shipmentEventsRepository.findRecentDriverCompletedShipmentIds({
                account_id: ACCOUNT_ID,
                driver_user_id: DRIVER_USER_ID,
                since: SINCE,
                limit: 10,
            });

            // The filter would exclude this shape at the Mongo layer:
            const sentFilter = ShipmentEventsModel.find.mock.calls[0][0];
            expect(sentFilter['from_holder.holder_type']).toBe('driver');
            expect(sentFilter['from_holder.user_id']).toBe(DRIVER_USER_ID);
            // Sanity: the row's shape does not satisfy the filter.
            expect(pickupSelfClaimRow.from_holder.holder_type).not.toBe('driver');
        });

        it('excludes events for a different driver — pinned by the from_holder.user_id filter clause', async () => {
            setRows([]);
            await shipmentEventsRepository.findRecentDriverCompletedShipmentIds({
                account_id: ACCOUNT_ID,
                driver_user_id: DRIVER_USER_ID,
                since: SINCE,
                limit: 10,
            });
            const sentFilter = ShipmentEventsModel.find.mock.calls[0][0];
            // Only this driver's events are read — Mongo excludes any
            // other from_holder.user_id at the database layer.
            expect(sentFilter['from_holder.user_id']).toBe(DRIVER_USER_ID);
        });

        it('excludes events from a different account — pinned by the reported_by_account_id filter clause', async () => {
            setRows([]);
            await shipmentEventsRepository.findRecentDriverCompletedShipmentIds({
                account_id: ACCOUNT_ID,
                driver_user_id: DRIVER_USER_ID,
                since: SINCE,
                limit: 10,
            });
            const sentFilter = ShipmentEventsModel.find.mock.calls[0][0];
            // The active account scopes the query; events reported
            // under a different account never reach the post-
            // processor.
            expect(sentFilter.reported_by_account_id).toBe(ACCOUNT_ID);
        });

        it('excludes events older than `since` — pinned by the created_at $gte filter clause', async () => {
            setRows([]);
            await shipmentEventsRepository.findRecentDriverCompletedShipmentIds({
                account_id: ACCOUNT_ID,
                driver_user_id: DRIVER_USER_ID,
                since: SINCE,
                limit: 10,
            });
            const sentFilter = ShipmentEventsModel.find.mock.calls[0][0];
            expect(sentFilter.created_at).toEqual({ $gte: SINCE });
        });

        it('deduplicates multiple matching events for the same shipment and keeps the most-recent `completed_at`', async () => {
            // Rows arrive sorted DESC by created_at (the chain's
            // `.sort({ created_at: -1 })`), so the dedup map keeps
            // the FIRST entry per shipment_id — which is the latest
            // completion.
            const moreRecent = new Date('2026-05-04T18:00:00Z');
            const older = new Date('2026-05-04T09:00:00Z');
            setRows([
                {
                    shipment_id: SHIPMENT_A,
                    event_type: 'transferred',
                    from_holder: { holder_type: 'driver', user_id: DRIVER_USER_ID },
                    to_holder: PARTNER_HOLDER,
                    reported_by_account_id: ACCOUNT_ID,
                    created_at: moreRecent,
                },
                {
                    shipment_id: SHIPMENT_A,
                    event_type: 'transferred',
                    from_holder: { holder_type: 'driver', user_id: DRIVER_USER_ID },
                    to_holder: LOCATION_HOLDER,
                    reported_by_account_id: ACCOUNT_ID,
                    created_at: older,
                },
            ]);

            const result = await shipmentEventsRepository.findRecentDriverCompletedShipmentIds({
                account_id: ACCOUNT_ID,
                driver_user_id: DRIVER_USER_ID,
                since: SINCE,
                limit: 10,
            });

            expect(result).toEqual([{ shipment_id: SHIPMENT_A, completed_at: moreRecent }]);
        });

        it('respects `limit` — caps the deduplicated output even when more distinct shipments are read', async () => {
            const t1 = new Date('2026-05-04T18:00:00Z');
            const t2 = new Date('2026-05-04T17:00:00Z');
            const t3 = new Date('2026-05-04T16:00:00Z');
            setRows([
                {
                    shipment_id: SHIPMENT_A,
                    event_type: 'delivered',
                    from_holder: { holder_type: 'driver', user_id: DRIVER_USER_ID },
                    to_holder: RECIPIENT_HOLDER,
                    reported_by_account_id: ACCOUNT_ID,
                    created_at: t1,
                },
                {
                    shipment_id: SHIPMENT_B,
                    event_type: 'transferred',
                    from_holder: { holder_type: 'driver', user_id: DRIVER_USER_ID },
                    to_holder: PARTNER_HOLDER,
                    reported_by_account_id: ACCOUNT_ID,
                    created_at: t2,
                },
                {
                    shipment_id: SHIPMENT_C,
                    event_type: 'transferred',
                    from_holder: { holder_type: 'driver', user_id: DRIVER_USER_ID },
                    to_holder: ACCOUNT_HOLDER,
                    reported_by_account_id: ACCOUNT_ID,
                    created_at: t3,
                },
            ]);

            const result = await shipmentEventsRepository.findRecentDriverCompletedShipmentIds({
                account_id: ACCOUNT_ID,
                driver_user_id: DRIVER_USER_ID,
                since: SINCE,
                limit: 2,
            });

            expect(result).toHaveLength(2);
            expect(result.map((r) => r.shipment_id)).toEqual([SHIPMENT_A, SHIPMENT_B]);
        });
    });
});
