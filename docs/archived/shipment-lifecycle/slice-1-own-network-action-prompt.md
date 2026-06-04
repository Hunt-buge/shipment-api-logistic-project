# Slice 1 Own-Network Action Builder Prompt

> **Historical note.** This document is source material. For current shipment lifecycle truth, use [`shipment-lifecycle-architecture.md`](../../architecture/shipment-lifecycle-architecture.md); code and tests remain authoritative.

Date: 2026-05-05

Use this prompt after `own-network-terminal-actions-plan.md` is approved.
Slice 1 adds the direct to-address own-network terminal action only:
`confirm_delivery` for shipments already in `out_for_delivery`.

````text
You are implementing Slice 1 of the own-network terminal actions plan in shanoo-api.

This is a narrow backend slice. Do not broaden scope.

Goal:
Add a normal in-network action endpoint that lets a logistics account close its own to-address shipment after dispatch:

created -> picked_up -> out_for_delivery -> delivered

The new action is `confirm_delivery`.

It is not an escape hatch. It is not report_delivered. It is not report_handover. It is not operator /events.

You may edit shanoo-api only.
Do not edit shanoo-portal.
Do not edit shanoo-mobile.
Do not commit or push unless explicitly requested.

Git workflow first:
1. Run `git status --short --branch` in `shanoo-api`.
2. Preserve unrelated user/WIP changes.
3. Do not reset, checkout away, commit, or push unless explicitly requested.

Read first, in order:
1. `docs/architecture/own-network-terminal-actions-plan.md`
2. `docs/architecture/audit-logistic-happy-path.md`
3. `docs/architecture/report-delivered-action-plan.md`
4. `docs/architecture/shipment-lifecycle-v3-event-recording-contract.md`
5. `docs/architecture/shipment-lifecycle-v3-projection-matrix.md`
6. `docs/architecture/shipment-view-architecture.md`
7. `TESTING.md`
8. Current git diff
9. Current shipment service/controller/routes/validation/message files and related tests

Authority order:
1. Current code is source of truth for implementation details and local style.
2. `own-network-terminal-actions-plan.md` is source of truth for Slice 1 scope and guardrails.
3. `audit-logistic-happy-path.md` is source of truth for the current gap and evidence.
4. `report-delivered-action-plan.md` explains existing report actions, but those are explicitly not the implementation path for this slice.

Critical product rule:
Own-network terminal actions are normal in-network actions for the current controlling logistics account. They must not reuse, widen, alias, wrap, or depend on:

- `report_delivered`
- `report_handover`
- operator-only `POST /shipments/:id/events`

Recipient delivery remains `reported` in the current model. The reported `delivered` event still projects the shipment to `current_status='delivered'`. Future recipient-side proof/auth/signature/OTP may confirm recipient delivery, but that is out of scope.

Slice 1 scope:

Add `POST /shipments/:id/actions/confirm-delivery` for `delivery_type='to_address'` shipments only.

Eligibility:
- Shipment exists.
- Active account has shipment standing.
- Active account is the current controlling account: `shipment.current_account_id === active account id` using the existing local helper/pattern for current-control comparison.
- `shipment.current_status === 'out_for_delivery'`.
- `shipment.delivery_type === 'to_address'`.
- No pending downstream account handoff is expected for this own-network final step. Use existing route-chain helper/patterns if needed, but do not turn this into accepted-custody history logic.
- Admin / operations users may perform the action for the active current-controlling logistics account.
- Driver users may perform the action only when they have an active driver role on the account and `shipment.current_holder.user_id === authenticated user id`.
- A driver who is not the current holder must not see or perform `confirm_delivery`.

Event behavior:
- Record an event through `recordShipmentEvent`.
- `event_type = 'delivered'`.
- `from_holder` is built from the current holder snapshot. For the intended path this is the current driver holder.
- `to_holder = { holder_type: 'recipient' }` plus only recipient snapshot fields supported by the current event contracts, if those are already supported locally.
- `confirmation_state = 'reported'` under the current delivered-event rule.
- Projection must advance to `current_status='delivered'` and `current_holder={holder_type:'recipient'}`.
- Projection must preserve own-network `current_account_id`.
- Do not mutate `route_chain`.
- Do not add an `afterProjectionWrite` hook for this action.

API / response behavior:
- New endpoint: `POST /shipments/:id/actions/confirm-delivery`.
- Request body should be empty for admin, operations, and driver actors. Do not require or accept `driver_user_id` for this action; the current holder already provides the audit trail.
- Reuse `accountCustodyActionValidation` or the closest existing empty-body action validation pattern.
- Response envelope should mirror existing action endpoint style, likely `{ event, shipment_projection }` plus any existing local next-action/view fields if the local action pattern already returns them.
- Error mapping should follow existing shipment action patterns.

New action name / wire vocabulary:
- Next action key: `confirm_delivery`.
- Endpoint path segment: `confirm-delivery`.
- Suggested validation keys:
  - `validation.shipment_confirm_delivery_not_eligible`
  - `validation.shipment_confirm_delivery_role_invalid`
- Add message key entries in `src/config/messageKeys.shared.json` and readable copy in `src/utils/responseMessages.js` using the established naming style.
- Add controller error mapping/status resolver entries using the existing dispatch/report action pattern.

Likely files to inspect and update:
- `src/modules/shipments/shipments.service.js`
- `src/modules/shipments/shipments.controller.js`
- `src/modules/shipments/shipments.routes.js`
- `src/modules/shipments/shipments.validation.js`
- `src/modules/shipments/shipment_lifecycle.constants.js` only if action constants live there locally
- `src/config/messageKeys.shared.json`
- `src/utils/responseMessages.js`
- Existing tests under `tests/shipments.actions.dispatch-to-driver.*.test.js`
- Existing tests under `tests/shipments.actions.report-delivered.*.test.js`
- `tests/shipments.detail-view.next-action.integration.test.js`
- `tests/shipments.projection.test.js`
- `tests/shipments.scanner-result.pickup.test.js` if pinning scanner unchanged needs coverage

Do not assume this list is complete. Search the codebase first.

Implementation guidance:

1. Service predicate
- Add an `isConfirmDeliveryEligible` helper or equivalent local pattern.
- Keep the predicate current-control based, not accepted-custody-history based.
- Reject non-`to_address` shipments, especially `pickup_location`.
- Reject statuses other than `out_for_delivery`.
- Reject accounts that are not current controlling account.
- Reject route shapes that still have an expected downstream account receiver, if existing helper semantics make that relevant.

2. next_action resolver
- Add `resolveConfirmDeliveryNextAction` or equivalent.
- Admin/operations: return `confirm_delivery` when the service predicate passes.
- Driver: return `confirm_delivery` only when service predicate passes and current holder user id equals authenticated user id.
- Other driver: return null.
- Insert `confirm_delivery` after `dispatch_to_driver` in the shared cascade so dispatch still owns `in_transit` and `confirm_delivery` owns only `out_for_delivery`.
- Do not surface `confirm_delivery` for `pickup_location` or `ready_for_pickup`.
- Do not change the one-action `next_action` model into `available_actions`.

3. Action performer
- Add `performConfirmDeliveryAction` or equivalent.
- Validate role and eligibility before recording the event.
- Build `from_holder` from `shipment.current_holder` with the existing snapshot helper and the new not-eligible error key.
- Build recipient `to_holder` according to the existing delivered-event holder contract.
- Delegate to `recordShipmentEvent`.
- Preserve `route_chain` and `current_account_id`.
- Do not set delivery to `confirmed`.

4. Controller / route / validation
- Add route `POST /shipments/:id/actions/confirm-delivery` under the same account-role gate family as pickup/dispatch actions: admin, operations, driver.
- Use empty-body action validation.
- Add controller handler and error/status mapping consistent with existing action handlers.
- Do not widen operator `/events`.

5. Messages
- Add shared validation message keys and readable copy.
- Keep naming clean: `confirm_delivery`, not `report_delivery`, `report_delivered`, `deliver_to_recipient`, `legacy`, `v2`, or phase/version names.

Required tests:

Service tests, likely `tests/shipments.actions.confirm-delivery.service.test.js`:
- `resolveShipmentNextAction` returns `confirm_delivery` for logistics A admin/ops when a to-address own-network shipment is `out_for_delivery` and current account is A.
- `resolveShipmentNextAction` returns `confirm_delivery` for the current driver when `current_holder.user_id` matches the authenticated driver.
- `resolveShipmentNextAction` returns null for a driver on the same account who is not the current holder.
- `resolveShipmentNextAction` does not surface `confirm_delivery` before dispatch, including `created` and `in_transit`.
- `resolveShipmentNextAction` does not surface `confirm_delivery` for `delivery_type='pickup_location'`, including `ready_for_pickup`.
- `performConfirmDeliveryAction` records a `delivered` event with `to_holder.holder_type='recipient'`.
- `performConfirmDeliveryAction` produces `confirmation_state='reported'`.
- Projection after the action has `current_status='delivered'`.
- Projection preserves own-network `current_account_id`.
- Action rejects non-current account.
- Action rejects wrong role.
- Action rejects wrong driver.
- Action rejects hostile body fields if covered at endpoint level; otherwise cover via endpoint tests.
- Action is not eligible after already delivered.

Endpoint tests, likely `tests/shipments.actions.confirm-delivery.endpoint-spec.test.js`:
- `POST /shipments/:id/actions/confirm-delivery` succeeds for admin/ops with empty body.
- Succeeds for current driver with empty body.
- Rejects `driver_user_id` or any unexpected body field.
- Maps not eligible to 400.
- Maps role invalid to 403.
- Maps no standing to 403.
- Maps not found to 404.
- Maps sequence conflict to 409 if that pattern exists for sibling actions.
- Rejects invalid shipment id.
- Rejects customer/operator role according to existing route gates.

Detail view / next-action integration:
- Add or update `tests/shipments.detail-view.next-action.integration.test.js`.
- Assert own-network logistics A admin in `out_for_delivery` receives `next_action.action === 'confirm_delivery'` or the local equivalent shape.
- Assert current driver receives `confirm_delivery`.
- Assert unrelated account has no visibility or receives the existing non-standing behavior.
- Assert same-account non-holder driver does not receive `confirm_delivery`.

Projection tests:
- Add a focused assertion in `tests/shipments.projection.test.js` or the new action service test proving a `delivered` event in own-network preserves `current_account_id` and sets `current_holder` to recipient.

Scanner tests:
- Scanner expansion is out of scope.
- Add a regression only if local patterns make it cheap: scanner still returns `shipment_view` for `out_for_delivery` after Slice 1, unless the current code already has a test that makes this clear.

Hard non-goals:
- No pickup-location collection action.
- No `confirm_collection`, `confirm_pickup`, or `release_to_recipient`.
- No own-location custody action.
- No `transfer_to_location` / `drop_at_location`.
- No scanner action expansion.
- No portal/mobile/client UI changes.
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
- Do not mark recipient delivery `confirmed` in this slice.

Required greps after implementation:

```sh
rg -n "confirm_delivery|confirm-delivery|shipment_confirm_delivery" src tests docs/architecture
rg -n "report_delivered|report_handover|/:id/events|POST /shipments/:id/events|operator-only" src/modules/shipments tests/shipments.actions.confirm-delivery* tests/shipments.detail-view.next-action.integration.test.js
rg -n "confirm_collection|confirm-pickup|confirm_pickup|release_to_recipient|transfer_to_location|drop_at_location|from_location_id|default_operating_location_id|legacy_|v2_|v3_|phase_" src tests
````

Expected grep interpretation:

- New `confirm_delivery` references are present only in the new action implementation, tests, messages, route/controller docs, and architecture docs.
- `report_delivered` / `report_handover` may exist in current code, but the new confirm-delivery implementation/tests must not call them as the implementation path.
- No collection, own-location custody, forbidden origin-location, default-operating, legacy, versioned, or phase names introduced.

Verification commands from `shanoo-api` root:

```sh
npm test -- tests/shipments.actions.confirm-delivery.service.test.js
npm test -- tests/shipments.actions.confirm-delivery.endpoint-spec.test.js
npm test -- tests/shipments.detail-view.next-action.integration.test.js
npm test -- tests/shipments.projection.test.js
npm test -- tests/shipments.actions.dispatch-to-driver.service.test.js
npm test -- tests/shipments.actions.report-delivered.service.test.js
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
- Confirmation state: explicitly say recipient delivery remains `reported` and projects to `delivered`.
- `next_action` behavior for admin/ops, current driver, non-holder driver, pickup_location.

4. Guardrail confirmation

- Confirm no `report_delivered` / `report_handover` reuse.
- Confirm no operator `/events` widening or implementation shortcut.
- Confirm no collection/location/scanner/client work.
- Confirm no recipient proof/auth/signature/OTP and no `confirmed` recipient delivery.
- Confirm no new event type or schema change unless absolutely unavoidable and explained.

5. Evidence

- Include grep command summaries.
- Include where the route/controller/service predicate/action lives.
- Include where message keys were added.
- Include where tests cover reported-delivered projection.

6. Tests

- List every command run.
- Mark pass/fail.
- For failures, include failing test names and likely reason.

```

```
