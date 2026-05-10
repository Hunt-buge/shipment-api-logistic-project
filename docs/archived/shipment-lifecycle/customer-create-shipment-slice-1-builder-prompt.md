# Customer Create Shipment Slice 1 Builder Prompt

> **Historical note — superseded.** Slice 1 of the customer-create plan has shipped (neutral backend error vocabulary and the customer-origin location resolver foundation). Current truth for customer-origin shipment create lives in [`shipment-lifecycle-architecture.md`](../../architecture/shipment-lifecycle-architecture.md) § Lifecycle Flows → Customer Account Create. The plan / slices docs this prompt cited are also archived alongside this file. Code and tests remain authoritative.

Date: May 7, 2026

Use this prompt to implement Slice 1 of the customer account create shipment plan.

```text
You are implementing Slice 1 of the Customer Account Create Shipment plan in shanoo-api.

This is a surgical backend foundation pass. Do not broaden scope.

Goal:
Add the neutral backend error vocabulary and a focused origin-location resolver foundation for customer-origin shipment create. This slice does not complete customer shipment create and does not touch portal UI.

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
   `git checkout -b feature/customer-create-shipment-slice-1`
5. Preserve unrelated user/WIP changes.
6. Do not commit or push unless explicitly requested.

Read first, in order:
1. `docs/architecture/customer-create-shipment-plan.md`
2. `docs/architecture/customer-create-shipment-slices.md`
3. `docs/architecture/ai-development-prompting-guide.md`
4. `docs/architecture/contacts.md`
5. `docs/architecture/shipment-lifecycle-architecture.md`
6. Current git diff
7. Current implementation files listed below

Current implementation files to inspect:
- `src/modules/shipments/shipments.service.js`
- `src/modules/shipments/shipments.controller.js`
- `src/modules/shipments/shipments.validation.js`
- `src/modules/locations/locations.repository.js`
- `src/modules/locations/locations.service.js`
- `src/modules/locations/locations.model.js`
- `src/modules/destinations/destinations.repository.js`
- `src/config/messageKeys.shared.json`
- `src/utils/responseMessages.js`
- existing shipment-create tests under `tests/shipments.create*`
- existing location tests under `tests/locations*`

Authority order:
1. Current repo code is source of truth for current behavior.
2. `docs/architecture/customer-create-shipment-plan.md` is source of truth for target behavior.
3. `docs/architecture/customer-create-shipment-slices.md` is source of truth for slice boundaries.
4. `contact_modal_update_plan.md` is historical where it conflicts with the customer-create plan.

Hard rules:
- Do not complete the customer create contract in this slice.
- Do not change portal code.
- Do not change mobile code.
- Do not change logistics create behavior.
- Do not change shipment lifecycle statuses, actions, projections, scanner behavior, next_action, assignment, or custody logic.
- Do not expose customer pickup-location UI or semantics.
- Do not implement prefix/autocomplete external-ID search.
- Do not add contact address-memory write-back. (Note: this rule applied
  to Slice 1 only — Slice 2 introduces customer recipient contact refresh
  per `customer-create-shipment-plan.md` §5.6.)
- Do not require a location at `/accounts` creation time.
- Do not add migrations.
- Do not silently choose among multiple active origin locations.
- Do not add error keys or user-facing messages that call the actor a "customer".
- Do not commit or push.

Implement only Slice 1:
Backend origin readiness foundation.

Required backend changes:

1. Neutral error vocabulary
- Add message keys and readable messages for these service errors:
  - `shipment_origin_location_required`
  - `shipment_origin_location_ambiguous`
  - `shipment_origin_location_destination_invalid`
  - `shipment_origin_location_phone_required`
  - `shipment_from_city_id_origin_location_mismatch`
  - `shipment_sender_forbidden_for_account_origin`
- Add shipment-create controller mappings for those errors if the mapping table is where current shipment-create errors are translated.
- User-facing copy must use neutral words like "account", "workspace", "origin location", or "sender details".
- User-facing copy must not say "customer".

2. Active origin-location lookup helper
- Add or reuse a narrow helper to fetch active locations by account id.
- Prefer existing local style in `locations.repository.js` / `locations.service.js`.
- The helper must return active locations only (`is_active: true`).
- Do not alter the existing customer-location cap behavior in `locations.service.js`.

3. Customer-origin resolver foundation
- Add a focused shipment-service resolver for customer-origin shipment create readiness.
- Name it according to local style. A name like `resolveCustomerOriginLocationContext` is acceptable if no better local naming exists.
- The resolver input should include the active account and anything else it needs from current service context.
- The resolver must require exactly one active origin location for the active account.
- The resolver must validate the location destination:
  - destination exists;
  - destination is active;
  - destination type is `city`.
- The resolver must validate the location phone with the same phone normalization/validation rules already used in the repo.
- The resolver must derive and return:
  - `from_city_id` from `location.destination_id`;
  - `sender.company_name` from `account.name`;
  - `sender.phone` from the normalized location phone;
  - `sender.name` from `location.contact_name || account.name`.
- If the active account has zero active origin locations, throw `shipment_origin_location_required`.
- If the active account has more than one active origin location, throw `shipment_origin_location_ambiguous`.
- If the destination is missing, inactive, or not a city, throw `shipment_origin_location_destination_invalid`.
- If the location phone is missing or invalid, throw `shipment_origin_location_phone_required`.

4. Testability boundary
- Slice 1 may expose the resolver for focused tests if that matches local repo style.
- If exposing it, keep the export clearly marked as test/foundation support and do not create a public API route.
- Do not wire the resolver into the main customer create path yet if doing so would also require changing validation or the full customer create contract. That belongs to Slice 2.

Do not implement in Slice 1:
- Conditional sender validation for customer create.
- Customer create success without `sender`.
- Customer create success without `from_city_id`.
- Direct-API match/mismatch handling for supplied customer `from_city_id`.
- Portal customer create dialog.
- Recipient lookup or prefill.
- Delivery method mapping.
- Review or success UI.
- Address-memory write-back.

Tests and verification:

Add or update focused backend tests proving:
- zero active origin locations throws `shipment_origin_location_required`;
- multiple active origin locations throws `shipment_origin_location_ambiguous`;
- missing destination throws `shipment_origin_location_destination_invalid`;
- inactive destination throws `shipment_origin_location_destination_invalid`;
- non-city destination throws `shipment_origin_location_destination_invalid`;
- missing location phone throws `shipment_origin_location_phone_required`;
- invalid location phone throws `shipment_origin_location_phone_required`;
- one valid active origin location derives `from_city_id` and sender snapshot correctly;
- new message keys map to neutral user-facing messages;
- no message key or readable message added in this slice calls the actor a "customer".

Run verification commands:
- `npm test -- tests/shipments.create.routing.service.test.js`
- If you add a new focused test file, run it directly with `npm test -- <that-test-file>`.
- Run any existing shipment-create endpoint test touched by controller error mappings.
- `git diff --check`
- `rg -n "shipment_.*customer|customer.*origin|customer.*location|Customer account|customer account" src/modules/shipments src/config/messageKeys.shared.json src/utils/responseMessages.js tests` and explain any matches. Legitimate docs or pre-existing non-error product terms are okay; new error keys/messages from this slice must be neutral.

Final response requirements:

Use this exact report structure:

1. Branch
- Current branch name.
- Whether it was created from up-to-date origin/main.
- Whether anything was committed or pushed.

2. Files Changed
- List every file changed.
- For each file, give one sentence explaining why it changed.

3. Scope Confirmation
- Confirm Slice 1 stayed inside backend origin readiness foundation.
- Confirm no portal/mobile edits.
- Confirm no logistics create behavior change.
- List anything intentionally deferred to Slice 2+.

4. Evidence
- Include where neutral error keys/messages were added.
- Include where the origin-location lookup/helper was added.
- Include where the resolver lives and what it returns.
- Include grep evidence that new error keys/messages do not call the actor a "customer".

5. Tests
- List every command run.
- Mark each command pass/fail.
- For failures, include failing test names and likely reason.

6. Known Gaps
- List remaining work for Slice 2.
- List assumptions or blockers discovered.

7. Safety Check
- Confirm no compatibility shim, hidden fallback, unrelated refactor, migration, unauthorized commit, or push was introduced.
```
