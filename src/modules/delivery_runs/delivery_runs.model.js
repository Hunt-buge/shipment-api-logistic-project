const mongoose = require('mongoose');

// Slice 2 of the Delivery Run lifecycle correction.
// Minimal managed run state: one active, non-expired run per
// (account_id, driver_user_id). The run is what gates Confirm Delivery
// — a driver who has not started a run cannot confirm. A run does NOT
// own its shipments in v1: there is no shipment-level `delivery_run_id`,
// no shipment run-membership table, no manifest. The run exists solely
// to mark "this driver is now in recipient-facing delivery mode".
//
// Active rule: `ended_at: null` AND `expires_at > now()`. Expiry is
// persisted (not derived) so a future settings change to the TTL does
// not retroactively expire historical runs. The default TTL is 12h
// (configurable via env), which covers a normal delivery shift without
// surviving across days.
const deliveryRunsSchema = new mongoose.Schema(
    {
        account_id: {
            type: mongoose.Schema.Types.ObjectId,
            ref: 'accounts',
            required: true,
        },
        driver_user_id: {
            type: mongoose.Schema.Types.ObjectId,
            ref: 'users',
            required: true,
        },
        started_at: {
            type: Date,
            required: true,
        },
        expires_at: {
            type: Date,
            required: true,
        },
        ended_at: {
            type: Date,
            default: null,
        },
    },
    {
        timestamps: {
            createdAt: 'created_at',
            updatedAt: 'updated_at',
        },
    }
);

// Race-safe uniqueness for the active run slot. The partial unique
// index covers EVERY non-ended row for a given (account, driver)
// pair: at most one document with `ended_at: null` may exist per pair.
// Concurrent `start_delivery_run` requests cannot create two
// "active" rows — the second insert hits E11000 and the service
// retries to reuse the row that won.
//
// Note on expiry: MongoDB cannot enforce "not expired" inside a
// partial filter expression (no `$gt`-with-clock predicate is
// supported). The active-slot invariant we DO durably enforce is
// "at most one non-ended row" — equivalent to "at most one slot
// occupant". Expired-but-not-ended rows still occupy the slot, so
// the service ends them lazily before creating a fresh run (see
// `ensureActiveDeliveryRun`). After the lazy end, the partial
// unique index allows the new insert through. This composition is
// race-safe: every transition is mediated by either the unique
// index (insert) or a narrow `{_id, ended_at: null}` filter on the
// end (update is a no-op if a competing caller already ended the
// row).
deliveryRunsSchema.index(
    { account_id: 1, driver_user_id: 1 },
    {
        unique: true,
        partialFilterExpression: { ended_at: null },
        name: 'delivery_runs_active_slot_unique',
    }
);

const DeliveryRunsModel = mongoose.model('delivery_runs', deliveryRunsSchema);

module.exports = DeliveryRunsModel;
