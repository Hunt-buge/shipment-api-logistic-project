> **Historical note — superseded.** This default-location planning / slice document has been folded into active architecture docs. Current code-backed truth lives in [`capability-model.md`](../../architecture/capability-model.md) for account-context membership shape, [`shipment-lifecycle-architecture.md`](../../architecture/shipment-lifecycle-architecture.md) for shipment-create origin derivation, and [`master-data-phase1.md`](../../architecture/master-data-phase1.md) for location/destination data meaning. Code and tests remain authoritative.
> Do not treat this archived document as current implementation truth.



# Slice 1 Builder Prompt

Date: May 5, 2026

Use this prompt to implement Slice 1 of the Default Location clean-break plan.

```text
You are implementing Slice 1 of the Default Location clean-break plan in shanoo-api.

This is a surgical backend foundation pass. Do not broaden scope.

Goal:
Replace account membership default ship-from city with membership default location for account member create/edit, member list responses, and account context.

You may edit files in shanoo-api only.
Do not edit shanoo-portal.
Do not edit shanoo-mobile.
Do not commit or push unless explicitly requested.

Git workflow first:
1. Run `git status --short --branch`.
2. Run `git fetch origin`.
3. Confirm whether you are already on the intended feature branch.
4. If not already on the intended branch, create it from up-to-date `main`:
   `git checkout main`
   `git pull --ff-only origin main`
   `git checkout -b feature/default-location-slice-1`
5. Preserve unrelated user/WIP changes.
6. Do not commit or push unless explicitly requested.

Read first, in order:
1. `docs/architecture/default-location/default-location-plan.md`
2. `docs/architecture/default-location/audit-default-location.md`
3. `docs/architecture/ai-development-prompting-guide.md`
4. Current git diff
5. Current implementation files listed below

Authority order:
1. Current repo code is source of truth for current behavior.
2. `docs/architecture/default-location/default-location-plan.md` is source of truth for target behavior.
3. `docs/architecture/default-location/audit-default-location.md` is the implementation audit for this slice.

Hard rules:
- No compatibility shim.
- No dual-field read/write.
- No fallback from `default_ship_from_city_id`.
- No permanent legacy default-city field in active API contract.
- No `default_operating_location_id`.
- No `v2`, `v3`, `phase`, or `legacy` field names.
- No shipment `from_location_id`.
- No shipment-create behavior changes in this slice.
- No portal or mobile edits.
- No pickup-location action changes.
- No shipment lifecycle/status changes.
- No unrelated refactors.
- No commits or pushes.

Implement only Slice 1:
Backend membership + account member APIs + account context.

Required backend changes:

1. Membership schema
- In `src/modules/user_roles/user_roles.model.js`, replace `default_ship_from_city_id` with `default_location_id`.
- `default_location_id` must reference `locations`.
- Replace index `{ account_id: 1, default_ship_from_city_id: 1 }` with `{ account_id: 1, default_location_id: 1 }`.
- Do not keep the old field in the schema.

2. Membership repository/service
- In `src/modules/user_roles/user_roles.repository.js`, populate `default_location_id`.
- Include the location destination data needed for account context/member response hydration.
- In `src/modules/user_roles/user_roles.service.js`, forward `default_location_id`.
- Do not read or write `default_ship_from_city_id`.

3. Account validation
- In `src/modules/accounts/accounts.validation.js`, accept `default_location_id`.
- Reject `default_ship_from_city_id` with a clear validation error.
- `default_location_id` is required for logistics shipment-operating members.
- Non-logistics/customer members are exempt from the default-location requirement.
- Keep the rule explicit in code/tests; do not hide it behind a fallback.

4. Account service validation
- In `src/modules/accounts/accounts.service.js`, replace `validateMemberDefaultShipFromCity` with `validateMemberDefaultLocation`.
- Validation must check:
  - location id is valid
  - location exists
  - location belongs to the membership account
  - location is active
  - location has a destination
  - destination exists
  - destination is active
  - destination type is `city`
- Use existing repository/service patterns where possible.
- Add a small locations repository/service helper only if it matches local style and reduces duplication.
- Do not add broad location abstractions.

5. Account controllers/responses
- In `src/modules/accounts/accounts.controller.js`, member create/edit endpoints must read `default_location_id`, not `default_ship_from_city_id`.
- Member list responses must return:
  - `default_location_id`
  - `default_location`
  - `default_location.destination`
- `/accounts/context/current` must return:
  - `data.membership.default_location_id`
  - `data.membership.default_location`
  - `data.membership.default_location.destination`
- Responses must not return:
  - `default_ship_from_city_id`
  - `default_ship_from_city`

6. Error keys/messages
- Add clean location-named validation keys/messages for account member default-location validation.
- Use names like:
  - `member_default_location_required`
  - `member_default_location_invalid_or_inactive`
  - `member_default_location_account_mismatch`
  - `member_default_location_destination_invalid`
- Exact naming may follow existing repo conventions, but must not include `ship_from_city`, `legacy`, `v2`, `v3`, or `phase`.
- Update `src/utils/responseMessages.js` and `src/config/messageKeys.shared.json` only for Slice 1 account member validation.
- Do not remove or rewrite shipment-create controller error mappings in this slice. Shipment derivation cleanup belongs to Slice 2.

Do not implement:
- shipment `from_city_id` derivation
- `shipments.validation.js` changes
- `shipments.service.js` changes
- shipment-create controller error mapping cleanup
- `from_location_id`
- portal changes
- mobile changes
- multi-location access
- active-location picker
- admin override
- pickup-location collection confirmation
- action button rewrite
- driver dispatch rewrite
- shipment lifecycle/status changes

Tests to add/update:

1. `tests/accounts.service.test.js`
- Replace `validateMemberDefaultShipFromCity` coverage with `validateMemberDefaultLocation`.
- Add/verify cases:
  - accepts valid active account-owned location with active city destination
  - rejects unknown location id
  - rejects location from another account
  - rejects inactive location
  - rejects location with missing destination
  - rejects location with inactive destination
  - rejects location with non-city destination

2. `tests/accounts.endpoint-spec.test.js`
- Member create with valid `default_location_id` persists and returns hydrated `default_location`.
- Member edit with valid `default_location_id` persists and returns hydrated `default_location`.
- Logistics shipment-operating member create/edit without `default_location_id` is rejected.
- Non-logistics/customer member create/edit is exempt if the current account model supports that distinction.
- Cross-account location id is rejected.
- `default_ship_from_city_id` in request body is rejected.
- Member list responses return `default_location_id` and `default_location.destination`.
- Member list responses do not return `default_ship_from_city_id` or `default_ship_from_city`.
- `/accounts/context/current` returns `data.membership.default_location_id` and `data.membership.default_location.destination`.
- `/accounts/context/current` does not return `default_ship_from_city_id` or `default_ship_from_city`.

Verification commands:
Run focused tests first:
- `npm test -- --runInBand tests/accounts.service.test.js`
- `npm test -- --runInBand tests/accounts.endpoint-spec.test.js`

Then run:
- `npm test -- --runInBand`
- `git diff --check`

Run grep checks from shanoo-api root:
- `rg -n 'default_ship_from_city_id|default_ship_from_city' src tests`
- `rg -n 'default_operating_location_id|legacy_default_ship_from_city_id|v2_default_location_id|v3_default_location_id|phase_default_location_id' src tests`
- `rg -n 'from_location_id' src tests`

Expected grep result:
- No active `default_ship_from_city_id` / `default_ship_from_city` references remain in Slice 1 backend account/member active code or tests.
- If shipment-create files still contain old `shipment_member_default_ship_from_city_*` mappings, report them as intentionally deferred to Slice 2.
- No forbidden versioned/legacy/default-operating names.
- No `from_location_id`.

Final response requirements:

1. Branch
- Current branch name.
- Whether it was created from up-to-date origin/main.
- Whether anything was committed or pushed.

2. Files Changed
- List every file changed.
- For each file, give one sentence explaining why it changed.

3. Scope Confirmation
- Confirm the task stayed inside Slice 1.
- Confirm no shipment-create behavior, portal, or mobile files were changed.
- List anything intentionally deferred to Slice 2.

4. Evidence
- Include grep commands and summaries.
- Include where `default_location_id` schema/index/population was added.
- Include where default-location validation lives.
- Include proof that `default_ship_from_city_id` / `default_ship_from_city` are not returned by account context/member list.

5. Tests
- List every command run.
- Mark each command pass/fail.
- For failures, include failing test names and likely reason.

6. Known Gaps
- List remaining work for Slice 2+.
- List assumptions or blockers discovered.

7. Safety Check
- Confirm no compatibility shim, fallback, unrelated refactor, shipment `from_location_id`, shipment-create behavior change, portal/mobile edit, or unauthorized commit/push was introduced.
```
