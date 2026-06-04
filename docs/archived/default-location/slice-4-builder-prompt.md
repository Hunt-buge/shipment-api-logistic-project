> **Historical note — superseded.** This default-location planning / slice document has been folded into active architecture docs. Current code-backed truth lives in [`capability-model.md`](../../architecture/capability-model.md) for account-context membership shape, [`shipment-lifecycle-architecture.md`](../../architecture/shipment-lifecycle-architecture.md) for shipment-create origin derivation, and [`master-data-phase1.md`](../../architecture/master-data-phase1.md) for location/destination data meaning. Code and tests remain authoritative.
> Do not treat this archived document as current implementation truth.

# Slice 4 Builder Prompt

Date: May 5, 2026

Use this prompt after Slice 3 is approved and merged. Slice 4 updates
`shanoo-mobile` to consume the clean default-location backend contract
and stop carrying the retired default ship-from-city model.

````text
You are implementing Slice 4 of the Default Location clean-break plan in shanoo-mobile.

This is a surgical mobile contract update. Do not broaden scope.

Goal:
Make the mobile app consume the backend default-location contract:

membership.default_location_id -> location.destination_id -> shipment.from_city_id

Mobile account UI should display `default_location` as the member's default location, with city context from the nested destination.
Mobile logistics shipment creation must not derive or submit `from_city_id`; the backend owns derivation after Slice 2.
Customer-origin shipment creation, if mobile ever supports it, must send an explicit `from_city_id`. Do not invent customer-origin UI in this slice.

You may edit files in shanoo-mobile only.
Do not edit shanoo-api.
Do not edit shanoo-portal.
Do not commit or push unless explicitly requested.

Git workflow first:
1. Run `git status --short --branch` in shanoo-mobile.
2. Run `git fetch origin`.
3. Confirm backend Slice 1 and Slice 2 are merged, and portal Slice 3 is approved/merged or explicitly available as the current contract reference.
4. Confirm whether you are already on the intended mobile branch.
5. If not already on the intended branch, create it from up-to-date mobile main:
   `git checkout main`
   `git pull --ff-only origin main`
   `git checkout -b feature/default-location-slice-4`
6. Preserve unrelated user/WIP changes.
7. Do not commit or push unless explicitly requested.

Read first, in order:
1. `../shanoo-api/docs/architecture/default-location/default-location-plan.md`
2. `../shanoo-api/docs/architecture/default-location/slice-1-completed-work.md`
3. `../shanoo-api/docs/architecture/default-location/slice-2-completed-work.md`
4. `../shanoo-api/docs/architecture/default-location/slice-3-completed-work.md`
5. `../shanoo-api/docs/architecture/default-location/audit-default-location.md`
6. `../shanoo-api/docs/architecture/ai-development-prompting-guide.md`
7. `package.json`
8. Current mobile git diff
9. Current mobile account-context, account screen, capability selector, shipment-create API/screen, i18n, and related tests

Authority order:
1. Current mobile code is source of truth for current UI behavior and local test style.
2. `slice-1-completed-work.md` is source of truth for account/member/default-location response contracts.
3. `slice-2-completed-work.md` is source of truth for shipment-create `from_city_id` behavior.
4. `slice-3-completed-work.md` is source of truth for the client-side persistence-vs-display distinction already enforced in portal.
5. `default-location-plan.md` is source of truth for the clean target model.
6. `audit-default-location.md` is implementation guidance, but completed-work docs override it if there is drift.

Backend contracts already in force:

Slice 1 account context contract:
- `/accounts/context/current` returns `data.membership.default_location_id` plus hydrated `data.membership.default_location`.
- `default_location` contains the location id/name/name_ar/is_active, `destination_id`, and optionally nested `destination` city details.
- Retired response fields `default_ship_from_city_id` and `default_ship_from_city` are not active account-context fields.
- Logistics memberships require a valid default location; customer/operator memberships are exempt.

Slice 2 shipment-create contract:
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
- Mobile account context reads response alias: `data.membership.default_location.destination_id` / `data.membership.default_location.destination`.
- Mobile may display the default location and city context.
- Mobile must not implement logistics derivation or submit a derived logistics `from_city_id`.

Current mobile problem map:
- `src/features/accounts/api/accountContext.ts` still types `default_ship_from_city_id` and `default_ship_from_city`.
- `src/features/shell/screens/AccountScreen.tsx` reads `default_ship_from_city`, stores `defaultShipFromCity`, and labels the row `account.sections.shipFromCity`.
- `src/features/accounts/lib/capabilitySelectors.ts` exposes `showDefaultShipFromCity`.
- `src/features/shipments/create/lib/createShipment.api.ts` uses reason literal `default_ship_from_city_missing`, accepts `defaultShipFromCityId`, accepts `fromCityId`, and includes `from_city_id` in the payload.
- `src/features/shipments/create/screens/CreateShipmentScreen.tsx` stores `defaultShipFromCityId`, reads `membership.default_ship_from_city_id`, blocks submit on that state, and calls `createShipment({ draft, fromCityId })`.
- `src/i18n/en.ts` and `src/i18n/ar.ts` still contain ship-from-city copy and retired validation keys.
- Tests still use old context fixtures and old reason/error names.

Hard rules:
- No compatibility shim.
- No dual-field reads.
- No fallback from `default_ship_from_city_id`.
- Do not read `default_ship_from_city_id` in active mobile code.
- Do not read `default_ship_from_city` in active mobile code.
- Do not write `default_ship_from_city_id`.
- Do not keep `defaultShipFromCity*` names in active mobile code.
- Do not keep `shipment_member_default_ship_from_city_*` or `shipment_from_city_context_mismatch` as active i18n / error keys.
- No `default_operating_location_id`.
- No `legacy_default_ship_from_city_id`.
- No `v2_default_location_id`, `v3_default_location_id`, or phase/version field names.
- No shipment `from_location_id`.
- No `origin_location_id`, `allowed_location_ids`, or `active_location_id`.
- No client-side logistics `from_city_id` derivation.
- No logistics `from_city_id` in the final `POST /shipments` payload.
- No single-active-location fallback for shipment origin.
- No customer-origin shipment-create UI invention.
- No pickup-location, action button, lifecycle/status, tracking, scanner, label, or driver-dispatch rewrite.
- No broad UI redesign or unrelated refactor.
- No backend edits.
- No portal edits.
- No commits or pushes.

Implement only Slice 4:
Mobile account context shape, mobile account display copy, mobile shipment-create payload cleanup, i18n, and focused tests.

Likely files to inspect and update:
- `src/features/accounts/api/accountContext.ts`
- `src/features/shell/screens/AccountScreen.tsx`
- `src/features/accounts/lib/capabilitySelectors.ts`
- `src/features/accounts/lib/capabilitySelectors.test.ts`
- `src/features/shipments/create/lib/createShipment.api.ts`
- `src/features/shipments/create/lib/createShipment.api.test.ts`
- `src/features/shipments/create/screens/CreateShipmentScreen.tsx`
- `src/features/shipments/create/screens/CreateShipmentScreen.test.tsx`
- `src/i18n/en.ts`
- `src/i18n/ar.ts`

Do not assume this list is complete. Search `shanoo-mobile/src` before editing.

Required mobile changes:

1. Account context contract
- In `src/features/accounts/api/accountContext.ts`, replace membership fields:
  - `default_ship_from_city_id` -> `default_location_id`
  - `default_ship_from_city` -> `default_location`
- Type the hydrated default location with:
  - `id` / `_id` if local helpers need both
  - `name`
  - `name_ar`
  - `is_active`
  - `destination_id`
  - optional nested `destination` with `id`, `_id`, `name`, `name_ar`, `type`, `is_active`
- Do not include retired fields as optional compatibility fields on the active response type.
- If you add helpers, use explicit names that distinguish location id from destination/city id.

2. Account screen display
- In `src/features/shell/screens/AccountScreen.tsx`, replace `defaultShipFromCity` state and resolver names with default-location names.
- Read `context.data.membership.default_location`, not retired city fields.
- Display the location name as the primary value.
- If the nested destination is present, include city context in a compact display string such as `<Location name> · <City name>` or the closest existing mobile style.
- Respect locale: Arabic prefers `name_ar` then `name`; English prefers `name` then `name_ar`.
- If no default location is present, keep the existing fallback/empty-display style.
- Rename row key/copy from ship-from-city to default-location.
- Do not add a selector or edit flow in this slice.

3. Capability selector naming
- In `src/features/accounts/lib/capabilitySelectors.ts`, rename `showDefaultShipFromCity` to `showDefaultLocation`.
- Preserve the existing capability rule: it follows `account.manage`, not `shipments.create`.
- Update `capabilitySelectors.test.ts` to the new property name and test labels.

4. Shipment create contract helper
- In `src/features/shipments/create/lib/createShipment.api.ts`, rename the contract reason literal:
  - `default_ship_from_city_missing` -> `default_location_missing`
- Replace `evaluateCreateShipmentContractStatus({ defaultShipFromCityId, ... })` with a default-location-aware shape.
- The contract readiness check may use the presence of `defaultLocationId` or a valid hydrated `defaultLocation` from account context as a local submit-block signal.
- The readiness check is only a UI guard. It must not derive or pass a city id.
- Remove the `fromCityId` parameter from logistics create helpers.
- `buildCreateShipmentPayload` must omit `from_city_id` entirely for the current logistics-origin mobile flow.
- Do not send `from_city_id: null`, `from_city_id: ""`, or a city id derived from default location.
- Preserve unrelated payload fields and current workflow unless they directly rely on the old origin-city contract.
- Do not add `from_location_id` or any origin-location shipment field.

5. Shipment create screen
- In `src/features/shipments/create/screens/CreateShipmentScreen.tsx`, drop `defaultShipFromCityId` state and old context reads.
- Read `currentAccountContext.data.membership.default_location_id` and/or `default_location`.
- Store only what the UI guard/display needs, with names like `defaultLocationId` / `defaultLocation`.
- Do not store a derived `fromCityId` for submission.
- Keep account-context matching behavior: logistics account id must still match the active account context id.
- If the active logistics member has no default location, block submit with default-location copy.
- On submit, call `createShipment({ draft })` or the closest local shape after removing `fromCityId`.
- Do not invent customer-origin create behavior.
- Do not change pickup-location destination filtering or auto-select behavior except where tests must update old context fixtures.

6. i18n
- In `src/i18n/en.ts` and `src/i18n/ar.ts`, replace account copy:
  - `account.sections.shipFromCity` -> `account.sections.defaultLocation`
  - English: "Default Location"
  - Arabic: use default-location wording, not city-as-authority wording.
- Replace `shipment.submitBlockedFromCity` with default-location copy. Prefer a new key such as `shipment.submitBlockedDefaultLocation`.
- Replace retired validation keys:
  - remove `validation.shipment_member_default_ship_from_city_required`
  - remove `validation.shipment_member_default_ship_from_city_invalid_or_inactive`
  - remove `validation.shipment_from_city_context_mismatch`
- Add/keep translations for new backend keys:
  - `validation.member_default_location_required`
  - `validation.member_default_location_invalid_or_inactive`
  - `validation.member_default_location_account_mismatch`
  - `validation.member_default_location_destination_invalid`
  - `validation.shipment_from_city_id_required`
  - `validation.shipment_from_city_id_member_default_location_mismatch`
  - `validation.from_city_id_invalid`
- Preserve existing unrelated validation keys.

Tests to add/update:

1. Account context / account screen
- If there is an account-context test file, update or add tests for the new membership shape.
- Update account screen tests if they exist. If none exist, add focused coverage only if local test patterns make it cheap.
- Test that the account screen displays default location name and city context from `membership.default_location`.
- Test that retired `default_ship_from_city*` fixtures are not required for display.

2. Capability selectors
- Update `src/features/accounts/lib/capabilitySelectors.test.ts`:
  - expected property is `showDefaultLocation`.
  - it follows `account.manage`, not `shipments.create`.
  - language/logout/member visibility behavior remains unchanged.

3. Shipment create API
- Update `src/features/shipments/create/lib/createShipment.api.test.ts`:
  - `buildCreateShipmentPayload({ draft })` omits `from_city_id`.
  - payload does not include `from_location_id`.
  - createShipment posts without `from_city_id`.
  - contract status reason is `default_location_missing`.
  - contract status is ready when default location is present and account context matches.
  - error extraction prefers new backend message keys such as `validation.member_default_location_required`.
  - old retired wire keys are not asserted as active expected keys.

4. Shipment create screen
- Update `src/features/shipments/create/screens/CreateShipmentScreen.test.tsx`:
  - account-context fixture uses `membership.default_location_id` and hydrated `membership.default_location`.
  - submit calls `createShipment` without `fromCityId`.
  - missing default location blocks submit with default-location copy.
  - active account mismatch still blocks submit.
  - pickup-location destination filtering remains unchanged.

Verification commands:

Run from `shanoo-mobile/`:
1. `npm test -- src/features/accounts/lib/capabilitySelectors.test.ts`
2. `npm test -- src/features/shipments/create/lib/createShipment.api.test.ts`
3. `npm test -- src/features/shipments/create/screens/CreateShipmentScreen.test.tsx`
4. `npm test`
5. `git diff --check`

Also run these greps from `shanoo-mobile/` and summarize matches:

```sh
rg -n 'default_ship_from_city_id|default_ship_from_city|defaultShipFromCity|shipFromCity|shipment_member_default_ship_from_city|shipment_from_city_context_mismatch' src
rg -n 'from_location_id|origin_location_id|allowed_location_ids|active_location_id' src
rg -n 'from_city_id' src/features/shipments/create
````

Expected grep result:

- Retired ship-from-city names should have zero active source matches after Slice 4. If negative tests intentionally mention them, explain each match.
- Forbidden origin-location fields should have zero matches except explicit negative tests if added.
- `from_city_id` may remain in types/tests or customer-origin future comments only if there is a current explicit customer-origin flow. For the current logistics-origin mobile create flow, the final POST payload must not include `from_city_id`.

Final response requirements:

1. Branch

- Current branch name.
- Whether it was created from up-to-date origin/main.
- Whether anything was committed or pushed.

2. Files Changed

- List every file changed.
- For each file, give one sentence explaining why it changed.

3. Scope Confirmation

- Confirm only `shanoo-mobile` files changed.
- Confirm no backend or portal files changed.
- List anything intentionally deferred to Slice 5.

4. Contract Evidence

- State the final mobile account-context shape.
- State what `CreateShipmentScreen` reads for default location.
- State that logistics create payload omits `from_city_id`.
- State that no `from_location_id` or origin-location field was introduced.
- Include grep command summaries for retired fields and forbidden fields.

5. Tests

- List every command run.
- Mark each command pass/fail.
- For failures, include failing test names and likely reason.

6. Known Gaps

- List remaining work, including Slice 5 all-repo retirement.
- List assumptions or blockers discovered.

7. Safety Check

- Confirm no compatibility shim.
- Confirm no dual-field reads.
- Confirm no fallback from retired fields.
- Confirm no client-side logistics `from_city_id` derivation.
- Confirm no single-active-location fallback for shipment origin.
- Confirm no unrelated refactor or unauthorized commit/push.

```

```
