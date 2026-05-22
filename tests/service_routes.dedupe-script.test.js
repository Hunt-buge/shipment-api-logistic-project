const fs = require('fs');
const path = require('path');

const {
    runDedupe,
    pickKeeper,
} = require('../scripts/dedupe-service-routes');
const computeRouteSignature = require('../src/modules/service_routes/service_routes.signature');

const ORIGIN = '507f1f77bcf86cd799430002';
const DEST = '507f1f77bcf86cd799430004';
const ACCOUNT_A = '507f1f77bcf86cd799430005';
const ACCOUNT_B = '507f1f77bcf86cd799430006';

// In-memory stand-in for a Mongo `db` handle. `runDedupe` only touches
// `db.collection(name)` with `find().toArray()`, `deleteMany`, and
// `updateOne`, so the fake implements exactly that surface.
function makeFakeDb(initialRoutes) {
    let docs = initialRoutes.map((route) => ({ ...route }));
    const collection = {
        find: () => ({
            toArray: async () => docs.map((doc) => ({ ...doc })),
        }),
        deleteMany: async (filter) => {
            const ids = filter._id.$in.map(String);
            const before = docs.length;
            docs = docs.filter((doc) => !ids.includes(String(doc._id)));
            return { deletedCount: before - docs.length };
        },
        updateOne: async (filter, update) => {
            const doc = docs.find((d) => String(d._id) === String(filter._id));
            if (doc) {
                Object.assign(doc, update.$set);
            }
            return { modifiedCount: doc ? 1 : 0 };
        },
    };
    return {
        db: { collection: () => collection },
        currentDocs: () => docs,
    };
}

function route(overrides) {
    return {
        _id: overrides._id,
        origin_location_id: ORIGIN,
        destination_city_id: DEST,
        hops: [{ index: 0, type: 'account', account_id: ACCOUNT_A }],
        is_active: true,
        created_at: '2026-01-01T00:00:00Z',
        ...overrides,
    };
}

const silentLogger = { log: () => {} };

describe('dedupe-service-routes script', () => {
    it('dry-run reports duplicate groups without deleting anything', async () => {
        const { db, currentDocs } = makeFakeDb([
            route({ _id: 'a', created_at: '2026-01-01T00:00:00Z' }),
            route({ _id: 'b', created_at: '2026-02-01T00:00:00Z' }),
        ]);

        const result = await runDedupe({ db, apply: false, logger: silentLogger });

        expect(result.apply).toBe(false);
        expect(result.duplicateGroups).toHaveLength(1);
        expect(result.removedIds).toHaveLength(1);
        // Nothing was actually deleted in dry-run.
        expect(currentDocs()).toHaveLength(2);
    });

    it('apply mode removes duplicates and backfills the keeper signature', async () => {
        const { db, currentDocs } = makeFakeDb([
            route({ _id: 'a', created_at: '2026-01-01T00:00:00Z' }),
            route({ _id: 'b', created_at: '2026-02-01T00:00:00Z' }),
        ]);

        const result = await runDedupe({ db, apply: true, logger: silentLogger });

        expect(result.apply).toBe(true);
        expect(result.removedIds.map(String)).toEqual(['b']);
        const remaining = currentDocs();
        expect(remaining).toHaveLength(1);
        expect(String(remaining[0]._id)).toBe('a');
        expect(remaining[0].route_signature).toBe(
            computeRouteSignature({
                origin_location_id: ORIGIN,
                destination_city_id: DEST,
                hops: [{ index: 0, type: 'account', account_id: ACCOUNT_A }],
            })
        );
    });

    it('keeps the oldest active route in a mixed active/inactive duplicate group', async () => {
        const { db, currentDocs } = makeFakeDb([
            route({ _id: 'old-inactive', is_active: false, created_at: '2026-01-01T00:00:00Z' }),
            route({ _id: 'mid-active', is_active: true, created_at: '2026-02-01T00:00:00Z' }),
            route({ _id: 'new-active', is_active: true, created_at: '2026-03-01T00:00:00Z' }),
        ]);

        const result = await runDedupe({ db, apply: true, logger: silentLogger });

        expect(result.duplicateGroups).toHaveLength(1);
        expect(String(result.duplicateGroups[0].keeperId)).toBe('mid-active');
        expect(currentDocs().map((d) => String(d._id))).toEqual(['mid-active']);
    });

    it('keeps the oldest inactive route when a duplicate group has no active route', async () => {
        const { db, currentDocs } = makeFakeDb([
            route({ _id: 'newer-inactive', is_active: false, created_at: '2026-05-01T00:00:00Z' }),
            route({ _id: 'older-inactive', is_active: false, created_at: '2026-01-01T00:00:00Z' }),
        ]);

        await runDedupe({ db, apply: true, logger: silentLogger });

        expect(currentDocs().map((d) => String(d._id))).toEqual(['older-inactive']);
    });

    it('backfills unique-signature routes without deleting them', async () => {
        const { db, currentDocs } = makeFakeDb([
            route({ _id: 'solo-a', hops: [{ index: 0, type: 'account', account_id: ACCOUNT_A }] }),
            route({ _id: 'solo-b', hops: [{ index: 0, type: 'account', account_id: ACCOUNT_B }] }),
        ]);

        const result = await runDedupe({ db, apply: true, logger: silentLogger });

        expect(result.removedIds).toHaveLength(0);
        expect(result.duplicateGroups).toHaveLength(0);
        expect(result.backfilledIds.map(String).sort()).toEqual(['solo-a', 'solo-b']);
        const remaining = currentDocs();
        expect(remaining).toHaveLength(2);
        for (const doc of remaining) {
            expect(typeof doc.route_signature).toBe('string');
            expect(doc.route_signature.length).toBeGreaterThan(0);
        }
    });

    it('does not re-backfill a route that already carries the correct signature', async () => {
        const signature = computeRouteSignature({
            origin_location_id: ORIGIN,
            destination_city_id: DEST,
            hops: [{ index: 0, type: 'account', account_id: ACCOUNT_A }],
        });
        const { db } = makeFakeDb([
            route({ _id: 'already-signed', route_signature: signature }),
        ]);

        const result = await runDedupe({ db, apply: true, logger: silentLogger });

        expect(result.backfilledIds).toHaveLength(0);
    });

    it('pickKeeper prefers the oldest active route over any inactive route', () => {
        const keeper = pickKeeper([
            { _id: 'inactive', is_active: false, created_at: '2020-01-01T00:00:00Z' },
            { _id: 'active', is_active: true, created_at: '2026-01-01T00:00:00Z' },
        ]);
        expect(String(keeper._id)).toBe('active');
    });

    it('computes route identity through the shared signature helper, not a local reimplementation', () => {
        const source = fs.readFileSync(
            path.join(__dirname, '..', 'scripts', 'dedupe-service-routes.js'),
            'utf8'
        );
        expect(source).toMatch(/require\(['"][^'"]*service_routes\.signature['"]\)/);
        // No second definition of the signature algorithm in the script.
        expect(source).not.toMatch(/function\s+computeRouteSignature/);
    });

    it('dry-run fails closed on an invalid persisted row and changes nothing', async () => {
        const { db, currentDocs } = makeFakeDb([
            route({ _id: 'good' }),
            // Malformed persisted hop: account hop with no account_id.
            route({ _id: 'bad', hops: [{ index: 0, type: 'account' }] }),
        ]);

        const result = await runDedupe({ db, apply: false, logger: silentLogger });

        expect(result.failed).toBe(true);
        expect(result.invalidRows.map((r) => String(r.routeId))).toContain('bad');
        expect(result.removedIds).toHaveLength(0);
        expect(result.backfilledIds).toHaveLength(0);
        expect(currentDocs()).toHaveLength(2);
    });

    it('apply mode stops before any delete or backfill when an invalid row exists', async () => {
        const { db, currentDocs } = makeFakeDb([
            route({ _id: 'dup-a', created_at: '2026-01-01T00:00:00Z' }),
            route({ _id: 'dup-b', created_at: '2026-02-01T00:00:00Z' }),
            // Malformed persisted hop: partner hop with no partner_id.
            route({ _id: 'bad', hops: [{ index: 0, type: 'partner' }] }),
        ]);

        const result = await runDedupe({ db, apply: true, logger: silentLogger });

        expect(result.failed).toBe(true);
        expect(result.invalidRows.map((r) => String(r.routeId))).toEqual(['bad']);
        // The valid duplicate pair is NOT collapsed and nothing is
        // backfilled — the run aborts before any write.
        expect(currentDocs()).toHaveLength(3);
        for (const doc of currentDocs()) {
            expect(doc.route_signature).toBeUndefined();
        }
    });

    it('does not group invalid rows together by an empty-token signature', async () => {
        const { db } = makeFakeDb([
            route({ _id: 'bad-1', hops: [{ index: 0, type: 'account' }] }),
            route({ _id: 'bad-2', hops: [{ index: 0, type: 'partner' }] }),
        ]);

        const result = await runDedupe({ db, apply: false, logger: silentLogger });

        expect(result.failed).toBe(true);
        expect(result.invalidRows.map((r) => String(r.routeId)).sort()).toEqual([
            'bad-1',
            'bad-2',
        ]);
        expect(result.duplicateGroups).toHaveLength(0);
        expect(result.removedIds).toHaveLength(0);
    });

    it('reports a reason for each invalid row', async () => {
        const { db } = makeFakeDb([
            route({ _id: 'bad', hops: [{ index: 0, type: 'account' }] }),
        ]);

        const result = await runDedupe({ db, apply: false, logger: silentLogger });

        expect(result.invalidRows).toHaveLength(1);
        expect(typeof result.invalidRows[0].reason).toBe('string');
        expect(result.invalidRows[0].reason.length).toBeGreaterThan(0);
    });

    it('dry-run fails closed on a duplicate-index persisted row and changes nothing', async () => {
        const { db, currentDocs } = makeFakeDb([
            route({ _id: 'dup-a', created_at: '2026-01-01T00:00:00Z' }),
            route({ _id: 'dup-b', created_at: '2026-02-01T00:00:00Z' }),
            route({
                _id: 'bad-index',
                hops: [
                    { index: 0, type: 'account', account_id: ACCOUNT_A },
                    { index: 0, type: 'account', account_id: ACCOUNT_B },
                ],
            }),
        ]);

        const result = await runDedupe({ db, apply: false, logger: silentLogger });

        expect(result.failed).toBe(true);
        expect(result.invalidRows.map((r) => String(r.routeId))).toEqual(['bad-index']);
        expect(result.duplicateGroups).toHaveLength(0);
        expect(result.removedIds).toHaveLength(0);
        expect(result.backfilledIds).toHaveLength(0);
        expect(currentDocs()).toHaveLength(3);
    });

    it('apply mode fails closed on a gapped-index persisted row and performs zero update or delete', async () => {
        const { db, currentDocs } = makeFakeDb([
            route({ _id: 'dup-a', created_at: '2026-01-01T00:00:00Z' }),
            route({ _id: 'dup-b', created_at: '2026-02-01T00:00:00Z' }),
            route({
                _id: 'bad-index',
                hops: [
                    { index: 0, type: 'account', account_id: ACCOUNT_A },
                    { index: 2, type: 'account', account_id: ACCOUNT_B },
                ],
            }),
        ]);

        const result = await runDedupe({ db, apply: true, logger: silentLogger });

        expect(result.failed).toBe(true);
        expect(result.invalidRows.map((r) => String(r.routeId))).toEqual(['bad-index']);
        expect(currentDocs()).toHaveLength(3);
        for (const doc of currentDocs()) {
            expect(doc.route_signature).toBeUndefined();
        }
    });

    it('does not group duplicate/gapped-index invalid rows together', async () => {
        const { db } = makeFakeDb([
            route({
                _id: 'dup-index',
                hops: [
                    { index: 0, type: 'account', account_id: ACCOUNT_A },
                    { index: 0, type: 'account', account_id: ACCOUNT_B },
                ],
            }),
            route({
                _id: 'gap-index',
                hops: [
                    { index: 0, type: 'account', account_id: ACCOUNT_A },
                    { index: 2, type: 'account', account_id: ACCOUNT_B },
                ],
            }),
        ]);

        const result = await runDedupe({ db, apply: false, logger: silentLogger });

        expect(result.failed).toBe(true);
        expect(result.invalidRows.map((r) => String(r.routeId)).sort()).toEqual([
            'dup-index',
            'gap-index',
        ]);
        expect(result.duplicateGroups).toHaveLength(0);
        for (const invalid of result.invalidRows) {
            expect(typeof invalid.reason).toBe('string');
            expect(invalid.reason.length).toBeGreaterThan(0);
        }
    });
});
