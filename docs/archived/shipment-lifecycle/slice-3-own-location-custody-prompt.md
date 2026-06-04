# Slice 3 Own-Location Custody Builder Prompt

> **Historical note.** This document is source material. For current shipment lifecycle truth, use [`shipment-lifecycle-architecture.md`](../../architecture/shipment-lifecycle-architecture.md); code and tests remain authoritative.

Date: 2026-05-06

> **Post-Slice-3 contract correction (2026-05-06).** The original prompt
> below specified that the client supplies `location_id`. That was
> wrong: `transfer_to_location` executes the shipment's predetermined
> location transfer; clients (admin / operations / driver) must NOT
> choose a location at action time. The current contract is:
>
> - `POST /shipments/:id/actions/transfer-to-location` accepts an
>   **empty body** (`{}`). Any field including `location_id` is
>   rejected with `validation.shipment_action_field_not_allowed`.
> - The receiving location is **derived server-side** from
>   `shipment.pickup_location_id` (the shipment's predetermined plan).
> - `isTransferToLocationEligible` requires `shipment.pickup_location_id`
>   to be set and refuses when `current_holder.holder_type === 'location'`
>   (prevents the post-transfer repeat loop).
> - The `next_action` descriptor emits `requires: []` for both
>   admin/operations and driver branches.
> - Confirmation rule unchanged in shape, now anchored on the derived
>   target: admin/ops with `activeMembership.default_location_id ===
shipment.pickup_location_id` → `confirmed`; otherwise `reported`.
> - Changing the planned location is a separate reroute / edit-location
>   workflow — not part of `transfer_to_location`.
> - Membership default location is actor authority, not shipment plan;
>   the action does NOT invent a target from it.
>
> **Projection close-out (location-holder branch in `applyTransferred`).**
> When a `pickup_location` shipment receives a `transferred` event whose
> `to_holder` is `{ holder_type: 'location', location_id }` and that
> `location_id` matches `shipment.pickup_location_id`, projection moves
> `current_status` to `'ready_for_pickup'`. The `current_holder` becomes
> the location holder; `current_account_id` is preserved (location
> holders carry no account authority); `route_chain` is not mutated.
> Admin/ops then surface `confirm_collection` as the next action; the
> resolver does not loop back to `transfer_to_location` (current_holder
> is already a location).
>
> **Driver scanner extension.** `resolveScannerTransferToLocationAction`
> keeps the current-driver, current-holder, and active-driver-role gates
> but no longer requires `activeMembership.default_location_id`. Mobile
> submits an empty body, mirroring `pickup` and `confirm_delivery`; the
> server derives the receiving location from `shipment.pickup_location_id`.
> The previously scanner-only default-location fetch and the
> `defaultLocationId` prop on `ScannerActionConfirmScreen` are removed,
> and the `scanner.transfer_to_location.defaultLocationUnavailable`
> i18n key is retired.
>
> The historical prompt below is preserved for context. Where it
> conflicts with this addendum, the addendum wins.

Use this prompt after `own-network-terminal-actions-plan.md` is approved
and Slices 1/2 are available on the target API branch. Slice 3 adds the
own-location custody action only: `transfer_to_location` for shipments in
normal in-network transit.

````text
You are implementing Slice 3 of the own-network terminal actions plan in shanoo-api.

This is a narrow backend slice. Do not broaden scope.

Goal:
Add a normal in-network action endpoint that lets a logistics account record custody moving into the shipment's predetermined own-network location:

in_transit -> ready_for_pickup, current_holder becomes location

The new action is `transfer_to_location`.

Per the addendum above, the receiving location is the shipment's
predetermined `pickup_location_id` and is derived server-side. Clients
do NOT pick a location at action time. Changing the planned location is
a separate reroute / edit-location workflow.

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
- `shipment.pickup_location_id` is set; the receiving location is server-derived from it. Clients submit an empty body and never pass a `location_id`.
- The derived `pickup_location_id` resolves to a location that exists, is active, and belongs to the active account. Resolve this server-side through the existing locations repository/service pattern.
- `shipment.current_holder.holder_type !== 'location'` — the action does not loop back on its own post-state.
- Do not trust any client-supplied account ownership on a holder or location.
- Admin and operations users may perform the action for the active current-controlling logistics account.
- Driver users may perform the action only when they have an active driver role on the account and `shipment.current_holder.user_id === authenticated user id`.
- A driver who is not the current holder must not see or perform `transfer_to_location`.

Confirmation semantics:
- The "receiving location" referred to below is the server-derived `shipment.pickup_location_id`, not a client field.
- Driver transfer/drop-off records `confirmation_state='reported'`.
- Admin/operations records `confirmation_state='confirmed'` only when the actor's active membership `default_location_id` equals `shipment.pickup_location_id`.
- Admin/operations transfer where the actor's `default_location_id` does not match (or is absent) records `confirmation_state='reported'`.
- Do not make all owned-location transfers automatically confirmed just because `location.account_id === active account id`.
- Do not change global raw `/events` confirmation derivation unless absolutely necessary. Prefer an action-local, trusted service path for this confirmation rule so general event-command behavior remains stable.

Event behavior:
- Record an event through `recordShipmentEvent` or the closest existing action event path.
- `event_type = 'transferred'`.
- `from_holder` is built from the current holder snapshot.
- `to_holder = { holder_type: 'location', location_id }` where `location_id` is server-derived from `shipment.pickup_location_id`.
- Projection moves `current_status` to `'ready_for_pickup'` for `pickup_location` shipments transferred to the planned location (`applyTransferred`'s location-holder branch). Admin/ops then surface `confirm_collection` next.
- Projection sets `current_holder={holder_type:'location', location_id}`.
- Projection preserves `current_account_id`; location holders are non-account holders and must not move account responsibility.
- Do not mutate `route_chain`.
- Do not add an `afterProjectionWrite` hook for this action.

API / response behavior:
- New endpoint: `POST /shipments/:id/actions/transfer-to-location`.
- Request body MUST be empty (`{}`). Any body field — including `location_id`, `driver_user_id`, `from_location_id`, proof fields, notes, account ownership fields, or any other key — is rejected with `validation.shipment_action_field_not_allowed`.
- Defense-in-depth on the server-derived target: the resolved `pickup_location_id` must point to an active location owned by the active account. Mismatches map to `validation.shipment_transfer_to_location_location_invalid`.
- Response envelope should mirror existing action endpoint style, likely `{ event, shipment_projection }`.
- Error mapping should follow existing shipment action patterns.

New action name / wire vocabulary:
- Next action key: `transfer_to_location`.
- Endpoint path segment: `transfer-to-location`.
- Suggested validation keys:
  - `validation.shipment_transfer_to_location_not_eligible`
  - `validation.shipment_transfer_to_location_role_invalid`
  - `validation.shipment_transfer_to_location_location_invalid` (defense-in-depth on the server-derived `pickup_location_id`)
  - existing `validation.shipment_action_payload_invalid`
  - existing `validation.shipment_action_field_not_allowed`
  - (the `shipment_transfer_to_location_location_id_required` key from earlier drafts is retired — there is no client-supplied `location_id`)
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
- Validate role, empty-body payload shape, shipment standing, eligibility, current-driver gate, and ownership/active-state of the server-derived `shipment.pickup_location_id` before recording the event.
- Build `from_holder` from `shipment.current_holder` with the existing snapshot helper and the new not-eligible error key.
- Build location `to_holder` server-side: `{ holder_type: 'location', location_id: shipment.pickup_location_id }`.
- Apply the confirmation rule from this prompt exactly:
  - driver current-holder -> reported
  - admin/ops with `activeMembership.default_location_id === shipment.pickup_location_id` -> confirmed
  - admin/ops without matching default location -> reported
- Preserve `route_chain` and `current_account_id`.

4. Controller / route / validation
- Add route `POST /shipments/:id/actions/transfer-to-location` under admin/operations/driver role gate.
- Add a body validator that REJECTS any field. The body must be empty (`{}`); the receiving location is derived server-side from `shipment.pickup_location_id`.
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
- `performTransferToLocationAction` records a `transferred` event with `to_holder.holder_type='location'` and `location_id === shipment.pickup_location_id`.
- Driver performer records `confirmation_state='reported'`.
- Admin/ops performer records `confirmation_state='confirmed'` when `activeMembership.default_location_id === shipment.pickup_location_id`.
- Admin/ops performer records `confirmation_state='reported'` when `activeMembership.default_location_id` is missing or differs.
- Projection moves `current_status` to `'ready_for_pickup'` for `pickup_location` shipments transferred to the planned location.
- Projection sets `current_holder` to the location holder.
- Projection preserves own-network `current_account_id`.
- Action rejects non-current account.
- Action rejects wrong role.
- Action rejects wrong driver.
- Action rejects when `shipment.pickup_location_id` is missing or resolves to an inactive / wrong-account location.
- Action rejects when `current_holder.holder_type === 'location'` (no self-loop).
- Action rejects ANY body field, including `location_id`.

Endpoint tests, likely `tests/shipments.actions.transfer-to-location.endpoint-spec.test.js`:
- `POST /shipments/:id/actions/transfer-to-location` succeeds for admin with an empty body (`{}`).
- Succeeds for operations with an empty body.
- Succeeds for current driver with an empty body.
- Rejects a body that supplies `location_id` (clients never select a location — server derives from `shipment.pickup_location_id`).
- Rejects `driver_user_id`, `from_location_id`, account ownership fields, proof fields, notes, or any unexpected body field with `validation.shipment_action_field_not_allowed`.
- Maps not eligible to 400.
- Maps role invalid to 403.
- Maps location invalid (server-derived `pickup_location_id` resolves to inactive / wrong-account / missing location) to 400, following create-time pickup-location mismatch/inactive precedent.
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
- Add a focused assertion in `tests/shipments.projection.test.js` or the new action service test proving that a `transferred` event whose `to_holder.location_id === shipment.pickup_location_id` on a `pickup_location` shipment moves `current_status` to `'ready_for_pickup'`, sets `current_holder` to the location holder, and preserves `current_account_id`.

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
````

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

```
