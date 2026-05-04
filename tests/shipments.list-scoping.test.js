const { buildListQuery } = require('../src/modules/shipments/shipments.repository');

const ACTIVE_ACCOUNT = '507f1f77bcf86cd799439101';
const OTHER_ACCOUNT = '507f1f77bcf86cd799439999';

// Phase 2 visibility scope: origin_account_id, current_account_id, or any
// non-cancelled route_chain.hops account. partner_id never grants standing.
function visibilityOrFor(accountId) {
    return [
        { origin_account_id: accountId },
        { current_account_id: accountId },
        {
            'route_chain.hops': {
                $elemMatch: {
                    account_id: accountId,
                    status: { $ne: 'cancelled' },
                },
            },
        },
    ];
}

describe('buildListQuery — account-standing visibility scoping', () => {
    it('refuses to build a query without visibility_account_id (fail-closed)', () => {
        expect(() => buildListQuery({})).toThrow(/visibility_account_id is required/);
        expect(() => buildListQuery({ to_city_id: 'whatever' })).toThrow(/visibility_account_id is required/);
    });

    it('applies a top-level $or matching origin/current/non-cancelled route_chain hop for the active account', () => {
        const query = buildListQuery({ visibility_account_id: ACTIVE_ACCOUNT });
        expect(query.$or).toEqual(visibilityOrFor(ACTIVE_ACCOUNT));
        // No leftover $and when there is no search.
        expect(query.$and).toBeUndefined();
    });

    it('does NOT include current_holder.account_id, partner_id, or planned_account_id in the visibility set', () => {
        const query = buildListQuery({ visibility_account_id: ACTIVE_ACCOUNT });
        const visibilityKeys = query.$or.map((clause) => Object.keys(clause)[0]);
        expect(visibilityKeys).toEqual([
            'origin_account_id',
            'current_account_id',
            'route_chain.hops',
        ]);
        expect(visibilityKeys).not.toContain('current_holder.account_id');
        expect(visibilityKeys).not.toContain('partner_id');
        expect(visibilityKeys).not.toContain('planned_account_id');
    });

    it('matches route_chain hops via $elemMatch so account_id and status apply to the SAME hop', () => {
        const query = buildListQuery({ visibility_account_id: ACTIVE_ACCOUNT });
        const hopClause = query.$or.find((clause) => 'route_chain.hops' in clause);
        expect(hopClause).toBeTruthy();
        expect(hopClause['route_chain.hops']).toEqual({
            $elemMatch: {
                account_id: ACTIVE_ACCOUNT,
                status: { $ne: 'cancelled' },
            },
        });
    });

    describe('combining with existing exact filters', () => {
        it('applies status, to_city_id, fulfillment_type alongside the visibility scope (narrowing only)', () => {
            const query = buildListQuery({
                visibility_account_id: ACTIVE_ACCOUNT,
                current_status: 'in_transit',
                to_city_id: '507f1f77bcf86cd799439021',
                fulfillment_type: 'network',
            });
            expect(query.current_status).toBe('in_transit');
            expect(query.to_city_id).toBe('507f1f77bcf86cd799439021');
            expect(query.fulfillment_type).toBe('network');
            // Visibility still enforced.
            expect(query.$or).toEqual(visibilityOrFor(ACTIVE_ACCOUNT));
        });

        it('expands a comma-separated current_status into $in while keeping visibility scope', () => {
            const query = buildListQuery({
                visibility_account_id: ACTIVE_ACCOUNT,
                current_status: 'created,awaiting_pickup',
            });
            expect(query.current_status).toEqual({ $in: ['created', 'awaiting_pickup'] });
            expect(query.$or).toEqual(visibilityOrFor(ACTIVE_ACCOUNT));
        });

        it('lets a client-supplied origin_account_id only narrow inside the scope, never broaden', () => {
            // Even if a client tries to filter by some other account id,
            // the visibility $or still constrains the result set. The two
            // conditions intersect — they cannot widen scope.
            const query = buildListQuery({
                visibility_account_id: ACTIVE_ACCOUNT,
                origin_account_id: OTHER_ACCOUNT,
            });
            expect(query.origin_account_id).toBe(OTHER_ACCOUNT);
            expect(query.$or).toEqual(visibilityOrFor(ACTIVE_ACCOUNT));
        });
    });

    describe('combining with search $or', () => {
        it('uses $and with two $or clauses when search is present, never overwriting visibility', () => {
            const query = buildListQuery({
                visibility_account_id: ACTIVE_ACCOUNT,
                q: 'Layla',
            });
            expect(query.$or).toBeUndefined();
            expect(Array.isArray(query.$and)).toBe(true);
            expect(query.$and).toHaveLength(2);
            // First clause is visibility.
            expect(query.$and[0].$or).toEqual(visibilityOrFor(ACTIVE_ACCOUNT));
            // Second clause is the search OR (name match for letter input).
            const searchFields = query.$and[1].$or.map((clause) => Object.keys(clause)[0]);
            expect(searchFields).toEqual(['sender.name', 'recipient.name']);
        });

        it('combines a numeric search with visibility via $and', () => {
            const query = buildListQuery({
                visibility_account_id: ACTIVE_ACCOUNT,
                q: '5878',
            });
            expect(query.$and).toHaveLength(2);
            expect(query.$and[0].$or).toEqual(visibilityOrFor(ACTIVE_ACCOUNT));
            const searchFields = query.$and[1].$or.map((clause) => Object.keys(clause)[0]);
            expect(searchFields).toEqual(['sender.phone', 'recipient.phone', 'tracking_id']);
        });

        it('falls back to plain visibility $or when search input is below the digit threshold', () => {
            const query = buildListQuery({
                visibility_account_id: ACTIVE_ACCOUNT,
                q: '12',
            });
            // No search clause was generated — visibility stays as a single
            // $or, not wrapped in $and.
            expect(query.$or).toEqual(visibilityOrFor(ACTIVE_ACCOUNT));
            expect(query.$and).toBeUndefined();
        });
    });

    it('still applies all current_holder.* filters alongside visibility scope', () => {
        const query = buildListQuery({
            visibility_account_id: ACTIVE_ACCOUNT,
            current_holder_type: 'location',
            current_holder_account_id: OTHER_ACCOUNT,
            current_holder_location_id: '507f1f77bcf86cd799439024',
        });
        expect(query['current_holder.holder_type']).toBe('location');
        expect(query['current_holder.account_id']).toBe(OTHER_ACCOUNT);
        expect(query['current_holder.location_id']).toBe('507f1f77bcf86cd799439024');
        expect(query.$or).toEqual(visibilityOrFor(ACTIVE_ACCOUNT));
    });
});
