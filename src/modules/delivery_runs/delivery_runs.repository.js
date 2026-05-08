const DeliveryRunsModel = require('./delivery_runs.model');

// Default delivery-run TTL: 12 hours. Long enough for a normal delivery
// shift, short enough that a forgotten run does not silently grant
// confirm-delivery authority across a day boundary. Configurable via
// env so ops can tune without a code change.
const DEFAULT_TTL_MS = 12 * 60 * 60 * 1000;
function resolveTtlMs() {
    const envValue = Number(process.env.DELIVERY_RUN_TTL_MS);
    return Number.isFinite(envValue) && envValue > 0 ? envValue : DEFAULT_TTL_MS;
}

// Find the current non-ended row for a (account, driver) pair, or
// null. The row may be expired (`expires_at <= now`) — expiry is NOT
// part of this filter because the partial unique index only covers
// `ended_at: null`. The service is responsible for distinguishing
// "live active" from "expired-but-not-ended" via `expires_at`. This
// is also what makes the confirm-delivery `_required` vs `_expired`
// keys reachable in production: the gate sees the same row the
// service sees, then chooses the error key based on `expires_at`.
async function findCurrentRunByDriverAccount({ account_id, driver_user_id }) {
    if (!account_id || !driver_user_id) return null;
    return DeliveryRunsModel.findOne({
        account_id,
        driver_user_id,
        ended_at: null,
    });
}

// Lazily end an expired-but-not-ended row so the partial unique index
// frees up the active slot. The filter narrows on `{_id, ended_at:
// null}` so a competing caller that already ended this row produces
// a safe no-op (matched: 0). The end stamp is set to the row's
// existing `expires_at` so the row's history reads "ended at expiry".
async function endRunIfNotEnded(run_id, ended_at) {
    if (!run_id) return null;
    const stamp = ended_at instanceof Date ? ended_at : new Date();
    return DeliveryRunsModel.updateOne(
        { _id: run_id, ended_at: null },
        { $set: { ended_at: stamp } }
    );
}

// Create a new run. Insert is gated by the partial unique index in
// `delivery_runs.model.js` — concurrent inserters lose with a
// duplicate-key error (`code: 11000`). The caller (service) catches
// E11000 and retries the read so the loser converges on the row that
// won. The TTL is captured at create-time on `expires_at` so a later
// TTL config change does not retroactively expire historical runs.
async function createRun({ account_id, driver_user_id, started_at }, options = {}) {
    if (!account_id || !driver_user_id) {
        throw new Error('delivery_run_create_invalid');
    }
    const start = started_at instanceof Date ? started_at : new Date();
    const expires_at = new Date(start.getTime() + resolveTtlMs());
    const [run] = await DeliveryRunsModel.create(
        [{ account_id, driver_user_id, started_at: start, expires_at }],
        { session: options.session }
    );
    return run;
}

// E11000 = MongoDB's duplicate-key error. The mongoose driver surfaces
// it as `MongoServerError` (or legacy `MongoError`) with `code: 11000`.
// Some toolchains (jest, certain transports) surface it as a plain
// Error whose message contains "E11000"; cover both shapes so the
// service-layer retry never misses the race-recovery path.
function isDuplicateKeyError(err) {
    if (!err) return false;
    if (err.code === 11000) return true;
    if (typeof err.message === 'string' && err.message.includes('E11000')) return true;
    return false;
}

module.exports = {
    findCurrentRunByDriverAccount,
    endRunIfNotEnded,
    createRun,
    isDuplicateKeyError,
    // exposed for focused testing / docs
    resolveTtlMs,
};
