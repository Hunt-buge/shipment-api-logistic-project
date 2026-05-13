// Result-level visibility tests for the shipments list repository.
//
// The companion `shipments.list-scoping.test.js` proves the SHAPE of the
// Mongo query produced by `buildListQuery`. This file proves the SEMANTIC
// outcome: that running the produced query against a representative
// fixture set actually returns the right shipments and the right total
// count. If the query shape were ever subtly wrong (e.g. visibility OR
// accidentally moved into a position where search OR widens scope), the
// tests below would fail because the simulator interprets `$and` / `$or`
// faithfully.
//
// Phase 2/3: visibility scope is origin_account_id, current_account_id,
// or any non-cancelled `route_chain.hops` account. partner_id never
// grants standing.

jest.mock('../src/modules/shipments/shipments.model', () => ({
    find: jest.fn(),
    countDocuments: jest.fn(),
}));

const ShipmentsModel = require('../src/modules/shipments/shipments.model');
const shipmentsRepository = require('../src/modules/shipments/shipments.repository');

const ACTIVE = 'acct_active';
const OTHER  = 'acct_other';
const THIRD  = 'acct_third';

function makeShipment(overrides) {
    return {
        _id: overrides._id,
        tracking_id: overrides.tracking_id || `${overrides._id}-tracking`,
        package_count: 1,
        current_status: overrides.current_status || 'created',
        origin_account_id: overrides.origin_account_id || OTHER,
        current_account_id: overrides.current_account_id || OTHER,
        // Phase 2: routing fields.
        route_chain: overrides.route_chain || { hops: [] },
        partner_id: overrides.partner_id ?? null,
        from_city_id: overrides.from_city_id || 'city_x',
        to_city_id: overrides.to_city_id || 'city_y',
        sender: overrides.sender || { name: 'Default Sender', phone: '+963900000000' },
        recipient: overrides.recipient || { name: 'Default Recipient', phone: '+963900000001' },
        current_holder: overrides.current_holder || { holder_type: 'account', account_id: OTHER },
        last_event_at: overrides.last_event_at || null,
        created_at: overrides.created_at || new Date('2026-01-01T00:00:00Z'),
        ...overrides,
    };
}

// Convenience: build a hop-bearing route_chain visibility fixture.
function withHops(hops) {
    return { route_chain: { hops } };
}

// --- Minimal Mongo query interpreter -----------------------------------
//
// Supports the operators actually used by buildListQuery / buildSearchOrClauses:
//   $or, $and  (recursive)
//   $in        (array containment)
//   $ne        (inequality, used for has_active_assignment + hop status)
//   $elemMatch (used for route_chain.hops visibility — match the SAME hop
//               element, not "some hop matches account_id and some other hop
//               matches non-cancelled status")
//   RegExp values (for partial sender/recipient/phone/tracking matches)
//   nested dotted paths (e.g. current_holder.holder_type)
//   plain equality (string-vs-string with cast)
//
function getNested(doc, path) {
    return path.split('.').reduce((cur, key) => (cur != null ? cur[key] : undefined), doc);
}

function matchSubdoc(subdoc, criteria) {
    return Object.entries(criteria).every(([key, value]) => matchValue(subdoc[key], value));
}

function matchValue(actual, expected) {
    if (expected instanceof RegExp) {
        return typeof actual === 'string' && expected.test(actual);
    }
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

function applyQuery(query, fixtures) {
    return fixtures.filter((doc) => matchDoc(doc, query));
}

// Wire ShipmentsModel.find / .countDocuments so they actually filter the
// supplied fixtures using the query produced by buildListQuery. The chain
// must mirror the real repository call: .sort().skip().limit().populate()*.lean()
function installFixtures(fixtures) {
    ShipmentsModel.find.mockImplementation((query) => {
        const matched = applyQuery(query, fixtures);
        const chain = {
            _skip: 0,
            _limit: undefined,
            sort() { return chain; },
            skip(n) { chain._skip = n; return chain; },
            limit(n) { chain._limit = n; return chain; },
            populate() { return chain; },
            // The real repo calls .lean() last and awaits the chain.
            lean() {
                const start = chain._skip || 0;
                const end = chain._limit === undefined ? matched.length : start + chain._limit;
                return Promise.resolve(matched.slice(start, end));
            },
        };
        return chain;
    });
    ShipmentsModel.countDocuments.mockImplementation((query) =>
        Promise.resolve(applyQuery(query, fixtures).length)
    );
}

describe('shipmentsRepository.listShipments — visibility scoping at the result level', () => {
    beforeEach(() => {
        jest.clearAllMocks();
    });

    describe('origin_account_id and current_account_id each grant visibility', () => {
        it('returns the shipment when active account matches origin_account_id only', async () => {
            installFixtures([
                makeShipment({ _id: 'A', origin_account_id: ACTIVE, current_account_id: OTHER }),
            ]);
            const { items, total } = await shipmentsRepository.listShipments({
                filters: { visibility_account_id: ACTIVE },
            });
            expect(items.map((row) => row._id)).toEqual(['A']);
            expect(total).toBe(1);
        });

        it('returns the shipment when active account matches current_account_id only', async () => {
            installFixtures([
                makeShipment({ _id: 'B', origin_account_id: OTHER, current_account_id: ACTIVE }),
            ]);
            const { items, total } = await shipmentsRepository.listShipments({
                filters: { visibility_account_id: ACTIVE },
            });
            expect(items.map((row) => row._id)).toEqual(['B']);
            expect(total).toBe(1);
        });
    });

    describe('non-cancelled route_chain hop accounts grant visibility', () => {
        it('returns the shipment when active account is a pending hop', async () => {
            installFixtures([
                makeShipment({
                    _id: 'PENDING_HOP',
                    origin_account_id: OTHER,
                    current_account_id: OTHER,
                    ...withHops([{ index: 0, type: 'account', account_id: ACTIVE, status: 'pending' }]),
                }),
            ]);
            const { items, total } = await shipmentsRepository.listShipments({
                filters: { visibility_account_id: ACTIVE },
            });
            expect(items.map((row) => row._id)).toEqual(['PENDING_HOP']);
            expect(total).toBe(1);
        });

        it('returns the shipment when active account is an active hop', async () => {
            installFixtures([
                makeShipment({
                    _id: 'ACTIVE_HOP',
                    origin_account_id: OTHER,
                    current_account_id: OTHER,
                    ...withHops([{ index: 0, type: 'account', account_id: ACTIVE, status: 'active' }]),
                }),
            ]);
            const { items, total } = await shipmentsRepository.listShipments({
                filters: { visibility_account_id: ACTIVE },
            });
            expect(items.map((row) => row._id)).toEqual(['ACTIVE_HOP']);
            expect(total).toBe(1);
        });

        it('returns the shipment when active account is a completed hop (route standing retained)', async () => {
            installFixtures([
                makeShipment({
                    _id: 'COMPLETED_HOP',
                    origin_account_id: OTHER,
                    current_account_id: OTHER,
                    ...withHops([{ index: 0, type: 'account', account_id: ACTIVE, status: 'completed' }]),
                }),
            ]);
            const { items, total } = await shipmentsRepository.listShipments({
                filters: { visibility_account_id: ACTIVE },
            });
            expect(items.map((row) => row._id)).toEqual(['COMPLETED_HOP']);
            expect(total).toBe(1);
        });

        it('hides the shipment when active account appears ONLY as a cancelled hop', async () => {
            installFixtures([
                makeShipment({
                    _id: 'CANCELLED_ONLY',
                    origin_account_id: OTHER,
                    current_account_id: OTHER,
                    ...withHops([{ index: 0, type: 'account', account_id: ACTIVE, status: 'cancelled' }]),
                }),
            ]);
            const { items, total } = await shipmentsRepository.listShipments({
                filters: { visibility_account_id: ACTIVE },
            });
            expect(items).toEqual([]);
            expect(total).toBe(0);
        });

        it('returns the shipment when active account has both a cancelled hop and a non-cancelled hop ($elemMatch ensures account_id+status apply to the SAME hop)', async () => {
            installFixtures([
                makeShipment({
                    _id: 'BOTH_HOPS',
                    origin_account_id: OTHER,
                    current_account_id: OTHER,
                    ...withHops([
                        { index: 0, type: 'account', account_id: ACTIVE, status: 'cancelled' },
                        { index: 1, type: 'account', account_id: ACTIVE, status: 'pending' },
                    ]),
                }),
            ]);
            const { items, total } = await shipmentsRepository.listShipments({
                filters: { visibility_account_id: ACTIVE },
            });
            expect(items.map((row) => row._id)).toEqual(['BOTH_HOPS']);
            expect(total).toBe(1);
        });

        it('hides the shipment when active account is the cancelled hop and ANOTHER account is the pending hop ($elemMatch ensures the SAME hop matches both criteria)', async () => {
            installFixtures([
                makeShipment({
                    _id: 'WRONG_HOP_PAIR',
                    origin_account_id: OTHER,
                    current_account_id: OTHER,
                    ...withHops([
                        { index: 0, type: 'account', account_id: ACTIVE, status: 'cancelled' },
                        { index: 1, type: 'account', account_id: OTHER,  status: 'pending' },
                    ]),
                }),
            ]);
            const { items, total } = await shipmentsRepository.listShipments({
                filters: { visibility_account_id: ACTIVE },
            });
            expect(items).toEqual([]);
            expect(total).toBe(0);
        });
    });

    describe('partner_id never grants visibility (local/off-platform)', () => {
        it('hides the shipment whose ONLY connection to the active account is partner_id', async () => {
            installFixtures([
                makeShipment({
                    _id: 'PARTNER_ONLY',
                    origin_account_id: OTHER,
                    current_account_id: OTHER,
                    partner_id: ACTIVE,
                }),
            ]);
            const { items, total } = await shipmentsRepository.listShipments({
                filters: { visibility_account_id: ACTIVE },
            });
            expect(items).toEqual([]);
            expect(total).toBe(0);
        });
    });

    describe('out-of-scope shipments must not surface', () => {
        it('hides a shipment when none of the visibility sources match', async () => {
            installFixtures([
                makeShipment({
                    _id: 'OUT',
                    origin_account_id: OTHER,
                    current_account_id: OTHER,
                    ...withHops([{ index: 0, type: 'account', account_id: OTHER, status: 'active' }]),
                }),
            ]);
            const { items, total } = await shipmentsRepository.listShipments({
                filters: { visibility_account_id: ACTIVE },
            });
            expect(items).toEqual([]);
            expect(total).toBe(0);
        });

        it('hides a shipment whose ONLY connection to the active account is current_holder.account_id', async () => {
            // The bug class this test prevents: silently treating "currently
            // holding custody" as visibility. Holder is an operational fact,
            // not a list standing — must not appear in the visibility OR.
            installFixtures([
                makeShipment({
                    _id: 'HOLDER_ONLY',
                    origin_account_id: OTHER,
                    current_account_id: OTHER,
                    current_holder: { holder_type: 'account', account_id: ACTIVE },
                }),
            ]);
            const { items, total } = await shipmentsRepository.listShipments({
                filters: { visibility_account_id: ACTIVE },
            });
            expect(items).toEqual([]);
            expect(total).toBe(0);
        });

        it('hides a shipment whose sender/recipient name matches the search but visibility does not', async () => {
            installFixtures([
                makeShipment({
                    _id: 'SEARCH_LEAK',
                    origin_account_id: OTHER,
                    current_account_id: OTHER,
                    sender: { name: 'Layla Aleppo', phone: '+963900000000' },
                    recipient: { name: 'Layla Damascus', phone: '+963900000001' },
                }),
                makeShipment({
                    _id: 'IN_SCOPE',
                    origin_account_id: ACTIVE,
                    sender: { name: 'Someone Else', phone: '+963900111222' },
                    recipient: { name: 'Other Person', phone: '+963900333444' },
                }),
            ]);
            const { items, total } = await shipmentsRepository.listShipments({
                filters: { visibility_account_id: ACTIVE, q: 'Layla' },
            });
            // The out-of-scope shipment matches the search but must be filtered
            // out by the visibility AND-clause.
            expect(items.map((row) => row._id)).toEqual([]);
            expect(total).toBe(0);
        });

        it('hides a shipment whose phone matches search but visibility does not', async () => {
            installFixtures([
                makeShipment({
                    _id: 'PHONE_LEAK',
                    origin_account_id: OTHER,
                    current_account_id: OTHER,
                    sender: { name: 'X', phone: '+963900555000' },
                    recipient: { name: 'Y', phone: '+963900555111' },
                }),
            ]);
            const { items, total } = await shipmentsRepository.listShipments({
                filters: { visibility_account_id: ACTIVE, q: '5550' },
            });
            expect(items).toEqual([]);
            expect(total).toBe(0);
        });

        it('hides a shipment whose current_status matches the lifecycle filter but visibility does not', async () => {
            installFixtures([
                makeShipment({
                    _id: 'STATUS_LEAK',
                    origin_account_id: OTHER,
                    current_account_id: OTHER,
                    current_status: 'in_transit',
                }),
                makeShipment({
                    _id: 'IN_SCOPE',
                    origin_account_id: ACTIVE,
                    current_status: 'in_transit',
                }),
            ]);
            const { items, total } = await shipmentsRepository.listShipments({
                filters: { visibility_account_id: ACTIVE, current_status: 'in_transit' },
            });
            expect(items.map((row) => row._id)).toEqual(['IN_SCOPE']);
            expect(total).toBe(1);
        });

        it('hides a shipment whose to_city_id matches the filter but visibility does not', async () => {
            installFixtures([
                makeShipment({
                    _id: 'CITY_LEAK',
                    origin_account_id: OTHER,
                    current_account_id: OTHER,
                    to_city_id: 'city_target',
                }),
                makeShipment({
                    _id: 'IN_SCOPE',
                    origin_account_id: OTHER,
                    current_account_id: OTHER,
                    ...withHops([{ index: 0, type: 'account', account_id: ACTIVE, status: 'pending' }]),
                    to_city_id: 'city_target',
                }),
            ]);
            const { items, total } = await shipmentsRepository.listShipments({
                filters: { visibility_account_id: ACTIVE, to_city_id: 'city_target' },
            });
            expect(items.map((row) => row._id)).toEqual(['IN_SCOPE']);
            expect(total).toBe(1);
        });
    });

    describe('total count is scoped the same way as returned items', () => {
        it('countDocuments excludes out-of-scope shipments — total reflects only scoped matches', async () => {
            installFixtures([
                makeShipment({ _id: 'IN_1', origin_account_id: ACTIVE }),
                makeShipment({ _id: 'IN_2', current_account_id: ACTIVE }),
                makeShipment({
                    _id: 'IN_3',
                    origin_account_id: OTHER,
                    current_account_id: OTHER,
                    ...withHops([{ index: 0, type: 'account', account_id: ACTIVE, status: 'pending' }]),
                }),
                // Out-of-scope shipments. Includes a holder-only,
                // partner_id-only, and cancelled-hop-only shipment to lock
                // in the negative cases.
                makeShipment({ _id: 'OUT_1', origin_account_id: OTHER, current_account_id: OTHER }),
                makeShipment({ _id: 'OUT_2', origin_account_id: OTHER, current_account_id: OTHER }),
                makeShipment({
                    _id: 'OUT_HOLDER',
                    origin_account_id: OTHER,
                    current_account_id: OTHER,
                    current_holder: { holder_type: 'account', account_id: ACTIVE },
                }),
                makeShipment({
                    _id: 'OUT_PARTNER',
                    origin_account_id: OTHER,
                    current_account_id: OTHER,
                    partner_id: ACTIVE,
                }),
                makeShipment({
                    _id: 'OUT_CANCELLED_HOP',
                    origin_account_id: OTHER,
                    current_account_id: OTHER,
                    ...withHops([{ index: 0, type: 'account', account_id: ACTIVE, status: 'cancelled' }]),
                }),
                makeShipment({ _id: 'OUT_3', origin_account_id: THIRD, current_account_id: THIRD }),
            ]);

            const { items, total } = await shipmentsRepository.listShipments({
                filters: { visibility_account_id: ACTIVE },
            });

            // 3 in-scope shipments returned, total reflects exactly 3.
            expect(items.map((row) => row._id).sort()).toEqual(['IN_1', 'IN_2', 'IN_3']);
            expect(total).toBe(3);
        });

        it('total is scoped even when search filter narrows the in-scope set further', async () => {
            installFixtures([
                makeShipment({
                    _id: 'IN_HIT',
                    origin_account_id: ACTIVE,
                    sender: { name: 'Layla', phone: '+963900111000' },
                }),
                makeShipment({
                    _id: 'IN_MISS',
                    origin_account_id: ACTIVE,
                    sender: { name: 'Other', phone: '+963900222000' },
                }),
                makeShipment({
                    _id: 'OUT_HIT',
                    origin_account_id: OTHER,
                    current_account_id: OTHER,
                    sender: { name: 'Layla', phone: '+963900333000' },
                }),
            ]);

            const { items, total } = await shipmentsRepository.listShipments({
                filters: { visibility_account_id: ACTIVE, q: 'Layla' },
            });

            expect(items.map((row) => row._id)).toEqual(['IN_HIT']);
            expect(total).toBe(1);
        });
    });

    describe('client-supplied account filters can only narrow inside scope', () => {
        it('a client-set origin_account_id pointing elsewhere cannot surface that shipment', async () => {
            installFixtures([
                makeShipment({
                    _id: 'TARGET',
                    origin_account_id: OTHER,
                    current_account_id: OTHER,
                }),
                makeShipment({
                    _id: 'IN_SCOPE',
                    origin_account_id: ACTIVE,
                }),
            ]);

            const { items, total } = await shipmentsRepository.listShipments({
                filters: {
                    visibility_account_id: ACTIVE,
                    origin_account_id: OTHER,
                },
            });

            // origin=OTHER AND (origin=ACTIVE OR current=ACTIVE OR non-cancelled hop=ACTIVE)
            // No shipment satisfies both → empty result, scoped total.
            expect(items).toEqual([]);
            expect(total).toBe(0);
        });

        it('a client-set origin_account_id pointing within the visibility scope still narrows correctly', async () => {
            installFixtures([
                makeShipment({
                    _id: 'BOTH_ACTIVE',
                    origin_account_id: ACTIVE,
                    current_account_id: ACTIVE,
                }),
                makeShipment({
                    _id: 'CURRENT_ONLY',
                    origin_account_id: OTHER,
                    current_account_id: ACTIVE,
                }),
            ]);

            const { items, total } = await shipmentsRepository.listShipments({
                filters: {
                    visibility_account_id: ACTIVE,
                    origin_account_id: ACTIVE,
                },
            });

            // Only the shipment whose origin is ACTIVE survives the AND.
            expect(items.map((row) => row._id)).toEqual(['BOTH_ACTIVE']);
            expect(total).toBe(1);
        });
    });
});
