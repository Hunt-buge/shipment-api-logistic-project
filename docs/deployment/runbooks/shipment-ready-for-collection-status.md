# Shipment Ready For Collection Status Deployment Runbook

## Purpose

This runbook describes the required post-pull action for the API commit
that renames the persisted last-mile collection status.

Current behavior:

- `ready_for_collection` is the persisted last-mile collection status. A
  collection-location shipment auto-transitions to it when the parcel
  reaches the final collection account/location.
- `ready_for_pickup` is no longer a member of `SHIPMENT_STATUSES` and is
  not recognized by any runtime path (confirm_collection, receive,
  report_delivered, workspace bucketing, timeline, and the status
  DisplayValue all key off `ready_for_collection`).
- Any shipment row still stored with `current_status:
  'ready_for_pickup'` is non-actionable and must be converted **once**
  per environment.

The one-time conversion is performed by the script
`scripts/migrate-ready-for-pickup-to-ready-for-collection.js`, exposed as
the npm script `migrate:ready-for-pickup-to-ready-for-collection`.

## When To Run

- After pulling/deploying the API commit that includes this branch into
  a target environment.
- Before validating collection-location flows (confirm_collection,
  logistics workspace last-mile bucket, timeline) in that environment.
- Once per target API environment whose database may contain shipments.
  Run it separately against each environment's database — running it in
  one environment does not affect another.

## Required Repo

Run every command in this runbook from the **`shanoo-api`** repository
root on the target environment. The npm script does not exist in
`shanoo-portal` or `shanoo-mobile`; running it there will fail.

```bash
cd /path/to/shanoo-api
```

## Step 1 — Dry-run (default, no writes)

```bash
npm run migrate:ready-for-pickup-to-ready-for-collection
```

Dry-run never modifies data. It prints the current counts and the number
of shipments that would be converted. Read the `matched
(current_status=ready_for_pickup)` line before deciding to execute.

## Step 2 — Execute (writes once)

Only after a reviewed dry-run:

```bash
CONFIRM_MIGRATE_READY_FOR_PICKUP_TO_READY_FOR_COLLECTION=shanoo_migrate_ready_for_pickup_to_ready_for_collection npm run migrate:ready-for-pickup-to-ready-for-collection -- --execute
```

Execute mode converts every shipment with `current_status:
'ready_for_pickup'` to `current_status: 'ready_for_collection'`. It
requires **both** `--execute` and the
`CONFIRM_MIGRATE_READY_FOR_PICKUP_TO_READY_FOR_COLLECTION` confirmation
value; if either is missing it fails closed and writes nothing.

## Step 3 — Verify

```bash
npm run migrate:ready-for-pickup-to-ready-for-collection
```

### Expected verification on a converted environment

A converted (clean) environment must show:

- `ready_for_pickup=0`
- `matched (current_status=ready_for_pickup): 0`

If either value is non-zero after an execute run, the conversion did not
complete — see Failure Handling.

## Environments Checklist

This is an instruction sheet, not a completion log. An environment row
stays `PENDING` until the operator records real output below. Do not mark
a row done without verified output captured in the deploy report.

| Environment | Dry-run result | Execute result | Verification result | Operator / Date |
|-------------|----------------|----------------|---------------------|-----------------|
| local/dev   | PENDING        | PENDING        | PENDING             | PENDING         |
| staging     | PENDING        | PENDING        | PENDING             | PENDING         |
| production  | PENDING        | PENDING        | PENDING             | PENDING         |

Fill a row only with the actual command output summary for that
environment (matched count, modified count, post-run `ready_for_pickup`
count) and the operator name + date. Leave it `PENDING` if not yet
verified.

## Safety Notes

- Dry-run is the default mode; no flag means no writes.
- Execute requires **both** `--execute` and
  `CONFIRM_MIGRATE_READY_FOR_PICKUP_TO_READY_FOR_COLLECTION=shanoo_migrate_ready_for_pickup_to_ready_for_collection`.
- The script connects using the `shanoo-api` environment / `.env`
  (`MONGO_URI`) of the host it runs on. Confirm you are pointed at the
  intended environment's database **before** executing. The script fails
  closed if `MONGO_URI` is missing.
- The script does not insert events.
- The script does not rewrite `created_at`, `updated_at`, or
  `last_event_at`.
- The script is idempotent: a second execute run matches zero rows and
  modifies nothing.

## Failure Handling

- **Dry-run shows unexpected counts:** stop. Do not execute. Inspect the
  environment's shipment data and confirm you are connected to the
  intended database before proceeding.
- **`npm run migrate:ready-for-pickup-to-ready-for-collection` is not
  found:** the API commit for this branch was not pulled on this host.
  Confirm the deploy pulled the commit and that `package.json` contains
  the `migrate:ready-for-pickup-to-ready-for-collection` script, then
  retry.
- **Command fails when run from portal/mobile:** the script belongs to
  `shanoo-api`. Re-run from the `shanoo-api` repository root.
- **Execute appears to do nothing:** confirm both `--execute` and the
  `CONFIRM_MIGRATE_READY_FOR_PICKUP_TO_READY_FOR_COLLECTION` value were
  supplied; the script fails closed without writing if either is missing.
- **Verification still shows `ready_for_pickup` > 0:** the execute step
  did not complete (interrupted, wrong database, or missing
  confirmation). Re-review the dry-run output, confirm the target
  database, and re-run execute. The script is idempotent, so re-running
  is safe.

## Deployment Report Requirement

Every deploy report for this branch must include, per environment it was
deployed to:

- environment name
- dry-run output summary (counts + matched)
- execute output summary, if executed (matched + modified)
- verification output summary (post-run `ready_for_pickup` count,
  matched)
- whether any action remains (e.g. environments still `PENDING`)

A deploy of this branch is not complete for an environment until its
verification output is captured in the deploy report.
