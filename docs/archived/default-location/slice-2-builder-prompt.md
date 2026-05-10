> **Historical note — superseded.** This default-location planning / slice document has been folded into active architecture docs. Current code-backed truth lives in [`capability-model.md`](../../architecture/capability-model.md) for account-context membership shape, [`shipment-lifecycle-architecture.md`](../../architecture/shipment-lifecycle-architecture.md) for shipment-create origin derivation, and [`master-data-phase1.md`](../../architecture/master-data-phase1.md) for location/destination data meaning. Code and tests remain authoritative.
> Do not treat this archived document as current implementation truth.



# Slice 2 Builder Prompt

Date: May 5, 2026

Use this prompt after Slice 1 is approved and merged. Slice 2 makes shipment creation derive `from_city_id` from the active membership default location.

This prompt includes the approved Slice 1 handoff facts from `slice-1-completed-work.md` so the builder has the final membership contract in front of them while implementing Slice 2.

```text
You are implementing Slice 2 of the Default Location clean-break plan in shanoo-api.

This is a surgical backend shipment-create pass. Do not broaden scope.

Goal:
Make backend shipment creation own `from_city_id` derivation from the active member's default location:

membership.default_location_id -> location.destination_id -> shipment.from_city_id

Shipments must not gain `from_location_id` or any shipment-level origin location field.

You may edit files in shanoo-api only.
Do not edit shanoo-portal.
Do not edit shanoo-mobile.
Do not commit or push unless explicitly requested.

Git workflow first:
1. Run `git status --short --branch`.
2. Run `git fetch origin`.
3. Confirm Slice 1 is already merged into `main`.
4. If not already on the intended branch, create it from up-to-date `main`:
   `git checkout main`
   `git pull --ff-only origin main`
   `git checkout -b feature/default-location-slice-2`
5. Preserve unrelated user/WIP changes.
6. Do not commit or push unless explicitly requested.

Read first, in order:
1. `docs/architecture/default-location/default-location-plan.md`
2. `docs/architecture/default-location/audit-default-location.md`
3. `docs/architecture/default-location/slice-1-completed-work.md`
4. `docs/architecture/default-location/slice-1-builder-prompt.md`
5. `docs/architecture/ai-development-prompting-guide.md`
6. Current git diff
7. Current shipment-create implementation and tests

Authority order:
1. Current repo code is source of truth for current behavior.
2. Approved Slice 1 code and `docs/architecture/default-location/slice-1-completed-work.md` are source of truth for the final membership/account-context shape.
3. `docs/architecture/default-location/default-location-plan.md` is source of truth for the target model.
4. `docs/architecture/default-location/audit-default-location.md` is the implementation audit.

Approved Slice 1 handoff facts:
- Slice 1 is approved after re-review. The original findings were effective-state edit validation and empty-string rejection; both were fixed with tests.
- Slice 1 did not edit `src/modules/shipments/**`, portal, mobile, middleware, pickup-location, driver, lifecycle, or status files.
- Membership persistence field is `user_roles.default_location_id`, ref `locations`.
- The membership repository populates `default_location_id` with nested `destination_id` through `DEFAULT_LOCATION_POPULATE`.
- Account/member/context responses expose `default_location_id` and hydrated `default_location` with nested `destination`.
- `default_location` is a response alias. Do not make backend shipment service logic depend on that response alias.
- Backend Slice 2 service logic must consume the populated membership field: `activeMembership.default_location_id.destination_id`.
- `default_ship_from_city_id` is rejected at the account-member validator boundary and is not emitted in active account/member responses.
- `default_location_id: ""` is invalid and must not be treated as absent.
- Logistics members require `default_location_id`; the edit path enforces the effective post-edit state.
- Customer and operator account member default-location exemptions are handled by Slice 1.
- Slice 1 added account/member error keys: `member_default_location_id_invalid`, `member_default_location_id_forbidden`, `member_default_location_required`, `member_default_location_invalid_or_inactive`, `member_default_location_account_mismatch`, and `member_default_location_destination_invalid`.
- Old shipment keys are intentionally retained only because `shipments.controller.js` still maps them; Slice 2 owns replacing/removing those shipment mappings.
- Slice 1 verification passed focused account tests, the full backend suite, grep checks for forbidden/versioned names, and `git diff --check`.

Approved Slice 1 assumptions:
- Membership stores `default_location_id`.
- `default_location_id` references `locations`.
- Loaded memberships may have populated `default_location_id` with nested `destination_id`.
- Account member APIs and account context return `default_location_id` plus hydrated `default_location`; they no longer return `default_ship_from_city_id` or `default_ship_from_city`.
- Logistics shipment-operating members require `default_location_id`.
- Non-logistics/customer/operator member-default-location exemptions are handled by Slice 1.

Hard rules:
- No compatibility shim.
- No dual-field read/write.
- No fallback from `default_ship_from_city_id`.
- Do not read `default_ship_from_city_id`.
- Do not accept `default_ship_from_city_id`.
- No `default_operating_location_id`.
- No `v2`, `v3`, `phase`, or `legacy` field names.
- No shipment `from_location_id`.
- No `origin_location_id`, `allowed_location_ids`, or `active_location_id`.
- No portal or mobile edits.
- No pickup-location action changes.
- No driver dispatch rewrite.
- No shipment lifecycle/status changes.
- No unrelated refactors.
- No commits or pushes.

Implement only Slice 2:
Backend shipment-create derivation and related shipment-create validation/error cleanup.

Required backend changes:

1. Shipment create request validation
- In `src/modules/shipments/shipments.validation.js`, make `from_city_id` optional.
- If `from_city_id` is supplied, it must still be a valid MongoId.
- Empty string must not be treated as absent. If supplied as `""`, it must fail validation.
- Do not remove validation for `to_city_id`, `pickup_location_id`, destination fields, or unrelated shipment-create fields.

2. Shipment create service ownership
- In `src/modules/shipments/shipments.service.js`, make `createShipment` / `resolveCreateShipmentContext` use the active membership passed by the controller.
- When `payload.from_city_id` is omitted, derive it from:
  `activeMembership.default_location_id.destination_id`
- This path is the populated membership field, not the account-context response alias `default_location`.
- Support the approved Slice 1 populated shape. If the membership location or destination is not populated, either:
  - load the location/destination using existing repositories, or
  - use the smallest local helper needed to resolve it safely.
- Do not add a broad abstraction.
- Do not derive from account locations, pickup locations, or single-active-location fallback.
- Do not derive from `default_ship_from_city_id`.

3. Derive-or-match behavior
- If `payload.from_city_id` is omitted:
  - derive from active membership default location city.
  - continue existing shipment city validation using the derived city.
- If `payload.from_city_id` is supplied:
  - require it to match active membership default location destination id.
  - reject mismatch with a clean location-named error.
  - continue existing shipment city validation after the match check.

4. Missing/invalid membership default location behavior
- If shipment creation requires active membership authority and the active membership has no `default_location_id`, reject with a clean location-named error.
- If the default location is missing, inactive, belongs to the wrong account, lacks destination, or has inactive/non-city destination, reject with a clean location-named error.
- Inspect existing shipment-create contexts before coding. If there is a customer-origin path that truly has no logistics membership authority, make the exemption explicit in code and tests. Do not hide it behind a fallback.

5. Error keys/messages
- Replace shipment-create use of old ship-from-city keys with clean location-named keys.
- Remove or stop using these old shipment-create keys in active shipment-create behavior:
  - `shipment_member_default_ship_from_city_required`
  - `shipment_member_default_ship_from_city_invalid_or_inactive`
  - `shipment_from_city_context_mismatch`
- Add/use clean keys such as:
  - `member_default_location_required`
  - `member_default_location_invalid_or_inactive`
  - `member_default_location_destination_invalid`
  - `from_city_id_member_default_location_mismatch`
- Exact names may follow existing repo conventions, but must not include `ship_from_city`, `legacy`, `v2`, `v3`, or `phase`.
- Update `src/modules/shipments/shipments.controller.js`, `src/utils/responseMessages.js`, and `src/config/messageKeys.shared.json` only as needed for shipment-create Slice 2.
- Preserve Slice 1 account-member default-location error handling.

6. No shipment origin location field
- Do not add `from_location_id` to shipment requests, models, events, projections, responses, or tests.
- The shipment stores/validates city geography via `from_city_id`.
- Membership stores location authority via `default_location_id`.

Do not implement:
- portal changes
- mobile changes
- account member API changes except if a test fixture needs to use the approved Slice 1 shape
- shipment model `from_location_id`
- multi-location access
- active-location picker
- admin override
- pickup-location collection confirmation
- action button rewrite
- driver dispatch rewrite
- shipment lifecycle/status changes
- final grep cleanup outside shipment-create keys

Tests to add/update:

1. Shipment create endpoint/service tests
Use the existing shipment-create test structure and local patterns. Add or update focused coverage for:

- `POST /shipments` succeeds when `from_city_id` is omitted and active membership has a valid default location with active city destination.
- The created shipment receives `from_city_id` equal to `activeMembership.default_location_id.destination_id`.
- `POST /shipments` succeeds when explicit `from_city_id` matches the active membership default location destination.
- `POST /shipments` rejects when explicit `from_city_id` does not match the active membership default location destination.
- `POST /shipments` rejects when active membership has no default location and the path requires membership authority.
- `POST /shipments` rejects when the default location is inactive.
- `POST /shipments` rejects when the default location destination is missing, inactive, or not city-type.
- `POST /shipments` rejects `from_city_id: ""` as invalid rather than treating it as omitted.
- Customer-origin or exempt create path, if present and valid, is explicitly tested. If there is no valid exempt path, do not invent one.

2. Error-key tests
- Assert mismatch returns the new clean mismatch key.
- Assert missing default location returns the new clean required key.
- Assert invalid/inactive default location returns the new clean invalid key.
- Assert old `shipment_member_default_ship_from_city_*` and `shipment_from_city_context_mismatch` keys are not produced by shipment-create tests.

3. Regression tests
- Existing shipment-create behavior unrelated to `from_city_id` derivation must continue to pass.
- Existing pickup-location behavior must continue to pass.
- Existing account/member tests from Slice 1 must continue to pass.

Verification commands:
Run focused tests first:
- `npm test -- --runInBand tests/shipments.create.endpoint-spec.test.js`
- `npm test -- --runInBand tests/shipments.create.service.test.js` if this file exists
- `npm test -- --runInBand tests/accounts.service.test.js`
- `npm test -- --runInBand tests/accounts.endpoint-spec.test.js`

Then run:
- `npm test -- --runInBand`
- `git diff --check`

Run grep checks from shanoo-api root:
- `rg -n 'default_ship_from_city_id|default_ship_from_city|shipment_member_default_ship_from_city|shipment_from_city_context_mismatch' src tests`
- `rg -n 'default_operating_location_id|legacy_default_ship_from_city_id|v2_default_location_id|v3_default_location_id|phase_default_location_id' src tests`
- `rg -n 'from_location_id|origin_location_id|allowed_location_ids|active_location_id' src tests`

Expected grep result:
- No active shipment-create use of `default_ship_from_city_id` or `default_ship_from_city`.
- No active shipment-create production of `shipment_member_default_ship_from_city_*` or `shipment_from_city_context_mismatch`.
- If old strings remain only in docs, archived files, or intentionally untouched non-shipment contexts, report them clearly.
- No forbidden versioned/legacy/default-operating names.
- No `from_location_id` or shipment origin-location field.

Final response requirements:

1. Branch
- Current branch name.
- Whether it was created from up-to-date origin/main.
- Whether anything was committed or pushed.

2. Files Changed
- List every file changed.
- For each file, give one sentence explaining why it changed.

3. Scope Confirmation
- Confirm the task stayed inside Slice 2.
- Confirm no portal/mobile files were changed.
- Confirm no shipment `from_location_id` or origin-location field was added.
- List anything intentionally deferred to later slices.

4. Evidence
- Include grep commands and summaries.
- Include where `from_city_id` derivation lives.
- Include where mismatch validation lives.
- Include where the new shipment-create error keys are mapped.
- Include proof that old ship-from-city shipment-create errors are no longer produced.

5. Tests
- List every command run.
- Mark each command pass/fail.
- For failures, include failing test names and likely reason.

6. Known Gaps
- List remaining work for Slice 3+.
- List assumptions or blockers discovered.

7. Safety Check
- Confirm no compatibility shim, fallback, unrelated refactor, shipment `from_location_id`, portal/mobile edit, action-button change, lifecycle/status change, or unauthorized commit/push was introduced.
```
