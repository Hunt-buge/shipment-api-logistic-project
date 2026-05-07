# Shipment Routing Plan

> **Historical note.** This document is source material. For current shipment lifecycle truth, use [`shipment-lifecycle-architecture.md`](../../architecture/shipment-lifecycle-architecture.md); code and tests remain authoritative.

Date: May 3, 2026

Scope: shipment create-time routing and partner selection. This plan intentionally does not define shipment action buttons. Post-pickup actions are handled separately in [shipment-actions-button-plan.md](shipment-actions-button-plan.md) after routing is stable.

## Goal

Make shipment routing explicit enough that the system knows who is expected to handle the shipment next, without requiring every real-world partner to already be a Shanoo account.

The create flow must distinguish between:

- real Shanoo logistics accounts that participate in the route chain and retain route standing
- a local partner record that represents an off-platform organization known to the creating account
- an optional physical pickup branch/location

Do not add `pickup_point_type`.

Do not create fake locations for local partners.

Do not rely on hidden operator-default routing.

## Core Fields

```text
origin_account_id
```

The account that created the shipment.

```text
current_account_id
```

The Shanoo account currently responsible for operating the shipment.

```text
route_chain
```

The bounded ordered chain of real Shanoo logistics accounts participating in the shipment route.

Use this when the selected delivery/routing partner is backed by a real Shanoo logistics account.

Use `route_chain` for account-backed routing and route standing. A single planned account slot cannot preserve standing for middle logistics accounts after downstream handoff.

Conceptual shape:

```json
{
  "route_chain": {
    "hops": [
      {
        "index": 0,
        "account_id": "logistics_a",
        "status": "completed"
      },
      {
        "index": 1,
        "account_id": "logistics_b",
        "status": "active"
      },
      {
        "index": 2,
        "account_id": "logistics_c",
        "status": "pending"
      }
    ]
  }
}
```

The route-chain hop limit is a backend-enforced product constant, not shipment state. It is not stored in `route_chain` and is not returned in shipment responses. The first implementation enforces 4 account-backed hops through a centralized backend constant named `SHIPMENT_ROUTE_CHAIN_MAX_HOPS`.

Hop statuses:

- `pending`: next expected Shanoo logistics account
- `active`: logistics account currently active in the route, normally aligned with `current_account_id`
- `completed`: prior logistics account that handed off onward but keeps route standing
- `cancelled`: route hop cancelled before participation

Rules:

- Backend enforces the account-backed hop limit through a centralized product constant.
- Hop status values are `pending`, `active`, `completed`, and `cancelled`.
- At most one route-chain hop may be `active` at a time.
- Hop indexes must be stable and ordered.
- Account-backed hops grant route standing unless cancelled before participation.
- A completed hop keeps route standing but does not keep current-control actions.
- The next account-backed handler is the first `pending` hop.
- `current_account_id` remains the current operational responsibility field.
- Normal next actions are derived from `current_status`, `current_holder`, `current_account_id`, and `route_chain` state.
- Standing grants visibility and eligibility to record valid events; it does not grant every next action.
- Pending-hop standing does not grant driver action authority by itself. A driver of a pending receiving hop must not move the shipment merely because that account is the expected receiver.
- Driver action authority is state-derived for the current controlling account: the driver must belong to the origin/current/active-hop account that controls the next movement, and the next movement must expect a driver as the physical actor.
- Backward movement is not a normal route-chain action. It must be correction, dispute, return, or exception flow.

Implementation predicates must stay separate:

- `hasShipmentStanding`: `origin_account_id`, `current_account_id`, or a non-cancelled account-backed `route_chain` hop.
- current-control/action eligibility: action-specific. Completed hops never keep current-control actions. Pending hops may only receive route actions that match the expected receiver; pending-hop drivers do not get action authority from standing alone. Active hops may perform current route actions when aligned with `current_account_id`, including driver actions when the next movement expects a driver actor.

Implementation note: remove `planned_account_id` as a routing and standing concept. The audit must identify every schema, validation, query, response, test, and authority rule that currently uses it so it can be surgically replaced by `route_chain`, not preserved alongside it.

```text
partner_id
```

An account-scoped local partner record. Use this when the selected delivery/routing partner is not a Shanoo account.

A local partner does not grant account standing, cannot confirm as an account, and does not receive Shanoo account responsibility.

Implementation note: current shipment events and holder snapshots support `partner_id`. Before implementation, verify or add the top-level shipment persistence/response field needed to store the selected local routing partner.

```text
pickup_location_id
```

An optional concrete branch/location for recipient pickup when a selected real account partner has locations.

This remains a location reference only. It is not a generic pickup-point abstraction.

## Create-Time Routing Rules

### Customer-Created Shipments

The customer must choose a delivery/logistics partner.

The backend must not silently choose the partner from operator settings.

If the selected partner is linked to a real Shanoo logistics account:

```text
route_chain.hops[0] = { account_id: linked account id, status: pending }
partner_id = optional local partner reference for traceability
```

`route_chain` and `partner_id` may coexist only when `partner_id` records the local partner selection that resolved to the linked account used in `route_chain`. `partner_id` still does not grant account standing.

If the selected partner is only a local partner record:

```text
route_chain = empty or null
partner_id = local partner id
current_account_id remains the customer or current responsible Shanoo account according to create rules
```

### Logistics-Created Shipments

The logistics account creating a label chooses the destination city and the delivery/routing partner available in that city.

Create default rule:

- when logistics create omits `current_account_id`, backend defaults it to `origin_account_id` (the creating logistics account).
- when logistics create includes explicit `current_account_id`, that explicit value is preserved.

If the selected partner is a real Shanoo logistics account:

```text
origin_account_id = creating logistics account
current_account_id = creating logistics account
route_chain includes account-backed downstream hops only
route_chain next pending hop = selected Shanoo logistics account, when different from the creator
partner_id = optional local partner reference for traceability
```

`route_chain` and `partner_id` may coexist only when `partner_id` records the local partner selection that resolved to the linked account used in `route_chain`. `partner_id` still does not grant account standing.

If the selected partner is local/off-platform:

```text
origin_account_id = creating logistics account
current_account_id = creating logistics account
route_chain = empty
partner_id = local partner id
```

The creating logistics account remains responsible inside Shanoo for shipments routed to an off-platform partner.
Current regular partner shape:

- `partner_id` is present.
- `route_chain.hops` is empty.
- `current_account_id` remains the current/origin Shanoo account.

## Pickup Location Rules

`pickup_location_id` stays as the concrete location field.

For a selected real Shanoo account partner:

- zero active locations in the destination city: no location selector; `pickup_location_id = null`
- one active location in the destination city: auto-select/store it or display it as selected/read-only
- multiple active locations in the destination city: require the creator to choose one

For a selected local/off-platform partner:

```text
pickup_location_id = null
```

The local partner itself is the pickup/delivery party shown on the label or view.

## Delivery Type Rules

### `to_address`

The recipient receives delivery at an address.

Rules:

- a delivery/routing partner is still required
- `pickup_location_id` is not required
- if a real account partner location is known, it may be stored as an operational hint, but it must not be required solely because delivery is to-address

### `pickup_location`

The recipient picks up from the selected partner or a selected branch/location.

Rules:

- a delivery/routing partner is required
- if `pickup_location_id` exists, the label/view should show that location
- if `pickup_location_id` is null and `partner_id` exists, the label/view should show the local partner name
- if `pickup_location_id` is null and `route_chain` has a pending or active account-backed hop, the label/view should show the selected Shanoo account partner name

## Partner Linking Rule

A local partner may later link to a real Shanoo account.

When that happens:

- do not rewrite old shipments
- old shipments keep the `partner_id` they were created with
- future shipments selected through that linked partner should create an account-backed `route_chain` hop for `linked_account_id`
- `partner_id` may still be stored for traceability if the product needs to remember which local partner record was selected

## Event Behavior

### Local Partner Transfer

The current controlling Shanoo side may report an external handoff to a local partner. For admin/operations this means the current controlling account records the action. For drivers this means the authenticated driver belongs to the origin/current/active-hop account that controls the next movement and the movement expects a driver actor.

```json
{
  "event_type": "transferred",
  "to_holder": {
    "holder_type": "partner",
    "partner_id": "local_partner_id"
  }
}
```

Result:

```text
current_holder = partner holder
confirmation_state = reported
current_account_id remains the current Shanoo account
partner_id does not grant account standing
```

### Local Partner Outcome Report

After the local partner handoff above, the current Shanoo controlling account may report the off-platform partner's outcome — that the partner delivered the shipment to the recipient (`delivery_type = 'to_address'`) or that the recipient collected it from the partner's pickup point (`delivery_type = 'pickup_location'`). The customer is not the actor; the off-platform partner has no Shanoo account standing. The actor is the Shanoo account that still controls the shipment in the system.

This action reuses `report_delivered` — same key, same endpoint, same empty body. Label varies by `delivery_type`:

- `Report Delivered` for `to_address`
- `Report Collected` for `pickup_location`

The recorded event keeps the existing v3 vocabulary (no new event type is introduced):

```json
{
  "event_type": "delivered",
  "from_holder": {
    "holder_type": "partner",
    "partner_id": "local_partner_id"
  },
  "to_holder": {
    "holder_type": "recipient"
  }
}
```

Result:

```text
current_status = delivered
current_holder = recipient holder
confirmation_state = reported
current_account_id remains unchanged (recipient is non-account; applyAccountResponsibility is a no-op)
partner_id remains unchanged
route_chain remains unchanged
```

Standing and current control are unchanged by this action — they continue to come from `current_account_id` and route-chain rules, never from `partner_id`. See `shipment-actions-button-plan.md` § "Action: report_delivered (Path A / Path B)" for the eligibility and predicate disjunction details; the regular partner outcome branch is structurally disjoint from the prior-custodian Path A escape hatch on `isCurrentControllingAccount`.

### Real Account Transfer

When the handoff is to a real Shanoo account holder:

```json
{
  "event_type": "transferred",
  "to_holder": {
    "holder_type": "account",
    "account_id": "route_chain_pending_or_receiving_account_id"
  }
}
```

Result:

```text
current_holder = account holder
current_account_id may move through projection/account-responsibility rules
route_chain receiving hop becomes active, and the prior active hop becomes completed
```

Route-chain transitions are explicit route/account-responsibility behavior. Generic event projection must not infer or rewrite route planning on its own.

Authority is directional:

- the origin/current/active-hop account records the outbound transfer when it controls the shipment.
- the first pending hop may receive or accept incoming account custody as the expected receiver.
- admin/operations act as account-level actors for either eligible side.
- drivers act only as physical actors for the current controlling side when the state expects a driver.
- drivers of the pending receiving hop do not pull the shipment forward from pending standing alone.

Route-chain standing result:

```text
origin_account_id keeps standing
completed route_chain hops keep route standing
active route_chain hop has route standing and current responsibility when aligned with current_account_id
pending route_chain hop has route standing as the expected receiver
cancelled-before-participation hops do not grant route standing
```

## Non-Goals

- No shipment action buttons in this plan.
- No `pickup_point_type`.
- No fake locations for local partners.
- No forced partner onboarding.
- No unbounded route table or full routing engine.
- No per-shipment hop-limit field; the account-backed route-chain hop limit is a backend product constant.
- No automatic rewrite of old shipments when a partner links to an account.
- No account standing from `partner_id`.
- No hidden operator preferred partner selection.

## Implementation Phases

### Phase 0: Audit

Confirm current code state before implementation:

- whether shipment records already persist selected local routing `partner_id`
- where `planned_account_id` currently grants standing, visibility, next-action eligibility, or event authority so those rules can be replaced by `route_chain`
- which schema/response/query changes are needed for `route_chain`
- how partners expose `linked_account_id`
- how partner availability by destination city is represented
- which endpoint supplies selectable routing partners to shipment create clients
- where operator-default partner routing is currently used
- where event commands derive `reported_by_account_id`, and whether every command path has an active account context
- how labels and views render `pickup_location_id`

### Phase 1: Create Routing Contract

- Require explicit partner selection where routing needs it.
- Remove hidden operator-default partner assignment from shipment create.
- Reject create requests that need routing but provide neither an account-backed `route_chain` nor a local `partner_id`.
- Store account-backed partners in `route_chain`.
- Store `partner_id` for local/off-platform partners.
- Add route-chain standing to list/detail/event/action authority checks.
- Enforce the backend account-backed route-chain hop-limit constant.
- Enforce the single-active-hop invariant.
- Keep route-chain standing separate from current-control/action eligibility.
- Keep `pickup_location_id` optional and concrete.
- Validate `pickup_location_id` only when provided.

### Phase 2: Label And View Rendering

- Render account partner name from the relevant pending or active `route_chain` hop.
- Render local partner name when `partner_id` is present.
- Render pickup location when `pickup_location_id` is present.
- For pickup delivery with no location, render the selected partner/account name as the pickup party.

Post-pickup actions are intentionally deferred to the action-button plan.
