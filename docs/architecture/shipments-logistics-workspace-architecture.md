# Shipments Logistics Workspace Architecture

Status: active architecture for the logistics-account shipment workspace. This document defines the product contract and ownership boundaries. The behavior it describes is implemented and backend-owned.

## Purpose

The logistics workspace answers one question:

```text
What does this logistics account need to know or do with this shipment?
```

Raw shipment status is not enough. A status such as `in_transit` can mean a shipment is expected inbound, controlled at a facility, with a driver, on a carrier handoff, or close to customer delivery. The workspace is a backend-derived read model that turns shipment projection, route-chain custody, and next-action authority into operational buckets.

The workspace is:

- stage-aware: rows are grouped by where the shipment is in the operational journey;
- action-aware: each row exposes the backend-owned next task when one exists;
- attention-aware: operational debt such as pending receipt is highlighted without corrupting the stage bucket;
- mobile-ready and portal-capable: one semantic response supports mobile cards and portal tables;
- a strict contract: the workspace grows only through explicit API/client contract changes — new row or envelope fields require backend formatter and client validator lockstep in the same release, and the endpoint never becomes a dump of raw shipment documents, events, route-chain internals, or private IDs.

## Runtime Implementation Status

`GET /shipments/workspace/logistics` is the current backend-owned logistics workspace read model. The read model, its row contract, bucket classification, queue states, attention, completed window/cap, redaction, and backend label resolution are implemented and test-backed; this document is the single source of truth for the contract.

Owning code and tests:

- route: `src/modules/shipments/shipments.routes.js`
- read model: `src/modules/shipments/workspace/shipments.workspace.logistics.js`
- task authority: `src/modules/shipments/lifecycle/shipments.service.lifecycle.next_action.js`
- endpoint/route/auth tests: `tests/shipments.logistics-workspace.endpoint-spec.test.js`
- read-model behavior tests: `tests/shipments.logistics-workspace.service.test.js`

## Ownership Model

The logistics workspace is a derived read model. It does not add persisted shipment queue fields, and it does not mutate lifecycle, events, or route_chain.

Backend owns:

- queue membership (bucket);
- queue state;
- attention markers;
- task / next action;
- enabled / disabled reason;
- workspace and lifecycle labels;
- redaction and display-safe row shaping;
- counts.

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

Canonical endpoint:

```text
GET /shipments/workspace/logistics
```

This endpoint belongs under the shipment router because the workspace is shipment-scoped. The route is registered before `/:id` so the literal path is not captured as a shipment ID.

The driver workspace endpoint remains separately registered:

```text
GET /shipments/driver-workspace
```

### Access

The route gate requires: authentication, account context, `logistics` account type, the `shipments.view` capability, and an `admin` or `operations` role. Drivers, customer accounts, and operator accounts are 403 at the gate.

The service re-checks these invariants fail-closed because it can be called directly: missing active account or user, a non-`logistics` or inactive account, or a role outside `{admin, operations}` is rejected before any data is read. Service-level rejection maps to `validation.shipment_logistics_workspace_not_eligible` or `validation.shipment_logistics_workspace_role_invalid` (403). The controller is a pass-through: it injects the active account, user, user roles, active membership, and locale, and does not classify rows or compute tasks.

## Source Data

The workspace derives membership from existing facts:

- shipment projection: `current_status`, `current_holder`, `current_account_id`, `origin_account_id`, `last_event_at`;
- shipment route: `route_chain.hops[]` with typed account / partner / location hops;
- shipment shape: `delivery_type`, `collection_location_id`, `from_city_id`, `to_city_id`, `package_count`;
- the existing next-action resolver for task/actionability.

No persisted queue fields exist or are added (no `shipment.queue`, `shipment.queue_state`, `shipment.workspace_state`, `shipment.facility_role`, or `shipment.incoming_state`).

## Scope And Visibility

The workspace uses the same standing boundary as shipment list/detail visibility, reused via the uncapped repository helper `shipmentsRepository.listAllShipmentsForVisibilityScope`, which runs the canonical `buildListQuery` standing:

- origin account;
- current controlling account;
- non-cancelled account route-chain hop.

`current_holder.account_id` is intentionally not a visibility source — holding custody is not standing. Client input cannot widen scope: the caller's active account id is the only visibility input (query parameters such as `visibility_account_id`, `account_id`, or `current_account_id` are not forwarded to the service).

The whole active-account scoped set is loaded so counts and the in-window completed total reflect every scoped shipment, not a paginated page.

## Three Axes

The workspace separates three concepts that must not be collapsed.

### 1. Bucket

Bucket answers: where is this shipment in the operational journey? Buckets are stage groupings, not to-do lists, and are mutually exclusive.

### 2. Task

Task answers: what can or must this account do next? Task comes from the existing `resolveShipmentNextAction` cascade. There is no parallel logistics task engine and no reuse of the driver workspace task vocabulary.

A row can be in `last_mile` while its task is still `receive_from_account`. That is correct when projection says the shipment reached customer-facing closeout but the account still owes receipt confirmation.

### 3. Attention

Attention answers: what operational debt should be highlighted across buckets? Attention is optional row metadata, not a top-level bucket. It supports the "these were missed by you" feeling without lying about shipment stage.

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

Top-level buckets (`BUCKET` in the read model):

```text
incoming
at_facility
on_route
last_mile
completed
```

`on_route` is pre-last-mile operational movement in driver custody, not every driver-held shipment. Last-mile driver custody belongs in `last_mile`.

Classification is mutually exclusive, in this priority order:

```text
1. completed       current_status === 'delivered'
2. last_mile       current_status === 'out_for_delivery' OR 'ready_for_collection'
3. incoming        not current controller, but an unfinished account route-chain hop
4. at_facility     current controller, holder is not a driver
5. on_route        current controller, holder is a driver
```

A shipment for which this account is neither the current controller nor an unfinished route participant (residual visibility only) is not surfaced as a workspace row.

### Incoming

Shipments expected to arrive to this account: this account has a pending or active account route-chain hop and is not the current controller. Incoming membership does not require `receive_from_account` to be enabled; actionability is exposed through `task`, membership is about operational awareness.

### At Facility

This account is the current controller and the holder is not a driver (account / location / facility / sender / recipient shape), pre-last-mile.

### On Route

This account is the current controller and a driver holds the shipment, pre-last-mile. `out_for_delivery` is `last_mile` even when a driver holds it.

### Last Mile

Customer-facing closeout: `current_status === 'out_for_delivery'` or `current_status === 'ready_for_collection'`. A `last_mile` row can still carry `attention: receipt_pending` and `task: receive_from_account` — projection owns the stage, the next-action resolver owns the work debt.

### Completed

Recently delivered shipments for proof and operational confidence. Completed is read-only (`task: null` unless the resolver legitimately yields one). It uses a 14-day window and a 50-row display cap:

- `LOGISTICS_WORKSPACE_COMPLETED_WINDOW_MS` = 14 days; terminal rows older than the window are excluded;
- `LOGISTICS_WORKSPACE_COMPLETED_LIMIT` = 50 rows displayed, sorted most-recent first;
- `counts.completed` is the in-window total before the cap, not the displayed row count.

## Queue State

`queue_state` (`QUEUE_STATE` in the read model) is a derived DisplayValue, not a shipment status:

```text
ready_to_receive
on_the_way
waiting_upstream
at_facility
on_route
out_for_delivery
ready_for_collection
completed
```

Resolution:

- `completed` bucket -> `completed`;
- `last_mile` bucket -> `out_for_delivery` or `ready_for_collection` from `current_status`;
- `incoming` bucket -> `ready_to_receive` (expected receiver or unconfirmed inbound receipt), else `waiting_upstream` (an earlier route participant is still unresolved), else `on_the_way`;
- `at_facility` bucket -> `at_facility`; `on_route` bucket -> `on_route`.

## Attention

`attention` (`ATTENTION` in the read model) has one key: `receipt_pending`. It is set when the active account has unconfirmed inbound receipt for the shipment, independent of the bucket the row lands in.

## Task Source

`task` is the descriptor returned by `resolveShipmentNextAction` (lifecycle next-action cascade), emitted verbatim or `null`. The workspace passes the active account, user, user roles, active membership, and locale through; it does not relabel, recompute, or add a workspace-local task. Driver workspace task descriptors and scanner-only descriptors (`take_custody`, `origin_last_mile_handoff`) never appear as a logistics task.

Descriptor shape:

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

## Response Shape

```js
{
  buckets: {
    incoming: [],
    at_facility: [],
    on_route: [],
    last_mile: [],
    completed: []
  },
  bucket_options: [
    { key: 'incoming', label: 'Incoming' },
    { key: 'at_facility', label: 'At facility' },
    { key: 'on_route', label: 'On route' },
    { key: 'last_mile', label: 'Last mile' },
    { key: 'completed', label: 'Completed' }
  ],
  counts: {
    incoming: 0,
    at_facility: 0,
    on_route: 0,
    last_mile: 0,
    completed: 0
  }
}
```

`bucket_options` is emitted for every bucket in canonical order, independent of whether the bucket has rows. Counts are full bucket totals inside the active account scope, not a page size. Non-completed buckets are not display-capped; every classified scoped row is counted and returned.

Row shape:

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
    requires,
    enabled,
    disabled_reason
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

The row shape is a strict API/client contract. Mobile validates every workspace row through exact-key allowlists and rejects any unknown key, so clients cannot safely ignore extra row fields. Adding a new semantic row field is a lockstep change: the backend formatter and the client validators must be updated together in the same release. Raw shipment documents, raw event rows, raw route-chain internals, and private IDs remain forbidden in workspace rows regardless.

## Display And Redaction

Rows are display-safe. The driver workspace row shape is not copied because it exposes raw projection internals.

Allowed identifiers: shipment `id`, `tracking_id`, and data-owned display IDs the contract explicitly requires (city IDs for client-side filters).

The row output does not contain:

- `current_account_id` or `origin_account_id`;
- raw `current_holder` (or its `account_id` / `location_id` / `user_id` / `partner_id`);
- raw `route_chain`;
- raw `sender` / `recipient` documents;
- raw event rows;
- user or account IDs inside display/context fields.

Display-safe shapes:

```js
current_holder: { kind_key, label }
next_target: { kind_key, label } | null
driver: { label } | null
route: { from_city: { id, label }, to_city: { id, label } }
```

`next_target` is currently always `null`: the next expected route receiver is an account id this read path does not populate, and emitting a raw account id is forbidden.

## Translation Ownership

Workspace bucket labels, queue-state labels, and attention labels are backend-owned workspace copy under the `messageKeys.shipmentWorkspace.*` family in `src/config/messageKeys.shared.json`, resolved through `mapReadableMessage` in `src/utils/responseMessages.js`. Each is emitted as a DisplayValue `{ key, label }`. Bucket tab labels come from envelope-level `bucket_options`; row-level `bucket` labels remain row metadata. Task labels and disabled reasons come from the next-action resolver descriptor and are emitted verbatim.

Clients render labels verbatim and may use `key` only for icons, branching, analytics, and tests. They must not title-case keys or translate workspace lifecycle keys. EN/AR resolution is test-backed (`tests/shipments.logistics-workspace.service.test.js`, `tests/shipments.logistics-workspace.endpoint-spec.test.js`).

Dynamic names (customer, account, partner, location, city) remain data-owned and are not catalogued. City labels follow locale by selecting the stored `name` / `name_ar`, not by translation.

## Mobile And Portal Consumption

Both portal and mobile consume the backend endpoint and do not re-derive queue membership, queue state, or labels from raw shipment status or route-chain fields.

- Portal: `src/features/shipments/lib/logistics-workspace.ts`, `src/features/shipments/components/LogisticsWorkspaceView.tsx`.
- Mobile: `src/features/shipments/workspace/lib/getLogisticsWorkspace.api.ts`, `src/features/shipments/workspace/lib/logisticsWorkspace.types.ts`, `src/features/shipments/workspace/components/LogisticsWorkspaceView.tsx`.

Clients render bucket tabs/counts, row display fields, `queue_state.label`, `attention.label` when present, and the `task` descriptor verbatim.

## Non-Goals

Out of scope for this workspace surface:

- migrating `/shipments/driver-workspace`;
- customer workspace;
- a top-level `/workspace/...` router;
- a route-chain raw debug view;
- a rich exception engine;
- driver run-state enrichment;
- advanced city/driver filters;
- overlapping buckets;
- persisted queue fields;
- frontend-owned lifecycle classification.

## Guardrails

- `/shipments/workspace/logistics` stays registered before `/:id`.
- Visibility stays the canonical `buildListQuery` standing; `current_holder.account_id` is never standing.
- Task/actionability stays sourced from `resolveShipmentNextAction`; queue membership stays independent from actionability.
- The workspace stays a read-model overlay: no statuses added, no lifecycle/event/route_chain mutation, no persisted queue fields.
- Buckets stay mutually exclusive.
- Tests cover visibility/redaction, bucket priority, incoming membership, last-mile receipt-pending cases, EN/AR labels, completed window/cap/counts, and client-safe shape.
