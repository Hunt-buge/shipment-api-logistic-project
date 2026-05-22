require('dotenv').config();

const mongoose = require('mongoose');
const computeRouteSignature = require('../src/modules/service_routes/service_routes.signature');

// One-time cleanup for SHA-23. Before the unique index on
// `route_signature` can be relied on, pre-existing rows must be
// deduplicated and backfilled with a signature. This script:
//
//   - groups every service route by its canonical identity signature
//     (computed through the shared runtime helper — no local copy of
//     the algorithm);
//   - for each duplicate group, keeps the oldest active route, or the
//     oldest inactive route when no active route exists, and removes
//     the rest;
//   - backfills `route_signature` on every kept row whose stored value
//     is missing or stale.
//
// Dry-run by default; `--apply` is required before any delete/update.

const COLLECTION_NAME = 'service_routes';

function isApplyMode(argv = process.argv) {
    return argv.includes('--apply');
}

function redactMongoUri(uri) {
    return uri.replace(/(mongodb(?:\+srv)?:\/\/)([^@/]+)@/i, '$1<credentials>@');
}

// Sorts missing/invalid timestamps last so a row with a real
// `created_at` is always preferred as the oldest keeper.
function createdAtTime(value) {
    const time = value ? new Date(value).getTime() : NaN;
    return Number.isNaN(time) ? Infinity : time;
}

// Picks the surviving route for a signature group: the oldest active
// route, or — when the group has no active route — the oldest inactive
// route.
function pickKeeper(routes) {
    const actives = routes.filter((route) => route.is_active === true);
    const pool = actives.length > 0 ? actives : routes;
    return pool
        .slice()
        .sort((a, b) => createdAtTime(a.created_at) - createdAtTime(b.created_at))[0];
}

function describeState(route) {
    return route.is_active === true ? 'active' : 'inactive';
}

async function runDedupe({ db, apply = false, logger = console } = {}) {
    if (!db) {
        throw new Error('runDedupe requires a db handle');
    }

    const collection = db.collection(COLLECTION_NAME);
    const routes = await collection.find({}).toArray();

    logger.log(`[dedupe service_routes] mode: ${apply ? 'APPLY' : 'DRY-RUN'}`);
    logger.log(`[dedupe service_routes] scanned: ${routes.length}`);

    // First pass: sign every row. A row that cannot be signed does not
    // satisfy the canonical route contract. Such rows are reported and
    // the run fails closed — nothing is grouped, backfilled, or deleted
    // — so `--apply` can never act on a collection that holds malformed
    // data. Invalid rows are never collapsed together by empty-token
    // signatures because the signature helper throws instead of signing
    // them.
    const signed = [];
    const invalidRows = [];
    for (const route of routes) {
        try {
            const signature = computeRouteSignature({
                origin_location_id: route.origin_location_id,
                destination_city_id: route.destination_city_id,
                hops: route.hops,
            });
            signed.push({ route, signature });
        } catch (error) {
            invalidRows.push({ routeId: route._id, reason: error.message });
        }
    }

    if (invalidRows.length > 0) {
        logger.log(`[dedupe service_routes] invalid rows: ${invalidRows.length}`);
        for (const invalid of invalidRows) {
            logger.log(
                `[dedupe service_routes]   invalid ${invalid.routeId}: ${invalid.reason}`
            );
        }
        logger.log(
            '[dedupe service_routes] FAILED: invalid rows present; nothing grouped, backfilled, or deleted. Fix or remove these rows manually, then re-run.'
        );
        return {
            apply,
            scanned: routes.length,
            failed: true,
            invalidRows,
            duplicateGroups: [],
            removedIds: [],
            backfilledIds: [],
        };
    }

    const groups = new Map();
    for (const { route, signature } of signed) {
        if (!groups.has(signature)) {
            groups.set(signature, []);
        }
        groups.get(signature).push(route);
    }

    const duplicateGroups = [];
    const removedIds = [];
    const backfilledIds = [];

    for (const [signature, group] of groups) {
        const keeper = pickKeeper(group);
        const removed = group.filter(
            (route) => String(route._id) !== String(keeper._id)
        );

        if (removed.length > 0) {
            duplicateGroups.push({
                signature,
                keeperId: keeper._id,
                removedIds: removed.map((route) => route._id),
            });
            logger.log(`[dedupe service_routes] duplicate group ${signature}`);
            logger.log(
                `[dedupe service_routes]   keep ${keeper._id} (${describeState(keeper)})`
            );
            for (const route of removed) {
                logger.log(
                    `[dedupe service_routes]   remove ${route._id} (${describeState(route)})`
                );
            }
            if (apply) {
                await collection.deleteMany({
                    _id: { $in: removed.map((route) => route._id) },
                });
            }
            removedIds.push(...removed.map((route) => route._id));
        }

        // Backfill the keeper's signature when missing or stale.
        if (keeper.route_signature !== signature) {
            backfilledIds.push(keeper._id);
            logger.log(
                `[dedupe service_routes] backfill signature on ${keeper._id}`
            );
            if (apply) {
                await collection.updateOne(
                    { _id: keeper._id },
                    { $set: { route_signature: signature } }
                );
            }
        }
    }

    logger.log(`[dedupe service_routes] duplicate groups: ${duplicateGroups.length}`);
    logger.log(`[dedupe service_routes] removed: ${removedIds.length}`);
    logger.log(`[dedupe service_routes] backfilled: ${backfilledIds.length}`);
    if (!apply) {
        logger.log(
            '[dedupe service_routes] dry-run: no documents changed (pass --apply to apply)'
        );
    }

    return {
        apply,
        scanned: routes.length,
        failed: false,
        invalidRows: [],
        duplicateGroups,
        removedIds,
        backfilledIds,
    };
}

async function main() {
    const mongoUri = process.env.MONGO_URI;
    if (!mongoUri) {
        throw new Error('MONGO_URI is not defined');
    }

    const apply = isApplyMode();
    console.log(`[dedupe service_routes] uri: ${redactMongoUri(mongoUri)}`);

    await mongoose.connect(mongoUri);
    try {
        const result = await runDedupe({ db: mongoose.connection.db, apply });
        // Invalid persisted rows are a hard failure in both dry-run and
        // apply mode: exit non-zero so a deployment step cannot miss it.
        if (result.failed) {
            process.exitCode = 1;
        }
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
    COLLECTION_NAME,
    isApplyMode,
    redactMongoUri,
    pickKeeper,
    runDedupe,
};
