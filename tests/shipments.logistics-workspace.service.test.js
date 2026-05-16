// Logistics workspace read-model owner.
//
// Two concerns:
//  1. Standing parity + fail-closed (Slice 1): proven through the REAL
//     repository (`buildListQuery`) behind a mocked ShipmentsModel, so the
//     workspace cannot drift from the canonical list visibility contract.
//  2. V1 derived read model (Slice 2): bucket classification, queue state,
//     attention, display-safe redacted rows, backend EN/AR labels, and
//     counts.

jest.mock('../src/modules/shipments/shipments.model', () => ({
    find: jest.fn(),
    countDocuments: jest.fn(),
}));

const ShipmentsModel = require('../src/modules/shipments/shipments.model');
const shipmentsRepository = require('../src/modules/shipments/shipments.repository');
const { getLogisticsWorkspace } = require('../src/modules/shipments/workspace/shipments.workspace.logistics');
const { mapReadableMessage } = require('../src/utils/responseMessages');
const { messageKeys } = require('../src/config/messageKeys');

const ACTIVE = 'acct_active';
const OTHER = 'acct_other';

function buildContext(overrides = {}) {
    return {
        account: { _id: ACTIVE, account_type: 'logistics', is_active: true },
        user: { user_id: 'user_1' },
        activeMembership: { role: 'admin' },
        userRoles: [],
        locale: 'en',
        ...overrides,
    };
}

const EMPTY_ENVELOPE = {
    buckets: { incoming: [], at_facility: [], on_route: [], last_mile: [], completed: [] },
    counts: { incoming: 0, at_facility: 0, on_route: 0, last_mile: 0, completed: 0 },
};

// --- Minimal Mongo query interpreter (same operators buildListQuery uses:
// $or, $and, $ne, $elemMatch, plain equality with string cast). Mirrors
// tests/shipments.list-scoping-results.test.js so this file proves the
// SEMANTIC standing outcome of the workspace's candidate load.
function getNested(doc, path) {
    return path.split('.').reduce((cur, key) => (cur != null ? cur[key] : undefined), doc);
}
function matchSubdoc(subdoc, criteria) {
    return Object.entries(criteria).every(([key, value]) => matchValue(subdoc[key], value));
}
function matchValue(actual, expected) {
    if (expected !== null && typeof expected === 'object') {
        if ('$in' in expected) return expected.$in.includes(actual);
        if ('$ne' in expected) return actual !== expected.$ne;
        if ('$elemMatch' in expected) {
            return Array.isArray(actual) && actual.some((el) => matchSubdoc(el, expected.$elemMatch));
        }
    }
    if (expected === null || actual === null || actual === undefined) {
        return actual === expected;
    }
    return String(actual) === String(expected);
}
function matchDoc(doc, query) {
    return Object.entries(query).every(([key, value]) => {
        if (key === '$or') return value.some((sub) => matchDoc(doc, sub));
        if (key === '$and') return value.every((sub) => matchDoc(doc, sub));
        const actual = key.includes('.') ? getNested(doc, key) : doc[key];
        return matchValue(actual, value);
    });
}
function installFixtures(fixtures) {
    ShipmentsModel.find.mockImplementation((query) => {
        const matched = fixtures.filter((doc) => matchDoc(doc, query));
        const chain = {
            sort() { return chain; },
            skip() { return chain; },
            limit() { return chain; },
            populate() { return chain; },
            lean() { return Promise.resolve(matched); },
        };
        return chain;
    });
    ShipmentsModel.countDocuments.mockImplementation((query) =>
        Promise.resolve(fixtures.filter((doc) => matchDoc(doc, query)).length)
    );
}
function makeShipment(overrides) {
    return {
        _id: overrides._id,
        tracking_id: `${overrides._id}-trk`,
        package_count: 1,
        origin_account_id: overrides.origin_account_id || OTHER,
        current_account_id: overrides.current_account_id || OTHER,
        route_chain: overrides.route_chain || { hops: [] },
        current_holder: overrides.current_holder || { holder_type: 'account', account_id: { _id: OTHER, name: 'Other Co' } },
        from_city_id: overrides.from_city_id,
        to_city_id: overrides.to_city_id,
        sender: overrides.sender,
        recipient: overrides.recipient,
        current_status: overrides.current_status,
        delivery_type: overrides.delivery_type,
        created_at: overrides.created_at || new Date('2026-01-01T00:00:00Z'),
        last_event_at: overrides.last_event_at || null,
        ...overrides,
    };
}

function allRows(result) {
    return [
        ...result.buckets.incoming,
        ...result.buckets.at_facility,
        ...result.buckets.on_route,
        ...result.buckets.last_mile,
        ...result.buckets.completed,
    ];
}

beforeEach(() => {
    jest.clearAllMocks();
});

describe('getLogisticsWorkspace — fail closed', () => {
    it('throws shipment_logistics_workspace_not_eligible when active account is missing', async () => {
        await expect(getLogisticsWorkspace(buildContext({ account: null }))).rejects.toThrow(
            'shipment_logistics_workspace_not_eligible'
        );
    });

    it('throws shipment_logistics_workspace_not_eligible when account has no _id', async () => {
        await expect(getLogisticsWorkspace(buildContext({ account: {} }))).rejects.toThrow(
            'shipment_logistics_workspace_not_eligible'
        );
    });

    it('throws shipment_logistics_workspace_not_eligible when user is missing', async () => {
        await expect(getLogisticsWorkspace(buildContext({ user: null }))).rejects.toThrow(
            'shipment_logistics_workspace_not_eligible'
        );
    });

    it('throws shipment_logistics_workspace_not_eligible for a non-logistics (customer) account', async () => {
        await expect(
            getLogisticsWorkspace(
                buildContext({ account: { _id: ACTIVE, account_type: 'customer', is_active: true } })
            )
        ).rejects.toThrow('shipment_logistics_workspace_not_eligible');
    });

    it('throws shipment_logistics_workspace_not_eligible for an operator account', async () => {
        await expect(
            getLogisticsWorkspace(
                buildContext({ account: { _id: ACTIVE, account_type: 'operator', is_active: true } })
            )
        ).rejects.toThrow('shipment_logistics_workspace_not_eligible');
    });

    it('throws shipment_logistics_workspace_not_eligible for an inactive logistics account', async () => {
        await expect(
            getLogisticsWorkspace(
                buildContext({ account: { _id: ACTIVE, account_type: 'logistics', is_active: false } })
            )
        ).rejects.toThrow('shipment_logistics_workspace_not_eligible');
    });

    it('throws shipment_logistics_workspace_role_invalid for a driver role', async () => {
        await expect(
            getLogisticsWorkspace(buildContext({ activeMembership: { role: 'driver' } }))
        ).rejects.toThrow('shipment_logistics_workspace_role_invalid');
    });

    it('throws shipment_logistics_workspace_role_invalid when membership/role is absent', async () => {
        await expect(
            getLogisticsWorkspace(buildContext({ activeMembership: null }))
        ).rejects.toThrow('shipment_logistics_workspace_role_invalid');
    });

    it('does not touch the repository when failing closed', async () => {
        const spy = jest.spyOn(shipmentsRepository, 'listShipments');
        await expect(getLogisticsWorkspace(buildContext({ account: null }))).rejects.toThrow();
        expect(spy).not.toHaveBeenCalled();
        spy.mockRestore();
    });
});

describe('getLogisticsWorkspace — stable empty envelope', () => {
    beforeEach(() => installFixtures([]));

    it('empty candidate set still returns five empty buckets and zero counts (admin)', async () => {
        const result = await getLogisticsWorkspace(buildContext({ activeMembership: { role: 'admin' } }));
        expect(result).toEqual(EMPTY_ENVELOPE);
    });

    it('returns the same stable envelope for operations', async () => {
        const result = await getLogisticsWorkspace(buildContext({ activeMembership: { role: 'operations' } }));
        expect(result).toEqual(EMPTY_ENVELOPE);
    });
});

describe('getLogisticsWorkspace — standing-scoped candidate load', () => {
    it('delegates to the canonical list query with only the active account as visibility input', async () => {
        const spy = jest.spyOn(shipmentsRepository, 'listShipments').mockResolvedValue({ items: [], total: 0 });

        await getLogisticsWorkspace(buildContext());

        expect(spy).toHaveBeenCalledTimes(1);
        const arg = spy.mock.calls[0][0];
        expect(arg.filters.visibility_account_id).toBe(ACTIVE);
        // No client-controlled / scope-widening inputs are passed.
        expect(arg.filters).toEqual({ visibility_account_id: ACTIVE });
        spy.mockRestore();
    });

    it('candidate scope matches list standing: origin / current / non-cancelled hop in; cancelled-only and holder-only out', async () => {
        const fixtures = [
            makeShipment({ _id: 'ORIGIN', origin_account_id: ACTIVE, current_account_id: OTHER }),
            makeShipment({ _id: 'CURRENT', origin_account_id: OTHER, current_account_id: ACTIVE }),
            makeShipment({
                _id: 'PENDING_HOP',
                origin_account_id: OTHER,
                current_account_id: OTHER,
                route_chain: { hops: [{ index: 0, type: 'account', account_id: ACTIVE, status: 'pending' }] },
            }),
            makeShipment({
                _id: 'CANCELLED_HOP_ONLY',
                origin_account_id: OTHER,
                current_account_id: OTHER,
                route_chain: { hops: [{ index: 0, type: 'account', account_id: ACTIVE, status: 'cancelled' }] },
            }),
            makeShipment({
                _id: 'HOLDER_ONLY',
                origin_account_id: OTHER,
                current_account_id: OTHER,
                route_chain: { hops: [] },
                current_holder: { holder_type: 'account', account_id: ACTIVE },
            }),
        ];
        installFixtures(fixtures);

        await getLogisticsWorkspace(buildContext());
        const { items } = await shipmentsRepository.listShipments({
            filters: { visibility_account_id: ACTIVE },
        });

        expect(items.map((s) => s._id).sort()).toEqual(['CURRENT', 'ORIGIN', 'PENDING_HOP']);
        expect(items.map((s) => s._id)).not.toContain('CANCELLED_HOP_ONLY');
        expect(items.map((s) => s._id)).not.toContain('HOLDER_ONLY');
    });

    it('search/filter cannot widen account scope: the workspace passes no q or client filters', async () => {
        const spy = jest.spyOn(shipmentsRepository, 'listShipments').mockResolvedValue({ items: [], total: 0 });

        await getLogisticsWorkspace(
            buildContext({
                q: 'OTHER',
                visibility_account_id: OTHER,
                current_account_id: OTHER,
            })
        );

        const arg = spy.mock.calls[0][0];
        expect(arg.filters).toEqual({ visibility_account_id: ACTIVE });
        expect(arg.filters).not.toHaveProperty('q');
        spy.mockRestore();
    });
});

describe('getLogisticsWorkspace — bucket classification (mutually exclusive)', () => {
    it('delivered -> completed (state completed)', async () => {
        installFixtures([
            makeShipment({ _id: 'D', origin_account_id: ACTIVE, current_status: 'delivered' }),
        ]);
        const result = await getLogisticsWorkspace(buildContext());
        expect(result.buckets.completed.map((r) => r.id)).toEqual(['D']);
        expect(result.buckets.completed[0].queue_state.key).toBe('completed');
        expect(result.counts).toEqual({ incoming: 0, at_facility: 0, on_route: 0, last_mile: 0, completed: 1 });
    });

    it('out_for_delivery + driver holder -> last_mile, not on_route', async () => {
        installFixtures([
            makeShipment({
                _id: 'OFD',
                current_account_id: ACTIVE,
                current_status: 'out_for_delivery',
                current_holder: { holder_type: 'driver', user_id: { _id: 'u9', first_name: 'Sam', last_name: 'Khan' } },
            }),
        ]);
        const result = await getLogisticsWorkspace(buildContext());
        expect(result.buckets.last_mile.map((r) => r.id)).toEqual(['OFD']);
        expect(result.buckets.on_route).toEqual([]);
        expect(result.buckets.last_mile[0].queue_state.key).toBe('out_for_delivery');
        expect(result.buckets.last_mile[0].display.driver).toEqual({ label: 'Sam Khan' });
    });

    it('ready_for_pickup collection-location -> last_mile (state ready_for_collection)', async () => {
        installFixtures([
            makeShipment({
                _id: 'RFP',
                current_account_id: ACTIVE,
                current_status: 'ready_for_pickup',
                delivery_type: 'collection_location',
            }),
        ]);
        const result = await getLogisticsWorkspace(buildContext());
        expect(result.buckets.last_mile.map((r) => r.id)).toEqual(['RFP']);
        expect(result.buckets.last_mile[0].queue_state.key).toBe('ready_for_collection');
    });

    it('current controller + account/location holder + pre-last-mile -> at_facility', async () => {
        installFixtures([
            makeShipment({
                _id: 'AF',
                current_account_id: ACTIVE,
                current_status: 'in_transit',
                current_holder: { holder_type: 'location', location_id: { _id: 'loc1', name: 'Damascus WH' } },
            }),
        ]);
        const result = await getLogisticsWorkspace(buildContext());
        expect(result.buckets.at_facility.map((r) => r.id)).toEqual(['AF']);
        expect(result.buckets.at_facility[0].queue_state.key).toBe('at_facility');
        expect(result.buckets.at_facility[0].display.current_holder).toEqual({ kind_key: 'location', label: 'Damascus WH' });
    });

    it('current controller + driver holder + pre-last-mile -> on_route', async () => {
        installFixtures([
            makeShipment({
                _id: 'OR',
                current_account_id: ACTIVE,
                current_status: 'in_transit',
                current_holder: { holder_type: 'driver', user_id: { _id: 'u1', first_name: 'Lina', last_name: 'A' } },
            }),
        ]);
        const result = await getLogisticsWorkspace(buildContext());
        expect(result.buckets.on_route.map((r) => r.id)).toEqual(['OR']);
        expect(result.buckets.on_route[0].queue_state.key).toBe('on_route');
    });

    it('origin / current / future-hop candidates each land in exactly one bucket', async () => {
        installFixtures([
            makeShipment({ _id: 'ORIG', origin_account_id: ACTIVE, current_account_id: ACTIVE, current_status: 'in_transit', current_holder: { holder_type: 'account', account_id: { _id: ACTIVE, name: 'Us' } } }),
            makeShipment({ _id: 'FUT', origin_account_id: OTHER, current_account_id: OTHER, current_status: 'in_transit', route_chain: { hops: [{ index: 0, type: 'account', account_id: ACTIVE, status: 'pending' }] } }),
            makeShipment({ _id: 'DONE', origin_account_id: ACTIVE, current_status: 'delivered' }),
        ]);
        const result = await getLogisticsWorkspace(buildContext());
        const rows = allRows(result);
        expect(rows.map((r) => r.id).sort()).toEqual(['DONE', 'FUT', 'ORIG']);
        // mutual exclusivity: no id appears in more than one bucket.
        const counts = rows.reduce((acc, r) => { acc[r.id] = (acc[r.id] || 0) + 1; return acc; }, {});
        expect(Object.values(counts).every((c) => c === 1)).toBe(true);
        expect(result.buckets.at_facility.map((r) => r.id)).toEqual(['ORIG']);
        expect(result.buckets.incoming.map((r) => r.id)).toEqual(['FUT']);
        expect(result.buckets.completed.map((r) => r.id)).toEqual(['DONE']);
    });

    it('residual visibility row with no operational relationship is not surfaced', async () => {
        installFixtures([
            // origin-standing only; handed off; not controller; no unfinished
            // account hop; pre-terminal. No V1 operational bucket.
            makeShipment({ _id: 'RESIDUAL', origin_account_id: ACTIVE, current_account_id: OTHER, current_status: 'in_transit', route_chain: { hops: [] } }),
        ]);
        const result = await getLogisticsWorkspace(buildContext());
        expect(allRows(result)).toEqual([]);
        expect(result.counts).toEqual({ incoming: 0, at_facility: 0, on_route: 0, last_mile: 0, completed: 0 });
    });
});

describe('getLogisticsWorkspace — incoming queue states', () => {
    it('expected next account receiver -> incoming ready_to_receive', async () => {
        installFixtures([
            makeShipment({
                _id: 'RTR',
                origin_account_id: OTHER,
                current_account_id: OTHER,
                current_status: 'in_transit',
                route_chain: { hops: [{ index: 0, type: 'account', account_id: ACTIVE, status: 'pending' }] },
            }),
        ]);
        const result = await getLogisticsWorkspace(buildContext());
        expect(result.buckets.incoming.map((r) => r.id)).toEqual(['RTR']);
        expect(result.buckets.incoming[0].queue_state.key).toBe('ready_to_receive');
    });

    it('earlier unresolved participant before this account -> incoming waiting_upstream', async () => {
        installFixtures([
            makeShipment({
                _id: 'WU',
                origin_account_id: OTHER,
                current_account_id: OTHER,
                current_status: 'in_transit',
                route_chain: { hops: [
                    { index: 0, type: 'location', location_id: 'loc0', status: 'pending' },
                    { index: 1, type: 'account', account_id: ACTIVE, status: 'pending' },
                ] },
            }),
        ]);
        const result = await getLogisticsWorkspace(buildContext());
        expect(result.buckets.incoming.map((r) => r.id)).toEqual(['WU']);
        expect(result.buckets.incoming[0].queue_state.key).toBe('waiting_upstream');
    });

    it('unfinished active account hop, already received, no earlier unresolved -> incoming on_the_way', async () => {
        installFixtures([
            makeShipment({
                _id: 'OTW',
                origin_account_id: OTHER,
                current_account_id: OTHER,
                current_status: 'in_transit',
                route_chain: { hops: [
                    { index: 0, type: 'account', account_id: ACTIVE, status: 'active', received_at: new Date('2026-02-01T00:00:00Z') },
                ] },
            }),
        ]);
        const result = await getLogisticsWorkspace(buildContext());
        expect(result.buckets.incoming.map((r) => r.id)).toEqual(['OTW']);
        expect(result.buckets.incoming[0].queue_state.key).toBe('on_the_way');
    });
});

describe('getLogisticsWorkspace — attention (receipt_pending)', () => {
    it('unconfirmed inbound receipt sets attention even when the bucket is last_mile', async () => {
        installFixtures([
            makeShipment({
                _id: 'RP_LM',
                origin_account_id: OTHER,
                current_account_id: OTHER,
                current_status: 'ready_for_pickup',
                delivery_type: 'collection_location',
                route_chain: { hops: [
                    { index: 0, type: 'account', account_id: ACTIVE, status: 'active', received_at: null },
                ] },
            }),
        ]);
        const result = await getLogisticsWorkspace(buildContext());
        // last_mile wins over incoming; the row is NOT pushed back to incoming.
        expect(result.buckets.last_mile.map((r) => r.id)).toEqual(['RP_LM']);
        expect(result.buckets.incoming).toEqual([]);
        const row = result.buckets.last_mile[0];
        expect(row.queue_state.key).toBe('ready_for_collection');
        expect(row.attention).toEqual({
            key: 'receipt_pending',
            label: mapReadableMessage(messageKeys.shipmentWorkspace.attentionReceiptPending, 'en'),
        });
    });

    it('attention is null when there is no unconfirmed inbound receipt', async () => {
        installFixtures([
            makeShipment({ _id: 'NOATT', current_account_id: ACTIVE, current_status: 'in_transit', current_holder: { holder_type: 'account', account_id: { _id: ACTIVE, name: 'Us' } } }),
        ]);
        const result = await getLogisticsWorkspace(buildContext());
        expect(result.buckets.at_facility[0].attention).toBeNull();
    });
});

describe('getLogisticsWorkspace — row shape, redaction, task', () => {
    function richShipment() {
        return makeShipment({
            _id: 'ROW1',
            current_account_id: ACTIVE,
            current_status: 'in_transit',
            current_holder: { holder_type: 'account', account_id: { _id: OTHER, name: 'Carrier Co' } },
            from_city_id: { _id: 'cityF', name: 'Aleppo', name_ar: 'حلب' },
            to_city_id: { _id: 'cityT', name: 'Damascus', name_ar: 'دمشق' },
            sender: { name: 'Send Person', company_name: null, phone: '+963900000000' },
            recipient: { name: 'Recv Person', company_name: 'Recv Biz', phone: '+963900000001' },
            created_at: new Date('2026-03-01T00:00:00Z'),
            last_event_at: new Date('2026-03-05T00:00:00Z'),
        });
    }

    it('emits exactly the contract shape with task always null', async () => {
        installFixtures([richShipment()]);
        const result = await getLogisticsWorkspace(buildContext());
        const row = result.buckets.at_facility[0];

        expect(Object.keys(row).sort()).toEqual(
            ['attention', 'bucket', 'display', 'id', 'package_count', 'queue_state', 'task', 'timestamps', 'tracking_id'].sort()
        );
        expect(Object.keys(row.display).sort()).toEqual(
            ['current_holder', 'customer', 'destination_city', 'driver', 'next_target', 'route'].sort()
        );
        expect(Object.keys(row.timestamps).sort()).toEqual(
            ['created_at', 'last_event_at', 'queue_since'].sort()
        );

        expect(row.task).toBeNull();
        expect(row.id).toBe('ROW1');
        expect(row.tracking_id).toBe('ROW1-trk');
        expect(row.package_count).toBe(1);
        expect(row.display.customer).toEqual({ label: 'Recv Biz', kind: 'business' });
        expect(row.display.route.from_city).toEqual({ id: 'cityF', label: 'Aleppo' });
        expect(row.display.route.to_city).toEqual({ id: 'cityT', label: 'Damascus' });
        expect(row.display.destination_city).toEqual({ id: 'cityT', label: 'Damascus' });
        expect(row.display.current_holder).toEqual({ kind_key: 'account', label: 'Carrier Co' });
        expect(row.display.next_target).toBeNull();
        expect(row.display.driver).toBeNull();
        expect(row.timestamps.queue_since).toEqual(new Date('2026-03-05T00:00:00Z'));
    });

    it('every emitted row across buckets has task: null', async () => {
        installFixtures([
            makeShipment({ _id: 'A', origin_account_id: ACTIVE, current_status: 'delivered' }),
            makeShipment({ _id: 'B', current_account_id: ACTIVE, current_status: 'out_for_delivery', current_holder: { holder_type: 'driver', user_id: { first_name: 'D', last_name: 'R' } } }),
            makeShipment({ _id: 'C', current_account_id: ACTIVE, current_status: 'in_transit', current_holder: { holder_type: 'account', account_id: { _id: ACTIVE, name: 'Us' } } }),
            makeShipment({ _id: 'E', origin_account_id: OTHER, current_account_id: OTHER, current_status: 'in_transit', route_chain: { hops: [{ index: 0, type: 'account', account_id: ACTIVE, status: 'pending' }] } }),
        ]);
        const result = await getLogisticsWorkspace(buildContext());
        const rows = allRows(result);
        expect(rows).toHaveLength(4);
        expect(rows.every((r) => r.task === null)).toBe(true);
    });

    it('serialized rows do not leak raw projection / route-chain / id internals', async () => {
        installFixtures([richShipment()]);
        const result = await getLogisticsWorkspace(buildContext());
        const row = result.buckets.at_facility[0];

        // No raw projection / routing keys on the row itself.
        for (const forbidden of ['origin_account_id', 'current_account_id', 'current_holder', 'route_chain', 'sender', 'recipient', 'events']) {
            expect(row).not.toHaveProperty(forbidden);
        }
        // display.current_holder is the SAFE shape ({ kind_key, label }) —
        // it must exist but must never carry raw account/user/location/
        // partner ids.
        expect(Object.keys(row.display.current_holder).sort()).toEqual(['kind_key', 'label']);
        for (const rawId of ['account_id', 'user_id', 'location_id', 'partner_id']) {
            expect(row.display.current_holder).not.toHaveProperty(rawId);
            expect(row.display).not.toHaveProperty(rawId);
            expect(row).not.toHaveProperty(rawId);
        }

        const serialized = JSON.stringify(row);
        // Raw account / holder ids must never appear in the emitted row.
        expect(serialized).not.toContain(OTHER);
        expect(serialized).not.toContain(ACTIVE);
        expect(serialized).not.toContain('route_chain');
        expect(serialized).not.toContain('origin_account_id');
        expect(serialized).not.toContain('current_account_id');
    });
});

describe('getLogisticsWorkspace — Translation Ownership (backend EN/AR labels)', () => {
    function labelFixtures() {
        return [
            makeShipment({ _id: 'C1', origin_account_id: ACTIVE, current_status: 'delivered' }),
            makeShipment({
                _id: 'L1',
                current_account_id: OTHER,
                current_status: 'ready_for_pickup',
                delivery_type: 'collection_location',
                route_chain: { hops: [{ index: 0, type: 'account', account_id: ACTIVE, status: 'active', received_at: null }] },
            }),
            makeShipment({ _id: 'A1', current_account_id: ACTIVE, current_status: 'in_transit', current_holder: { holder_type: 'account', account_id: { _id: ACTIVE, name: 'Us' } } }),
        ];
    }

    it('English bucket/state/attention labels resolve through the backend dictionary', async () => {
        installFixtures(labelFixtures());
        const result = await getLogisticsWorkspace(buildContext({ locale: 'en' }));

        const completed = result.buckets.completed[0];
        expect(completed.bucket).toEqual({ key: 'completed', label: mapReadableMessage(messageKeys.shipmentWorkspace.bucketCompleted, 'en') });
        expect(completed.queue_state).toEqual({ key: 'completed', label: mapReadableMessage(messageKeys.shipmentWorkspace.stateCompleted, 'en') });

        const lm = result.buckets.last_mile[0];
        expect(lm.bucket.label).toBe(mapReadableMessage(messageKeys.shipmentWorkspace.bucketLastMile, 'en'));
        expect(lm.queue_state.label).toBe(mapReadableMessage(messageKeys.shipmentWorkspace.stateReadyForCollection, 'en'));
        expect(lm.attention.label).toBe(mapReadableMessage(messageKeys.shipmentWorkspace.attentionReceiptPending, 'en'));
    });

    it('Arabic bucket/state/attention labels resolve through the backend dictionary and differ from English', async () => {
        installFixtures(labelFixtures());
        const result = await getLogisticsWorkspace(buildContext({ locale: 'ar' }));

        const lm = result.buckets.last_mile[0];
        expect(lm.bucket.label).toBe(mapReadableMessage(messageKeys.shipmentWorkspace.bucketLastMile, 'ar'));
        expect(lm.queue_state.label).toBe(mapReadableMessage(messageKeys.shipmentWorkspace.stateReadyForCollection, 'ar'));
        expect(lm.attention.label).toBe(mapReadableMessage(messageKeys.shipmentWorkspace.attentionReceiptPending, 'ar'));
        // Arabic must actually differ from English (not a fallback string).
        expect(lm.bucket.label).not.toBe(mapReadableMessage(messageKeys.shipmentWorkspace.bucketLastMile, 'en'));
        expect(lm.attention.label).not.toBe(mapReadableMessage(messageKeys.shipmentWorkspace.attentionReceiptPending, 'en'));
        // Keys are stable regardless of locale.
        expect(lm.bucket.key).toBe('last_mile');
        expect(lm.attention.key).toBe('receipt_pending');
    });

    it('city labels follow locale from data, not a catalogue', async () => {
        installFixtures([
            makeShipment({
                _id: 'CITY',
                current_account_id: ACTIVE,
                current_status: 'in_transit',
                current_holder: { holder_type: 'account', account_id: { _id: ACTIVE, name: 'Us' } },
                from_city_id: { _id: 'cF', name: 'Homs', name_ar: 'حمص' },
                to_city_id: { _id: 'cT', name: 'Latakia', name_ar: 'اللاذقية' },
            }),
        ]);
        const en = await getLogisticsWorkspace(buildContext({ locale: 'en' }));
        const ar = await getLogisticsWorkspace(buildContext({ locale: 'ar' }));
        expect(en.buckets.at_facility[0].display.route.to_city).toEqual({ id: 'cT', label: 'Latakia' });
        expect(ar.buckets.at_facility[0].display.route.to_city).toEqual({ id: 'cT', label: 'اللاذقية' });
    });
});
