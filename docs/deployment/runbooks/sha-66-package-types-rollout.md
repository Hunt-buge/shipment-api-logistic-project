# SHA-66 Package Types Rollout Runbook

## Purpose

SHA-66 enriches the shipment-detail API contract for
`GET /shipments/:id/view`. The detail view now emits a structured
`package_type` block and a count-aware `package_summary` label so the
frontend can drive icons and cargo copy from data instead of guessing.

The new package-type contract requires three fields that did not exist
before SHA-66:

- `key` — canonical lowercase token (e.g. `box`, `envelope`, `pallet`).
  Used for icon mapping and as the stable client-side discriminator.
- `name_plural` — English plural/display name used by the cargo summary
  for counts other than 1 (e.g. `"3 Boxes"`).
- `name_plural_ar` — Arabic plural/display form for the cargo summary.

Existing `package_types` rows persisted before SHA-66 do not carry these
fields. **The detail-view fallback is deliberate, not a fix:** when a
package type lacks `key` or `name_plural`, the shipment-detail response
emits `package_type: null` and a backend-owned generic
`package_summary.label` (`1 package` / `3 packages` /
`1 طرد` / `3 طرود`). The frontend cannot render the rich package card
or the proper cargo copy until each existing row is backfilled.

This runbook is the one-time operator action that turns the generic
fallback off for the rows in each environment's database.

## Why this is operator-driven, not an automatic migration

Package type `name` is admin-curated and customer-specific. The same
`name` may be written in English or Arabic, and may already use plural
wording (e.g. an existing row could be named `"Boxes"` or
`"صناديق"`). Two things make an automatic backfill unsafe:

1. **Canonical key collisions.** Slugifying `name` to derive `key`
   risks collisions across rows that share a slug after normalization,
   and there is no safe rule for picking which row wins. Worse, every
   collision blocks the partial-unique index on `key`.
2. **Arabic plural forms.** Arabic uses broken plurals
   (e.g. `صندوق` → `صناديق`) that cannot be generated from the
   singular by any rule. Auto-deriving `name_plural_ar` would either
   produce ungrammatical output or silently drop the field.

The owning module's validators (`createPackageTypeValidation`,
`updatePackageTypeValidation`) enforce the canonical `key` pattern
(`^[a-z][a-z0-9_]{0,63}$`) and require both `key` and `name_plural`
on create. Updates accept every field optionally, with the same
per-field rules — this is the surface operators use to backfill.

## What to run

The repository ships a read-only audit script and an npm alias:

```
npm run audit:sha-66-package-types-rollout
```

The script connects using the host's `MONGO_URI`, scans every
`package_types` document, and prints which rows are missing
`key`, `name_plural`, and/or `name_plural_ar`. It never writes.

A converted environment must show:

- `missing key             : 0`
- `missing name_plural     : 0`
- `missing name_plural_ar  : 0`

If any of those counts is non-zero, follow the per-row backfill below
until the next audit run reports all zeros.

## Per-row backfill

For each row the audit reports, the operator runs:

```
PATCH /package-types/:id
Content-Type: application/json
Authorization: Bearer <operator-admin token>

{
  "key": "<canonical key>",
  "name_plural": "<English plural/display name>",
  "name_plural_ar": "<Arabic plural/display name>"
}
```

Rules:

- `key` must be lowercase, start with a letter, and only contain
  letters, digits, and underscores. Must be unique across active
  package types in the environment.
- `name_plural` must be a non-empty string.
- `name_plural_ar` is optional but strongly recommended — without it,
  Arabic-locale shipment details fall back to the English plural for
  the cargo summary.
- The route is operator-admin only (`requireOperatorAdmin`).

If a row's existing `name` is already a plural (`"Boxes"`,
`"صناديق"`), operators should also `PATCH` `name` and `name_ar`
to the singular form at the same time so the singular cargo copy
(`"1 Box"`) reads correctly. The detail-view formatter selects
`name` when `count === 1` and `name_plural` when `count !== 1`.

## When to run

- After deploying SHA-66 (`feat(shipments): enrich shipment detail
  API contract`) into a target environment.
- Before validating the redesigned shipment-detail page against that
  environment's data.
- Once per target environment whose database may already contain
  `package_types` rows. Run separately against each environment's
  database — backfilling one environment does not affect another.

## Required Repo

Run every command in this runbook from the **`shanoo-api`** repository
root on the target environment. The npm script does not exist in
`shanoo-portal` or `shanoo-mobile`.

```
cd /path/to/shanoo-api
```

## Environments Checklist

This is an instruction sheet, not a completion log. An environment row
stays `PENDING` until the operator records real audit output below.

| Environment | Initial audit (missing counts) | Backfill complete? | Verifying audit (must be all zero) | Operator / Date |
|-------------|--------------------------------|--------------------|------------------------------------|-----------------|
| local/dev   | PENDING                        | PENDING            | PENDING                            | PENDING         |
| staging     | PENDING                        | PENDING            | PENDING                            | PENDING         |
| production  | PENDING                        | PENDING            | PENDING                            | PENDING         |

Fill a row only with the actual missing-counts output and operator
name + date. Leave it `PENDING` if not yet verified.

## Safety Notes

- The audit script is read-only and never writes to `package_types`.
- The PATCH route is operator-admin gated at both the route layer
  (`requireOperatorAdmin`) and the validation layer (canonical key
  pattern, non-empty `name_plural` when supplied).
- Until each row carries `key` and `name_plural`, the shipment-detail
  view degrades gracefully — `package_type: null` plus a backend-owned
  generic `package_summary` label. No fake `key` or fabricated plural
  is ever emitted.
- The partial unique index on `key` (`partialFilterExpression:
  { key: { $type: 'string' } }`) tolerates rows that still have no
  `key`, so the rollout can proceed row-by-row without blocking
  unrelated writes.
- The audit is idempotent: re-running it just re-reads `package_types`.

## Failure Handling

- **`npm run audit:sha-66-package-types-rollout` is not found:** the
  SHA-66 API commit was not pulled on this host. Confirm the deploy
  pulled the commit and that `package.json` carries the
  `audit:sha-66-package-types-rollout` script, then retry.
- **PATCH returns `validation.package_type_key_invalid`:** the
  submitted `key` does not match `^[a-z][a-z0-9_]{0,63}$`. Use a
  lowercase ASCII token (e.g. `padded_envelope`).
- **PATCH returns `validation.package_type_key_already_exists`:** the
  submitted `key` is already used by another active package type in
  the same environment. Pick a different canonical key or unify the
  two rows administratively before retrying.
- **PATCH returns `validation.package_type_name_plural_required`:**
  the submitted `name_plural` was empty. Submit a non-empty string.
- **Detail view still shows generic `1 package` after backfill:**
  re-run the audit — the row likely still lacks one of the contract
  fields, or the lookup is being made by a path that does not consume
  the detail view (e.g. the public tracking view intentionally keeps
  the lean `{ label }` shape).

## Deployment Report Requirement

Every deploy report for SHA-66 must include, per environment it was
deployed to:

- environment name
- initial audit output (counts of rows missing `key`, `name_plural`,
  `name_plural_ar`)
- whether the per-row PATCH backfill was completed
- verifying audit output (must show all three counts as zero)
- whether any action remains (e.g. environments still `PENDING`)

A deploy of SHA-66 is not complete for an environment until its
verifying audit output is captured in the deploy report.
