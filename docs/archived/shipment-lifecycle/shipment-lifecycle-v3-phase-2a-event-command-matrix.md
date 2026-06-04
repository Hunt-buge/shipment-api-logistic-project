# Shipment Lifecycle V3 Phase 2A Event Command Matrix

> **Historical note.** This document is source material. For current shipment lifecycle truth, use [`shipment-lifecycle-architecture.md`](../../architecture/shipment-lifecycle-architecture.md); code and tests remain authoritative.

Date: May 2, 2026

Scope: review matrix for Phase 2A event command implementation only. This matrix covers `POST /shipments/:id/events` for operator-admin happy-path event recording. Client-facing movement flows use `/shipments/:id/actions/*`. This matrix does not cover projection, shipment state mutation, scanner actions, failure, returns, corrections, disputes, or cancellation.

## 1. Phase 2A Summary

Phase 2A adds one command surface:

```http
POST /shipments/:id/events
```

The command appends exactly one clean row to `shipment_events` with a safe per-shipment `sequence_no`.

The command does not:

- compute projection
- persist projection
- mutate shipment `current_status`
- mutate shipment `current_holder`
- mutate `current_account_id`
- return updated shipment projection
- return scanner actions
- implement failure, return, correction, dispute, or cancellation behavior

## 2. Supported Events

Only these event types are accepted in Phase 2A:

| Event              | Purpose                                              | Phase 2A status |
| ------------------ | ---------------------------------------------------- | --------------- |
| `picked_up`        | First operational pickup from sender or prior holder | In scope        |
| `transferred`      | Generic physical custody movement                    | In scope        |
| `out_for_delivery` | Last-mile dispatch into delivery activity            | In scope        |
| `delivered`        | Successful delivery to recipient                     | In scope        |

Clarification: support for raw `event_type = out_for_delivery` on
`POST /shipments/:id/events` is command-level event support only. It is
not equivalent to a user-facing `/shipments/:id/actions/*` next-action
surface, which remains deferred in the action plan.

`created` is recorded by shipment creation. It is part of lifecycle history and may be consumed by Phase 2B/later projection, but it is not accepted by `POST /shipments/:id/events` in Phase 2A.

## 2A. Customer Account Sender Defaults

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

## 3. Rejected Events

These values must be rejected by `POST /shipments/:id/events` in Phase 2A:

| Event or action value  | Reason                                                                                                                        |
| ---------------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| `created`              | Creation is handled by shipment creation, not this command endpoint.                                                          |
| `create_shipment`      | Old/action-style name; not a v3 event type.                                                                                   |
| `receive_at_location`  | Endpoint-specific action name; use `transferred` in later command semantics when appropriate.                                 |
| `handover_to_account`  | Endpoint-specific action name; use `transferred` in later command semantics when appropriate.                                 |
| `dispatch_to_driver`   | Endpoint-specific action name; Phase 2A uses `out_for_delivery` for last-mile dispatch or `transferred` for custody movement. |
| `deliver_to_recipient` | Endpoint-specific action name; use `delivered`.                                                                               |
| `delivery_attempted`   | Deferred to failure/attempt layer.                                                                                            |
| `delivery_failed`      | Deferred to failure layer.                                                                                                    |
| `return_started`       | Deferred to return layer.                                                                                                     |
| `returned`             | Deferred to return layer.                                                                                                     |
| `corrected`            | Deferred to correction layer.                                                                                                 |
| `disputed`             | Deferred to dispute layer.                                                                                                    |
| `cancelled`            | Deferred cancellation behavior; also a status, not currently a canonical event type.                                          |

## 4. Common Command Fields

| Field                    | Required?        | Phase 2A rule                                                                                                   |
| ------------------------ | ---------------- | --------------------------------------------------------------------------------------------------------------- |
| `event_type`             | Yes              | Must be one of `picked_up`, `transferred`, `out_for_delivery`, `delivered`.                                     |
| `confirmation_state`     | Server-derived   | Backend determines the final value. Client input is advisory at best and may be ignored or downgraded.          |
| `from_holder`            | Event-specific   | Required for all supported Phase 2A events.                                                                     |
| `to_holder`              | Event-specific   | Required for `picked_up`, `transferred`, and `delivered`; required for `out_for_delivery` when custody changes. |
| `corrects_event_id`      | No               | Must be absent or null.                                                                                         |
| `shipment_id`            | Route param      | Comes from `:id`; must not be client-selected in body.                                                          |
| `initiated_by_user_id`   | Context          | Comes from authenticated user.                                                                                  |
| `reported_by_account_id` | Context          | Comes from active account context after standing validation.                                                    |
| `sequence_no`            | Server-generated | Allocated safely by the command layer.                                                                          |

## 5. Confirmation State Matrix

Phase 2A1 locks confirmation-state control to the backend.

Rules:

- `reported` and `confirmed` are both accepted operational lifecycle events.
- The distinction is evidentiary, not operational.
- `reported` means an actor with shipment standing recorded that the custody event happened.
- `confirmed` means the receiving or taking-custody side recorded or accepted the custody event.
- A driver-recorded delivery to a recipient is normally `reported` in Phase 2A because the recipient did not record or accept receipt.
- A reported event may later be disputed by the receiving side. A confirmed event generally cannot be disputed by the same receiving side as non-receipt, because that side was the source of the acceptance.
- Client does not control `confirmation_state`.
- Backend always determines the final recorded `confirmation_state`.
- The final value must be deterministic from:
  - `event_type`
  - `to_holder`, as the receiving-side anchor; `from_holder` does not establish `confirmed`
  - authenticated actor context: user plus active account
- Receiving-side proof is determined by `to_holder.holder_type`:
  - `account`: record `confirmed` only when `to_holder.account_id` is the active authenticated account.
  - `location`: record `confirmed` only when the server-resolved owning account for `to_holder.location_id` is the active account. Client-supplied account references on location holders are not receiving-side proof.
  - `partner`: record `reported` in Phase 2A because there is no authoritative partner-account receiving relationship yet.
  - `driver`: record `confirmed` only when the authenticated user is the `to_holder` driver.
  - `sender` and `recipient`: record `reported` in Phase 2A because sender/recipient authentication is deferred.
- `delivered` records `reported` in Phase 2A regardless of holder match because recipient-side authentication or proof is deferred.
- Client-provided `confirmation_state`, when accepted in the request shape, is advisory at best.
- Backend may ignore client-provided `confirmation_state`.
- Backend must downgrade client-provided or requested `confirmed` to `reported` when receiving-side custody acceptance is not proven by server-trusted context.
- Default rule: if receiving-side acceptance is not strong, record `reported`.
- Client-supplied holder references are request data only; they are not proof of receiving-side authority.

| `confirmation_state` | Phase 2A result | Reason                                                                                                             |
| -------------------- | --------------- | ------------------------------------------------------------------------------------------------------------------ |
| `reported`           | Accept          | Reported events enter operational history when an actor with standing records that the custody event happened.     |
| `confirmed`          | Accept          | Confirmed events enter operational history when the receiving or taking-custody side records or accepts the event. |
| `rejected`           | Reject          | Rejection behavior is deferred.                                                                                    |
| `corrected`          | Reject          | Correction behavior is deferred.                                                                                   |
| `disputed`           | Reject          | Dispute behavior is deferred.                                                                                      |
| missing              | Accept          | Client input is optional; backend derives and records the final `reported` or `confirmed` value.                   |
| any other value      | Reject          | Not a canonical or Phase 2A-supported state.                                                                       |

## 6. Holder Shape Matrix

Supported holder types in Phase 2A:

| Holder type | Required reference    | Forbidden references                              | Notes                                                   |
| ----------- | --------------------- | ------------------------------------------------- | ------------------------------------------------------- |
| `account`   | `account_id`          | Unrelated holder refs should not be sent.         | Physical custody by an account-level organization.      |
| `driver`    | `user_id` when known  | Do not invent a non-user driver holder type.      | Physical custody by a driver or actor.                  |
| `location`  | `location_id`         | Do not require `partner_id` for the same holder.  | Physical custody at a known facility/place.             |
| `partner`   | `partner_id`          | Do not require `location_id` for the same holder. | Custody or attribution to a partner organization/actor. |
| `sender`    | Optional `contact_id` | `account_id`, `location_id`, `partner_id`         | Physical custody by sender person only.                 |
| `recipient` | Optional `contact_id` | `account_id`, `location_id`, `partner_id`         | Physical custody by recipient person only.              |

Rejected holder types in Phase 2A:

| Holder type             | Reason                                                            |
| ----------------------- | ----------------------------------------------------------------- |
| `contact`               | Generic contact is not a v3 holder type.                          |
| `unknown`               | Conceptual only right now; not present in current `HOLDER_TYPES`. |
| `unresolved`            | Conceptual only right now; not present in current `HOLDER_TYPES`. |
| `operations`            | Old/alias holder concept.                                         |
| legacy facility aliases | Old/alias holder concept.                                         |
| any other value         | Not in the v3 Phase 1 holder contract.                            |

## 7. Account Standing Matrix

Phase 2A uses minimal account standing. The active account must have a recognized relationship to the shipment.

For Phase 2A, recognized relationship means exactly one of `origin_account_id`, `current_account_id`, or an eligible account-backed `route_chain` hop. Do not add a separate non-account authority model.

Forward routing update: [shipment-routing-plan.md](shipment-routing-plan.md) defines `route_chain` as the account-backed routing and route-standing model. `planned_account_id` is retired by that implementation and must not authorize event commands.

Local/off-platform `partner_id` is not a recognized account relationship. A `partner` holder may describe physical custody or attribution, but it does not grant standing, confirmation rights, or Shanoo account responsibility.

| Account relationship             | Phase 2A standing     | Notes                                                                                        |
| -------------------------------- | --------------------- | -------------------------------------------------------------------------------------------- |
| `origin_account_id`              | Allowed               | Origin authority remains valid.                                                              |
| `current_account_id`             | Allowed               | Current operational responsibility can report happy-path events.                             |
| account-backed `route_chain` hop | Allowed               | Eligible hops retain route standing, but completed hops do not keep current-control actions. |
| Sender holder                    | Not allowed by itself | Sender custody is physical custody, not account authority.                                   |
| Recipient holder                 | Not allowed by itself | Recipient custody is physical custody, not account authority.                                |
| Contact identity                 | Not allowed by itself | Contacts are person records, not account authority.                                          |
| Company name metadata            | Not allowed by itself | Company name on sender/recipient is metadata only.                                           |
| Unrelated account                | Reject                | No standing to append shipment events.                                                       |

## 8. Event Command Matrix

| Event              | Required `from_holder` | Required `to_holder`        | Confirmation state                                                                                                | Account standing                                                                        | Minimal validation                                                                                  | Explicitly not validated yet                                                             |
| ------------------ | ---------------------- | --------------------------- | ----------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------- |
| `picked_up`        | Yes                    | Yes                         | Backend-derived `reported` or `confirmed`                                                                         | `origin_account_id`, `current_account_id`, or eligible account-backed `route_chain` hop | Supported event, holder shape, required holders, standing, sequence allocation                      | Full lifecycle transition state machine, projection outcome, correction/dispute behavior |
| `transferred`      | Yes                    | Yes                         | Backend-derived `reported` or `confirmed`                                                                         | `origin_account_id`, `current_account_id`, or eligible account-backed `route_chain` hop | Supported event, holder shape, required holders, standing, sequence allocation                      | Full route logic, transfer reason, projection outcome, partner settlement behavior       |
| `out_for_delivery` | Yes                    | Required if custody changes | Backend-derived `reported` or `confirmed`                                                                         | `origin_account_id`, `current_account_id`, or eligible account-backed `route_chain` hop | Supported event, holder shape, standing, recipient not used as dispatch holder, sequence allocation | Delivery attempt/failure paths, scanner action behavior, projection outcome              |
| `delivered`        | Yes                    | Yes, normally `recipient`   | Backend-derived `reported` in Phase 2A; `confirmed` requires recipient-side acceptance or approved delivery proof | `origin_account_id`, `current_account_id`, or eligible account-backed `route_chain` hop | Supported event, holder shape, recipient authority restrictions, standing, sequence allocation      | Delivery proof, recipient dispute, failed delivery, projection outcome                   |

## 9. Sequence Allocation Matrix

| Step                           | Requirement                                                                                                        |
| ------------------------------ | ------------------------------------------------------------------------------------------------------------------ |
| Load latest event              | Read latest `sequence_no` for the shipment inside command handling.                                                |
| Allocate next number           | Use latest `sequence_no + 1`; first command after creation should normally become `2`.                             |
| Append row                     | Append the event with the allocated `sequence_no`.                                                                 |
| Preserve index                 | Keep unique `(shipment_id, sequence_no)` index as the final guard.                                                 |
| Handle race                    | On duplicate sequence collision, retry a small bounded number of times or return a stable sequence conflict error. |
| Avoid duplicate command result | One accepted command must create exactly one event row.                                                            |

## 10. Event Row Output Matrix

Every accepted Phase 2A command must write these event fields:

| Event row field          | Source                                                                                                               |
| ------------------------ | -------------------------------------------------------------------------------------------------------------------- |
| `shipment_id`            | Route param shipment id.                                                                                             |
| `sequence_no`            | Server allocated.                                                                                                    |
| `event_type`             | Validated request body.                                                                                              |
| `from_holder`            | Validated request body.                                                                                              |
| `to_holder`              | Validated request body or null only when allowed by event rule.                                                      |
| `confirmation_state`     | Backend-derived value, `reported` or `confirmed`. Client input is advisory at best and may be ignored or downgraded. |
| `corrects_event_id`      | Null.                                                                                                                |
| `initiated_by_user_id`   | Authenticated user context.                                                                                          |
| `reported_by_account_id` | Active account context after standing validation.                                                                    |
| `created_at`             | Mongoose timestamp.                                                                                                  |
| `updated_at`             | Mongoose timestamp.                                                                                                  |

Do not write these fields:

| Field                  | Reason                                                      |
| ---------------------- | ----------------------------------------------------------- |
| `action`               | Pre-v3 action field.                                        |
| `status_before`        | Projection state must not live on event rows.               |
| `status_after`         | Projection state must not live on event rows.               |
| `occurred_at`          | Not part of Phase 1/2A event contract.                      |
| `confirmation_method`  | Replaced by `confirmation_state`; proof/method is deferred. |
| `proof_ref`            | Evidence metadata is deferred.                              |
| `reason_code`          | Failure/reason metadata is deferred.                        |
| `override_reason`      | Not part of Phase 2A.                                       |
| `confirmed_by_user_id` | Not part of current v3 event contract.                      |
| `confirmed_at`         | Not part of current v3 event contract.                      |

## 11. Endpoint Result Matrix

| Scenario                                                              | Expected result                                                                                     |
| --------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------- |
| Supported event with valid holders, standing, and sequence allocation | `201` or project-standard create success with event envelope.                                       |
| Unsupported event type                                                | Validation error.                                                                                   |
| Old endpoint-style event name                                         | Validation error.                                                                                   |
| Missing `from_holder`                                                 | Validation error.                                                                                   |
| Missing required `to_holder`                                          | Validation error.                                                                                   |
| Invalid holder type                                                   | Validation error.                                                                                   |
| Sender/recipient holder carries account/location/partner ref          | Validation error.                                                                                   |
| Unsupported client `confirmation_state` input                         | Validation error or ignored per request handling, but never recorded as an unsupported final value. |
| Active account lacks standing                                         | Authorization/conflict error per existing API conventions.                                          |
| Shipment not found                                                    | Not found error.                                                                                    |
| Sequence race cannot be resolved                                      | Stable sequence allocation error.                                                                   |

## 12. Out Of Scope Matrix

| Area                           | Phase 2A decision                                 |
| ------------------------------ | ------------------------------------------------- |
| Projection engine              | Out of scope.                                     |
| Projection persistence         | Out of scope.                                     |
| Shipment state mutation        | Out of scope.                                     |
| Scanner action mapping         | Out of scope.                                     |
| Delivery attempts              | Deferred.                                         |
| Failed delivery                | Deferred.                                         |
| Returns                        | Deferred.                                         |
| Corrections                    | Deferred.                                         |
| Disputes                       | Deferred.                                         |
| Cancellation                   | Deferred.                                         |
| Full lifecycle state machine   | Out of scope; keep transition validation minimal. |
| Delivery proof/evidence        | Deferred.                                         |
| Failure/return reason metadata | Deferred.                                         |

## 13. Acceptance Matrix

| Requirement                          | Acceptance check                                                                      |
| ------------------------------------ | ------------------------------------------------------------------------------------- |
| Route exists                         | `POST /shipments/:id/events` is registered.                                           |
| Only happy-path event types accepted | `picked_up`, `transferred`, `out_for_delivery`, `delivered` pass validation.          |
| Deferred event types rejected        | Failure, return, correction, dispute, and cancellation values fail validation.        |
| Old action names rejected            | Endpoint-style values fail validation.                                                |
| Holder shape enforced                | Supported holder types and required ids are validated.                                |
| Sender/recipient authority blocked   | Sender/recipient holders with account/location/partner refs fail validation.          |
| Confirmation state limited           | Only backend-derived `reported` and `confirmed` are recorded.                         |
| Account standing enforced            | Unrelated accounts cannot append events.                                              |
| Sequence allocation safe             | Events append with monotonic per-shipment `sequence_no`; duplicate races are handled. |
| One row appended                     | Each accepted command creates exactly one `shipment_events` row.                      |
| No projection                        | Command does not compute or return projection.                                        |
| No shipment mutation                 | Command does not update `current_status`, `current_holder`, or `current_account_id`.  |
