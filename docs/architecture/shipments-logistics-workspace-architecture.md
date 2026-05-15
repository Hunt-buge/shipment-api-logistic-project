# Shipments Logistics Workspace Architecture

Status: active architecture direction for the logistics-account shipment workspace.

This document replaces the temporary brainstorm/audit notes for logistics shipment work queues. It defines the product contract and ownership boundaries. A separate implementation plan should break this into code slices.

## Purpose

The logistics workspace answers one question:

```text
What does this logistics account need to know or do with this shipment?
```

Raw shipment status is not enough. A status such as `in_transit` can mean a shipment is expected inbound, controlled at a facility, with a driver, on a carrier handoff, or close to customer delivery. The workspace is a backend-derived read model that turns shipment projection, route-chain custody, and next-action authority into operational buckets.

The workspace must be:

- stage-aware: rows are grouped by where the shipment is in the operational journey;
- action-aware: each row exposes the backend-owned next task when one exists;
- attention-aware: operational debt such as pending receipt can be highlighted without corrupting the stage bucket;
- mobile-ready and portal-capable: one semantic response supports mobile cards and portal tables;
- additive: future context can be added without dumping raw shipment documents.

## Ownership Model

The logistics workspace is a derived read model. It must not add persisted shipment queue fields.

Backend owns:

- queue membership;
- queue state;
- attention markers;
- task / next action;
- enabled / disabled reason;
- workspace and lifecycle labels;
- redaction and display-safe row shaping;
- counts and backend-provided filter metadata.

Clients own:

- tab layout;
- card/table presentation;
- chip styling;
- local loading/empty states;
- local sorting controls when sorting is client-only UI chrome.

Dynamic data stays data-owned:

- customer names;
- account/company/partner names;
- driver names visible to the active account;
- location names;
- city names;
- tracking IDs and package counts.

## Endpoint

Canonical V1 endpoint:

```text
GET /shipments/workspace/logistics
```

This endpoint belongs under the shipment router because the workspace is shipment-scoped. Do not introduce a top-level `/workspace/...` router for V1.

Future route family direction:

```text
GET /shipments/workspace/logistics
GET /shipments/workspace/customer
GET /shipments/workspace/driver
```

The existing driver endpoint can stay in place until a dedicated route cleanup pass:

```text
GET /shipments/driver-workspace
```

Route registration must place `/shipments/workspace/logistics` before `/:id` and `/:id/view` to avoid literal paths being captured as shipment IDs.

## Source Data

The V1 workspace must derive membership from existing facts:

- shipment projection: `current_status`, `current_holder`, `current_account_id`, `origin_account_id`, `last_event_at`;
- shipment route: `route_chain.hops[]` with typed account / partner / location hops;
- shipment shape: `delivery_type`, `collection_location_id`, `from_city_id`, `to_city_id`, `package_count`;
- event history where needed for completed/recent proof;
- existing next-action resolver for task/actionability.

No new persisted fields are needed for V1. Do not add fields such as:

```text
shipment.queue
shipment.queue_state
shipment.workspace_state
shipment.facility_role
shipment.incoming_state
```

## Scope And Visibility

The logistics workspace must use the same standing boundary as shipment list/detail visibility:

- origin account;
- current controlling account;
- non-cancelled account route-chain hop.

Do not widen visibility through `current_holder.account_id` alone. Holder display can explain who currently has custody, but holder account is not itself standing authority.

The workspace is logistics-account scoped. V1 should be admin/operations-first. Driver participation can be supported only where the existing authorization model and next-action resolver already allow it.

## Three Axes

The workspace separates three concepts that should not be collapsed.

### 1. Bucket

Bucket answers:

```text
Where is this shipment in the operational journey?
```

Buckets are stage groupings, not to-do lists.

### 2. Task

Task answers:

```text
What can or must this account do next?
```

Task comes from the existing `resolveShipmentNextAction` cascade. Do not build a parallel logistics task engine.

A row can be in `last_mile` while its task is still `receive_from_account`. That is correct when projection says the shipment reached customer-facing closeout but the account still owes receipt confirmation.

### 3. Attention

Attention answers:

```text
What operational debt or exception should be highlighted across buckets?
```

Attention is optional row metadata, not a top-level bucket in V1. It supports the "look, these were missed by you" feeling without lying about shipment stage.

Example:

```js
{
  bucket: { key: 'last_mile', label: 'Last Mile' },
  queue_state: { key: 'ready_for_collection', label: 'Ready for Collection' },
  attention: { key: 'receipt_pending', label: 'Receipt pending' },
  task: { key: 'receive_from_account', label: 'Confirm Receipt', enabled: true }
}
```

## Buckets

V1 top-level buckets:

```text
incoming
at_facility
on_route
last_mile
completed
```

Use `On Route`, not `With Driver`. The bucket is not every driver-held shipment; it is pre-last-mile operational movement in driver custody. Last-mile driver custody belongs in `last_mile`.

### Incoming

Meaning: shipments expected to arrive to this logistics account, whether or not receipt can be confirmed right now.

A shipment belongs in `incoming` when this account is an unfinished route participant and the shipment is not already in a later projected stage for this account.

Incoming membership must not require `receive_from_account` to be enabled. Actionability is exposed through `task`; membership is about operational awareness.

Useful queue states:

- `ready_to_receive`: this account can confirm receipt now;
- `on_the_way`: upstream movement is underway;
- `waiting_upstream`: an earlier holder/participant must move first.

### At Facility

Meaning: this logistics account controls the shipment and the shipment is account/location/facility-held, not driver-held, and not in customer-facing last mile.

Examples:

- shipment created by this logistics account and waiting for pickup;
- account-held shipment waiting for dispatch;
- location-held shipment waiting for next handoff;
- shipment controlled by this account after receipt, before final closeout.

### On Route

Meaning: this logistics account controls the shipment and one of its drivers has custody for pre-last-mile movement.

Examples:

- pickup run;
- inter-facility movement;
- handoff to another logistics account;
- partner dropoff;
- collection-location dropoff before the shipment becomes ready for customer collection.

`On Route` excludes customer-facing final closeout. If the shipment is `out_for_delivery`, it belongs in `last_mile`, even though a driver holds it.

### Last Mile

Meaning: customer-facing closeout stage.

Includes:

- `to_address` shipments at `out_for_delivery`;
- `collection_location` shipments at `ready_for_pickup` / display "Ready for Collection".

Collection-location is last mile once it is ready for recipient collection.

A row can be in `last_mile` while still showing `attention: receipt_pending` and `task: receive_from_account`. Projection owns the stage; next action owns the work debt.

### Completed

Meaning: recently delivered or collected shipments for proof and operational confidence.

Completed is read-only in V1. Use a bounded recent window and cap to protect high-volume accounts. The exact window/cap belongs in the implementation plan.

## Bucket Priority

Buckets should be mutually exclusive in V1.

Recommended classification order:

```text
1. completed
2. last_mile
3. incoming
4. at_facility
5. on_route
```

Interpretation:

- terminal/recent rows go to `completed`;
- customer-facing closeout wins over custody details;
- incoming wins only before this account is the active controlling stage;
- facility/on-route split by holder type after ownership/control is established.

If a row appears operationally important in another way, use `attention`, `queue_state`, or later filters instead of duplicating the row across buckets.

## Task Source

Tasks must come from the existing detail-view next-action cascade:

```text
resolveShipmentNextAction
```

Do not reuse the current driver workspace `buildWorkspaceTaskDescriptor` for logistics. It is driver-workspace-specific and only understands driver delivery/dropoff tasks. A logistics workspace needs the already-authoritative shipment action cascade.

Task shape should follow the existing next-action descriptor shape where possible:

```js
{
  key,
  label,
  endpoint,
  method,
  requires,
  enabled,
  disabled_reason
}
```

`task` may be `null` when no action applies.

## Response Shape

V1 response shape:

```js
{
  buckets: {
    incoming: [],
    at_facility: [],
    on_route: [],
    last_mile: [],
    completed: []
  },
  counts: {
    incoming: 0,
    at_facility: 0,
    on_route: 0,
    last_mile: 0,
    completed: 0
  }
}
```

V1 row shape:

```js
{
  id,
  tracking_id,
  package_count,
  bucket: { key, label },
  queue_state: { key, label },
  attention: null | { key, label },
  task: null | {
    key,
    label,
    endpoint,
    method,
    enabled,
    disabled_reason,
    requires
  },
  display: {
    customer,
    route,
    current_holder,
    next_target,
    driver,
    destination_city
  },
  timestamps: {
    created_at,
    last_event_at,
    queue_since
  }
}
```

Rows must be additive. Future fields may be added under semantic names such as:

```js
context: {
  route_position,
  queue_reason,
  handoff_partner,
  timing,
  cod,
  exceptions
}
```

Additive flexibility does not allow raw shipment documents, raw event rows, raw route-chain internals, or private IDs to leak into workspace rows.

## Display And Redaction

Rows must be display-safe. Do not copy the existing driver workspace row shape blindly because it exposes raw projection internals that are not appropriate for a broader logistics workspace.

Allowed row identifiers:

- shipment `id`;
- `tracking_id`;
- data-owned display IDs only when the contract explicitly requires them, such as city IDs for filters.

Do not emit raw internals by default:

- `current_account_id`;
- `origin_account_id`;
- raw `current_holder.account_id` / `location_id` / `user_id`;
- raw route-chain hops;
- raw sender/recipient objects;
- raw event rows;
- user IDs or account IDs inside display/context fields.

Use display-safe shapes:

```js
current_holder: { kind_key, label }
next_target: { kind_key, label } | null
driver: { label } | null
route: { from_city: { id, label }, to_city: { id, label } }
```

## Translation Ownership

Workspace queue labels, queue-state labels, attention labels, task labels, and disabled reasons are backend-owned lifecycle/workspace copy.

Required behavior:

- define/reuse keys in `messageKeys.shared.json`;
- resolve through `mapReadableMessage` on the backend;
- emit DisplayValue `{ key, label }` for queue, queue_state, attention, and status-like fields;
- do not ask portal or mobile to translate workspace lifecycle keys;
- do not title-case enum keys on clients.

Frontend-owned UI chrome remains in frontend catalogues:

- tab layout labels if they are purely local chrome;
- empty/loading states;
- sort labels;
- column headers;
- chip styling copy that is not a backend lifecycle/workspace concept.

Dynamic names remain data-owned and must not be catalogued.

## Filters And Counts

Counts are backend-owned and should represent full bucket totals inside the active account scope, not the count of items on a current page.

V1 can ship without rich filters if needed. Filters can be added later as backend-provided metadata:

```js
filters: {
  cities: [],
  drivers: []
}
```

City filters need a product decision before implementation:

- origin city;
- destination city;
- current facility city;
- all city axes with labels.

Driver filters should only expose drivers visible to the active logistics account.

## Mobile And Portal Consumption

The endpoint should be mobile-ready without being mobile-specific.

Mobile should be able to render:

- bucket tabs/counts;
- tracking ID;
- customer/display label;
- destination city;
- `queue_state.label`;
- `attention.label` when present;
- `task.label`, `enabled`, and `disabled_reason`.

Portal should be able to render the same rows in a richer table:

- buckets/counts;
- columns from `display`;
- task/action controls;
- later filters from backend metadata.

Clients must not re-derive queue membership from raw shipment status or route-chain fields once this endpoint exists.

## Non-Goals For V1

Do not include in V1 unless a separate implementation slice explicitly adds it:

- migrating `/shipments/driver-workspace`;
- customer workspace;
- top-level `/workspace/...` router;
- route-chain raw debug view;
- rich exception engine;
- driver run-state enrichment;
- advanced city/driver filters;
- overlapping buckets;
- persisted queue fields;
- frontend-owned lifecycle classification.

## Implementation Guardrails

- Register `/shipments/workspace/logistics` before `/:id` routes.
- Reuse route-chain custody helpers for standing, expected receiver, and route position. Do not hand-roll "first matching hop" logic that bypasses canonical ordering.
- Reuse `resolveShipmentNextAction` for task/actionability.
- Keep queue membership independent from actionability.
- Keep `receive_from_account` as task/attention when appropriate; do not force such rows into `incoming` if projection places them in `last_mile`.
- Keep queues as a read-model overlay; do not add statuses or mutate lifecycle process code.
- Add focused tests for visibility/redaction, bucket priority, incoming membership, last-mile receipt-pending cases, queue labels, and client-safe shape.

## Open Decisions For Implementation Plan

These are implementation-plan decisions, not architecture blockers:

1. Completed window and cap.
2. Exact V1 `queue_state` key set.
3. Exact V1 `attention` key set beyond `receipt_pending`.
4. Whether V1 ships filters or defers them.
5. Pagination strategy per bucket vs global page.
6. Admin/operations-only V1 vs including driver role in the same endpoint.
