# Shipment Lifecycle V3 Event Recording Contract

> **Historical note.** This document is source material. For current shipment lifecycle truth, use [`shipment-lifecycle-architecture.md`](../../architecture/shipment-lifecycle-architecture.md); code and tests remain authoritative.

Date: May 2, 2026

Scope: Event recording rules that must be settled before production projection is wired as authoritative. Phase 2A/2B is intentionally restricted to the happy-path delivery lifecycle: `created`, `picked_up`, `transferred`, `out_for_delivery`, and `delivered`. Failure, return, correction, dispute, and cancellation behavior stays documented as deferred work. This document is grounded in the current v3 architecture, implementation plan, projection matrix, and live `shipment_events` code. It does not implement code.

## 1. Current Source Of Truth

### Implemented Today

The live backend has the Phase 1 event-store foundation:

- `shipment_events` is the physical event collection.
- `event_type` is required and locked to the canonical v3 event list.
- `confirmation_state` is required and locked to `reported`, `confirmed`, `rejected`, `disputed`, `corrected`.
- `sequence_no` is required, starts at 1, and is unique per shipment.
- `from_holder` and `to_holder` use the v3 holder snapshot shape.
- Sender/recipient holders cannot carry `account_id`, `location_id`, or `partner_id`.
- Old fields such as `action`, `status_before`, `status_after`, `occurred_at`, `confirmation_method`, proof fields, reason fields, and old confirmation actor/timestamp fields are not part of the v3 event contract.
- Shipment creation currently appends one `created` event in the create transaction.

### Implemented In The Phase 2A Command Layer

The backend has the Phase 2A command-recording layer for happy-path non-create events:

- `POST /shipments/:id/events` exists for Phase 2A event commands as an operator-admin HTTP surface.
- Old lifecycle action routes were removed and intentionally 404.
- Shipment creation appends the `created` lifecycle event.
- Phase 2A command handling supports `picked_up`, `transferred`, `out_for_delivery`, and `delivered`.
- Phase 2A validates supported event types, holder shape, account standing, and sequence allocation.
- Client-facing movement flows must use `/shipments/:id/actions/*`; action endpoints enforce action-specific authority before delegating to event recording.
- Projection write integration after event append remains Phase 2B/later work and is intentionally not part of Phase 2A.

## 2. Recording Principles

1. Every Phase 2A lifecycle command appends exactly one `shipment_events` row and returns the recorded event.
2. The appended row is the lifecycle truth; shipment fields are projection output only.
3. `sequence_no` is the authoritative per-shipment order.
4. `event_type` describes what happened, not the old endpoint name.
5. `from_holder` and `to_holder` describe custody movement; status is not stored on the event.
6. `reported` and `confirmed` events can be accepted into operational truth unless later corrected or disputed.
7. The `reported` versus `confirmed` distinction is evidentiary, not operational: `reported` means an actor with standing recorded that the custody event happened, while `confirmed` means the receiving or taking-custody side recorded or accepted it.
8. A reported event may later be disputed by the receiving side. A confirmed event generally cannot be disputed by the same receiving side as non-receipt, because that side was the source of the acceptance.
9. Client-supplied holder references are request data only; they are not proof of receiving-side authority.
10. `rejected` events are recorded but must not advance accepted projection.
11. `corrected` and `disputed` are append-only interpretation events, not destructive edits.
12. Sender and recipient may be physical holders but never account authorities.
13. `origin_account_id` authority is never transferred by event recording.

## 3. Phase 2A/2B Implementation Boundary

Phase 2A/2B has one overall goal:

> Make one shipment move cleanly from created to delivered using event commands and projection.

Phase 2A is the event command recording layer only:

- `POST /shipments/:id/events`
- validate the command
- allocate `sequence_no`
- append exactly one `shipment_events` row
- return the recorded event

Phase 2A does not compute projection, persist projection, mutate shipment `current_status`, mutate shipment `current_holder`, mutate `current_account_id`, or return an updated shipment projection. Projection wiring is Phase 2B/later work.

### Customer Account Sender Defaults (Phase 2A)

For Phase 2A, the system will use the customer account's primary location contact as the default sender when a shipment is created by a customer account.

Rules:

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

Do not add:

- `sender.customer_account_id`
- `sender.location_id`
- `account.primary_contact`

Do not create or resolve a contact from the location contact for Phase 2A.

Out of scope and deferred:

- multiple locations per account for sender selection
- separate account-level primary contact
- `sender.customer_account_id`

Rationale: this simplifies Phase 2A implementation and covers the majority of real-world cases without introducing unnecessary flexibility or additional modeling complexity.

Recorded lifecycle history for the happy path includes:

- `created`
- `picked_up`
- `transferred`
- `out_for_delivery`
- `delivered`

`created` is recorded by shipment creation. It is part of lifecycle history and may be consumed by projection, but it is not accepted by `POST /shipments/:id/events` in Phase 2A.

Phase 2A command endpoint accepts only:

- `picked_up`
- `transferred`
- `out_for_delivery`
- `delivered`

Out of scope for Phase 2A/2B command implementation:

- cancellation
- disputes
- corrections
- failed delivery
- delivery attempts
- returns

Those deferred paths remain part of the canonical v3 lifecycle vocabulary, but they must not be implemented in the first event-command matrix, first event-command validators, or first projection wiring pass.

## 4. Event Command Envelope

Every event command must resolve these values before writing an event row:

| Field                       | Recording rule                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| --------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `shipment_id`               | Target shipment id from route/context. Must exist.                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `sequence_no`               | Next per-shipment sequence number allocated inside the same transaction as the event append.                                                                                                                                                                                                                                                                                                                                                                        |
| `event_type`                | For Phase 2A `POST /shipments/:id/events`, one of `picked_up`, `transferred`, `out_for_delivery`, or `delivered`. No endpoint-specific aliases.                                                                                                                                                                                                                                                                                                                     |
| `from_holder`               | Required when the event claims movement from a prior holder. Phase 2A validates shape and presence only; Phase 2B/later may compare it with projection and surface warnings.                                                                                                                                                                                                                                                                                        |
| `to_holder`                 | Required when the event establishes custody; optional only for events that do not move custody.                                                                                                                                                                                                                                                                                                                                                                     |
| `confirmation_state`        | Backend determines the final recorded value. Phase 2A records only `reported` or `confirmed`; client input is advisory at best and may be ignored or downgraded. `reported` means an actor with standing recorded the custody event. `confirmed` means the receiving or taking-custody side recorded or accepted it. If receiving-side acceptance is not proven by server-trusted context, record `reported`. `rejected`, `corrected`, and `disputed` are deferred. |
| `corrects_event_id`         | Must be null in Phase 2A/2B. Correction commands are deferred.                                                                                                                                                                                                                                                                                                                                                                                                      |
| `initiated_by_user_id`      | Authenticated user initiating the command. Required.                                                                                                                                                                                                                                                                                                                                                                                                                |
| `reported_by_account_id`    | Account on whose behalf the event is reported. Required for event commands even though Phase 1 schema currently allows null.                                                                                                                                                                                                                                                                                                                                        |
| `created_at` / `updated_at` | Mongoose timestamps. `created_at` is the event timestamp for now; ordering still comes from `sequence_no`.                                                                                                                                                                                                                                                                                                                                                          |

## 5. Holder Recording Rules

| Holder type | Required reference                                                                         | Forbidden references                                                      | Recording meaning                                       |
| ----------- | ------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------- | ------------------------------------------------------- |
| `account`   | `account_id`                                                                               | None by type, but unrelated ids should be empty unless explicitly needed. | Physical custody by an account-level organization.      |
| `driver`    | `user_id` when the driver is a Shanoo user; account context from reporting/standing rules. | Do not use a separate holder type for non-user drivers.                   | Physical custody by a driver/actor.                     |
| `location`  | `location_id`                                                                              | Do not also require `partner_id` for the same holder.                     | Physical custody at a known facility/place.             |
| `partner`   | `partner_id`                                                                               | Do not also require `location_id` for the same holder.                    | Custody or attribution to a partner organization/actor. |
| `sender`    | Optional `contact_id`; otherwise resolved from shipment sender snapshot.                   | `account_id`, `location_id`, `partner_id`.                                | Physical custody by sender person.                      |
| `recipient` | Optional `contact_id`; otherwise resolved from shipment recipient snapshot.                | `account_id`, `location_id`, `partner_id`.                                | Physical custody by recipient person.                   |

Current dependency: `unknown` and `unresolved` are described conceptually in v3 docs, but they are not currently present in `HOLDER_TYPES`. If event recording needs those holders, constants, model validators, response formatting, and tests must be updated before commands can write them.

## 6. Account Standing Rules

| Account concept                  | Recording rule                                                                                                                                                          |
| -------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `origin_account_id`              | Account that created the shipment and retains authority. Event commands must never remove this authority.                                                               |
| `current_account_id`             | Account currently responsible for operating the shipment. It may authorize operational reporting, but holder movement alone must not rewrite it.                        |
| account-backed `route_chain` hop | Forward routing model. Eligible hops retain route standing unless cancelled before participation; completed hops keep standing but do not keep current-control actions. |
| `reported_by_account_id`         | The account making or owning the event report. Commands should require this for every non-system event.                                                                 |
| sender/recipient holder          | Never grants event-command permission.                                                                                                                                  |

Minimum standing rule for command implementation:

- For Phase 2A `POST /shipments/:id/events`, the active account must be an operator account with active admin membership.
- The event recording service still requires the reporting account to be exactly one of `origin_account_id`, `current_account_id`, or an eligible account-backed `route_chain` hop before it appends an event.
- Phase 2A standing does not define or accept a separate non-account authority model.
- Phase 2A standing only needs to authorize the happy-path delivery events.
- Correction, dispute, cancellation, failure, and return standing are deferred.

## 7. Phase 2A/2B Happy-Path Event Recording Matrix

This is the first implementation matrix. It intentionally excludes cancellation, disputes, corrections, failed delivery, delivery attempts, and returns.

| Event              | Command purpose          | Allowed before                                             | Required holder input                                           | Account standing                                                                        | Reported allowed?          | Confirmed allowed?                                   | Correction/dispute support |
| ------------------ | ------------------------ | ---------------------------------------------------------- | --------------------------------------------------------------- | --------------------------------------------------------------------------------------- | -------------------------- | ---------------------------------------------------- | -------------------------- |
| `created`          | Initial lifecycle record | No prior event                                             | `to_holder` required; `from_holder` null                        | Recorded by shipment creation only; not accepted by the Phase 2A command endpoint       | Yes, for non-held creation | Yes, when creator physically holds/received shipment | Deferred                   |
| `picked_up`        | First operational pickup | `awaiting_pickup`, `created`                               | `from_holder` expected; `to_holder` required                    | `origin_account_id`, `current_account_id`, or eligible account-backed `route_chain` hop | Yes                        | Yes                                                  | Deferred                   |
| `transferred`      | Generic custody movement | `in_transit` or another active happy-path movement state   | `from_holder` expected; `to_holder` required                    | `origin_account_id`, `current_account_id`, or eligible account-backed `route_chain` hop | Yes                        | Yes                                                  | Deferred                   |
| `out_for_delivery` | Last-mile dispatch       | `in_transit`, optionally after a valid `transferred` chain | `from_holder` expected; `to_holder` required if holder changes  | `origin_account_id`, `current_account_id`, or eligible account-backed `route_chain` hop | Yes                        | Yes                                                  | Deferred                   |
| `delivered`        | Successful delivery      | `out_for_delivery`                                         | `from_holder` expected; `to_holder` required, usually recipient | `origin_account_id`, `current_account_id`, or eligible account-backed `route_chain` hop | Yes (always in Phase 2A)   | Deferred (no recipient-side auth/proof in Phase 2A)  | Deferred                   |

## 8. Phase 2A/2B Detailed Event Recording Rules

### Event: `created`

Purpose: Record the initial lifecycle event for a new shipment.

Recording rules:

- Must be sequence `1`.
- Must have `from_holder = null`.
- Must have explicit `to_holder`.
- `confirmation_state = confirmed` only when the creating account physically holds or has received the shipment.
- `confirmation_state = reported` is allowed when creation is non-held, such as a shipment still with sender and awaiting pickup.
- Must set `reported_by_account_id` to the creating/origin account or the account explicitly reporting creation on behalf of the shipment context.

Dependencies before complete:

- Creation service currently writes a `created` event, but it directly sets shipment projection instead of deriving it from a projection engine.
- `created` is not a Phase 2A command endpoint event; Phase 2B/later projection may consume it when deriving shipment state.
- The create flow must support non-held creation explicitly if `awaiting_pickup` creation is required.

### Event: `picked_up`

Purpose: Record first operational pickup from sender or prior holder.

Recording rules:

- Allowed from `awaiting_pickup` or `created`.
- `from_holder` should identify sender, unknown/unresolved if supported, or the prior accepted holder.
- `to_holder` is required.
- `confirmation_state` may be `reported` or `confirmed`.
- Recording must not infer `current_account_id` transfer from holder movement alone.
- Sender holder does not authorize the command.

Dependencies before complete:

- Need v3 event command endpoint/service.
- Need standing rule for pickup recording: origin account, current account, and non-cancelled route_chain hop standing per the route-chain plan.
- Need decision on whether `unknown`/`unresolved` holders are supported in code.

### Event: `transferred`

Purpose: Record generic physical custody movement.

Recording rules:

- Allowed from active happy-path states where custody movement is valid.
- `from_holder` should match current accepted holder or create a mismatch warning context.
- `to_holder` is required.
- Must use holder types, not endpoint action names, to distinguish receive-at-location, handover, dispatch-like movement, partner movement, and person custody movement.
- Must not use generic `contact` holder.

Dependencies before complete:

- Need holder validation by holder type for account, driver, location, partner, sender, recipient.
- Need command authorization constrained to `origin_account_id`, `current_account_id`, or eligible account-backed `route_chain` hops.
- Need a place to surface mismatch warnings if command accepts a holder mismatch.

### Event: `out_for_delivery`

Purpose: Record last-mile dispatch into delivery activity.

Recording rules:

- Allowed from `in_transit`, optionally after one or more valid happy-path `transferred` events.
- `from_holder` should match current operational holder.
- `to_holder` is required when physical custody moves to a delivery actor.
- Recipient is not the expected `to_holder` until `delivered`.
- Dispatch to driver or partner does not transfer account authority.

Dependencies before complete:

- Need delivery authorization constrained to `origin_account_id`, `current_account_id`, or eligible account-backed `route_chain` hops.
- Need scanner action mapping to v3 event commands if scanner starts delivery workflows.

### Event: `delivered`

Purpose: Record successful delivery.

Recording rules:

- Allowed from `out_for_delivery` in Phase 2A/2B.
- `from_holder` should be the current delivery holder.
- `to_holder` is required and is normally `recipient`.
- Recipient remains a person-backed holder and cannot carry account/location/partner authority.
- In Phase 2A, backend-derived `confirmation_state` is **always `reported`** for `delivered`. There is no recipient-side authentication, acceptance, signature, OTP, or proof system in Phase 2A, so a driver, admin, or account reporting "I delivered it" is not receiving-side proof and must not be promoted to `confirmed`. Recipient-side acceptance / authentication / proof is later-phase work.

Dependencies before complete:

- Need decision on where delivery proof/evidence lives, because current v3 event schema intentionally removed `proof_ref` and confirmation-method fields. This is the same dependency that gates `delivered` ever being recorded as `confirmed`.

## 9. Dependencies To Cover Before Phase 2A/2B Can Ship

These are the concrete blockers between the current Phase 1 foundation and a happy-path event recording layer.

| Dependency                              | Why it matters before projection                                                                                                              | Current state                                                                                                            |
| --------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------ |
| V3 event command route/service          | Happy-path non-create events need one command boundary.                                                                                       | Implemented for Phase 2A command recording. Old action routes are removed.                                               |
| Event-type-specific validators          | Projection depends on clean `from_holder`, `to_holder`, and backend-derived `confirmation_state` for the five happy-path events.              | Implemented for Phase 2A command recording.                                                                              |
| Account standing resolver               | Commands must know who can report pickup, transfer, dispatch, and delivery.                                                                   | Partially old helper logic remains for scanner eligibility; no v3 event-command resolver.                                |
| Transactional sequence allocator        | Concurrent commands must not race on `sequence_no`.                                                                                           | Implemented for the Phase 2A command boundary.                                                                           |
| Projection persistence method           | Phase 2B/later command flow may append event, recompute projection, and persist in one transaction. This is not Phase 2A implementation work. | `updateShipmentCustodyTransfer` still exists as a direct projection updater; no projection-specific persistence API yet. |
| Creation projection alignment           | The first event should drive the initial projection instead of service hand-building status/holder.                                           | Creation currently writes an event but also directly sets projection fields.                                             |
| Happy-path scanner event-action mapping | Scanner should eventually return v3 event commands, not old action endpoints, for happy-path operations.                                      | Scanner currently returns no actions in Phase 1.                                                                         |
| Event history read endpoint             | Review/debug flows likely need to see recorded happy-path events.                                                                             | Not implemented.                                                                                                         |

## 10. Projection Readiness Decision

Projection can be implemented as a pure module over the Phase 2A/2B happy-path event contract now, using controlled rows and unit tests for `created`, `picked_up`, `transferred`, `out_for_delivery`, and `delivered`.

Production projection should only be wired as the authoritative lifecycle write path for the happy-path events implemented in Phase 2A/2B. It must not imply support for cancellation, disputes, corrections, failed delivery, delivery attempts, or returns.

Minimum safe order:

1. Lock this event recording contract.
2. Implement Phase 2A event command route/service and event-type validators for `picked_up`, `transferred`, `out_for_delivery`, and `delivered` only.
3. Implement transactional append + sequence allocation.
4. Keep Phase 2A command responses limited to the recorded event.
5. Implement pure projection module for happy-path rows only in Phase 2B/later.
6. Keep failure, return, correction, dispute, and cancellation commands unavailable.
7. In Phase 2B/later, wire command flow to append event, project, persist shipment projection, and return updated shipment in one transaction.

## 11. Deferred Phases

These remain part of the broader v3 lifecycle, but they are not part of Phase 2A/2B implementation.

### Deferred: Failed Delivery And Delivery Attempts

Deferred event types:

- `delivery_attempted`
- `delivery_failed`

Deferred decisions:

- allowed transitions from `out_for_delivery`, `in_transit`, or repeated failure states
- reason/evidence metadata for failed delivery and attempts
- warning behavior such as `attempt_reported_without_dispatch`, `failure_reason_missing`, and `proof_missing`

### Deferred: Returns

Deferred event types:

- `return_started`
- `returned`

Deferred decisions:

- return-standing rules per the route-chain plan (origin account, current account, and non-cancelled route_chain hop accounts) and any later explicitly designed authority model
- valid return destination holders, including sender, origin account, and origin location
- direct return behavior and `missing_return_start` warning semantics

### Deferred: Corrections

Deferred event type:

- `corrected`

Deferred decisions:

- correction command payload shape
- deterministic correction-chain rules
- whether and how the corrected target event's `confirmation_state` becomes `corrected` while preserving append-only history
- projection recompute rules for corrected history without `status_before` or `status_after`

### Deferred: Disputes

Deferred event type:

- `disputed`

Deferred decisions:

- dispute target field, such as `disputes_event_id` or a general target-event reference
- dispute visibility for both involved accounts
- withdrawal/confirmation resolution semantics
- ensuring disputes remain multi-party and are not used for single-account mistakes

### Deferred: Cancellation

Deferred status/behavior:

- `cancelled`

Deferred decisions:

- whether cancellation is represented by a new event type, a command-only state transition, or a later explicit v3 event vocabulary change
- who can cancel and at which lifecycle states
- interaction with already-recorded custody events

## 12. Non-Goals

- Do not introduce a parallel event collection.
- Do not restore old lifecycle action endpoints as compatibility paths.
- Do not add endpoint-specific event types.
- Do not store `status_before`, `status_after`, or `occurred_at` on event rows.
- Do not use generic `contact` as a holder type.
- Do not infer account authority from sender/recipient custody.
- Do not let Phase 2A commands mutate lifecycle projection; append plus projection persistence belongs to Phase 2B/later.
- Do not implement cancellation, disputes, corrections, failed delivery, delivery attempts, or returns in Phase 2A/2B.
