> **Historical note — superseded.** This default-location planning / slice document has been folded into active architecture docs. Current code-backed truth lives in [`capability-model.md`](../../architecture/capability-model.md) for account-context membership shape, [`shipment-lifecycle-architecture.md`](../../architecture/shipment-lifecycle-architecture.md) for shipment-create origin derivation, and [`master-data-phase1.md`](../../architecture/master-data-phase1.md) for location/destination data meaning. Code and tests remain authoritative.
> Do not treat this archived document as current implementation truth.

# Slice 5 Builder Prompt

Date: May 6, 2026

Use this prompt after Slice 1, Slice 2, Slice 3, and Slice 4 are
approved. Slice 5 is the final retirement pass for the Default Location
clean-break plan across `shanoo-api`, `shanoo-portal`, and
`shanoo-mobile`.

````text
You are implementing Slice 5 of the Default Location clean-break plan.

This is a final-retirement and verification slice across all three repos:

- shanoo-api
- shanoo-portal
- shanoo-mobile

Goal:
Retire the old default ship-from-city model completely from active code,
tests, request handling, response handling, i18n, fixtures, and docs that
describe current behavior.

Final model:

membership.default_location_id -> location.destination_id -> shipment.from_city_id

Important authority rule:
- `default_location_id` is the persisted membership authority field.
- `default_location` is a hydrated display alias in responses.
- `from_city_id` remains shipment city geography.
- Logistics shipment-create clients omit `from_city_id`; backend derives it.
- Customer-origin shipment-create, if supported by any active flow, must send explicit `from_city_id`.

You may edit all three repos only as needed for final retirement.
Do not commit or push unless explicitly requested.

Git workflow first:
1. Run `git status --short --branch` in each repo:
   - `shanoo-api`
   - `shanoo-portal`
   - `shanoo-mobile`
2. Preserve unrelated user/WIP changes.
3. Do not reset, checkout away, delete unrelated files, commit, or push unless explicitly requested.
4. If unrelated dirty files exist, leave them alone and report them.

Read first, in order:
1. `shanoo-api/docs/architecture/default-location/default-location-plan.md`
2. `shanoo-api/docs/architecture/default-location/audit-default-location.md`
3. `shanoo-api/docs/architecture/default-location/slice-1-completed-work.md`
4. `shanoo-api/docs/architecture/default-location/slice-2-completed-work.md`
5. `shanoo-api/docs/architecture/default-location/slice-3-completed-work.md`
6. `shanoo-api/docs/architecture/default-location/slice-4-completed-work.md`
7. `shanoo-api/docs/architecture/ai-development-prompting-guide.md`
8. Each repo's `TESTING.md` / README / package scripts as needed
9. Current git diff in all three repos

Authority order:
1. Current code is source of truth for active behavior.
2. Slice completed-work docs are source of truth for approved contracts.
3. `default-location-plan.md` is source of truth for target architecture.
4. `audit-default-location.md` is guidance, but completed-work docs override it if there is drift.

Hard rules:
- No compatibility shim.
- No dual-field authority read.
- No fallback from `default_ship_from_city_id`.
- Do not read `default_ship_from_city_id` in active code.
- Do not write `default_ship_from_city_id` in active code.
- Do not read `default_ship_from_city` in active code.
- Do not write `default_ship_from_city` in active code.
- Do not keep `defaultShipFromCity*` names in active code.
- Do not keep UI copy that treats city as membership authority.
- Do not keep active i18n keys for retired ship-from-city concepts.
- Do not use `default_operating_location_id`.
- Do not use `legacy_default_ship_from_city_id`.
- Do not use `v2_default_location_id`, `v3_default_location_id`, `phase_default_location_id`, or rollout/version field names.
- Do not add shipment `from_location_id`.
- Do not add `origin_location_id`, `allowed_location_ids`, or `active_location_id`.
- Do not reintroduce client-side logistics `from_city_id` derivation.
- Do not reintroduce a single-active-location fallback for shipment origin.
- Do not invent customer-origin UI.
- Do not change pickup-location, scanner, lifecycle, dispatch, labels, account roles, or action buttons unless the change is only to remove retired default-location naming.
- Do not broaden scope into own-network terminal actions.

Allowed remaining references:
- Historical architecture docs under `docs/architecture/default-location/**` may mention retired names when documenting what was replaced.
- Completed-work docs may mention retired names as history.
- Negative tests may mention retired names only when they prove old fields are ignored, rejected, or absent.
- One-off local repair scripts may mention old fields only if clearly archived or documented as non-app-code; prefer moving them under archived docs/scripts or deleting if obsolete.

Disallowed remaining references:
- Active source reads/writes.
- Active request or response types.
- Active validation schemas except explicit rejection of retired request field names.
- Active i18n keys/copy used by UI.
- Active fixtures that make old fields look supported.
- Tests that use old field names as normal expected shape.
- Docs outside historical/default-location docs that describe old fields as current behavior.

Repo-specific checks and likely cleanup:

## shanoo-api

Search active backend code and tests for retired fields and wire keys.

Likely active areas to verify:
- `src/modules/user_roles/**`
- `src/modules/accounts/**`
- `src/modules/shipments/**`
- `src/config/messageKeys.shared.json`
- `src/utils/responseMessages.js`
- `tests/**`
- `scripts/**`
- `docs/**` outside `docs/architecture/default-location/**`

Expected final API state:
- `user_roles.default_location_id` is the only membership authority field.
- Account member create/edit accepts `default_location_id` only.
- Retired request field `default_ship_from_city_id` is rejected, if the explicit rejection remains part of the validator contract.
- Account context and member list responses return `default_location_id` and hydrated `default_location` only.
- Shipment create derives logistics `from_city_id` from `activeMembership.default_location_id.destination_id` when omitted.
- Shipment create no longer emits old wire keys:
  - `validation.shipment_member_default_ship_from_city_required`
  - `validation.shipment_member_default_ship_from_city_invalid_or_inactive`
  - `validation.shipment_from_city_context_mismatch`
- No shipment `from_location_id` or origin-location authority exists.

Backend cleanup targets:
- Remove retired message keys from `messageKeys.shared.json` if no active code or negative tests require them.
- Remove retired response messages from `responseMessages.js` if no active code or negative tests require them.
- Remove stale fixtures that carry `default_ship_from_city_id` as a normal member shape.
- Keep only explicit negative tests for forbidden old request fields.

## shanoo-portal

Search active portal code, tests, fixtures, and i18n.

Expected final portal state:
- Account context parses `membership.default_location_id` and `membership.default_location`.
- Member forms load account-scoped locations and submit `default_location_id`.
- Logistics member create/edit requires default location and never sends `null` or `default_ship_from_city_id`.
- Customer/operator member payloads omit default location.
- Logistics shipment create omits `from_city_id` from the final POST.
- Portal may use `defaultLocationDestinationId` only for client-side same-city / delivery-through UI comparison, never as a submitted logistics origin city.
- No single-active-location fallback.
- UI copy says Default Location, not Default Ship From City.

Portal cleanup targets:
- Remove active `default_ship_from_city*` type names, variable names, labels, i18n keys, and fixtures.
- Keep only negative tests proving old field absence/rejection, if still useful.
- Remove stale docs/test maps that describe old fields as current.

## shanoo-mobile

Search active mobile code, tests, fixtures, and i18n.

Expected final mobile state:
- Account context types include `membership.default_location_id` and hydrated `membership.default_location` only.
- Account screen displays default location with city context from nested destination.
- Capability selector is `showDefaultLocation`.
- Create shipment readiness reads `membership.default_location_id` only.
- Mobile logistics shipment create omits `from_city_id` from final POST.
- Hydrated `default_location.id` / `_id` is never an authority fallback.
- No `shipFromCity` UI key remains.
- No old backend validation keys remain active in i18n.

Mobile cleanup targets:
- Remove active `default_ship_from_city*`, `defaultShipFromCity*`, and `shipFromCity` names.
- Keep only explicit negative tests, if any.
- Remove stale fixtures that make the old shape look supported.

Required greps:

Run from workspace root or per repo with equivalent scoped commands.

```sh
rg -n "default_ship_from_city_id|default_ship_from_city|defaultShipFromCity|default_ship_from_city|shipFromCity|shipment_member_default_ship_from_city|shipment_from_city_context_mismatch" shanoo-api shanoo-portal shanoo-mobile

rg -n "default_operating_location_id|legacy_default_ship_from_city_id|v2_default_location_id|v3_default_location_id|phase_default_location_id|legacy_|v2_|v3_|phase_" shanoo-api/src shanoo-api/tests shanoo-portal/src shanoo-portal/tests shanoo-mobile/src

rg -n "from_location_id|origin_location_id|allowed_location_ids|active_location_id" shanoo-api/src shanoo-api/tests shanoo-portal/src shanoo-portal/tests shanoo-mobile/src

rg -n "from_city_id" shanoo-portal/src/features/shipments shanoo-portal/src/lib shanoo-portal/tests shanoo-mobile/src/features/shipments/create shanoo-mobile/src
````

Expected grep interpretation:

- Retired default ship-from-city names should have zero active source matches.
- Allowed matches must be documented individually as historical docs, archived scripts, or negative tests.
- No forbidden default-operating / legacy / versioned / phase field names in active source or tests.
- No `from_location_id` or origin-location shipment field in active source.
- `from_city_id` must not appear in logistics-origin client POST builders. Any remaining client-side `from_city_id` must be display/comparison-only draft state, explicit customer-origin behavior, existing unrelated query/filter code, backend code, or tests proving omission for logistics.

Suggested verification commands:

From `shanoo-api`:

```sh
npm test
git diff --check
```

From `shanoo-portal`:

```sh
npm test
npm run lint
npm run i18n:check
git diff --check
```

If a portal command is unavailable or a known pre-existing lint issue remains, report it with exact output and whether Slice 5 changed the count.

From `shanoo-mobile`:

```sh
npm test
npx tsc --noEmit
git diff --check
```

If the local mobile test command differs, use the closest existing command and report the adjustment.

Focused tests to run when files are touched:

- API account/member tests if backend account code changes.
- API shipment-create tests if backend shipment-create code changes.
- Portal account context / member form / shipment create tests if portal code changes.
- Mobile account context / account screen / shipment create tests if mobile code changes.

Implementation instructions:

1. Start with greps. Classify every match as active bug, allowed historical doc, allowed negative test, or obsolete artifact.
2. Remove active bugs surgically.
3. Prefer deleting stale old-field fixtures over preserving compatibility-looking data.
4. If a negative test still needs the old field name, make the test name/assertion explicit that the old field is rejected/ignored/absent.
5. Update docs outside `docs/architecture/default-location/**` only when they describe old behavior as current.
6. Do not edit completed-work docs just to remove historical mentions; those are allowed historical records.
7. Do not reformat unrelated files.

Final response requirements:

1. Branch / git state

- Current branch for each repo.
- Whether anything was committed or pushed.
- Unrelated dirty files left untouched.

2. Files changed

- Group by repo.
- One sentence per file explaining why it changed.

3. Retirement summary

- State what active retired references were removed.
- State what allowed references remain and why.
- Confirm final contract:
  - `membership.default_location_id`
  - hydrated `default_location`
  - backend-derived logistics `from_city_id`
  - no shipment `from_location_id`

4. Grep evidence

- Include every required grep command.
- Summarize match counts and classify remaining matches.

5. Tests

- List every command run.
- Mark pass/fail.
- For failures, include failing test names and likely reason.

6. Safety checklist

- Confirm no compatibility shim.
- Confirm no dual-field authority reads.
- Confirm no fallback from retired fields.
- Confirm no client-side logistics `from_city_id` derivation.
- Confirm no single-active-location fallback.
- Confirm no forbidden origin-location field.
- Confirm no unrelated pickup/location/scanner/lifecycle/action work.
- Confirm no portal/mobile customer-origin UI invention.

7. Known gaps

- List only real remaining gaps. If none, say the Default Location clean-break is ready for final review/merge.

```

```
