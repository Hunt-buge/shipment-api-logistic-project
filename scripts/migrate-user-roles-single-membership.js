require('dotenv').config();
const mongoose = require('mongoose');

// SHA-11 invariant cleanup. Collapses duplicate non-deleted user_roles rows
// for the same (user_id, account_id) pair to a single canonical row, then
// converges the persisted index state to:
//
//   uniq_user_roles_user_account_non_deleted = { user_id: 1, account_id: 1 }
//     with partialFilterExpression: { is_deleted: false }
//
// Selection priority for the canonical row: role admin > operations > driver,
// then oldest created_at, then smallest _id. Losers are marked
// { is_deleted: true, is_active: false } — never hard-deleted. The kept
// row's default_location_id, is_active, and timestamps are preserved.

const EXPECTED_CONFIRMATION = 'shanoo_migrate_user_roles_single_membership';
const CONFIRMATION_ENV = 'CONFIRM_MIGRATE_USER_ROLES_SINGLE_MEMBERSHIP';

const NEW_INDEX_NAME = 'uniq_user_roles_user_account_non_deleted';
const NEW_INDEX_KEY = { user_id: 1, account_id: 1 };
const NEW_INDEX_PARTIAL_FILTER = { is_deleted: false };
const OLD_INDEX_KEY = { user_id: 1, account_id: 1, role: 1 };

const ROLE_PRIORITY = { admin: 0, operations: 1, driver: 2 };

function rolePriorityValue(role) {
    if (Object.prototype.hasOwnProperty.call(ROLE_PRIORITY, role)) {
        return ROLE_PRIORITY[role];
    }
    return Number.MAX_SAFE_INTEGER;
}

function compareForSelection(a, b) {
    const priorityDiff = rolePriorityValue(a.role) - rolePriorityValue(b.role);
    if (priorityDiff !== 0) return priorityDiff;

    const aCreated = a.created_at ? new Date(a.created_at).getTime() : 0;
    const bCreated = b.created_at ? new Date(b.created_at).getTime() : 0;
    if (aCreated !== bCreated) return aCreated - bCreated;

    return String(a._id).localeCompare(String(b._id));
}

function keysEqual(a, b) {
    if (!a || !b) return false;
    const aKeys = Object.keys(a);
    const bKeys = Object.keys(b);
    if (aKeys.length !== bKeys.length) return false;
    return aKeys.every((k) => Object.prototype.hasOwnProperty.call(b, k) && a[k] === b[k]);
}

function indexMatchesOldUniqueRole(index) {
    if (!index || index.unique !== true) return false;
    return keysEqual(index.key, OLD_INDEX_KEY);
}

function indexMatchesNewUniquePartial(index) {
    if (!index || index.unique !== true) return false;
    if (!keysEqual(index.key, NEW_INDEX_KEY)) return false;
    const partial = index.partialFilterExpression;
    if (!partial || typeof partial !== 'object') return false;
    if (partial.is_deleted !== false) return false;
    return Object.keys(partial).length === 1;
}

// Pure runner. Accepts injected dependencies so tests do not need a live DB.
//
// - model: Mongoose model exposing find / updateOne / updateMany
// - collection: low-level Collection exposing listIndexes / dropIndex / createIndex
// - execute: false (default, dry-run) | true (write)
// - confirmation: must equal EXPECTED_CONFIRMATION when execute is true
async function runMigration({
    model,
    collection,
    execute = false,
    confirmation = null,
    logger = console,
} = {}) {
    if (!model) {
        throw new Error('runMigration requires a model');
    }
    if (!collection) {
        throw new Error('runMigration requires a collection');
    }
    if (execute && confirmation !== EXPECTED_CONFIRMATION) {
        throw new Error(
            `Execute mode requires ${CONFIRMATION_ENV}=${EXPECTED_CONFIRMATION} (confirmation mismatch)`,
        );
    }

    logger.log(`[migrate user_roles single membership] mode: ${execute ? 'EXECUTE' : 'DRY-RUN'}`);

    // ── Index discovery ──────────────────────────────────────────────────
    const allIndexes = await collection.listIndexes().toArray();
    logger.log(`[migrate user_roles single membership] indexes discovered: ${allIndexes.length}`);
    for (const idx of allIndexes) {
        logger.log(`  - ${idx.name} key=${JSON.stringify(idx.key)} unique=${Boolean(idx.unique)} partial=${idx.partialFilterExpression ? JSON.stringify(idx.partialFilterExpression) : 'none'}`);
    }

    const oldMatches = allIndexes.filter(indexMatchesOldUniqueRole);
    const newMatches = allIndexes.filter(indexMatchesNewUniquePartial);

    if (oldMatches.length > 1) {
        throw new Error(
            `Ambiguous old-shape user_roles uniqueness indexes found (${oldMatches.length}). Resolve manually.`,
        );
    }
    if (newMatches.length > 1) {
        throw new Error(
            `Ambiguous new-shape user_roles uniqueness indexes found (${newMatches.length}). Resolve manually.`,
        );
    }

    const oldIndexName = oldMatches.length === 1 ? oldMatches[0].name : null;
    const newIndexExists = newMatches.length === 1;

    // ── Backfill plan: rows with missing/null is_deleted treated as false ─
    const backfillFilter = {
        $or: [
            { is_deleted: { $exists: false } },
            { is_deleted: null },
        ],
    };
    const backfillCount = await model.countDocuments(backfillFilter);
    logger.log(`[migrate user_roles single membership] is_deleted backfill candidates: ${backfillCount}`);

    // ── Duplicate-group scan ────────────────────────────────────────────
    const rows = await model.find({ is_deleted: { $ne: true } }).lean();
    const groups = new Map();
    for (const row of rows) {
        const userId = String(row.user_id);
        const accountId = String(row.account_id);
        const key = `${userId}::${accountId}`;
        if (!groups.has(key)) {
            groups.set(key, []);
        }
        groups.get(key).push(row);
    }

    const duplicateGroups = [];
    for (const [key, groupRows] of groups.entries()) {
        if (groupRows.length > 1) {
            duplicateGroups.push({ key, rows: groupRows });
        }
    }

    const groupsScanned = groups.size;
    const groupsChanged = duplicateGroups.length;
    const keptIds = [];
    const loserIds = [];

    for (const group of duplicateGroups) {
        const sorted = group.rows.slice().sort(compareForSelection);
        const [kept, ...losers] = sorted;
        keptIds.push(String(kept._id));
        for (const loser of losers) {
            loserIds.push(String(loser._id));
        }
    }

    logger.log(`[migrate user_roles single membership] groups scanned: ${groupsScanned}`);
    logger.log(`[migrate user_roles single membership] groups changed: ${groupsChanged}`);
    logger.log(`[migrate user_roles single membership] kept row ids: ${keptIds.length}`);
    logger.log(`[migrate user_roles single membership] loser row ids: ${loserIds.length}`);

    let backfillModified = 0;
    let losersMarked = 0;
    let oldIndexDropped = null;
    let newIndexCreated = null;

    if (execute) {
        // 1. Canonicalize is_deleted before the partial index is built.
        const backfillResult = await model.updateMany(
            backfillFilter,
            { $set: { is_deleted: false } },
            { timestamps: false },
        );
        backfillModified = (backfillResult && (backfillResult.modifiedCount ?? backfillResult.nModified)) || 0;
        logger.log(`[migrate user_roles single membership] is_deleted backfill modified: ${backfillModified}`);

        // 2. Mark loser rows. Preserves default_location_id and timestamps.
        for (const loserId of loserIds) {
            await model.updateOne(
                { _id: loserId },
                { $set: { is_deleted: true, is_active: false } },
                { timestamps: false },
            );
            losersMarked += 1;
        }
        logger.log(`[migrate user_roles single membership] losers marked deleted/inactive: ${losersMarked}`);

        // 3. Drop old index if present.
        if (oldIndexName) {
            await collection.dropIndex(oldIndexName);
            oldIndexDropped = oldIndexName;
            logger.log(`[migrate user_roles single membership] dropped old index: ${oldIndexName}`);
        }

        // 4. Create new partial unique index if missing.
        if (!newIndexExists) {
            await collection.createIndex(NEW_INDEX_KEY, {
                unique: true,
                name: NEW_INDEX_NAME,
                partialFilterExpression: NEW_INDEX_PARTIAL_FILTER,
            });
            newIndexCreated = NEW_INDEX_NAME;
            logger.log(`[migrate user_roles single membership] created new index: ${NEW_INDEX_NAME}`);
        } else {
            logger.log(`[migrate user_roles single membership] new index already present: ${NEW_INDEX_NAME}`);
        }
    } else {
        logger.log('[migrate user_roles single membership] dry-run: no writes, no index changes (pass --execute to apply)');
    }

    return {
        execute,
        groupsScanned,
        groupsChanged,
        keptIds,
        loserIds,
        losersMarked,
        backfillCandidates: backfillCount,
        backfillModified,
        indexesDiscovered: allIndexes.map((idx) => ({
            name: idx.name,
            key: idx.key,
            unique: Boolean(idx.unique),
            partialFilterExpression: idx.partialFilterExpression || null,
        })),
        oldIndexName,
        oldIndexDropped,
        newIndexCreated,
        newIndexAlreadyPresent: newIndexExists,
    };
}

async function main() {
    const mongoUri = process.env.MONGO_URI;
    if (!mongoUri) {
        throw new Error('MONGO_URI is not defined');
    }

    const execute = process.argv.includes('--execute');
    const confirmation = process.env[CONFIRMATION_ENV] || null;

    if (execute && confirmation !== EXPECTED_CONFIRMATION) {
        throw new Error(
            `Execute mode requires ${CONFIRMATION_ENV}=${EXPECTED_CONFIRMATION}`,
        );
    }

    await mongoose.connect(mongoUri);
    try {
        const UserRolesModel = require('../src/modules/user_roles/user_roles.model');
        const collection = UserRolesModel.collection;
        await runMigration({ model: UserRolesModel, collection, execute, confirmation });
    } finally {
        await mongoose.disconnect();
    }
}

if (require.main === module) {
    main().catch((error) => {
        console.error(error.message);
        process.exitCode = 1;
    });
}

module.exports = {
    EXPECTED_CONFIRMATION,
    CONFIRMATION_ENV,
    NEW_INDEX_NAME,
    NEW_INDEX_KEY,
    NEW_INDEX_PARTIAL_FILTER,
    OLD_INDEX_KEY,
    runMigration,
    indexMatchesOldUniqueRole,
    indexMatchesNewUniquePartial,
    compareForSelection,
};
