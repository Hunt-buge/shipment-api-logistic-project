# Shipment Awaiting Pickup Status Deployment Runbook

## Purpose

This runbook describes the required post-pull action for the API commit
that introduces the first-mile operational status.

Current behavior:

- `created` is the shipment birth / timeline event.
- `awaiting_pickup` is the first-mile operational status.
- Pickup actions require `current_status: 'awaiting_pickup'`. A shipment
  with `current_status: 'created'` is not pickup-eligible in any runtime
  path.
- Shipment creation persists `awaiting_pickup`. Any shipment row still
  stored with `current_status: 'created'` must be converted **once** per
  environment so it becomes actionable.

The one-time conversion is performed by the script
`scripts/migrate-created-shipments-to-awaiting-pickup.js`, exposed as the
npm script `migrate:created-to-awaiting-pickup`.

## When To Run

- After pulling/deploying the API commit that includes this branch into a
  target environment.
- Before validating pickup flows in that environment.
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
npm run migrate:created-to-awaiting-pickup
```

Dry-run never modifies data. It prints the current counts and the number
of shipments that would be converted. Read the `matched
(current_status=created)` line before deciding to execute.

## Step 2 — Execute (writes once)

Only after a reviewed dry-run:

```bash
CONFIRM_MIGRATE_CREATED_TO_AWAITING_PICKUP=shanoo_migrate_created_to_awaiting_pickup npm run migrate:created-to-awaiting-pickup -- --execute
```

Execute mode converts every shipment with `current_status: 'created'` to
`current_status: 'awaiting_pickup'`. It requires **both** `--execute` and
the `CONFIRM_MIGRATE_CREATED_TO_AWAITING_PICKUP` confirmation value; if
either is missing it fails closed and writes nothing.

## Step 3 — Verify

```bash
npm run migrate:created-to-awaiting-pickup
```

### Expected verification on a converted environment

A converted (clean) environment must show:

- `created=0`
- `matched (current_status=created): 0`

If either value is non-zero after an execute run, the conversion did not
complete — see Failure Handling.

## Environments Checklist

This is an instruction sheet, not a completion log. An environment row
stays `PENDING` until the operator records real output below. Do not mark
a row done without verified output captured in the deploy report.

| Environment | Dry-run result | Execute result | Verification result | Operator / Date |
| ----------- | -------------- | -------------- | ------------------- | --------------- |
| local/dev   | PENDING        | PENDING        | PENDING             | PENDING         |
| staging     | PENDING        | PENDING        | PENDING             | PENDING         |
| production  | PENDING        | PENDING        | PENDING             | PENDING         |

Fill a row only with the actual command output summary for that
environment (matched count, modified count, post-run `created` count) and
the operator name + date. Leave it `PENDING` if not yet verified.

## Safety Notes

- Dry-run is the default mode; no flag means no writes.
- Execute requires **both** `--execute` and
  `CONFIRM_MIGRATE_CREATED_TO_AWAITING_PICKUP=shanoo_migrate_created_to_awaiting_pickup`.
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
- **`npm run migrate:created-to-awaiting-pickup` is not found:** the API
  commit for this branch was not pulled on this host. Confirm the deploy
  pulled the commit and that `package.json` contains the
  `migrate:created-to-awaiting-pickup` script, then retry.
- **Command fails when run from portal/mobile:** the script belongs to
  `shanoo-api`. Re-run from the `shanoo-api` repository root.
- **Execute appears to do nothing:** confirm both `--execute` and the
  `CONFIRM_MIGRATE_CREATED_TO_AWAITING_PICKUP` value were supplied; the
  script fails closed without writing if either is missing.
- **Verification still shows `created` > 0:** the execute step did not
  complete (interrupted, wrong database, or missing confirmation).
  Re-review the dry-run output, confirm the target database, and re-run
  execute. The script is idempotent, so re-running is safe.

## Deployment Report Requirement

Every deploy report for this branch must include, per environment it was
deployed to:

- environment name
- dry-run output summary (counts + matched)
- execute output summary, if executed (matched + modified)
- verification output summary (post-run `created` count, matched)
- whether any action remains (e.g. environments still `PENDING`)

A deploy of this branch is not complete for an environment until its
verification output is captured in the deploy report.
