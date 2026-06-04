# Slice 2 Own-Network Collection Builder Prompt

> **Historical note.** This document is source material. For current shipment lifecycle truth, use [`shipment-lifecycle-architecture.md`](../../architecture/shipment-lifecycle-architecture.md); code and tests remain authoritative.

Date: 2026-05-06

Use this prompt after `own-network-terminal-actions-plan.md` is approved
and Slice 1 `confirm_delivery` is available on the target API branch.
Slice 2 adds the pickup-location terminal action only:
`confirm_collection` for shipments already in `ready_for_pickup`.

````text
You are implementing Slice 2 of the own-network terminal actions plan in shanoo-api.

This is a narrow backend slice. Do not broaden scope.

Goal:
Add a normal in-network action endpoint that lets a logistics admin or operations user close a pickup-location shipment once it is ready for recipient collection:

ready_for_pickup -> delivered

The new action is `confirm_collection`.

It is not an escape hatch. It is not report_delivered. It is not report_handover. It is not operator /events. It is not confirm_delivery.

Important Slice 2 decision:
This slice assumes the shipment is already in `current_status='ready_for_pickup'`. Do not implement the transition into `ready_for_pickup` in this slice. Do not add transfer/drop-to-location or own-location custody behavior here.

You may edit shanoo-api only.
Do not edit shanoo-portal.
Do not edit shanoo-mobile.
Do not commit or push unless explicitly requested.

Parallel-build coordination:
- This slice may be built in parallel with Default Location Slice 5 only in a separate branch/worktree.
- Base this slice on an API branch that already contains approved Slice 1 `confirm_delivery`.
- Merge this slice before Default Location Slice 5 rebases/merges, because both may touch shipment service/controller/message files.
- If rebasing against Slice 5 cleanup, keep this slice's new `confirm_collection` handlers and message keys while still removing retired default ship-from-city leftovers.

Git workflow first:
1. Run `git status --short --branch` in `shanoo-api`.
2. Preserve unrelated user/WIP changes.
3. Do not reset, checkout away, commit, or push unless explicitly requested.
4. Confirm the current branch includes Slice 1 `confirm_delivery` code and tests before implementing Slice 2.

Read first, in order:
1. `docs/architecture/own-network-terminal-actions-plan.md`
2. `docs/architecture/slice-1-own-network-action-prompt.md`
3. `docs/architecture/audit-logistic-happy-path.md`
4. `docs/architecture/report-delivered-action-plan.md`
5. `docs/architecture/shipment-lifecycle-v3-event-recording-contract.md`
6. `docs/architecture/shipment-lifecycle-v3-projection-matrix.md`
7. `docs/architecture/shipment-view-architecture.md`
8. `docs/architecture/capability-model.md`
9. `TESTING.md`
10. Current git diff
11. Current shipment service/controller/routes/validation/message files and related tests

Authority order:
1. Current code is source of truth for implementation details and local style.
2. `own-network-terminal-actions-plan.md` is source of truth for Slice 2 scope and guardrails.
3. Slice 1 `confirm_delivery` implementation is the pattern to mirror for route/controller/service/test structure.
4. `audit-logistic-happy-path.md` explains the original gap and the pickup-location distinction.
5. `report-delivered-action-plan.md` explains existing report actions, but those are explicitly not the implementation path for this slice.
6. `capability-model.md` confirms capabilities are workflow-entry flags only; do not add lifecycle-action capabilities for `confirm_collection`.

Critical product rule:
Own-network terminal actions are normal in-network actions for the current controlling logistics account. They must not reuse, widen, alias, wrap, or depend on:

- `report_delivered`
- `report_handover`
- operator-only `POST /shipments/:id/events`

Recipient collection remains `reported` in the current model. The reported `delivered` event still projects the shipment to `current_status='delivered'`. Future recipient-side proof/auth/signature/OTP may confirm recipient collection, but that is out of scope.

Slice 2 scope:

Add `POST /shipments/:id/actions/confirm-collection` for `delivery_type='pickup_location'` shipments only when they are already `current_status='ready_for_pickup'`.

Eligibility:
- Shipment exists.
- Active account has shipment standing.
- Active account is the current controlling account: `shipment.current_account_id === active account id` using the existing local helper/pattern for current-control comparison.
- `shipment.current_status === 'ready_for_pickup'`.
- `shipment.delivery_type === 'pickup_location'`.
- Shipment must have no pending downstream account handoff that should receive it before recipient collection. Use existing route-chain helper/patterns if relevant, but do not turn this into accepted-custody history logic.
- Admin and operations users may perform the action for the active current-controlling logistics account.
- Drivers must not perform this action in Slice 2.
- A driver must not see `confirm_collection` as `next_action`.
- Customer, operator, sender, recipient, and other roles must not perform this action.

Location checks:
- If the shipment has `pickup_location_id`, require that pickup location belongs to the active account and is active, using existing locations repository/service patterns.
- If the shipment's `current_holder` is a location holder, require that holder location belongs to the active account.
- Do not trust client-supplied location ownership.
- Do not add a request body location field in this slice.
- If current code already guarantees location ownership before `ready_for_pickup`, keep the explicit check as defense in depth if local patterns make it cheap.

Event behavior:
- Record an event through `recordShipmentEvent`.
- `event_type = 'delivered'`.
- `from_holder` is built from the current holder snapshot. For the intended pickup-location path this is expected to be a location or account holder, depending on the existing ready-for-pickup projection shape.
- `to_holder = { holder_type: 'recipient' }` plus only recipient snapshot fields supported by the current event contracts, if those are already supported locally.
- `confirmation_state = 'reported'` under the current delivered-event rule.
- Projection must advance to `current_status='delivered'` and `current_holder={holder_type:'recipient'}`.
- Projection must preserve own-network `current_account_id`.
- Do not mutate `route_chain`.
- Do not add an `afterProjectionWrite` hook for this action.

API / response behavior:
- New endpoint: `POST /shipments/:id/actions/confirm-collection`.
- Request body should be empty for admin and operations actors.
- Reject `driver_user_id`, `location_id`, proof fields, notes, or any other unexpected body field.
- Reuse `accountCustodyActionValidation` or the closest existing empty-body action validation pattern.
- Response envelope should mirror Slice 1 and existing action endpoint style, likely `{ event, shipment_projection }`.
- Error mapping should follow existing shipment action patterns.

New action name / wire vocabulary:
- Next action key: `confirm_collection`.
- Endpoint path segment: `confirm-collection`.
- Suggested validation keys:
  - `validation.shipment_confirm_collection_not_eligible`
  - `validation.shipment_confirm_collection_role_invalid`
  - `validation.shipment_confirm_collection_location_invalid`
- Add message key entries in `src/config/messageKeys.shared.json` and readable copy in `src/utils/responseMessages.js` using the established naming style.
- Add controller error mapping/status resolver entries using the existing dispatch/report/confirm-delivery action pattern.

Likely files to inspect and update:
- `src/modules/shipments/shipments.service.js`
- `src/modules/shipments/shipments.controller.js`
- `src/modules/shipments/shipments.routes.js`
- `src/modules/shipments/shipments.validation.js`
- `src/modules/shipments/shipment_lifecycle.constants.js` only if action constants live there locally
- `src/modules/locations/locations.repository.js` or closest local location lookup pattern if ownership checks need it
- `src/config/messageKeys.shared.json`
- `src/utils/responseMessages.js`
- Slice 1 tests under `tests/shipments.actions.confirm-delivery.*.test.js`
- Existing dispatch/report tests for local action patterns
- `tests/shipments.detail-view.next-action.integration.test.js`
- `tests/shipments.projection.test.js`
- Scanner tests only if you add a regression proving scanner remains unchanged

Do not assume this list is complete. Search the codebase first.

Implementation guidance:

1. Service predicate
- Add an `isConfirmCollectionEligible` helper or equivalent local pattern.
- Keep the predicate current-control based, not accepted-custody-history based.
- Require `current_status === 'ready_for_pickup'`.
- Require `delivery_type === 'pickup_location'`.
- Reject `to_address`, especially `out_for_delivery`.
- Reject accounts that are not current controlling account.
- Reject route shapes that still have an expected downstream account receiver, if existing helper semantics make that relevant.
- Require active-account ownership of the pickup/current-holder location where the current model exposes a location id.

2. next_action resolver
- Add `resolveConfirmCollectionNextAction` or equivalent.
- Admin/operations: return `confirm_collection` when the service predicate passes.
- Driver: always return null for `confirm_collection` in this slice.
- Other roles: return null.
- Insert `confirm_collection` after `confirm_delivery` in the shared cascade so the terminal actions remain status-disjoint:
  - `confirm_delivery`: `out_for_delivery` + `to_address`.
  - `confirm_collection`: `ready_for_pickup` + `pickup_location`.
- Do not surface `confirm_collection` for `to_address` or `out_for_delivery`.
- Do not surface `confirm_delivery` for `pickup_location` or `ready_for_pickup`.
- Do not change the one-action `next_action` model into `available_actions`.

3. Action performer
- Add `performConfirmCollectionAction` or equivalent.
- Validate role and eligibility before recording the event.
- Build `from_holder` from `shipment.current_holder` with the existing snapshot helper and the new not-eligible error key.
- Build recipient `to_holder` according to the existing delivered-event holder contract.
- Delegate to `recordShipmentEvent`.
- Preserve `route_chain` and `current_account_id`.
- Do not set collection to `confirmed`.

4. Controller / route / validation
- Add route `POST /shipments/:id/actions/confirm-collection` under an admin/operations role gate only.
- Use empty-body action validation.
- Add controller handler and error/status mapping consistent with existing action handlers.
- Do not widen operator `/events`.
- Do not add a scanner route or scanner action label in this slice.

5. Messages
- Add shared validation message keys and readable copy.
- Keep naming clean: `confirm_collection`, not `confirm_pickup`, `release_to_recipient`, `report_collection`, `legacy`, `v2`, or phase/version names.

Required tests:

Service tests, likely `tests/shipments.actions.confirm-collection.service.test.js`:
- `resolveShipmentNextAction` returns `confirm_collection` for logistics A admin/ops when a pickup-location own-network shipment is `ready_for_pickup` and current account is A.
- `resolveShipmentNextAction` returns null for a driver even if the shipment is `ready_for_pickup`.
- `resolveShipmentNextAction` does not surface `confirm_collection` before ready-for-pickup, including `created` and `in_transit`.
- `resolveShipmentNextAction` does not surface `confirm_collection` for `delivery_type='to_address'`, including `out_for_delivery`.
- `resolveShipmentNextAction` does not surface `confirm_delivery` for a pickup-location `ready_for_pickup` shipment.
- `performConfirmCollectionAction` records a `delivered` event with `to_holder.holder_type='recipient'`.
- `performConfirmCollectionAction` produces `confirmation_state='reported'`.
- Projection after the action has `current_status='delivered'`.
- Projection preserves own-network `current_account_id`.
- Action rejects non-current account.
- Action rejects wrong role.
- Action rejects driver role.
- Action rejects wrong delivery type.
- Action rejects wrong status.
- Action rejects missing/invalid/not-owned pickup/current-holder location if the implemented predicate checks location ownership.
- Action rejects hostile body fields if covered at service layer; otherwise cover via endpoint tests.
- Action is not eligible after already delivered.

Endpoint tests, likely `tests/shipments.actions.confirm-collection.endpoint-spec.test.js`:
- `POST /shipments/:id/actions/confirm-collection` succeeds for admin with empty body.
- Succeeds for operations with empty body.
- Rejects driver route access.
- Rejects `driver_user_id`, `location_id`, proof fields, notes, or any unexpected body field.
- Maps not eligible to 400.
- Maps role invalid to 403.
- Maps location invalid to 400 or 403 according to the closest existing local pattern; document the chosen status.
- Maps no standing to 403.
- Maps not found to 404.
- Maps sequence conflict to 409 if that pattern exists for sibling actions.
- Rejects invalid shipment id.
- Rejects customer/operator role according to existing route gates.

Detail view / next-action integration:
- Add or update `tests/shipments.detail-view.next-action.integration.test.js`.
- Assert own-network logistics A admin in `ready_for_pickup` + `pickup_location` receives `confirm_collection`.
- Assert operations receives `confirm_collection`.
- Assert driver receives null for the same shipment in Slice 2.
- Assert unrelated account has no visibility or receives the existing non-standing behavior.
- Assert `to_address` + `out_for_delivery` still receives `confirm_delivery` from Slice 1 and never `confirm_collection`.
- Assert `pickup_location` + `ready_for_pickup` never receives `confirm_delivery`.

Projection tests:
- Add a focused assertion in `tests/shipments.projection.test.js` or the new action service test proving a `delivered` event from `ready_for_pickup` own-network pickup-location preserves `current_account_id` and sets `current_holder` to recipient.
- If existing projection tests already cover delivered-to-recipient preservation generically, add only the focused pickup-location shape needed to pin this slice.

Scanner tests:
- Scanner expansion is out of scope.
- Add a regression only if local patterns make it cheap: scanner still returns `shipment_view` for `ready_for_pickup` pickup-location shipments until scanner expansion lands.

Hard non-goals:
- No transition into `ready_for_pickup`.
- No own-location custody action.
- No `transfer_to_location` / `drop_at_location`.
- No `confirm_delivery` changes except negative tests proving branch separation.
- No `confirm_pickup` or `release_to_recipient` action.
- No driver collection confirmation.
- No scanner action expansion.
- No portal/mobile/client UI changes.
- No new capability key; capabilities are workflow-entry only, not lifecycle-action authorization.
- No `available_actions` matrix.
- No recipient proof/auth/signature/OTP/photo.
- No correction/dispute/cancellation flow.
- No new event type.
- No schema change unless current code truly requires a small action enum addition; prefer existing action-string patterns if present.
- No `from_location_id`, shipment-origin location field, or default-location authority changes.
- No `default_operating_location_id`.
- No legacy/versioned/phase action names.
- No compatibility shim.
- No widening operator `/events`.
- No reuse/wrapper/alias of `report_delivered` or `report_handover`.
- Do not mark recipient collection `confirmed` in this slice.

Required greps after implementation:

```sh
rg -n "confirm_collection|confirm-collection|shipment_confirm_collection" src tests docs/architecture
rg -n "confirm_delivery|confirm-delivery|shipment_confirm_delivery" src/modules/shipments tests/shipments.actions.confirm-collection* tests/shipments.detail-view.next-action.integration.test.js
rg -n "report_delivered|report_handover|/:id/events|POST /shipments/:id/events|operator-only" src/modules/shipments tests/shipments.actions.confirm-collection* tests/shipments.detail-view.next-action.integration.test.js
rg -n "confirm_pickup|confirm-pickup|release_to_recipient|transfer_to_location|drop_at_location|from_location_id|default_operating_location_id|legacy_|v2_|v3_|phase_" src tests
````

Expected grep interpretation:

- New `confirm_collection` references are present only in the new action implementation, tests, messages, route/controller docs, and architecture docs.
- Existing `confirm_delivery` references may remain from Slice 1, but Slice 2 must not change the to-address branch except for negative branch-separation tests.
- `report_delivered` / `report_handover` may exist in current code, but the new confirm-collection implementation/tests must not call them as the implementation path.
- No pickup-alias, own-location custody, forbidden origin-location, default-operating, legacy, versioned, or phase names introduced.

Verification commands from `shanoo-api` root:

```sh
npm test -- tests/shipments.actions.confirm-collection.service.test.js
npm test -- tests/shipments.actions.confirm-collection.endpoint-spec.test.js
npm test -- tests/shipments.detail-view.next-action.integration.test.js
npm test -- tests/shipments.projection.test.js
npm test -- tests/shipments.actions.confirm-delivery.service.test.js
npm test -- tests/shipments.actions.confirm-delivery.endpoint-spec.test.js
npm test
git diff --check
```

If a listed file does not exist yet, create it where appropriate or use the closest existing test file pattern. If a command pattern differs locally, use the closest existing Jest command and report the adjustment.

Final response requirements:

1. Branch / git state

- Current branch name.
- Whether anything was committed or pushed.
- Any unrelated dirty files left untouched.

2. Files changed

- List every file changed.
- One sentence for why each changed.

3. Contract summary

- Endpoint path and action key.
- Eligibility rules.
- `delivered` event shape.
- Confirmation state: explicitly say recipient collection remains `reported` and projects to `delivered`.
- `next_action` behavior for admin/ops, driver, non-current account, to_address, and pickup_location.

4. Guardrail confirmation

- Confirm no `ready_for_pickup` transition was implemented.
- Confirm no own-location custody action was implemented.
- Confirm no `report_delivered` / `report_handover` reuse.
- Confirm no operator `/events` widening or implementation shortcut.
- Confirm no scanner/client work.
- Confirm no driver collection confirmation.
- Confirm no recipient proof/auth/signature/OTP and no `confirmed` recipient collection.
- Confirm no new event type or schema change unless absolutely unavoidable and explained.
- Confirm no lifecycle capability key was added.

5. Evidence

- Include grep command summaries.
- Include where the route/controller/service predicate/action lives.
- Include where message keys were added.
- Include where tests cover reported-delivered projection from the pickup-location collection path.

6. Tests

- List every command run.
- Mark pass/fail.
- For failures, include failing test names and likely reason.

```

```
