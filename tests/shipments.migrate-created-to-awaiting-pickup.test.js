// Focused tests for the one-time Stage A cleanup script that converts
// pre-pickup shipments persisted as `current_status: 'created'` to the
// canonical first-mile operational status `awaiting_pickup`. The pure
// runner is exercised with an injected model so no real database is
// needed (no existing script-test uses a live DB).

const {
    EXPECTED_CONFIRMATION,
    runMigration,
} = require('../scripts/migrate-created-shipments-to-awaiting-pickup');

const silentLogger = { log: jest.fn() };

function buildModel({ created = 0, awaitingPickup = 0, modified = created } = {}) {
    const counts = { created, awaiting_pickup: awaitingPickup };
    return {
        countDocuments: jest.fn(async (filter) => {
            if (filter && filter.current_status === 'created') return counts.created;
            if (filter && filter.current_status === 'awaiting_pickup') return counts.awaiting_pickup;
            return 0;
        }),
        updateMany: jest.fn(async () => {
            counts.created = 0;
            counts.awaiting_pickup = awaitingPickup + modified;
            return { matchedCount: created, modifiedCount: modified };
        }),
    };
}

describe('migrate-created-shipments-to-awaiting-pickup — runner', () => {
    it('dry-run does not call updateMany and reports counts', async () => {
        const model = buildModel({ created: 3, awaitingPickup: 5 });

        const summary = await runMigration({ model, execute: false, logger: silentLogger });

        expect(model.updateMany).not.toHaveBeenCalled();
        expect(summary).toEqual(
            expect.objectContaining({
                execute: false,
                matched: 3,
                totalCreatedBefore: 3,
                totalAwaitingPickupBefore: 5,
                modified: 0,
            }),
        );
    });

    it('execute updates only { current_status: created } -> set only current_status: awaiting_pickup, without touching timestamps', async () => {
        const model = buildModel({ created: 4, awaitingPickup: 1, modified: 4 });

        const summary = await runMigration({ model, execute: true, confirmation: EXPECTED_CONFIRMATION, logger: silentLogger });

        expect(model.updateMany).toHaveBeenCalledTimes(1);
        expect(model.updateMany).toHaveBeenCalledWith(
            { current_status: 'created' },
            { $set: { current_status: 'awaiting_pickup' } },
            { timestamps: false },
        );
        expect(summary).toEqual(
            expect.objectContaining({ execute: true, matched: 4, modified: 4 }),
        );
    });

    it('fails closed when execute is requested without the exact confirmation', async () => {
        const model = buildModel({ created: 2 });

        await expect(
            runMigration({ model, execute: true, confirmation: 'wrong', logger: silentLogger }),
        ).rejects.toThrow(/confirmation/i);
        expect(model.updateMany).not.toHaveBeenCalled();
    });

    it('is idempotent: a no-match execute makes no changes and is safe', async () => {
        const model = buildModel({ created: 0, awaitingPickup: 9, modified: 0 });

        const summary = await runMigration({ model, execute: true, confirmation: EXPECTED_CONFIRMATION, logger: silentLogger });

        expect(summary.matched).toBe(0);
        expect(summary.modified).toBe(0);
        expect(model.updateMany).toHaveBeenCalledWith(
            { current_status: 'created' },
            { $set: { current_status: 'awaiting_pickup' } },
            { timestamps: false },
        );
        // Re-running finds zero `created` rows and stays safe.
        const second = await runMigration({ model, execute: true, confirmation: EXPECTED_CONFIRMATION, logger: silentLogger });
        expect(second.matched).toBe(0);
        expect(second.modified).toBe(0);
    });

    it('does not touch ready_for_pickup / ready_for_collection (filter is created-only)', async () => {
        const model = buildModel({ created: 1, modified: 1 });

        await runMigration({ model, execute: true, confirmation: EXPECTED_CONFIRMATION, logger: silentLogger });

        const [filter, update] = model.updateMany.mock.calls[0];
        expect(filter).toEqual({ current_status: 'created' });
        expect(JSON.stringify(update)).not.toMatch(/ready_for_pickup|ready_for_collection/);
    });
});
