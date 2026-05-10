> **Historical note — superseded.** This default-location planning / slice document has been folded into active architecture docs. Current code-backed truth lives in [`capability-model.md`](../../architecture/capability-model.md) for account-context membership shape, [`shipment-lifecycle-architecture.md`](../../architecture/shipment-lifecycle-architecture.md) for shipment-create origin derivation, and [`master-data-phase1.md`](../../architecture/master-data-phase1.md) for location/destination data meaning. Code and tests remain authoritative.
> Do not treat this archived document as current implementation truth.



# Slice 3 Builder Prompt

Date: May 5, 2026

Use this prompt after Slice 2 is approved and merged. Slice 3 updates `shanoo-portal` to consume the default-location backend contract and stop carrying the old default ship-from city model.

```text
You are implementing Slice 3 of the Default Location clean-break plan in shanoo-portal.

This is a surgical portal contract update. Do not broaden scope.

Goal:
Make the portal use the backend default-location contract:

membership.default_location_id -> location.destination_id -> shipment.from_city_id

Portal member/account UI should manage `default_location_id` as a location authority field.
Portal logistics shipment creation should not derive or submit `from_city_id`; the backend owns that derivation after Slice 2.
Customer-origin shipment creation, if supported by this portal flow, must still submit an explicit `from_city_id` because the backend rejects customer-origin omission with `validation.shipment_from_city_id_required`.

You may edit files in shanoo-portal only.
Do not edit shanoo-api.
Do not edit shanoo-mobile.
Do not commit or push unless explicitly requested.

Git workflow first:
1. Run `git status --short --branch` in shanoo-portal.
2. Run `git fetch origin`.
3. Confirm backend Slice 1 and Slice 2 are merged into shanoo-api main.
4. Confirm whether you are already on the intended portal branch.
5. If not already on the intended branch, create it from up-to-date portal main:
   `git checkout main`
   `git pull --ff-only origin main`
   `git checkout -b feature/default-location-slice-3`
6. Preserve unrelated user/WIP changes.
7. Do not commit or push unless explicitly requested.

Read first, in order:
1. `../shanoo-api/docs/architecture/default-location/default-location-plan.md`
2. `../shanoo-api/docs/architecture/default-location/audit-default-location.md`
3. `../shanoo-api/docs/architecture/default-location/slice-1-completed-work.md`
4. `../shanoo-api/docs/architecture/default-location/slice-2-completed-work.md`
5. `../shanoo-api/docs/architecture/ai-development-prompting-guide.md`
6. `TESTING.md`
7. `tests/TEST_MAP.md`
8. Current portal git diff
9. Current portal account-context, member form, user/member management, shipment-create dialog, and tests

Authority order:
1. Current portal code is source of truth for current UI behavior.
2. `slice-1-completed-work.md` is source of truth for account/member/default-location response and mutation contracts.
3. `slice-2-completed-work.md` is source of truth for shipment-create `from_city_id` behavior.
4. `default-location-plan.md` is source of truth for the clean-break target model.
5. `audit-default-location.md` is implementation guidance, but the completed-work docs override it if there is drift.

Backend contracts already in force:

Slice 1 account/member contract:
- Member create/edit request field is `default_location_id`.
- Retired request field `default_ship_from_city_id` is rejected by backend.
- Member list responses return `default_location_id` plus hydrated `default_location`.
- Account context returns `membership.default_location_id` plus hydrated `membership.default_location`.
- `default_location` carries nested destination data.
- Retired response fields `default_ship_from_city_id` and `default_ship_from_city` are not active account/member response fields.

Slice 2 shipment-create contract:
- `from_city_id` is optional at the backend request validator boundary.
- Logistics-origin shipment create omits `from_city_id`; backend derives it from `activeMembership.default_location_id.destination_id`.
- If logistics-origin create supplies `from_city_id`, backend requires it to match the active member default location destination.
- Customer-origin shipment create requires explicit `from_city_id` and does not consult membership default location.
- `from_city_id: ""` is invalid at endpoint and service layer.
- Backend emits clean location-named errors including:
  - `validation.member_default_location_required`
  - `validation.member_default_location_invalid_or_inactive`
  - `validation.member_default_location_account_mismatch`
  - `validation.member_default_location_destination_invalid`
  - `validation.shipment_from_city_id_required`
  - `validation.shipment_from_city_id_member_default_location_mismatch`
  - `validation.from_city_id_invalid`

Critical shape distinction:
- Backend service reads populated membership field: `activeMembership.default_location_id.destination_id`.
- Portal account context reads response alias: `membership.default_location.destination_id`.
- Portal must not implement logistics derivation. It may display `default_location.destination`, but it must not submit derived logistics `from_city_id`.

Hard rules:
- No compatibility shim.
- No dual-field reads.
- No fallback from `default_ship_from_city_id`.
- Do not read `default_ship_from_city_id`.
- Do not write `default_ship_from_city_id`.
- Do not use `default_ship_from_city` in active portal code.
- No `default_operating_location_id`.
- No `legacy_default_ship_from_city_id`.
- No `v2_default_location_id`, `v3_default_location_id`, or phase/version field names.
- No shipment `from_location_id`.
- No `origin_location_id`, `allowed_location_ids`, or `active_location_id`.
- No backend edits.
- No mobile edits.
- No single-active-location fallback for logistics shipment origin.
- No client-side logistics `from_city_id` derivation.
- No pickup/action/lifecycle/driver-dispatch rewrite.
- No broad UI redesign or unrelated refactor.
- No commits or pushes.

Implement only Slice 3:
Portal account/member default-location contract, portal shipment-create contract cleanup, i18n, and focused tests.

Likely files to inspect and update:
- `src/lib/account-context/account-context.tsx`
- `src/lib/account-context/account-context.test.tsx`
- `src/features/accounts/components/account-details/types.ts`
- `src/features/accounts/components/account-details/MemberFormModal.tsx`
- `src/features/accounts/components/account-details/MemberFormModal.test.tsx`
- `src/features/accounts/components/AccountDetailsView.tsx`
- `src/features/accounts/components/AccountDetailsView.test.tsx`
- `src/features/users/components/UsersView.tsx`
- `src/features/users/components/UsersView.test.tsx`
- `src/features/shipments/components/CreateShipmentDialog.tsx`
- `src/features/shipments/components/CreateShipmentDialog.test.tsx`
- `src/features/shipments/lib/create-shipment-form.ts`
- `src/features/shipments/lib/create-shipment-form.test.ts`
- `src/messages/en.json`
- `src/messages/ar.json`
- `tests/TEST_MAP.md` if test coverage mapping needs updating

Do not assume this list is complete. Search the portal for retired terms before editing.

Required portal changes:

1. Account context contract
- In `src/lib/account-context/account-context.tsx`, remove active parsing of `default_ship_from_city_id` and `default_ship_from_city`.
- Parse backend response shape:
  - `data.membership.default_location_id`
  - `data.membership.default_location`
  - nested `default_location.destination` / `default_location.destination_id`
- Expose a clear portal context shape for default location.
- Prefer explicit names that distinguish location authority from city geography, for example:
  - `defaultLocationId`: the location id (`membership.default_location_id`)
  - `defaultLocation`: hydrated location object
  - `defaultLocationDestinationId` or similarly clear name: the city id (`membership.default_location.destination_id`)
- Do not name a city id `defaultLocationId` if it actually stores `destination_id`. Avoid this ambiguity.
- Missing or malformed `default_location` should resolve to `null` values, not old-field fallback.
- Remove the legacy top-level fallback branch and its tests.

2. Account/member types and response display
- In account/member types, replace:
  - `default_ship_from_city_id` -> `default_location_id`
  - `default_ship_from_city` -> `default_location`
- Hydrated `default_location` should include enough fields for display:
  - `id` / `_id` if current local patterns use both
  - `name`
  - `name_ar`
  - `is_active`
  - `destination_id`
  - optional nested `destination` with city label fields
- Account/member tables and detail views should display default location information, not default ship-from city.
- If showing geography, present it as location with city context, not city-as-authority.

3. Member form default location selector
- In `MemberFormModal.tsx`, replace form field `defaultShipFromCityId` with `defaultLocationId`.
- Load active account locations from the existing locations endpoint, not city destinations.
- Use account-scoped active locations. Prefer existing API client/query conventions.
- Do not query `/destinations?type=city` for the member default selector.
- Display location name (`name` / `name_ar`) and include city context from nested destination if already returned and useful.
- For logistics accounts, keep default location required in the UI if that is the existing local pattern for required member fields.
- For customer/operator accounts, preserve the backend exemption and do not require default location.
- Submit `default_location_id` in create/edit payloads.
- Never submit `default_ship_from_city_id`.
- Empty string must not be silently submitted as a default location id. Use `null` or omit according to existing local payload patterns and backend contract.

4. Users/account member mutation payloads
- In `UsersView.tsx` and `AccountDetailsView.tsx`, replace payload field `default_ship_from_city_id` with `default_location_id`.
- Update local form payload types from `defaultShipFromCityId` to `defaultLocationId`.
- Do not keep dual payload fields.
- Do not retain fallback logic that sends old field names when new field is absent.

5. Create shipment dialog
- In `CreateShipmentDialog.tsx`, remove client-side logistics `from_city_id` derivation.
- Remove the single-active-location fallback for logistics shipment origin.
- For logistics-origin creates:
  - do not include `from_city_id` in the POST payload.
  - display default location / city information from account context if useful, but display only.
  - if the active logistics member has no default location, surface the backend error or a blocking UI state based on `validation.member_default_location_required`; do not derive locally from locations.
- For customer-origin creates, if this portal flow supports customer-origin shipment creation:
  - keep an explicit `from_city_id` source.
  - include explicit `from_city_id` in the POST payload.
  - do not rely on membership default location.
- If current portal only supports logistics-origin shipment creation, do not invent a new customer-origin UI. Just ensure logistics create omits `from_city_id`.
- Keep existing shipment create workflow, steps, sender/recipient/package/routing behavior, and validation unless directly tied to the old origin-city derivation.

6. Create shipment form/payload builder
- Inspect `src/features/shipments/lib/create-shipment-form.ts` and related tests.
- Remove logistics-origin default city auto-fill from payload building.
- Ensure logistics-origin payloads omit `from_city_id` entirely, not send `null` or `""`.
- Preserve explicit customer-origin `from_city_id` if the form supports it.
- Do not add `from_location_id`.

7. i18n
- Rename account UI keys from default ship-from city terminology to default location terminology.
- Use keys such as:
  - `accounts_ui.default_location_label`
  - `accounts_ui.default_location_placeholder`
  - `accounts_ui.default_location_empty_option`
  - `accounts_ui.default_location_missing_label`
  - `accounts_ui.default_location_invalid`
- Update English copy to "Default Location" language.
- Update Arabic copy consistently.
- Remove old `accounts_ui.default_ship_from_city_*` keys if no active code references them.
- Run i18n coverage checks if available.

8. Error handling / copy
- Ensure portal error display can surface backend keys:
  - `validation.member_default_location_required`
  - `validation.member_default_location_invalid_or_inactive`
  - `validation.member_default_location_account_mismatch`
  - `validation.member_default_location_destination_invalid`
  - `validation.shipment_from_city_id_required`
  - `validation.shipment_from_city_id_member_default_location_mismatch`
  - `validation.from_city_id_invalid`
- Do not add frontend-only fallback behavior for these errors.
- If portal has local message maps, update them to new keys.

Tests to add/update:

1. Account context tests
- `src/lib/account-context/account-context.test.tsx`
- Remove old `defaultShipFromCityId` mapping tests.
- Add tests for new default-location response shape:
  - extracts `defaultLocationId` from `membership.default_location_id`.
  - extracts city/destination id from `membership.default_location.destination_id` or nested destination shape, using the chosen context property name.
  - exposes hydrated `defaultLocation` if the context should expose it.
  - missing/null/malformed `default_location` resolves to null values.
  - no top-level/default-ship-from-city fallback is used.

2. Member form tests
- `src/features/accounts/components/account-details/MemberFormModal.test.tsx`
- Mock `/locations` responses, not `/destinations?type=city`.
- Assert active account locations are requested.
- Assert selector displays location names.
- Assert logistics required validation uses location language.
- Assert create/edit emits `default_location_id`.
- Assert payload never emits `default_ship_from_city_id`.
- Assert invalid/missing selected location errors use default location copy.

3. Users/account member tests
- `src/features/users/components/UsersView.test.tsx`
- `src/features/accounts/components/AccountDetailsView.test.tsx`
- Update add/edit payload assertions from `default_ship_from_city_id` to `default_location_id`.
- Assert old field is absent.
- Update fixtures to hydrated `default_location` shape.

4. Create shipment dialog tests
- `src/features/shipments/components/CreateShipmentDialog.test.tsx`
- Update account context mock to the new default-location shape.
- Remove expectations that logistics create pre-fills/submits `from_city_id` from account context.
- Add/adjust test proving logistics create POST omits `from_city_id`.
- Add/adjust test proving single-active-location fallback is not used for logistics origin.
- If customer-origin create is supported, add/keep test proving explicit customer `from_city_id` is sent.
- Assert no `from_location_id` is submitted.

5. Create shipment form tests
- `src/features/shipments/lib/create-shipment-form.test.ts`
- Ensure logistics payload builder omits `from_city_id`.
- Ensure no empty string `from_city_id` is emitted.
- Preserve explicit customer-origin city behavior if present.

6. i18n/tests map
- Update `tests/TEST_MAP.md` if it maps account/member/shipment-create tests.
- Run `npm run i18n:check` if available.

Verification commands from shanoo-portal root:
- `npm test -- src/lib/account-context/account-context.test.tsx`
- `npm test -- src/features/accounts/components/account-details/MemberFormModal.test.tsx`
- `npm test -- src/features/users/components/UsersView.test.tsx`
- `npm test -- src/features/accounts/components/AccountDetailsView.test.tsx`
- `npm test -- src/features/shipments/components/CreateShipmentDialog.test.tsx`
- `npm test -- src/features/shipments/lib/create-shipment-form.test.ts`
- `npm test`
- `npm run lint`
- `npm run i18n:check`
- `git diff --check`

If a listed test file does not exist or the test command pattern differs, use the closest existing portal test command and report the adjustment.

Required grep checks from shanoo-portal root:
- `rg -n 'default_ship_from_city_id|default_ship_from_city|defaultShipFromCity|default_ship_from_city' src tests`
- `rg -n 'default_operating_location_id|legacy_default_ship_from_city_id|v2_default_location_id|v3_default_location_id|phase_default_location_id' src tests`
- `rg -n 'from_location_id|origin_location_id|allowed_location_ids|active_location_id' src tests`
- `rg -n 'from_city_id' src/features/shipments src/lib src/features/accounts src/features/users tests`

Expected grep result:
- No active portal code references to `default_ship_from_city_id`, `default_ship_from_city`, `defaultShipFromCity`, or `default_ship_from_city`.
- Old terms may remain only in docs, archived files, or explicit negative tests if such tests are truly useful. Prefer removing old portal test fixtures instead of preserving old terminology.
- No forbidden default-operating/versioned/phase field names.
- No `from_location_id` or shipment origin-location field.
- `from_city_id` should not appear in logistics-origin shipment-create submission code. Any remaining `from_city_id` should be explicit customer-origin behavior, existing unrelated list/filter behavior, or tests proving omission for logistics.

Final response requirements:

1. Branch
- Current branch name.
- Whether it was created from up-to-date origin/main.
- Whether anything was committed or pushed.

2. Files Changed
- List every file changed.
- For each file, give one sentence explaining why it changed.

3. Scope Confirmation
- Confirm the task stayed inside Slice 3 portal scope.
- Confirm no shanoo-api or shanoo-mobile files were changed.
- Confirm no shipment `from_location_id` or origin-location field was added.
- List anything intentionally deferred to Slice 4/5.

4. Evidence
- Include grep commands and summaries.
- Include where account context parses `default_location`.
- Include where member forms load locations and submit `default_location_id`.
- Include where logistics shipment create omits `from_city_id`.
- Include proof that old `default_ship_from_city*` portal fields are no longer active.

5. Tests
- List every command run.
- Mark each command pass/fail.
- For failures, include failing test names and likely reason.

6. Known Gaps
- List remaining Slice 4 mobile work.
- List Slice 5 final retirement work.
- List assumptions or blockers discovered, especially whether portal supports customer-origin shipment creation.

7. Safety Check
- Confirm no compatibility shim, dual-field read, old-field fallback, single-active-location logistics fallback, unrelated refactor, backend edit, mobile edit, unauthorized commit/push, or portal-side logistics `from_city_id` derivation was introduced.
```
