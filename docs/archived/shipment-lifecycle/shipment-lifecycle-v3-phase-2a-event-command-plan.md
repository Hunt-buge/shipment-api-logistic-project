# Shipment Lifecycle V3 Phase 2A Event Command Plan

> **Historical note.** This document is source material. For current shipment lifecycle truth, use [`shipment-lifecycle-architecture.md`](../../architecture/shipment-lifecycle-architecture.md); code and tests remain authoritative.

Date: May 2, 2026

Scope: backend implementation plan for the Phase 2A event command layer only. This phase appends clean happy-path `shipment_events` rows through `POST /shipments/:id/events`.

This phase does not implement projection.

## 1. Goal

Make the backend able to record one clean happy-path delivery event at a time.

Phase 2A command flow:

1. Receive an event command.
2. Validate the event type, holder shape, confirmation state, account standing, and sequence allocation.
3. Append exactly one `shipment_events` row.
4. Return the recorded event.

No shipment projection is computed or persisted in this phase.
Phase 2A also does not mutate shipment `current_status`, `current_holder`, `current_account_id`, or return an updated shipment projection.

## 2. In Scope

Add:

```http
POST /shipments/:id/events
```

Support only these event types:

```text
picked_up
transferred
out_for_delivery
delivered
```

`created` is already recorded by shipment creation and is not exposed as a separate command in Phase 2A.
It remains part of lifecycle history and may be consumed by Phase 2B/later projection, but `POST /shipments/:id/events` must reject it in Phase 2A.

Validate:

- supported `event_type`
- required holders
- holder shape
- backend-derived `confirmation_state` records only `reported` or `confirmed`
- account standing
- safe `sequence_no` allocation

Append:

- one `shipment_events` row per accepted command
- with no shipment state mutation
- with no projection recompute

## 3. Explicitly Out Of Scope

Do not implement:

- projection engine
- projection persistence
- shipment `current_status` mutation
- shipment `current_holder` mutation
- shipment `current_account_id` mutation
- returning updated shipment projection
- scanner actions
- failed delivery
- delivery attempts
- returns
- corrections
- disputes
- cancellation
- full lifecycle state machine
- correction/dispute target semantics
- failure/return metadata
- legacy lifecycle action compatibility

## 4. Current Foundation

Already present from Phase 1:

- `shipment_events` model and physical collection
- canonical event type constants
- canonical confirmation state constants
- canonical holder type constants
- sender/recipient holder protection against account/location/partner refs
- unique `(shipment_id, sequence_no)` index
- thin repository helpers
- shipment creation appending one `created` event

Customer account sender default decision for Phase 2A:

- The system will use the customer account's primary location contact as the default sender when a shipment is created by a customer account.
- Every customer account is expected to have one primary location.
- For Phase 2A, "primary location" means the customer account's single active/default location.
- That location must contain:
  - `contact_name`
  - `phone_number`
- For customer-account-created shipments:
  - `sender.name = account.location.contact_name`
  - `sender.phone = account.location.phone_number`
  - `sender.company_name = account.name`
  - `sender.contact_id = null`
- Sender is always stored as a snapshot on the shipment.
- Sender is not structurally tied to the location after creation.
- Sender remains a shipment snapshot only.
- Sender does not gain account authority.
- Do not add `sender.customer_account_id`, `sender.location_id`, or `account.primary_contact`.
- Do not create or resolve a contact from the location contact for Phase 2A.
- Multi-location sender selection, separate account-level primary contact, and `sender.customer_account_id` are deferred.

Phase 2A implementation surface:

- command route
- command controller
- command validation
- command service
- account standing resolver for happy-path events
- holder validation helpers usable by command service
- transaction-safe sequence allocation behavior
- endpoint/service tests

## 5. API Contract

### Route

```http
POST /shipments/:id/events
```

Authentication and account context should match shipment mutation endpoints:

- authenticated user required
- active account context required
- active account type must be `operator`
- active membership role must be `admin`
- portal/mobile movement flows must use `/shipments/:id/actions/*`
- `recordShipmentEvent()` remains the internal event writer and still enforces service-level shipment standing validation

### Request Body

Common shape:

```json
{
  "event_type": "picked_up",
  "from_holder": {
    "holder_type": "sender",
    "contact_id": "..."
  },
  "to_holder": {
    "holder_type": "driver",
    "user_id": "..."
  }
}
```

Clients do not control final `confirmation_state`. If a client sends `confirmation_state`, the backend treats it as advisory at best and records the backend-derived value.

`reported` and `confirmed` are both accepted operational lifecycle events. The distinction is evidentiary, not operational:

- `reported` means an actor with shipment standing recorded that the custody event happened.
- `confirmed` means the receiving or taking-custody side recorded or accepted the custody event.
- A driver-recorded delivery to a recipient is normally `reported` in Phase 2A because the recipient did not record or accept receipt.
- A reported event may later be disputed by the receiving side. A confirmed event generally cannot be disputed by the same receiving side as non-receipt, because that side was the source of the acceptance.
- Client-supplied holder references are request data only; they are not proof of receiving-side authority.
- If receiving-side acceptance is not proven by server-trusted context, record `reported`.

Allowed `event_type` values:

```text
picked_up
transferred
out_for_delivery
delivered
```

Allowed recorded `confirmation_state` values:

```text
reported
confirmed
```

Rejected in Phase 2A:

```text
rejected
corrected
disputed
```

If client input requests one of those values, the command must not record it as the final event state.

Rejected event types in Phase 2A:

```text
created
create_shipment
receive_at_location
handover_to_account
dispatch_to_driver
deliver_to_recipient
delivery_attempted
delivery_failed
return_started
returned
corrected
disputed
cancelled
```

`corrects_event_id` must be absent or null.

### Response Body

Return the recorded event row in a stable envelope, for example:

```json
{
  "event": {
    "_id": "...",
    "shipment_id": "...",
    "sequence_no": 2,
    "event_type": "picked_up",
    "from_holder": { "holder_type": "sender", "contact_id": "..." },
    "to_holder": { "holder_type": "driver", "user_id": "..." },
    "confirmation_state": "reported",
    "corrects_event_id": null,
    "initiated_by_user_id": "...",
    "reported_by_account_id": "...",
    "created_at": "...",
    "updated_at": "..."
  }
}
```

Do not return a recomputed shipment projection in Phase 2A.

## 6. Command Rules By Event

### `picked_up`

Purpose: record first operational pickup from sender or prior holder.

Minimal validation:

- `from_holder` required
- `to_holder` required
- backend-derived `confirmation_state` must record `reported` or `confirmed`
- reporting account must be `origin_account_id`, `current_account_id`, or an eligible account-backed `route_chain` hop
- sender/recipient custody does not grant command permission

Keep transition validation minimal:

- do not build a full state machine
- do not require projection logic
- only reject impossible/malformed command shape

### `transferred`

Purpose: record generic custody movement.

Minimal validation:

- `from_holder` required
- `to_holder` required
- backend-derived `confirmation_state` must record `reported` or `confirmed`
- both holders must use supported v3 holder types
- reporting account must be `origin_account_id`, `current_account_id`, or an eligible account-backed `route_chain` hop

Use `transferred` for physical movement that old routes would have named receive/handover/dispatch when the business meaning is custody movement.

### `out_for_delivery`

Purpose: record last-mile dispatch into delivery activity.

Minimal validation:

- `from_holder` required
- `to_holder` required if custody changes to a delivery actor
- backend-derived `confirmation_state` must record `reported` or `confirmed`
- recipient should not be the `to_holder` for this event
- reporting account must be `origin_account_id`, `current_account_id`, or an eligible account-backed `route_chain` hop

Do not implement failed-delivery or attempted-delivery paths.

### `delivered`

Purpose: record successful delivery.

Minimal validation:

- `from_holder` required
- `to_holder` required
- `to_holder.holder_type` should normally be `recipient`
- recipient holder must not carry `account_id`, `location_id`, or `partner_id`
- backend-derived `confirmation_state` is **always `reported`** in Phase 2A — recipient-side acceptance / authentication / proof is deferred to a later phase, so a driver, admin, or account reporting "I delivered it" is not receiving-side proof and must not be promoted to `confirmed`
- reporting account must be `origin_account_id`, `current_account_id`, or an eligible account-backed `route_chain` hop

Do not implement delivery proof, failed delivery, delivery attempt, or dispute behavior in Phase 2A.

## 7. Holder Validation

Supported holder types in Phase 2A:

```text
account
driver
location
partner
sender
recipient
```

Reject:

- `contact`
- `unknown`
- `unresolved`
- old holder aliases such as legacy facility or operations labels

Reason: `unknown` and `unresolved` are documented conceptually, but they are not currently present in `HOLDER_TYPES`. Do not introduce them in Phase 2A unless constants/model/tests are explicitly updated first.

Holder reference rules:

| Holder type | Required reference    | Forbidden in Phase 2A                                |
| ----------- | --------------------- | ---------------------------------------------------- |
| `account`   | `account_id`          | none by type, but unrelated refs should not be sent  |
| `driver`    | `user_id` when known  | do not invent a separate non-user driver holder type |
| `location`  | `location_id`         | do not require `partner_id` for the same holder      |
| `partner`   | `partner_id`          | do not require `location_id` for the same holder     |
| `sender`    | optional `contact_id` | `account_id`, `location_id`, `partner_id`            |
| `recipient` | optional `contact_id` | `account_id`, `location_id`, `partner_id`            |

## 8. Account Standing

Phase 2A needs a minimal standing resolver, not a full lifecycle authority engine.

Phase 2A event commands use the forward route-chain standing model from [shipment-routing-plan.md](shipment-routing-plan.md). `planned_account_id` is retired by that implementation and must not authorize event commands.

A command may be accepted only when the active account is one of:

- `origin_account_id`
- `current_account_id`
- eligible account-backed `route_chain` hops

Forward route-chain standing:

- account-backed `route_chain` hops grant route standing unless cancelled before participation
- completed route-chain hops keep route standing, but do not keep current-control actions
- local/off-platform `partner_id` still does not grant Shanoo account standing

Do not derive account standing from:

- `partner_id`
- sender holder
- recipient holder
- contact identity
- company name metadata
- abstract authority wording outside the three concrete account ids above

The resolver should be centralized so Phase 2B/projection and later phases do not duplicate Phase 2A account-standing rules. Future phases can extend authority deliberately, but Phase 2A must not define a new non-account authority model.

## 9. Sequence Allocation

Phase 2A must append events with safe per-shipment `sequence_no`.

Requirements:

- allocate the next `sequence_no` inside the event command transaction
- preserve the unique `(shipment_id, sequence_no)` index
- handle duplicate sequence races explicitly
- return a stable error or retry when concurrent commands collide

Acceptable Phase 2A approach:

- read latest `sequence_no`
- append with `latest + 1`
- if duplicate key occurs on `(shipment_id, sequence_no)`, retry the command append a small bounded number of times

Do not silently create two rows for one accepted command.

## 10. Files To Change

Likely files:

- `src/modules/shipments/shipments.routes.js`
- `src/modules/shipments/shipments.controller.js`
- `src/modules/shipments/shipments.validation.js`
- `src/modules/shipments/shipments.service.js`
- `src/modules/shipments/shipment_events.repository.js`
- `src/config/messageKeys.shared.json`
- `src/utils/responseMessages.js`

Possible helper files if the implementation benefits from separation:

- `src/modules/shipments/shipment_event_commands.validation.js`
- `src/modules/shipments/shipment_event_commands.service.js`
- `src/modules/shipments/shipment_event_holders.js`
- `src/modules/shipments/shipment_event_standing.js`

Do not add:

- `shipment_events.projection.js`
- projection debug endpoint
- scanner command mapping
- correction/dispute modules
- return/failure modules

## 11. Tests To Add

Add focused tests for Phase 2A only.

Recommended test files:

- `tests/shipments.v3.event-commands.service.test.js`
- `tests/shipments.v3.event-commands.endpoint-spec.test.js`
- `tests/shipments.shipment-events.repository.test.js` updates if sequence allocation changes

Service tests:

- appends `picked_up` event with next `sequence_no`
- appends `transferred` event with required holders
- appends `out_for_delivery` event with required holders
- appends `delivered` event to recipient holder
- rejects unsupported event types
- rejects old endpoint-style event names
- rejects `confirmation_state = rejected`
- rejects `confirmation_state = corrected`
- rejects `confirmation_state = disputed`
- proves client-provided `confirmation_state` does not control the final recorded value
- rejects non-null `corrects_event_id`
- rejects missing required `from_holder`
- rejects missing required `to_holder`
- rejects generic `contact` holder
- rejects sender/recipient holder with `account_id`, `location_id`, or `partner_id`
- rejects command when active account lacks standing
- handles duplicate sequence race with retry or stable error

Endpoint tests:

- `POST /shipments/:id/events` requires auth
- requires active account context
- requires an active operator account with admin membership
- validates request body
- returns recorded event envelope for supported command
- does not mutate shipment `current_status`
- does not mutate shipment `current_holder`
- does not mutate shipment `current_account_id`
- does not return projection output

## 12. Acceptance Criteria

Phase 2A is complete when:

- `POST /shipments/:id/events` exists.
- It is gated to active operator-admin context; client-facing shipment movement uses `/shipments/:id/actions/*`.
- It accepts only `picked_up`, `transferred`, `out_for_delivery`, and `delivered`.
- It rejects all deferred lifecycle event types.
- It rejects old endpoint-style event names.
- It records only `reported` and `confirmed` confirmation states.
- It validates required holder presence and holder shape.
- It validates sender/recipient holder authority restrictions.
- It validates minimal account standing.
- It appends exactly one `shipment_events` row per accepted command.
- It allocates safe per-shipment `sequence_no`.
- It does not mutate shipment projection fields.
- It does not mutate `current_account_id`.
- It does not compute projection.
- Tests cover supported commands, rejected commands, holder validation, account standing, and sequence allocation.

## 13. Builder Guardrails

Do not overbuild.

Specifically:

- no full lifecycle state machine
- no projection module
- no projection persistence
- no shipment state mutation
- no `current_account_id` mutation
- no scanner behavior
- no failed delivery behavior
- no delivery attempt behavior
- no return behavior
- no correction behavior
- no dispute behavior
- no cancellation behavior
- no compatibility wrapper for old action endpoints

The only successful result of a Phase 2A command is a clean appended event row.
