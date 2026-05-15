# Shipments List Work Queues Brainstorm

Status: brainstorm note, not canonical architecture.

This note captures the working product direction for a logistics-facing shipments list. The list should be organized around operational workspaces and queues, not raw shipment statuses.

## Core Principle

The shipments workspace should answer:

```text
What does this account need to know or do with this shipment?
```

Status alone is too blunt. A status like `in_transit` can mean a shipment is with a driver, at another company, waiting at a facility, heading between cities, or already in a customer-facing last-mile phase. The workspace should be custody-aware and action-oriented.

## Endpoint Direction

Use shipment workspace language, not generic work-queue language.

Preferred future route family:

```text
GET /shipments/workspace/driver
GET /shipments/workspace/logistics
GET /shipments/workspace/customer
```

The existing driver endpoint can stay where it is until a dedicated route cleanup pass:

```text
GET /shipments/driver-workspace
```

For the logistics work, the product concept is:

```text
GET /shipments/workspace/logistics
```

This keeps `workspace` as a shipment-scoped concept for now. It does not prematurely claim a top-level app-wide `/workspace/...` product surface.

## Mobile Ready, Portal Capable

The logistics workspace response should be mobile-ready without becoming mobile-specific.

Backend owns meaning:

- queue membership;
- queue state;
- task / next action;
- enabled / disabled reason;
- visibility and redaction;
- display-safe dynamic names;
- counts and filter metadata.

Clients own presentation:

- mobile cards;
- portal tables;
- tab styling;
- chip styling;
- sorting UI;
- expanded / collapsed layouts.

Good backend shape is semantic:

```js
{
  buckets: {
    incoming: [],
    at_facility: [],
    with_driver: [],
    last_mile: [],
    completed: []
  },
  counts: {
    incoming: 12,
    at_facility: 8,
    with_driver: 5,
    last_mile: 4,
    completed: 20
  },
  filters: {
    cities: [],
    drivers: []
  }
}
```

Good row shape is display-ready but not card-specific:

```js
{
  id,
  tracking_id,
  package_count,
  queue_state: { key, label },
  task: { key, label, enabled, disabled_reason },
  display: {
    customer,
    route,
    current_holder,
    next_target,
    driver,
    destination_city,
    facility_role
  },
  timestamps: {
    created_at,
    last_event_at,
    queue_since
  }
}
```

Avoid mobile-only response fields such as:

```text
card_title
card_subtitle
mobile_badge
card_color
```

The same endpoint should support mobile cards and portal tables by returning semantic display fields. Mobile can show fewer fields; portal can show more columns and stronger filtering.

Rows should also be flexible enough to gain more operational context later. The first version should define a stable core, then allow additive semantic context without breaking clients. New context should be named by meaning, not by layout.

Good additive context examples:

```js
context: {
  route_position,
  queue_reason,
  handoff_partner,
  facility_role,
  timing,
  cod,
  exceptions
}
```

Guardrail: flexibility does not mean dumping raw shipment documents, raw events, raw route-chain internals, or private IDs into rows. Backend still owns redaction and meaning.

## Queue Membership vs Actionability

Queue membership and next action are separate concepts.

A shipment can belong in a queue because it matters to the account, even when the account cannot act on it yet. The row's task / next action explains whether action is currently available.

Example:

```text
Incoming = expected to come to us.
Task = what, if anything, we can do right now.
```

This distinction matters most for `Incoming`: a logistics company should see all shipments expected to arrive to it, not only the ones that are currently receivable.

## Proposed Top-Level Queues

### Incoming

Shipments expected to arrive to this logistics account, whether or not receipt can be confirmed right now.

Meaning:

- This account appears ahead in the route and has not completed its account leg yet.
- The shipment may be immediately receivable, upstream, or waiting for another holder to hand it off.
- Queue membership does not mean the account can act now.
- Actual actionability comes from the row's backend-owned task / next action.

Useful row states:

- Ready to receive
- On the way
- Waiting for upstream handoff

Useful fields:

- Tracking ID
- Coming from customer / carrier / driver
- From city to destination city
- Expected handoff account or partner
- Current holder
- Route position
- Whether this account is the next hop or a future hop
- Task / next action with enabled / disabled reason
- Fast city filters such as origin city and destination city

### At Facility

Shipments this logistics account currently controls and that are not with a driver.

Meaning:

- Current holder is this account or one of this account's locations.
- Or the shipment was created by this logistics account and is waiting for movement.
- Work may include dispatching to a driver, handing off to the next carrier, or preparing for collection.

Useful fields:

- Current facility / account / location
- Next destination or next hop
- Destination city
- Package count
- Task / next action
- Age in custody

Helpful internal chips or sections:

- Starting here
- Passing through
- Final facility

These are route-position filters, not top-level tabs.

### With Driver

Shipments currently in custody of one of this account's drivers.

This name is intentionally plain and unambiguous. Alternatives like "On the Road" are nicer, but "With Driver" makes the custody fact unmistakable.

Meaning:

- Current holder is a driver for this account.
- The shipment may be on a pickup run, inter-facility handoff, partner dropoff, collection-location dropoff, or last-mile movement.

Useful fields:

- Driver name
- Run status
- Next stop or target
- Destination city
- Task / next action
- Active run state

Possible filters:

- Pickup
- Handoff / dropoff
- Last-mile delivery
- Collection-location dropoff

### Last Mile

Shipments at the customer-facing closeout stage.

This stays separate from facility-role filters because it has a different operational meaning: delivery or collection completion.

Subtabs or filters:

- All
- Out for delivery
- Ready for collection

Common actions:

- Report delivered / confirm delivery
- Report collected / confirm collection, depending final backend naming

Useful fields:

- Recipient or collection location
- Driver or location
- Destination city
- COD
- Time out for delivery / ready since
- Task / next action

### Completed

Recent completed shipments for proof and operational confidence.

Meaning:

- Recently delivered or collected by this account or one of its drivers.
- Read-only.
- Useful for "did I finish this?" checks.

Useful fields:

- Completed at
- Delivered / collected label
- Driver or location when visible
- Destination city
- Tracking ID

## Naming Decision

Use **With Driver** for the driver-custody queue.

Reason:

- It is less polished than "On the Road", but it is more precise.
- It avoids confusion with public timeline wording like "Heading to destination city".
- It makes custody obvious to operators.

## Open Product Questions

- Should `Last Mile` include shipments currently with a driver, or should driver-held last-mile shipments stay in `With Driver` and appear in `Last Mile` through a filter/count only?
- Should `Completed` be account-level recent work, driver-level recent work, or both depending viewer role?
- Which fields should be visible to customer accounts versus logistics accounts versus operator accounts?
- Should city chips filter by origin city, destination city, current facility city, or all of them with labels?
- Should `Incoming` distinguish `next_hop` and `future_hop` as row state, chip, or both?

## Implementation Guardrail

When this becomes implementation work, avoid frontend inference of lifecycle meaning if the backend can own the classification. The UI should render backend-provided queue membership, task labels, disabled reasons, and timeline labels instead of re-deriving policy locally.

This should be implemented as a derived read model. It should not add persisted shipment fields unless an audit proves a truly missing fact cannot be derived from existing shipment projection, route chain, events, locations, accounts, users, and delivery-run data.
