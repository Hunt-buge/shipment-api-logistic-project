# Shipment Lifecycle & Custody Architecture v3

> **Historical note.** This document is source material. For current shipment lifecycle truth, use [`shipment-lifecycle-architecture.md`](../../architecture/shipment-lifecycle-architecture.md); code and tests remain authoritative.

## 1. Purpose

This document defines the v3 shipment lifecycle and custody model for Shanoo's decentralized logistics coordination model.

The model is designed for real logistics networks where:

- one account may use Shanoo alone
- drivers may or may not be Shanoo users
- partner companies may or may not be Shanoo accounts
- scans and counterparty confirmations may be missing
- reported events still need to move work forward
- corrections and disputes must preserve history

This document is conceptual. It does not define schemas, endpoints, migrations, or UI flows.

Create-time routing details are defined separately in [shipment-routing-plan.md](shipment-routing-plan.md). That document owns the current decision that real Shanoo logistics partners route through `route_chain`, while local/off-platform partners route through `partner_id` and do not receive account responsibility.

## 2. Core Rule

Shanoo models shipments as an event-backed operational record.

The core separation is:

- **Events** represent what happened.
- **Status** represents the current shipment status projection derived from events.
- **current_holder** represents the current holder projection derived from events.
- The latest valid event, after applying corrections, determines current status and current_holder.
- A holder change must always be driven by an event.
- **confirmation_state** belongs to events, not to status or current_holder.
- **Corrections and disputes** modify the interpretation of event history without deleting history.

### Engine Rule

> A later valid event always overrides earlier events in determining current status and current_holder, unless that event is corrected or disputed.

This is the core projection rule of the model.

- A "valid" event is one that is not itself in a `corrected` or `disputed` state.
- Status and current_holder are always recomputed from event history by walking events in order and applying the latest valid event.
- A `corrected` event is skipped in favor of the correction event that supersedes it.
- A `disputed` event does not override earlier accepted events; current_holder falls back to the last accepted event, and the shipment projection must indicate that the disputed holder is unverified.
- No other mechanism — not actor identity, not confirmation strength, not external context — overrides this rule.

## 3. Core Concepts

### Shipment

A shipment is the operational case file.

It carries the current projection of:

- shipment status
- current holder
- route and delivery intent
- account/actor participation
- latest correction or dispute summary, if any
- event history

The shipment record should not pretend to contain every truth directly. It is the current projection over event history.

### Event

An event is an operational record of something that happened.

Events may represent:

- shipment creation
- pickup
- receipt
- handover
- dispatch
- delivery attempt
- delivery
- return movement
- failure
- correction
- dispute
- confirmation

Events are append-only.

An event defines changes to:

- shipment status
- current holder
- confirmation state of another event
- correction state of another event
- dispute state of another event

### Shipment Status

Shipment status is the current lifecycle state of the shipment.

Status is a state, not an action.

Valid status concepts include:

- `created`
- `awaiting_pickup`
- `in_transit`
- `ready_for_pickup`
- `out_for_delivery`
- `delivery_failed`
- `delivered`
- `returning`
- `returned`
- `cancelled`

`ready_for_pickup` is the recipient-collection state for a
`delivery_type = 'pickup_location'` shipment. It means the parcel has
reached the planned collection point and is waiting for recipient
collection; it does not mean initial pickup from the sender. Projection
may reach this status when the final account-backed pickup-location hop
receives a transfer, or when a location-holder transfer lands at
`shipment.pickup_location_id`.

`awaiting_pickup` is a physical custody status, not a pickup-request status.
It means the shipment exists but has not yet entered the first confirmed physical custody event.
It must not be tied specifically to `handover_method = request_pickup`; a shipment may be `awaiting_pickup` whether the next action is customer drop-off, logistics pickup, internal fleet pickup, or another first-custody path.

Status must not use event/action language such as:

- handover
- picked up
- received
- dispatched
- corrected
- disputed

Those are events or event states, not shipment statuses.

### Current Holder

`current_holder` is the latest accepted holder projection derived from events.

It answers:

> Which actor physically holds the shipment?

`current_holder` may reference:

- account
- driver
- location
- partner
- sender
- recipient
- unknown or unresolved holder

Sender and recipient are person-backed holder types. They may be used as `current_holder` or event holder types to represent physical custody by the sender person or recipient person.

Sender/recipient identity and operational authority must never be mixed:

- sender/recipient = human identity layer and possible physical custody holder
- accounts/locations/partners/drivers = operational/logistics layer
- account fields = authority/responsibility layer

Even for business deliveries, the shipment is addressed to a person with a phone number. Company information is metadata only.

Location and partner references have separate meanings:

- A location is a physical facility or place owned by an account.
- A partner is an organization or actor reference known by an account.
- A partner does not require a location.
- An event must not require both a location and a partner to describe the same holder.
- Use a location when custody is at a known facility.
- Use a partner when custody or control is attributed to an organization.
- Locations and partners are separate concepts and must not be merged.

Routing fields are separate from holder fields. `route_chain` contains real Shanoo logistics accounts that participate in the account-backed route and retain route standing according to hop state. `partner_id`, when used on a shipment, points to a local/off-platform partner record known to the current account. A local partner can be a physical holder through `holder_type = partner`, but it does not grant account standing and does not move `current_account_id`.

`current_holder` must not carry confirmation state.

Do not model separate holder types only to indicate whether an actor is onboarded. A driver is a driver whether or not they are a Shanoo user.

### Sender And Recipient

Sender and recipient are always people.

They represent the human parties involved in the shipment, even when the shipment is for a business.

Sender and recipient snapshots may contain only:

- `name`
- `phone`
- `contact_id` optional
- `company_name` optional
- `external_id` optional

#### Decision: Customer Account Sender Defaults (Phase 2A)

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

They must not contain:

- `account_id`
- `location_id`
- `partner_id`
- branch/location/account role fields

Do not use sender or recipient to represent accounts, branches, locations, partners, or operational responsibility. Those concepts belong to account, location, partner, route, and current-holder fields elsewhere in the model.

When sender or recipient is used as a holder, the holder references the shipment's sender/recipient person snapshot. It does not carry `account_id`, `location_id`, or `partner_id`, and it does not grant lifecycle permissions. Lifecycle permissions must come from account responsibility fields and event/reporting rules, not from sender/recipient custody.

### Confirmation State

`confirmation_state` describes the state of an event.

`reported` and `confirmed` are both accepted operational lifecycle events. The difference is evidentiary, not operational.

- `reported` means an actor with shipment standing recorded that the custody event happened.
- `confirmed` means the receiving or taking-custody side recorded or accepted the custody event.
- A reported event may later be disputed by the receiving side.
- A confirmed event generally cannot be disputed by the same receiving side as non-receipt, because that side was the source of the acceptance.
- Client-supplied holder references are request data only; they are not proof of receiving-side authority.
- For own-network `transfer_to_location`, the client supplies no holder
  reference. The server derives the receiving location from
  `shipment.pickup_location_id`; driver actors record `reported`, while
  admin/operations actors record `confirmed` only when their
  `activeMembership.default_location_id` matches that derived location.
  The membership default location is actor authority, not a shipment
  target selector.

Use one name only:

```text
confirmation_state
```

No alternate confirmation-state naming is allowed.

Allowed conceptual values:

- `reported`
- `confirmed`
- `rejected`
- `disputed`
- `corrected`

Confirmation state belongs to event history.

It does not belong to:

- shipment status
- current_holder
- actor identity

## 4. Operational Truth

Operational truth is the system's current working understanding of the shipment.

It is derived from accepted events and corrections.

Operational truth does not mean:

- every party has agreed
- every movement was scanned
- every actor was authenticated
- every event has legal-grade proof

Operational truth means the shipment can continue to be managed using the current accepted record.

## 5. Creation Rule

Creation is special.

Creation is the only event that can start as `confirmed` without counterparty confirmation when both are true:

- the shipment is created by the account responsible for the shipment record
- that account physically holds or has already received the shipment

In that case:

```text
status = created
current_holder = creating account
creation_event.confirmation_state = confirmed
```

Creation should not be classified as a weak reported event in this case.

If the creating account does not physically hold or has not received the shipment, the model must explicitly define the initial holder and confirmation meaning. Do not leave creation holder ambiguous.

## 6. Reported Events

After creation, relevant participants may report shipment events.

A reported event becomes part of the working operational record unless later corrected or disputed.

Reported events may update:

- status
- current_holder
- event history

Reported events should not be treated as suspicious by default.

Confirmation changes the evidentiary source of the event, but confirmation is not required for every normal movement.

## 7. Confirmation

Confirmation means the receiving or taking-custody side recorded or accepted a custody event.

Confirmation is useful for:

- proof of delivery
- settlement
- liability
- partner accountability
- dispute resolution
- audit quality

Confirmation strengthens the event record.

It is not the only mechanism that allows shipment work to continue.

## 8. Correction

Correction fixes an incorrect event or incorrect projection.

Correction rules:

- correction does not reverse history
- correction does not delete the original event
- correction appends a new correction event
- correction marks the corrected event as `corrected`
- correction updates the current projection
- a correction must clearly define the resulting shipment status
- a correction must clearly define the resulting holder when holder changes
- the resulting status must be a valid forward state in the lifecycle

Correction is the primary repair mechanism for single-account mistakes.

A correction must result in a valid shipment status and a valid current_holder.

## 9. Dispute

A dispute is structured disagreement between participating parties.

Dispute rules:

- dispute does not erase the original event
- dispute does not automatically delete the current projection
- dispute is recorded as event history
- dispute may require a later correction or confirmation to settle
- when an event is disputed, current_holder remains based on the last accepted event, but the shipment must clearly indicate that the holder is disputed/unverified

Dispute is a multi-party concept.

If no second participating account exists, there is no system-level dispute. Single-account mistakes are handled as corrections.

A recipient/contact complaint may create an exception for the account to review, but it is not a system-level account dispute unless another participating account is involved.

### Dispute Resolution

When one account reports an event and another account disputes or rejects it, the shipment must appear in the dispute view for both accounts.

The dispute remains unresolved until one of two things happens:

1. The original reporting account corrects the disputed event.
2. The disputing account withdraws the dispute or confirms the event.

The original reporting account repeating or insisting on the same claim does not resolve the dispute. Only a correction by the reporter or a withdrawal/confirmation by the disputer changes the state.

No Shanoo/operator intervention is required by default. Shanoo may review disputes later as an escalation layer, but escalation is not part of the normal dispute-resolution model.

## 10. Account Perspective

An account is an organizational participant.

An account can control:

- its users
- its records
- its reports
- its corrections
- its confirmations
- its disputes
- actors it represents operationally

An account can report events it has standing to record.

An account can confirm events where it is a relevant party.

An account can correct its own incorrect records.

An account can dispute events from another participating account when those events affect it.

No account can force another account to agree with its event record.

### Own-Network Terminal And Location-Custody Actions

Own-network actions are normal v3 lifecycle actions for the current
controlling logistics account and its own drivers or locations. They do
not introduce a parallel flow, widen the operator-only `/events` route,
or change the single backend-derived `next_action` contract into an
`available_actions` matrix.

`transfer_to_location` records a `transferred` event to the shipment's
planned pickup location: `{ holder_type: 'location', location_id:
shipment.pickup_location_id }`. The request body is empty and the target
is server-derived; changing the planned location is a separate reroute
or edit-location workflow. The action changes physical custody only:
`current_holder` becomes the location holder, `current_account_id` is
preserved, and `route_chain` remains an account-responsibility route, not
a sequence of physical location stops.

For `delivery_type = 'pickup_location'`, a transfer to the matching
`shipment.pickup_location_id` moves projection to `ready_for_pickup`, so
admin/operations can perform `confirm_collection` to close the shipment
as `delivered`. For `delivery_type = 'to_address'`, last-mile delivery
uses `out_for_delivery` followed by `confirm_delivery`, which records the
recipient delivery and closes the shipment as `delivered`.

Driver scanner support follows the same action contracts: eligible
current drivers may receive scanner actions for pickup,
`transfer_to_location`, or `confirm_delivery`; scanner
`transfer_to_location` submits `{}` and does not need membership
`default_location_id` to select a target. `confirm_collection` remains an
admin/operations detail-view workflow in this slice.

## 11. Actor Semantics

Actors represent real-world participants in shipment movement.

Actors may be:

- account-backed
- user-backed
- driver
- location-backed
- partner company
- sender
- recipient
- unknown or unresolved

Contacts remain person records that may be referenced by shipment sender/recipient snapshots through `contact_id`.
Do not treat generic contact as a lifecycle holder type. Sender and recipient are allowed only as person-backed physical custody holder types, not as accounts, locations, partners, or operational authority.

Do not require every actor to be a Shanoo user.

Do not require every partner company to be a Shanoo account.

Do not create separate actor categories only to distinguish onboarded from non-onboarded actors.

## 12. Retired Assumptions

The v3 model retires these assumptions:

- custody must always be confirmed before moving forward
- receiver confirmation is the only valid custody-changing signal
- shipment creation is always just a reported event
- current_holder includes confirmation state
- driver must be a Shanoo user
- non-user driver requires a special holder type
- partner logistics must be a Shanoo account
- every actor must authenticate before the shipment record is useful
- dispute is the default way to handle mistakes
- wrong delivery requires cancellation or lifecycle reversal
- Shanoo/operator staff must resolve normal disagreements
- branch/location hierarchy controls lifecycle
- operator settings silently choose the customer shipment's logistics partner
- every branch-pickup shipment must have a concrete location record
- one global status explains the whole shipment history
- manual human reporting is suspicious by default

## 13. Canonical Framing

The v3 model is:

> Shanoo is an event-backed shipment coordination record. Authoritative creation establishes the initial record when the creating account physically holds the shipment. Later reported events update the working record. Confirmation strengthens events. Correction fixes incorrect records by appending new events. Dispute records multi-party disagreement. Status and current_holder remain clean projections derived from event history.


The model must stay useful with one participating account and become more accurate as more participants join.

## 14. Routing Rule

Routing must be explicit enough to tell the system who is expected to handle the shipment next.

For current routing decisions, see [shipment-routing-plan.md](shipment-routing-plan.md).

Key rules:

- Real Shanoo logistics partners are represented by account-backed `route_chain` hops.
- A local/off-platform partner is represented by `partner_id`.
- `partner_id` does not grant account standing.
- `planned_account_id` is retired by the route-chain implementation and must not be used for new routing or standing.
- `pickup_location_id` remains an optional concrete location reference.
- Do not add a generic `pickup_point_type`.
- Do not create fake locations for local partners.
- Do not auto-select a logistics partner from operator settings.

If a local partner later links to a global account, old shipments must not be rewritten. Future shipments may add the linked account to `route_chain` while optionally retaining the local `partner_id` for traceability.

## 15. Projection Debug Endpoint (Internal)

For Phase 2 development and validation, an internal/debug projection endpoint must exist.

Purpose:

- Allow deterministic validation of projection logic before full write integration.
- Ensure test output matches final stored shipment projection exactly.
- Prevent divergence between projection computation and stored state.

Behavior:

- Reads `shipment_events` for a given shipment.
- Runs the same projection engine used in production (no duplicated logic).
- Returns computed projection alongside stored shipment projection.

Example conceptual response:

```json
{
  "computed_projection": {
    "current_status": "...",
    "current_holder": "...",
    "current_account_id": "...",
    "flags": []
  },
  "stored_projection": {
    "current_status": "...",
    "current_holder": "...",
    "current_account_id": "..."
  },
  "matches_stored_projection": true
}
```

Rules:

- This endpoint is for internal/testing use only.
- It must not introduce separate projection logic.
- It must call the exact same projection function used by production writes.
- It must not mutate shipment data.
