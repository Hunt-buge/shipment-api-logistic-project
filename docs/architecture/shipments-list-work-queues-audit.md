# Shipments List Work Queues Audit

Status: rough code-backed audit note for the brainstorm in `shipments-list-work-queues-brainstorm.md`.

## Executive Verdict

The work-queues idea needs backend development, but it should be a derived read model. It should not change persisted shipment data in the first implementation pass.

Most queue membership can be derived from existing data:

- shipment projection: `current_status`, `current_holder`, `current_account_id`, `last_event_at`;
- route chain: `route_chain.hops[]` with typed account / location / partner hops;
- shipment fields: `delivery_type`, `collection_location_id`, cities, sender, recipient, package count;
- events: completed proof and handoff / receipt history;
- delivery runs: active run state for driver-held work;
- existing next-action / workspace task descriptors.

## Current Backend Truth

### Generic Shipment List

`shipments.service.read.js` exposes `listShipments(...)` as a generic account-standing scoped list. It accepts filters such as status, origin/current account, holder type, holder account/location/user, cities, assignment state, and search.

This endpoint is not currently a work-queue read model. It is closer to a searchable shipment inventory.

### Driver Workspace

`lifecycle/shipments.service.lifecycle.workspace.js` already proves the right architectural pattern:

- backend-owned read model;
- response buckets, not persisted bucket fields;
- per-row `task` with backend-owned label / enabled / disabled reason;
- completed bucket derived from shipment events;
- no lifecycle mutation.

Current driver workspace buckets are driver-specific:

- `in_custody`
- `on_route`
- `completed`

This is narrower than the logistics-account work queues in the brainstorm.

### Existing Shipment Data Is Sufficient For V1

Current shipment schema already carries the important state needed to derive queues:

- `current_status`
- `current_holder`
- `current_account_id`
- `origin_account_id`
- `route_chain.hops[]`
- `collection_location_id`
- `from_city_id`
- `to_city_id`
- `package_count`
- `last_event_at`

No new persisted shipment field is obviously required for V1.

## Queue Derivation Notes

### Incoming

Incoming should mean expected to arrive to this logistics account, not necessarily actionable.

Membership rule direction:

- Include shipments where the active logistics account appears ahead in `route_chain.hops[]` and that account leg is not completed.
- Include both immediate next-hop and future-hop shipments.
- Do not require `receive_from_account` / confirm-receipt action to be currently enabled.

Row actionability should be separate:

- `task` / `next_action` says whether receipt or another action is currently available.
- Incoming row state can distinguish `ready_to_receive`, `on_the_way`, or `waiting_upstream`.

This distinction prevents Incoming from becoming too narrow to plan volume.

### At Facility

Membership rule direction:

- Include shipments where the active logistics account currently controls the shipment and holder is account/location rather than driver.
- Include logistics-origin shipments waiting for first movement.

Derived fields likely needed:

- facility role: `starting_here`, `passing_through`, `final_facility`;
- next hop / next target;
- age in custody from last event or relevant receipt event.

### With Driver

Membership rule direction:

- Include shipments where `current_holder.holder_type === 'driver'` and the driver belongs to the active logistics account.

Current driver workspace already handles the driver-specific version. Account-level logistics workspace may need to list all drivers under the account, not only the authenticated driver's own shipments.

### Last Mile

Membership rule direction:

- Include shipments in customer-facing closeout states.
- `out_for_delivery` applies to recipient delivery.
- `ready_for_collection` applies to `collection_location` shipments.

Open decision:

- If a shipment is both driver-held and last-mile, decide whether it appears in `With Driver`, `Last Mile`, or both via counts/filters.

### Completed

Membership rule direction:

- Use event-backed proof, like the existing driver workspace completed bucket.
- Decide whether V1 is account-level, driver-level, or role-dependent.

## Likely API Shape

A dedicated shipment workspace endpoint is cleaner than overloading generic `GET /shipments`:

```text
GET /shipments/workspace/logistics
```

Rows should carry derived response fields, not persisted fields:

```js
{
  id,
  tracking_id,
  queue: { key, label },
  queue_state: { key, label },
  task: { key, label, enabled, disabled_reason },
  display: {
    customer,
    current_holder,
    next_hop,
    destination_city,
    driver_name,
    facility_role
  }
}
```

## Data Ownership And Translation

Backend should own:

- queue labels;
- queue state labels;
- task labels;
- disabled reasons;
- lifecycle / workspace status labels.

Dynamic names should remain data-owned:

- customer names;
- account names;
- driver names visible to the active account;
- location names;
- city names.

Frontend should own only UI chrome:

- tab component styling;
- local empty-state shell if not backend-provided;
- layout labels that are not lifecycle/workspace concepts.

## What Not To Do

Do not add persisted fields such as:

- `shipment.queue`
- `shipment.queue_state`
- `shipment.facility_role`
- `shipment.incoming_state`

Do not make portal/mobile infer queue membership from raw `current_status` and route-chain fields if the backend can own the derived classification.

Do not turn this into a new lifecycle state machine. Queues are read-side grouping, not process state.

Do not make `Incoming` mean only `can_confirm_receipt_now`; that loses planning value.

## Recommended Next Step

Use the focused audit as the stronger implementation source of truth, then fold the best points from this rough audit and the focused audit into a final architecture / implementation plan.

Before implementation, lock:

- exact endpoint name;
- queue membership rules;
- row shape;
- visibility rules by account type / role;
- whether `Last Mile` can overlap with `With Driver`;
- whether `Completed` is account-level or driver-level in V1;
- focused tests using practical flows.
