// Focused tests for the one-time cleanup script that converts last-mile
// shipments persisted as `current_status: 'ready_for_pickup'` to the
// canonical persisted status `ready_for_collection`. The pure runner is
// exercised with an injected model so no real database is needed.

const {
    EXPECTED_CONFIRMATION,
    runMigration,
} = require('../scripts/migrate-ready-for-pickup-to-ready-for-collection');

const silentLogger = { log: jest.fn() };

function buildModel({ readyForPickup = 0, readyForCollection = 0, modified = readyForPickup } = {}) {
    const counts = { ready_for_pickup: readyForPickup, ready_for_collection: readyForCollection };
    return {
        countDocuments: jest.fn(async (filter) => {
            if (filter && filter.current_status === 'ready_for_pickup') return counts.ready_for_pickup;
            if (filter && filter.current_status === 'ready_for_collection') return counts.ready_for_collection;
            return 0;
        }),
        updateMany: jest.fn(async () => {
            counts.ready_for_pickup = 0;
            counts.ready_for_collection = readyForCollection + modified;
            return { matchedCount: readyForPickup, modifiedCount: modified };
        }),
    };
}

describe('migrate-ready-for-pickup-to-ready-for-collection — runner', () => {
    it('dry-run does not call updateMany and reports counts', async () => {
        const model = buildModel({ readyForPickup: 3, readyForCollection: 5 });

        const summary = await runMigration({ model, execute: false, logger: silentLogger });

        expect(model.updateMany).not.toHaveBeenCalled();
        expect(summary).toEqual(
            expect.objectContaining({
                execute: false,
                matched: 3,
                totalReadyForPickupBefore: 3,
                totalReadyForCollectionBefore: 5,
                modified: 0,
            }),
        );
    });

    it('execute updates only { current_status: ready_for_pickup } -> set only current_status: ready_for_collection, without touching timestamps', async () => {
        const model = buildModel({ readyForPickup: 4, readyForCollection: 1, modified: 4 });

        const summary = await runMigration({
            model,
            execute: true,
            confirmation: EXPECTED_CONFIRMATION,
            logger: silentLogger,
        });

        expect(model.updateMany).toHaveBeenCalledTimes(1);
        expect(model.updateMany).toHaveBeenCalledWith(
            { current_status: 'ready_for_pickup' },
            { $set: { current_status: 'ready_for_collection' } },
            { timestamps: false },
        );
        expect(summary).toEqual(
            expect.objectContaining({ execute: true, matched: 4, modified: 4 }),
        );
    });

    it('fails closed when execute is requested without the exact confirmation', async () => {
        const model = buildModel({ readyForPickup: 2 });

        await expect(
            runMigration({ model, execute: true, confirmation: 'wrong', logger: silentLogger }),
        ).rejects.toThrow(/confirmation/i);
        expect(model.updateMany).not.toHaveBeenCalled();
    });

    it('is idempotent: a no-match execute makes no changes and a second run stays safe', async () => {
        const model = buildModel({ readyForPickup: 0, readyForCollection: 9, modified: 0 });

        const summary = await runMigration({
            model,
            execute: true,
            confirmation: EXPECTED_CONFIRMATION,
            logger: silentLogger,
        });

        expect(summary.matched).toBe(0);
        expect(summary.modified).toBe(0);
        const second = await runMigration({
            model,
            execute: true,
            confirmation: EXPECTED_CONFIRMATION,
            logger: silentLogger,
        });
        expect(second.matched).toBe(0);
        expect(second.modified).toBe(0);
    });

    it('update document never writes the old ready_for_pickup value and touches no event/timestamp fields', async () => {
        const model = buildModel({ readyForPickup: 1, modified: 1 });

        await runMigration({ model, execute: true, confirmation: EXPECTED_CONFIRMATION, logger: silentLogger });

        const [filter, update, options] = model.updateMany.mock.calls[0];
        expect(filter).toEqual({ current_status: 'ready_for_pickup' });
        expect(update).toEqual({ $set: { current_status: 'ready_for_collection' } });
        const serialized = JSON.stringify(update);
        expect(serialized).not.toMatch(/ready_for_pickup/);
        expect(serialized).not.toMatch(/created_at|updated_at|last_event_at|events?/);
        expect(options).toEqual({ timestamps: false });
    });
});
