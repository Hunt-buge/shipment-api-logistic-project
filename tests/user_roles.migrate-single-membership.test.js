const {
    runMigration,
    EXPECTED_CONFIRMATION,
    NEW_INDEX_NAME,
    NEW_INDEX_KEY,
    NEW_INDEX_PARTIAL_FILTER,
    OLD_INDEX_KEY,
    compareForSelection,
    indexMatchesOldUniqueRole,
    indexMatchesNewUniquePartial,
} = require('../scripts/migrate-user-roles-single-membership');

function clone(value) {
    return JSON.parse(JSON.stringify(value));
}

function rowsHaveMissingDeletedFlag(rows) {
    return rows.filter((r) => r.is_deleted === undefined || r.is_deleted === null);
}

function buildFakeModel(initialRows) {
    const rows = clone(initialRows);

    const matchesNonDeleted = (row) => row.is_deleted !== true;

    const find = jest.fn((filter) => {
        let view = rows;
        if (filter && filter.is_deleted && filter.is_deleted.$ne === true) {
            view = rows.filter(matchesNonDeleted);
        }
        return {
            lean: async () => clone(view),
        };
    });

    const countDocuments = jest.fn(async (filter) => {
        if (filter && filter.$or) {
            return rowsHaveMissingDeletedFlag(rows).length;
        }
        return rows.length;
    });

    const updateMany = jest.fn(async (filter, update) => {
        let modified = 0;
        if (filter && filter.$or) {
            for (const r of rows) {
                if (r.is_deleted === undefined || r.is_deleted === null) {
                    Object.assign(r, update.$set);
                    modified += 1;
                }
            }
        }
        return { modifiedCount: modified };
    });

    const updateOne = jest.fn(async (filter, update) => {
        const target = rows.find((r) => String(r._id) === String(filter._id));
        if (target && update && update.$set) {
            Object.assign(target, update.$set);
            return { modifiedCount: 1 };
        }
        return { modifiedCount: 0 };
    });

    return {
        model: { find, countDocuments, updateMany, updateOne },
        rows,
    };
}

function buildFakeCollection(initialIndexes) {
    const indexes = clone(initialIndexes);

    const listIndexes = jest.fn(() => ({
        toArray: async () => clone(indexes),
    }));

    const dropIndex = jest.fn(async (name) => {
        const idx = indexes.findIndex((i) => i.name === name);
        if (idx >= 0) {
            indexes.splice(idx, 1);
            return { ok: 1 };
        }
        throw new Error(`Index not found: ${name}`);
    });

    const createIndex = jest.fn(async (key, options) => {
        indexes.push({ name: options.name, key, unique: Boolean(options.unique), partialFilterExpression: options.partialFilterExpression || null });
        return options.name;
    });

    return {
        collection: { listIndexes, dropIndex, createIndex },
        indexes,
    };
}

function silentLogger() {
    return { log: jest.fn(), error: jest.fn() };
}

const OLD_INDEX_FIXTURE = {
    name: 'user_id_1_account_id_1_role_1',
    key: { ...OLD_INDEX_KEY },
    unique: true,
};

const NEW_INDEX_FIXTURE = {
    name: NEW_INDEX_NAME,
    key: { ...NEW_INDEX_KEY },
    unique: true,
    partialFilterExpression: { ...NEW_INDEX_PARTIAL_FILTER },
};

describe('migrate-user-roles-single-membership: pure helpers', () => {
    it('indexMatchesOldUniqueRole recognises the old unique role index regardless of name', () => {
        expect(indexMatchesOldUniqueRole({
            name: 'whatever_name_1',
            key: { user_id: 1, account_id: 1, role: 1 },
            unique: true,
        })).toBe(true);
    });

    it('indexMatchesOldUniqueRole rejects a similar non-unique index', () => {
        expect(indexMatchesOldUniqueRole({
            name: 'x',
            key: { user_id: 1, account_id: 1, role: 1 },
            unique: false,
        })).toBe(false);
    });

    it('indexMatchesNewUniquePartial requires exactly { is_deleted: false } as the partial filter', () => {
        expect(indexMatchesNewUniquePartial({
            name: NEW_INDEX_NAME,
            key: { user_id: 1, account_id: 1 },
            unique: true,
            partialFilterExpression: { is_deleted: false },
        })).toBe(true);

        expect(indexMatchesNewUniquePartial({
            name: NEW_INDEX_NAME,
            key: { user_id: 1, account_id: 1 },
            unique: true,
            partialFilterExpression: { is_deleted: false, role: 'admin' },
        })).toBe(false);

        expect(indexMatchesNewUniquePartial({
            name: NEW_INDEX_NAME,
            key: { user_id: 1, account_id: 1 },
            unique: true,
        })).toBe(false);
    });

    it('compareForSelection orders by priority admin > operations > driver', () => {
        const admin = { _id: 'a', role: 'admin', created_at: '2026-05-01' };
        const ops = { _id: 'b', role: 'operations', created_at: '2025-01-01' };
        const driver = { _id: 'c', role: 'driver', created_at: '2024-01-01' };
        const sorted = [driver, ops, admin].sort(compareForSelection);
        expect(sorted.map((r) => r.role)).toEqual(['admin', 'operations', 'driver']);
    });

    it('compareForSelection tie-breaks same role by oldest created_at then smallest _id', () => {
        const older = { _id: 'b', role: 'admin', created_at: '2025-01-01' };
        const newer = { _id: 'a', role: 'admin', created_at: '2026-01-01' };
        expect([newer, older].sort(compareForSelection)[0]._id).toBe('b');

        const aaa = { _id: 'aaa', role: 'admin', created_at: '2025-01-01' };
        const bbb = { _id: 'bbb', role: 'admin', created_at: '2025-01-01' };
        expect([bbb, aaa].sort(compareForSelection)[0]._id).toBe('aaa');
    });
});

describe('migrate-user-roles-single-membership: dry-run', () => {
    it('reports duplicate groups and performs no writes or index changes', async () => {
        const { model } = buildFakeModel([
            { _id: '1', user_id: 'u1', account_id: 'a1', role: 'driver', is_active: true, is_deleted: false, created_at: '2025-01-01' },
            { _id: '2', user_id: 'u1', account_id: 'a1', role: 'admin', is_active: true, is_deleted: false, created_at: '2025-02-01' },
            { _id: '3', user_id: 'u1', account_id: 'a1', role: 'operations', is_active: true, is_deleted: false, created_at: '2025-03-01' },
            { _id: '4', user_id: 'u2', account_id: 'a1', role: 'admin', is_active: true, is_deleted: false, created_at: '2025-04-01' },
        ]);
        const { collection } = buildFakeCollection([OLD_INDEX_FIXTURE]);

        const result = await runMigration({ model, collection, logger: silentLogger() });

        expect(result.execute).toBe(false);
        expect(result.groupsScanned).toBe(2);
        expect(result.groupsChanged).toBe(1);
        expect(result.keptIds).toEqual(['2']);
        expect(result.loserIds.sort()).toEqual(['1', '3']);

        expect(model.updateMany).not.toHaveBeenCalled();
        expect(model.updateOne).not.toHaveBeenCalled();
        expect(collection.dropIndex).not.toHaveBeenCalled();
        expect(collection.createIndex).not.toHaveBeenCalled();
    });

    it('still reports index discovery in dry-run', async () => {
        const { model } = buildFakeModel([]);
        const { collection } = buildFakeCollection([OLD_INDEX_FIXTURE]);

        const result = await runMigration({ model, collection, logger: silentLogger() });

        expect(result.oldIndexName).toBe(OLD_INDEX_FIXTURE.name);
        expect(result.newIndexAlreadyPresent).toBe(false);
        expect(result.newIndexCreated).toBeNull();
        expect(result.oldIndexDropped).toBeNull();
    });
});

describe('migrate-user-roles-single-membership: execute', () => {
    it('rejects execute mode without the correct confirmation', async () => {
        const { model } = buildFakeModel([]);
        const { collection } = buildFakeCollection([OLD_INDEX_FIXTURE]);

        await expect(
            runMigration({ model, collection, execute: true, confirmation: 'wrong', logger: silentLogger() })
        ).rejects.toThrow(/confirmation mismatch/);

        await expect(
            runMigration({ model, collection, execute: true, confirmation: null, logger: silentLogger() })
        ).rejects.toThrow(/confirmation mismatch/);

        expect(model.updateMany).not.toHaveBeenCalled();
        expect(model.updateOne).not.toHaveBeenCalled();
        expect(collection.dropIndex).not.toHaveBeenCalled();
        expect(collection.createIndex).not.toHaveBeenCalled();
    });

    it('marks losers deleted/inactive and keeps the admin row by priority', async () => {
        const { model, rows } = buildFakeModel([
            { _id: '1', user_id: 'u1', account_id: 'a1', role: 'driver', is_active: true, is_deleted: false, created_at: '2025-01-01' },
            { _id: '2', user_id: 'u1', account_id: 'a1', role: 'operations', is_active: true, is_deleted: false, created_at: '2025-02-01' },
            { _id: '3', user_id: 'u1', account_id: 'a1', role: 'admin', is_active: true, is_deleted: false, created_at: '2025-03-01' },
        ]);
        const { collection } = buildFakeCollection([OLD_INDEX_FIXTURE]);

        const result = await runMigration({
            model,
            collection,
            execute: true,
            confirmation: EXPECTED_CONFIRMATION,
            logger: silentLogger(),
        });

        expect(result.keptIds).toEqual(['3']);
        expect(result.loserIds.sort()).toEqual(['1', '2']);
        expect(result.losersMarked).toBe(2);

        const byId = Object.fromEntries(rows.map((r) => [r._id, r]));
        expect(byId['3'].is_deleted).toBe(false);
        expect(byId['3'].is_active).toBe(true);
        expect(byId['1'].is_deleted).toBe(true);
        expect(byId['1'].is_active).toBe(false);
        expect(byId['2'].is_deleted).toBe(true);
        expect(byId['2'].is_active).toBe(false);
    });

    it('tie-breaks same-role rows by oldest created_at then smallest _id', async () => {
        const { model } = buildFakeModel([
            { _id: 'bbb', user_id: 'u1', account_id: 'a1', role: 'admin', is_active: true, is_deleted: false, created_at: '2025-06-01' },
            { _id: 'aaa', user_id: 'u1', account_id: 'a1', role: 'admin', is_active: true, is_deleted: false, created_at: '2025-01-01' },
            { _id: 'ccc', user_id: 'u1', account_id: 'a1', role: 'admin', is_active: true, is_deleted: false, created_at: '2025-01-01' },
        ]);
        const { collection } = buildFakeCollection([OLD_INDEX_FIXTURE]);

        const result = await runMigration({
            model,
            collection,
            execute: true,
            confirmation: EXPECTED_CONFIRMATION,
            logger: silentLogger(),
        });

        expect(result.keptIds).toEqual(['aaa']);
        expect(result.loserIds.sort()).toEqual(['bbb', 'ccc']);
    });

    it('canonicalises missing/null is_deleted to false before the partial index is created', async () => {
        const { model, rows } = buildFakeModel([
            { _id: '1', user_id: 'u1', account_id: 'a1', role: 'admin', is_active: true, created_at: '2025-01-01' },
            { _id: '2', user_id: 'u2', account_id: 'a1', role: 'admin', is_active: true, is_deleted: null, created_at: '2025-01-01' },
        ]);
        const { collection } = buildFakeCollection([OLD_INDEX_FIXTURE]);

        const result = await runMigration({
            model,
            collection,
            execute: true,
            confirmation: EXPECTED_CONFIRMATION,
            logger: silentLogger(),
        });

        expect(result.backfillCandidates).toBe(2);
        expect(result.backfillModified).toBe(2);
        expect(rows.every((r) => r.is_deleted === false)).toBe(true);

        // updateMany backfill must run before the partial index is created
        // by the runner — verify both happened and that the createIndex
        // call carries the correct partial filter.
        expect(model.updateMany).toHaveBeenCalled();
        expect(collection.createIndex).toHaveBeenCalledWith(
            NEW_INDEX_KEY,
            expect.objectContaining({
                unique: true,
                name: NEW_INDEX_NAME,
                partialFilterExpression: { is_deleted: false },
            }),
        );
    });

    it('discovers and drops the old unique index by name from listIndexes (no hardcoded name)', async () => {
        const customOldName = 'legacy_user_account_role_unique_custom_name';
        const { model } = buildFakeModel([]);
        const { collection } = buildFakeCollection([
            { ...OLD_INDEX_FIXTURE, name: customOldName },
        ]);

        const result = await runMigration({
            model,
            collection,
            execute: true,
            confirmation: EXPECTED_CONFIRMATION,
            logger: silentLogger(),
        });

        expect(result.oldIndexName).toBe(customOldName);
        expect(result.oldIndexDropped).toBe(customOldName);
        expect(collection.dropIndex).toHaveBeenCalledWith(customOldName);
    });

    it('creates the new unique partial index when it is missing', async () => {
        const { model } = buildFakeModel([]);
        const { collection, indexes } = buildFakeCollection([OLD_INDEX_FIXTURE]);

        const result = await runMigration({
            model,
            collection,
            execute: true,
            confirmation: EXPECTED_CONFIRMATION,
            logger: silentLogger(),
        });

        expect(result.newIndexCreated).toBe(NEW_INDEX_NAME);
        expect(indexes.some((i) => i.name === NEW_INDEX_NAME)).toBe(true);
        expect(indexes.some((i) => i.name === OLD_INDEX_FIXTURE.name)).toBe(false);
    });

    it('fails closed when more than one ambiguous old-shape uniqueness index exists', async () => {
        const { model } = buildFakeModel([]);
        const { collection } = buildFakeCollection([
            { ...OLD_INDEX_FIXTURE, name: 'old_a' },
            { ...OLD_INDEX_FIXTURE, name: 'old_b' },
        ]);

        await expect(
            runMigration({
                model,
                collection,
                execute: true,
                confirmation: EXPECTED_CONFIRMATION,
                logger: silentLogger(),
            }),
        ).rejects.toThrow(/Ambiguous old-shape user_roles uniqueness indexes/);

        expect(model.updateOne).not.toHaveBeenCalled();
        expect(collection.dropIndex).not.toHaveBeenCalled();
        expect(collection.createIndex).not.toHaveBeenCalled();
    });

    it('fails closed when more than one ambiguous new-shape uniqueness index exists', async () => {
        const { model } = buildFakeModel([]);
        const { collection } = buildFakeCollection([
            { ...NEW_INDEX_FIXTURE, name: 'new_a' },
            { ...NEW_INDEX_FIXTURE, name: 'new_b' },
        ]);

        await expect(
            runMigration({
                model,
                collection,
                execute: true,
                confirmation: EXPECTED_CONFIRMATION,
                logger: silentLogger(),
            }),
        ).rejects.toThrow(/Ambiguous new-shape user_roles uniqueness indexes/);

        // The runner discovers indexes before any data work, so ambiguity
        // must short-circuit before backfill, loser-marking, or index DDL.
        expect(model.updateMany).not.toHaveBeenCalled();
        expect(model.updateOne).not.toHaveBeenCalled();
        expect(collection.dropIndex).not.toHaveBeenCalled();
        expect(collection.createIndex).not.toHaveBeenCalled();
    });

    it('treats one old + one new index as a valid transition state: drops old, does not recreate new', async () => {
        const { model } = buildFakeModel([
            { _id: '1', user_id: 'u1', account_id: 'a1', role: 'admin', is_active: true, is_deleted: false, created_at: '2025-01-01' },
        ]);
        const { collection, indexes } = buildFakeCollection([
            OLD_INDEX_FIXTURE,
            NEW_INDEX_FIXTURE,
        ]);

        const result = await runMigration({
            model,
            collection,
            execute: true,
            confirmation: EXPECTED_CONFIRMATION,
            logger: silentLogger(),
        });

        expect(result.oldIndexName).toBe(OLD_INDEX_FIXTURE.name);
        expect(result.oldIndexDropped).toBe(OLD_INDEX_FIXTURE.name);
        expect(result.newIndexAlreadyPresent).toBe(true);
        expect(result.newIndexCreated).toBeNull();

        expect(collection.dropIndex).toHaveBeenCalledTimes(1);
        expect(collection.dropIndex).toHaveBeenCalledWith(OLD_INDEX_FIXTURE.name);
        expect(collection.createIndex).not.toHaveBeenCalled();

        // After execute the old index is gone and the new index remains.
        expect(indexes.some((i) => i.name === OLD_INDEX_FIXTURE.name)).toBe(false);
        expect(indexes.some((i) => i.name === NEW_INDEX_NAME)).toBe(true);
    });

    it('idempotent rerun after successful execute changes nothing', async () => {
        const initialRows = [
            { _id: '1', user_id: 'u1', account_id: 'a1', role: 'driver', is_active: true, is_deleted: false, created_at: '2025-01-01' },
            { _id: '2', user_id: 'u1', account_id: 'a1', role: 'admin', is_active: true, is_deleted: false, created_at: '2025-02-01' },
        ];
        const { model, rows } = buildFakeModel(initialRows);
        const { collection, indexes } = buildFakeCollection([OLD_INDEX_FIXTURE]);

        const first = await runMigration({
            model,
            collection,
            execute: true,
            confirmation: EXPECTED_CONFIRMATION,
            logger: silentLogger(),
        });
        expect(first.groupsChanged).toBe(1);
        expect(first.oldIndexDropped).toBe(OLD_INDEX_FIXTURE.name);
        expect(first.newIndexCreated).toBe(NEW_INDEX_NAME);

        // Reset jest mock counters so we observe only the second run.
        model.updateOne.mockClear();
        model.updateMany.mockClear();
        collection.dropIndex.mockClear();
        collection.createIndex.mockClear();

        const second = await runMigration({
            model,
            collection,
            execute: true,
            confirmation: EXPECTED_CONFIRMATION,
            logger: silentLogger(),
        });

        expect(second.groupsChanged).toBe(0);
        expect(second.loserIds).toEqual([]);
        expect(second.backfillModified).toBe(0);
        expect(second.oldIndexDropped).toBeNull();
        expect(second.newIndexAlreadyPresent).toBe(true);
        expect(second.newIndexCreated).toBeNull();
        expect(collection.dropIndex).not.toHaveBeenCalled();
        expect(collection.createIndex).not.toHaveBeenCalled();
        expect(model.updateOne).not.toHaveBeenCalled();
    });
});
