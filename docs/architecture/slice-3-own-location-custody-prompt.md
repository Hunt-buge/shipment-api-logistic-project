# Slice 3 Own-Location Custody Builder Prompt

Date: 2026-05-06

Use this prompt after `own-network-terminal-actions-plan.md` is approved
and Slices 1/2 are available on the target API branch. Slice 3 adds the
own-location custody action only: `transfer_to_location` for shipments in
normal in-network transit.

```text
You are implementing Slice 3 of the own-network terminal actions plan in shanoo-api.

This is a narrow backend slice. Do not broaden scope.

Goal:
Add a normal in-network action endpoint that lets a logistics account record custody moving into one of its own active locations:

in_transit -> in_transit, current_holder becomes location

The new action is `transfer_to_location`.

It is not an escape hatch. It is not report_delivered. It is not report_handover. It is not operator /events. It is not dispatch_to_driver. It is not confirm_delivery or confirm_collection.

You may edit shanoo-api only.
Do not edit shanoo-portal.
Do not edit shanoo-mobile.
Do not commit or push unless explicitly requested.

Git workflow first:
1. Run `git status --short --branch` in `shanoo-api`.
2. Preserve unrelated user/WIP changes.
3. Do not reset, checkout away, commit, or push unless explicitly requested.
4. Confirm the current branch includes approved Slice 1 `confirm_delivery` and Slice 2 `confirm_collection` before implementing Slice 3.

Read first, in order:
1. `docs/architecture/own-network-terminal-actions-plan.md`
2. `docs/architecture/slice-1-own-network-action-prompt.md`
3. `docs/architecture/slice-2-own-network-collection-prompt.md`
4. `docs/architecture/audit-logistic-happy-path.md`
5. `docs/architecture/shipment-lifecycle-v3-event-recording-contract.md`
6. `docs/architecture/shipment-lifecycle-v3-projection-matrix.md`
7. `docs/architecture/shipment-view-architecture.md`
8. `docs/architecture/capability-model.md`
9. `TESTING.md`
10. Current git diff
11. Current shipment service/controller/routes/validation/message files and related tests

Authority order:
1. Current code is source of truth for implementation details and local style.
2. This prompt is source of truth for Slice 3 product decisions.
3. `own-network-terminal-actions-plan.md` is source of truth for guardrails and flow placement, except where this prompt clarifies confirmation semantics.
4. Slice 1/2 implementations are the route/controller/service/test pattern to mirror.
5. `capability-model.md` confirms capabilities are workflow-entry flags only; do not add lifecycle-action capabilities for `transfer_to_location`.

Critical product rule:
Own-location custody is a normal in-network action for the current controlling logistics account. It must not reuse, widen, alias, wrap, or depend on:

- `report_delivered`
- `report_handover`
- `transfer_to_account`
- `dispatch_to_driver`
- operator-only `POST /shipments/:id/events`

Slice 3 scope:

Add `POST /shipments/:id/actions/transfer-to-location` for current-controlling logistics accounts recording custody at an account-owned active location.

Eligibility:
- Shipment exists.
- Active account has shipment standing.
- Active account is the current controlling account: `shipment.current_account_id === active account id` using the existing local helper/pattern for current-control comparison.
- `shipment.current_status === 'in_transit'`.
- Shipment has no pending downstream account handoff that should receive it before own-location custody. Use existing route-chain helper/patterns if relevant.
- Shipment is not in regular/off-platform partner handoff shape; if `transfer_to_partner` is eligible, it must still win.
- The request supplies `location_id`.
- The selected location exists, is active, and belongs to the active account. Resolve this server-side through the existing locations repository/service pattern.
- Do not trust any client-supplied account ownership on a holder or location.
- Admin and operations users may perform the action for the active current-controlling logistics account.
- Driver users may perform the action only when they have an active driver role on the account and `shipment.current_holder.user_id === authenticated user id`.
- A driver who is not the current holder must not see or perform `transfer_to_location`.

Confirmation semantics:
- Driver transfer/drop-off to location records `confirmation_state='reported'`.
- Admin/operations transfer to location records `confirmation_state='confirmed'` only when the actor's active membership `default_location_id` equals the receiving `location_id`.
- Admin/operations transfer to any other owned active account location records `confirmation_state='reported'`.
- Do not make all owned-location transfers automatically confirmed just because `location.account_id === active account id`.
- Do not change global raw `/events` confirmation derivation unless absolutely necessary. Prefer an action-local, trusted service path for this confirmation rule so general event-command behavior remains stable.

Event behavior:
- Record an event through `recordShipmentEvent` or the closest existing action event path.
- `event_type = 'transferred'`.
- `from_holder` is built from the current holder snapshot.
- `to_holder = { holder_type: 'location', location_id }`.
- Projection must keep `current_status='in_transit'`.
- Projection must set `current_holder={holder_type:'location', location_id}`.
- Projection must preserve `current_account_id`; location holders are non-account holders and must not move account responsibility.
- Do not mutate `route_chain`.
- Do not add an `afterProjectionWrite` hook for this action.

API / response behavior:
- New endpoint: `POST /shipments/:id/actions/transfer-to-location`.
- Request body accepts exactly one field: `location_id`.
- Reject missing, invalid, inactive, or wrong-account `location_id`.
- Reject `driver_user_id`, `from_location_id`, proof fields, notes, account ownership fields, or any other unexpected body field.
- Response envelope should mirror existing action endpoint style, likely `{ event, shipment_projection }`.
- Error mapping should follow existing shipment action patterns.

New action name / wire vocabulary:
- Next action key: `transfer_to_location`.
- Endpoint path segment: `transfer-to-location`.
- Suggested validation keys:
  - `validation.shipment_transfer_to_location_not_eligible`
  - `validation.shipment_transfer_to_location_role_invalid`
  - `validation.shipment_transfer_to_location_location_id_required`
  - `validation.shipment_transfer_to_location_location_invalid`
  - existing `validation.shipment_action_payload_invalid`
  - existing `validation.shipment_action_field_not_allowed`
- Add message key entries in `src/config/messageKeys.shared.json` and readable copy in `src/utils/responseMessages.js` using the established naming style.
- Add controller error mapping/status resolver entries using the existing action handler pattern.

Likely files to inspect and update:
- `src/modules/shipments/shipments.service.js`
- `src/modules/shipments/shipments.controller.js`
- `src/modules/shipments/shipments.routes.js`
- `src/modules/shipments/shipments.validation.js`
- `src/modules/locations/locations.repository.js` or closest local location lookup pattern
- `src/config/messageKeys.shared.json`
- `src/utils/responseMessages.js`
- Slice 1/2 action tests under `tests/shipments.actions.confirm-*.*.test.js`
- Dispatch/partner/account-custody action tests for local action patterns
- `tests/shipments.detail-view.next-action.integration.test.js`
- `tests/shipments.projection.test.js`

Do not assume this list is complete. Search the codebase first.

Implementation guidance:

1. Service predicate
- Add an `isTransferToLocationEligible` helper or equivalent local pattern.
- Keep the predicate current-control based, not accepted-custody-history based.
- Require `current_status === 'in_transit'`.
- Reject accounts that are not current controlling account.
- Reject route shapes that still have an expected downstream account receiver.
- Do not let this action shadow `transfer_to_partner`.
- Require server-resolved ownership and active-state for the target location.

2. next_action resolver
- Add `resolveTransferToLocationNextAction` or equivalent.
- Admin/operations: return `transfer_to_location` when the service predicate passes.
- Driver: return `transfer_to_location` only when service predicate passes and current holder user id equals authenticated user id.
- Other roles: return null.
- Insert `transfer_to_location` after `transfer_to_partner` and before `dispatch_to_driver` in the shared cascade, unless current code shape proves a safer nearby placement. Reason: account/partner handoff must win first; own-location custody should be available before last-mile dispatch.
- Do not change the one-action `next_action` model into `available_actions`.

3. Action performer
- Add `performTransferToLocationAction` or equivalent.
- Validate role, payload shape, shipment standing, eligibility, current-driver gate, and location ownership before recording the event.
- Build `from_holder` from `shipment.current_holder` with the existing snapshot helper and the new not-eligible error key.
- Build location `to_holder` server-side from the validated `location_id`.
- Apply the confirmation rule from this prompt exactly:
  - driver current-holder -> reported
  - admin/ops with activeMembership.default_location_id matching location_id -> confirmed
  - admin/ops without matching default location -> reported
- Preserve `route_chain` and `current_account_id`.

4. Controller / route / validation
- Add route `POST /shipments/:id/actions/transfer-to-location` under admin/operations/driver role gate.
- Add a body validator that accepts only `location_id`.
- Add controller handler and error/status mapping consistent with existing action handlers.
- Do not widen operator `/events`.
- Do not add scanner behavior in this slice.

5. Messages
- Add shared validation message keys and readable copy.
- Keep naming clean: `transfer_to_location`, not `drop_at_location`, `receive_at_location`, `confirm_location`, `default_operating_location`, `legacy`, `v2`, or phase/version names.

Required tests:

Service tests, likely `tests/shipments.actions.transfer-to-location.service.test.js`:
- `resolveShipmentNextAction` returns `transfer_to_location` for logistics A admin/ops when an own-network shipment is `in_transit`, current account is A, no pending account hop remains, and partner handoff is not eligible.
- `resolveShipmentNextAction` returns `transfer_to_location` for the current driver when `current_holder.user_id` matches the authenticated driver.
- `resolveShipmentNextAction` returns null for a same-account driver who is not current holder.
- `resolveShipmentNextAction` does not shadow `transfer_to_account` when a pending downstream account hop exists.
- `resolveShipmentNextAction` does not shadow `transfer_to_partner` for regular/off-platform partner handoff shipments.
- `performTransferToLocationAction` records a `transferred` event with `to_holder.holder_type='location'` and the selected `location_id`.
- Driver performer records `confirmation_state='reported'`.
- Admin/ops performer records `confirmation_state='confirmed'` when `activeMembership.default_location_id === location_id`.
- Admin/ops performer records `confirmation_state='reported'` when `activeMembership.default_location_id` is missing or differs.
- Projection after the action has `current_status='in_transit'`.
- Projection sets `current_holder` to the location holder.
- Projection preserves own-network `current_account_id`.
- Action rejects non-current account.
- Action rejects wrong role.
- Action rejects wrong driver.
- Action rejects missing/invalid/wrong-account/inactive location.
- Action rejects hostile body fields at service or endpoint level according to local pattern.

Endpoint tests, likely `tests/shipments.actions.transfer-to-location.endpoint-spec.test.js`:
- `POST /shipments/:id/actions/transfer-to-location` succeeds for admin with `location_id`.
- Succeeds for operations with `location_id`.
- Succeeds for current driver with `location_id`.
- Rejects missing `location_id`.
- Rejects invalid `location_id` shape.
- Rejects `driver_user_id`, `from_location_id`, account ownership fields, proof fields, notes, or any unexpected body field.
- Maps not eligible to 400.
- Maps role invalid to 403.
- Maps location invalid to 400, following create-time pickup-location mismatch/inactive precedent unless current local pattern says otherwise.
- Maps no standing to 403.
- Maps not found to 404.
- Maps sequence conflict to 409 if that pattern exists for sibling actions.
- Rejects invalid shipment id.

Detail view / next-action integration:
- Add or update `tests/shipments.detail-view.next-action.integration.test.js`.
- Assert own-network logistics A admin in eligible `in_transit` state receives `transfer_to_location` before dispatch.
- Assert operations receives `transfer_to_location`.
- Assert current driver receives `transfer_to_location`.
- Assert same-account non-holder driver receives null.
- Assert pending account-hop shape still receives account handoff action, not location transfer.
- Assert regular partner handoff shape still receives partner handoff action, not location transfer.

Projection tests:
- Add a focused assertion in `tests/shipments.projection.test.js` or the new action service test proving `transferred` to location preserves `current_account_id`, keeps `current_status='in_transit'`, and sets `current_holder` to location.

Scanner tests:
- Scanner expansion is out of scope.
- Add a regression only if local patterns make it cheap: scanner still returns existing behavior for eligible location-transfer states until Slice 4 scanner/client surfacing lands.

Hard non-goals:
- No scanner action expansion.
- No portal/mobile/client UI changes.
- No new capability key.
- No `available_actions` matrix.
- No recipient proof/auth/signature/OTP/photo.
- No correction/dispute/cancellation flow.
- No new event type.
- No schema change unless current code truly requires a small action enum addition; prefer existing action-string patterns if present.
- No `from_location_id` or shipment-origin location authority.
- No `default_operating_location_id`.
- No legacy/versioned/phase action names.
- No compatibility shim.
- No widening operator `/events`.
- No reuse/wrapper/alias of `report_delivered`, `report_handover`, `transfer_to_account`, `transfer_to_partner`, `dispatch_to_driver`, `confirm_delivery`, or `confirm_collection`.
- Do not change recipient delivery/collection confirmation semantics.

Required greps after implementation:

```sh
rg -n "transfer_to_location|transfer-to-location|shipment_transfer_to_location" src tests docs/architecture
rg -n "report_delivered|report_handover|/:id/events|POST /shipments/:id/events|operator-only" src/modules/shipments tests/shipments.actions.transfer-to-location* tests/shipments.detail-view.next-action.integration.test.js
rg -n "drop_at_location|drop-at-location|receive_at_location|from_location_id|default_operating_location_id|legacy_|v2_|v3_|phase_" src tests
```

Expected grep interpretation:
- New `transfer_to_location` references are present only in the new action implementation, tests, messages, route/controller docs, and architecture docs.
- Existing report/dispatch/confirm actions may exist in current code, but the new transfer-to-location implementation/tests must not call them as the implementation path.
- No forbidden origin-location, default-operating, legacy, versioned, or phase names introduced.

Verification commands from `shanoo-api` root:

```sh
npm test -- tests/shipments.actions.transfer-to-location.service.test.js
npm test -- tests/shipments.actions.transfer-to-location.endpoint-spec.test.js
npm test -- tests/shipments.detail-view.next-action.integration.test.js
npm test -- tests/shipments.projection.test.js
npm test -- tests/shipments.actions.dispatch-to-driver.service.test.js
npm test -- tests/shipments.actions.transfer-to-partner.service.test.js
npm test -- tests/shipments.actions.confirm-delivery.service.test.js
npm test -- tests/shipments.actions.confirm-collection.service.test.js
npm test
```

Before final response:
- Run `git diff --check`.
- Summarize files changed.
- Summarize tests run and results.
- Explicitly state that no portal/mobile changes were made.
- Explicitly state that no commit or push was performed unless the user requested it.
```