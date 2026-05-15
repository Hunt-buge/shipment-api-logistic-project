// Logistics workspace read-model owner: fail-closed behavior, the stable
// empty envelope, and standing-scoped candidate parity with the shipments
// list query.
//
// Standing parity is proven through the REAL repository (`buildListQuery`)
// behind a mocked ShipmentsModel, so the workspace cannot drift from the
// canonical list visibility contract. The workspace must load exactly the
// origin / current / non-cancelled-account-hop set and must never use
// `current_holder.account_id` as standing or let client input widen scope.

jest.mock('../src/modules/shipments/shipments.model', () => ({
    find: jest.fn(),
    countDocuments: jest.fn(),
}));

const ShipmentsModel = require('../src/modules/shipments/shipments.model');
const shipmentsRepository = require('../src/modules/shipments/shipments.repository');
const { getLogisticsWorkspace } = require('../src/modules/shipments/workspace/shipments.workspace.logistics');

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
        origin_account_id: overrides.origin_account_id || OTHER,
        current_account_id: overrides.current_account_id || OTHER,
        route_chain: overrides.route_chain || { hops: [] },
        current_holder: overrides.current_holder || { holder_type: 'account', account_id: OTHER },
        ...overrides,
    };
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

    it('returns the five empty buckets and five zero counts for admin', async () => {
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

        // Workspace returns the empty envelope in this slice; standing is
        // observed on the canonical query it issues. Asserting the real
        // repository (the exact path the workspace calls) returns only the
        // standing set proves the workspace inherits list visibility and
        // that holder-only custody never grants standing.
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
                // Even if a caller smuggled extra context fields, the
                // workspace must not turn them into repository filters.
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
