# Own-Network Terminal Actions Plan

> **Historical note.** This document is source material. For current shipment lifecycle truth, use [`shipment-lifecycle-architecture.md`](../../architecture/shipment-lifecycle-architecture.md); code and tests remain authoritative.

Date: 2026-05-05

> **Implementation status (2026-05-06).** This remains the planning doc
> for the Own-Network slices. The missing surfaces described below have
> since been implemented in the existing v3 lifecycle: `confirm_delivery`,
> `confirm_collection`, `transfer_to_location`, pickup-location
> location-holder close-out to `ready_for_pickup`, and driver scanner
> support for pickup, `transfer_to_location`, and `confirm_delivery`.
> Historical "missing" and "pickup-only" language below describes the
> pre-implementation state.

Scope: Plan the missing own-network terminal action surfaces inside the
existing v3 shipment lifecycle, event, projection, holder, scanner, and
`next_action` architecture. This follows the audit in
`docs/architecture/audit-logistic-happy-path.md` and must not introduce
a parallel shipment flow.

## 1. Decision

The own-network happy path has two terminal branches and they must not be
merged into one state path:

1. `delivery_type='to_address'`
   - Normal last-mile path is `out_for_delivery`.
   - Missing terminal surface is `confirm_delivery`.
   - The action records a `delivered` event to the recipient.

2. `delivery_type='pickup_location'`
   - Recipient collection path must not go through `out_for_delivery`.
   - Internal terminal-ready status is `ready_for_pickup`.
   - Product wording may be "ready for collection", but the current code
     status is `ready_for_pickup`.
   - Missing terminal surface is a recipient collection confirmation
     action, not `confirm_delivery` from `out_for_delivery`.

Both branches reuse existing event types and projection behavior. No new
shipment lifecycle framework, no new holder model, no `/events` widening,
and no compatibility or legacy action naming.

## 2. Normal Path Rule

Own-network terminal actions are **not escape hatches**. They are the
expected in-network path for the current controlling logistics account
and its own drivers / locations. Builders must not implement this work
by reusing or widening `report_delivered`, `report_handover`, or the
operator-only `POST /shipments/:id/events` route.

Authority must stay inside the normal action model:

- Admin and operations actions use active-account standing, current
  control, and the existing role gates.
- Driver actions use active driver membership and, where the action is
  driver-specific, `current_holder.user_id === authenticated user`.
- Own-location custody uses server-resolved `location.account_id` and
  never trusts client-supplied account ownership on the holder.
- Terminal delivery / collection records `delivered` to
  `to_holder={holder_type:'recipient'}` through `recordShipmentEvent`.

Confirmation semantics must remain explicit:

- Driver pickup / dispatch may derive `confirmed` only when the driver
  is the receiving `to_holder`.
- Own-location transfer may derive `confirmed` when the location belongs
  to the active account.
- Driver delivery to the recipient is a **reported** final event in the
  current model. That reported `delivered` event is still projected into
  shipment status `delivered`.
- Future recipient-side proof, authentication, signature, or OTP may
  make recipient delivery `confirmed`, but that is out of scope for
  these slices.

## 3. Stakeholders And Responsibilities

| Stakeholder          | Needs                                                                                          | Authority rule                                                                                    | Planned surface                                                  |
| -------------------- | ---------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------- |
| Logistics admin      | Create, assign driver, record operational steps, close delivery or collection                  | Active account has standing and current control                                                   | Detail view `next_action`, action endpoints                      |
| Logistics operations | Same operational authority as admin, without account ownership concerns                        | Same as admin/ops route gates already used by pickup/dispatch                                     | Detail view `next_action`, action endpoints                      |
| Driver               | Confirm own pickup, start delivery, close only when the shipment is currently with that driver | Active driver role on account and `current_holder.user_id === user.user_id` where driver-specific | Driver action endpoints, scanner preflight where supported       |
| Own location         | Physical custody point for account-owned warehouse/hub/pickup location                         | Server resolves `location.account_id === active account`                                          | Future transfer/drop-to-location action, `ready_for_pickup` path |
| Recipient            | Final holder after delivery or collection                                                      | Recipient is represented as holder, but no recipient auth yet                                     | `delivered` event to `to_holder={holder_type:'recipient'}`       |
| Operator             | Non-participant in this plan                                                                   | Operator-only `/events` remains restricted and is not part of this path                           | No action surface                                                |

## 4. Existing Architecture To Reuse

- `created`, `picked_up`, `transferred`, `out_for_delivery`, and
  `delivered` event types.
- Holder snapshots for `account`, `driver`, `location`, and `recipient`.
- Projection writes to `current_status`, `current_holder`,
  `current_account_id`, and `last_event_at`.
- `reported` and `confirmed` both advance projection.
- `deriveConfirmationState` already resolves account and location
  receiving-side authority.
- `resolveShipmentNextAction` remains the single detail-view action
  source.
- Scanner continues to return either one action envelope or
  `shipment_view`.

## 5. Target Branches

### 5.1 To-Address Delivery

Expected flow:

```text
created
  -> picked_up
  -> out_for_delivery
  -> delivered
```

Required action:

- Endpoint: `POST /shipments/:id/actions/confirm-delivery`.
- Eligible status: `current_status === 'out_for_delivery'`.
- Eligible delivery type: `delivery_type === 'to_address'`.
- Eligible account: active account is `current_account_id` and has
  shipment standing.
- Eligible admin/ops: active role is admin or operations for that
  account.
- Eligible driver: active driver role and current holder is that driver.
- Event: `event_type='delivered'`.
- `from_holder`: current holder snapshot, expected to be the driver.
- `to_holder`: `{ holder_type: 'recipient' }` with recipient snapshot
  fields only where current event contracts already allow them.
- `confirmation_state`: `reported`, following the existing Phase 2A
  rule for delivered events. This still projects shipment status to
  `delivered`.
- Projection: `current_status='delivered'`, `current_holder=recipient`,
  `current_account_id` preserved.

`confirm_delivery` should appear in `next_action` only after dispatch.
It must not let own-network shipments skip `dispatch_to_driver`.

### 5.2 Recipient Pickup / Collection

Expected flow for pickup-location shipments:

```text
created
  -> picked_up
  -> transferred/received at pickup location as needed
  -> ready_for_pickup
  -> delivered
```

Product wording may call the user-visible state "ready for collection".
The code status remains `ready_for_pickup` unless a separate naming
decision is made later.

Required decisions before implementation:

- Whether own-network pickup-location with an empty `route_chain` should
  transition to `ready_for_pickup` without a route-chain final-hop
  transfer.
- Whether the collection action should be named
  `confirm_collection`, `confirm_pickup`, or `release_to_recipient`.
- Whether admins/operations can confirm collection directly, or whether
  a location-bound actor must be introduced first.

Recommended action shape:

- Endpoint: `POST /shipments/:id/actions/confirm-collection`.
- Eligible status: `current_status === 'ready_for_pickup'`.
- Eligible delivery type: `delivery_type === 'pickup_location'`.
- Eligible account: active account is current controlling account and
  has standing.
- Eligible location: pickup location belongs to the active account. If
  the shipment has a location holder, that location must belong to the
  active account.
- Event: `event_type='delivered'`.
- `from_holder`: current holder snapshot, expected to be location or
  account depending the chosen pickup-location transition.
- `to_holder`: `{ holder_type: 'recipient' }`.
- `confirmation_state`: `reported` until recipient authentication or
  proof-of-collection exists. This still projects shipment status to
  `delivered`.

`confirm_collection` must not surface for `out_for_delivery` shipments.
`confirm_delivery` must not surface for `ready_for_pickup` shipments.

## 6. Own Locations

Own locations are already representable as holders, and confirmation
derivation already trusts server-resolved ownership:

- `to_holder={holder_type:'location', location_id}` is valid.
- If `location.account_id === active account`, transferred events derive
  `confirmed` for admin/ops actors.
- Projection moves `current_holder` to the location and preserves
  `current_account_id` because locations are non-account holders.

Missing surface:

- `POST /shipments/:id/actions/transfer-to-location` or
  `drop-at-location`.

This is not required to close the direct to-address path, but it is
required for a first-class own-warehouse or pickup-location flow. It
should be planned as a separate slice so it does not blur delivery
confirmation with location custody.

## 7. Drivers

Driver behavior should stay consistent with pickup and dispatch:

- Drivers may act only when they have an active driver role on the
  account.
- Driver self-actions omit `driver_user_id`.
- Admin/ops actions should not need `driver_user_id` for terminal
  delivery because the current holder already provides the driver audit
  trail.
- A driver who is not the current holder sees shipment view but not a
  terminal action.
- Terminal events to recipient remain `reported`; driver self-action
  does not make recipient delivery `confirmed` in the current model.
  The reported final event still advances projection to `delivered`.

## 8. Detail View And `next_action`

The shipment detail view remains the primary action discovery surface.
It should keep returning exactly one `next_action`.

Recommended cascade extension:

```text
pickup
  -> receive_from_account
  -> report_handover
  -> report_delivered
  -> transfer_to_account
  -> transfer_to_partner
  -> dispatch_to_driver
  -> confirm_delivery
  -> confirm_collection
```

`report_handover` and `report_delivered` remain existing global actions
for separate accepted-custody flows outside this plan. They are listed
here only because they already exist in the shared cascade. Own-network
terminal actions must not depend on them, alias them, or reuse their
eligibility rules.

The two new terminal predicates are status-disjoint, so their order is
not expected to conflict. `dispatch_to_driver` must stay before
`confirm_delivery` so `in_transit` to-address shipments still dispatch
before they can be delivered.

Detail-view expectations:

| State              | Delivery type     | Admin/ops next_action | Current driver next_action                                           | Other driver next_action |
| ------------------ | ----------------- | --------------------- | -------------------------------------------------------------------- | ------------------------ |
| `created`          | any               | `pickup`              | `pickup` if eligible                                                 | null                     |
| `in_transit`       | `to_address`      | `dispatch_to_driver`  | `dispatch_to_driver` if current driver                               | null                     |
| `out_for_delivery` | `to_address`      | `confirm_delivery`    | `confirm_delivery` if current driver                                 | null                     |
| `ready_for_pickup` | `pickup_location` | `confirm_collection`  | null unless product explicitly allows driver collection confirmation | null                     |
| `delivered`        | any               | null                  | null                                                                 | null                     |

## 9. Scanner

Current scanner behavior is pickup-only: eligible drivers can receive a
pickup action; everyone else gets `shipment_view`.

Scanner plan:

1. Keep scanner expansion out of the first backend terminal slice unless
   product explicitly needs scan-to-deliver immediately.
2. When added, scanner should mirror `next_action` eligibility rather
   than invent scanner-only rules.
3. Scanner action labels must be added for each surfaced action.
4. Scanner should distinguish:
   - to-address `out_for_delivery` -> `confirm_delivery` for current
     driver.
   - pickup-location `ready_for_pickup` -> likely `shipment_view` for
     drivers, and collection confirmation only for an authorized
     admin/ops/location-facing actor after product decision.
5. Admin/ops scanning may remain `shipment_view` if the app opens the
   detail screen for action selection.

## 10. Suggested Slices

### Slice 1 - To-Address `confirm_delivery`

Goal: unblock the direct own-network to-address happy path.

Backend scope:

- Add `confirm_delivery` service predicate, next-action resolver, action
  performer, controller, route, validation, response messages, and tests.
- Restrict to `delivery_type='to_address'` and
  `current_status='out_for_delivery'`.
- Allow admin/operations and the current driver.
- Record `delivered` to recipient through `recordShipmentEvent`.
- Keep `confirmation_state='reported'` for recipient delivery under the
  current model; projection still advances to `current_status='delivered'`.
- Keep scanner unchanged except tests should pin that scanner still
  returns `shipment_view` after dispatch until scanner expansion lands.

Tests:

- Service tests for next_action and performer.
- Endpoint tests for success and error mapping.
- Detail-view integration tests for admin/ops, current driver, other
  driver, unrelated account.
- Projection regression that delivered preserves own-network
  `current_account_id`.

Non-goals:

- No collection action.
- No transfer-to-location action.
- No scanner action expansion.
- No recipient auth, photo proof, signature, disputes, or corrections.
- No reuse of `report_delivered`, `report_handover`, or operator
  `/events` as the implementation path.

### Slice 2 - Pickup-Location Collection Semantics

Goal: make recipient pickup/collection first-class without routing it
through `out_for_delivery`.

Backend scope:

- Decide and implement the own-network transition into
  `ready_for_pickup` for `delivery_type='pickup_location'`.
- Add the collection terminal action after the transition is explicit.
- Keep the action restricted to `ready_for_pickup` and
  `delivery_type='pickup_location'`.
- Keep event type `delivered` and holder target `recipient`.
- Keep the recipient collection final event `reported` and projected to
  `delivered` unless a future recipient-proof slice changes the model.

Tests:

- Create/pickup/location transition tests for own-network
  pickup-location shipments.
- Detail-view next_action tests for `ready_for_pickup`.
- Endpoint tests for collection confirmation.
- Negative tests proving `confirm_delivery` does not appear for
  `pickup_location` and `confirm_collection` does not appear for
  `to_address`.

### Slice 3 - Own-Location Custody Action

Goal: let logistics accounts record account-owned location custody as a
normal in-network action.

Backend scope:

- Add `transfer_to_location` or `drop_at_location` action.
- Require location belongs to active account and is active.
- Record `transferred` to location.
- Derive `confirmed` via existing location ownership resolution.
- Decide where it ranks relative to `dispatch_to_driver`.
- Do not implement this as an operator `/events` shortcut or expose
  `/events` to logistics accounts.

Tests:

- Admin/ops success.
- Wrong account location rejected.
- Driver behavior explicit, either allowed or rejected by product rule.
- Projection preserves `current_account_id` and sets location holder.

### Slice 4 - Scanner And Client Surfaces

Goal: expose the new backend actions to operators and drivers in the
right UI surfaces.

Backend/API scope:

- Extend scanner only after backend action semantics are stable.
- Add scanner label keys if scanner returns terminal action envelopes.

Portal/mobile scope:

- Detail view renders `confirm_delivery` for to-address deliveries.
- Detail view renders collection action only for pickup-location
  `ready_for_pickup` shipments.
- Driver scanner either opens detail view or returns terminal action
  according to the backend scanner contract.
- Copy should use product wording "ready for collection" for
  `ready_for_pickup` where appropriate.

## 11. Guardrails

- Do not add a parallel logistics workflow.
- Do not widen operator-only `POST /shipments/:id/events`.
- Do not use operator `/events` as the own-network happy-path surface.
- Do not implement own-network terminal actions as aliases or wrappers
  around `report_delivered` or `report_handover`.
- Do not add new event types for delivery or collection.
- Do not add `from_location_id` or shipment-origin location authority.
- Do not use `default_operating_location_id` or legacy/default-city
  naming.
- Do not make `pickup_location` shipments go through `out_for_delivery`.
- Do not make `to_address` shipments complete from `ready_for_pickup`.
- Do not mark recipient delivery / collection `confirmed` in this
  slice. It remains `reported` and projected to `delivered` until
  recipient-side proof is designed.
- Keep `default_location_id` as membership/account-role authority for
  account-bound location decisions.

## 12. Builder Prompt Order

Recommended next prompt order:

1. Slice 1 builder prompt: implement to-address `confirm_delivery` only.
2. Slice 2 planning or builder prompt: pin pickup-location
   `ready_for_pickup` transition and collection action.
3. Slice 3 builder prompt: own-location custody action.
4. Slice 4 builder prompt: scanner/client surfacing after backend
   contracts are stable.

This order closes the smallest blocked happy path first while preserving
the recipient pickup/collection distinction.
