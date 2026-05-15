# Shipments Logistics Workspace Focused Audit

Status: focused architecture audit. Code-backed. Not yet canonical architecture. No runtime/test code was changed to produce this.

Scope note: this is a fresh audit from the brainstorm + current repo truth. Any prior `shipments-list-work-queues-audit.md` was deliberately not read and is not built upon.

Repo git state at audit time (`feature/smart-timeline-slice-1`): dirty Smart Timeline files are present and were NOT touched —
`src/config/messageKeys.shared.json`, `src/modules/shipments/shipments.controller.js`, `src/modules/shipments/shipments.service.read.js`, `src/modules/shipments/shipments.service.timeline.js`, `src/utils/responseMessages.js`, plus four `tests/*` files (modified), and the untracked `docs/architecture/shipments-list-work-queues-brainstorm.md`. This audit added exactly one new file: this document.

---

## Executive Verdict

**Proceed, with a scoped first slice.** The brainstorm is implementable as a backend-owned **derived read model**. No new persisted shipment fields are required for the five top-level queues. Every queue boundary the brainstorm proposes can be computed from data already on the shipment projection (`current_status`, `current_holder`, `current_account_id`, `origin_account_id`, `route_chain.hops[]`, `collection_location_id`, `delivery_type`, `last_event_at`, `from_city_id`, `to_city_id`) plus the existing pure route-chain custody predicates in `src/modules/shipments/route_chain/shipments.route_chain.custody.js` and the eligibility predicates in `src/modules/shipments/lifecycle/shipments.service.lifecycle.eligibility.js`.

The one genuinely ambiguous area is **`Incoming` row sub-state** (`ready_to_receive` vs `on_the_way` vs `waiting_upstream`, and `next_hop` vs `future_hop`). The data needed to distinguish these *exists* in `route_chain.hops[]` + `current_holder`, but the brainstorm's open product question about whether these are row states, chips, or both is a real product decision, not a missing-data problem. Recommendation: ship `Incoming` membership + a coarse derivable `queue_state` in slice 1, defer the fine-grained `next_hop`/`future_hop` chip to a later slice.

The driver-custody-specific task classifier in `shipments.service.lifecycle.workspace.js` (`classifyDriverWorkspaceTask`, `buildWorkspaceTaskDescriptor`) is **too driver-specific to reuse directly** for a logistics (admin/operations) workspace. The correct task source for the logistics workspace is the existing detail-view cascade `resolveShipmentNextAction` (`shipments.service.lifecycle.next_action.js`), which is already account/role-aware and already emits an `{ key, label, enabled, disabled_reason }`-shaped descriptor.

---

## Current Truth Map

### Generic list — `GET /shipments`

- Route: `shipments.routes.js:879-887`. Auth: `authMiddleware` + `requireAccountContext` + `requireCapability('shipments.view')` + `listShipmentsValidation`. Drivers are excluded by the `shipments.view` capability gate (documented at `shipments.routes.js:808-810`).
- Controller: `listShipments` in `shipments.controller.js:1342-1401`. It strips any client `visibility_account_id` and injects `req.account._id` (`:1348-1352`) — the client never controls list scope.
- Service: `listShipments` in `shipments.service.read.js:345-410`. Refuses to run without `visibility_account_id` (`:368-370`). Passes a flat filter bag through to the repository. Returns `{ items, pagination }`.
- Repository: `listShipments` + `buildListQuery` in `shipments.repository.js:89-211`. Visibility `$or` is hard-coded to **origin_account_id / current_account_id / non-cancelled `account` route_chain hop** (`:162-173`). `current_holder.account_id` is explicitly NOT a visibility source (`:152-161` comment). Search (`q`) is combined via `$and` so it cannot widen scope (`:175-184`). Sort is `created_at: -1`, paginated (`:191-208`). City + holder refs are populated for display (`:196-206`).
- Output row shape: `shipments.controller.js:1357-1395` — flat fields: `id, tracking_id, package_count, current_status, current_holder{...display_name}, active_assignment, fulfillment_type, origin_account_id, current_account_id, route_chain, collection_location_id, status_reason_code, last_event_at, sender, recipient, from_city, to_city, created_at`. No queues, no task, no counts. The portal buckets by raw status client-side.

### Driver workspace — `GET /shipments/driver-workspace`

- Route: `shipments.routes.js:844-850`. Driver role only (`requireAccountRoles(['driver'])`). Registered before `/:id` so the literal path is not captured (`:838-839` comment).
- Service: `getDriverWorkspace` in `shipments.service.lifecycle.workspace.js:331-397`. Strictly read-only (file header `:1-28`). Eligibility: active account, active membership role must be `driver`, and `hasActiveDriverRoleInAccount` (`:345-354`). Loads the driver's live delivery run (`:363-369`), the held shipments via `listDriverWorkspaceShipments` (`:371`), and a recent-completed bucket from events (`:382-387`). Buckets are `in_custody` / `on_route` (split purely by whether a live run exists, `:389-391`) + `completed`.
- Repository feeder: `listDriverWorkspaceShipments` in `shipments.repository.js:348-359` — scoped to `current_status ∈ {in_transit, out_for_delivery}`, `current_account_id === account`, `current_holder.holder_type === 'driver'`, `current_holder.user_id === driver`. Terminal/created shipments excluded at the DB layer (`:341-347` comment).
- Completed bucket: `collectDriverWorkspaceCompletedBucket` (`:271-325`) is event-driven via `shipmentEventsRepository.findRecentDriverCompletedShipmentIds`, windowed to 7 days and capped at 50 (`:268-269`). Re-confirms the driver is no longer the current holder (`:296-303`).
- Row shapes: `formatDriverWorkspaceShipment` (`:202-225`) and `formatDriverWorkspaceCompletedShipment` (`:227-250`). Note they currently **dump raw projection internals** (`current_holder`, `current_account_id`, `origin_account_id`, raw `sender`/`recipient`) alongside a `display{}` block. The logistics workspace must NOT copy that — the brainstorm guardrail (no raw docs / private IDs) is stricter than the current driver workspace.
- Task descriptor: `buildWorkspaceTaskDescriptor` (`:71-128`) only ever emits `deliver` or `drop_off` (`classifyDriverWorkspaceTask` `:57-63`). It is hard-coded to the driver custody model (delivery run gating, `out_for_delivery` state). Labels resolve through `mapReadableMessage(messageKeys.shipmentWorkspace.*)` (`messageKeys.shared.json:418-423`).

### Detail-view next_action cascade — reusable authority

- `resolveShipmentNextAction` in `shipments.service.lifecycle.next_action.js:94-174`. Account- and role-aware, single descriptor, fixed 10-step cascade. Descriptor shape is `{ key, label, endpoint, method, requires[], enabled, disabled_reason }` (`withAvailabilityDefaults` `:44-53`). Labels all resolve through `mapReadableMessage(messageKeys.shipmentAction.*)`. This is the correct task/actionability source for a logistics (admin/ops/driver) workspace — it is already the authority the portal Detail page renders (`shipments.controller.js:1118-1148`).

### Route-chain custody predicates — reusable, pure

- `shipments.route_chain.custody.js` is pure (no I/O), exports `hasShipmentStanding` (`:150-156`), `hasShipmentCurrentControl` (`:174-178`), `getExpectedRouteReceiverAccountId` (`:186-201`), `isExpectedRouteReceiver` (`:203-208`), `hasAcceptedCustodyHistory` (`:678-692`), `isFinalAccountReceiverByRouteChain` (`:711-754`), `getRouteChainHops` (`:95-98`). These are exactly the building blocks for queue derivation.

### Consumers

- **Mobile** consumes `GET /shipments/driver-workspace` via `getDriverWorkspace.api.ts` and types in `shanoo-mobile/src/features/shipments/workspace/lib/driverWorkspace.types.ts:89-210`. Response is validated with a strict `isDriverWorkspaceResponse` guard expecting `{ active_run, buckets:{ in_custody, on_route, completed } }` and a per-row `task:{ type,label,enabled,disabled_reason }` + `display:{ customer, destination_city, drop_off_target }`. Mobile already has a `WorkspaceShipmentCard` component shape. The mobile guard expects `task.type` (a key) — consistent with Translation Law 4 (clients may use `key` for branching only).
- **Portal** consumes `GET /shipments` via `ShipmentsListView.tsx:235` and buckets client-side using `TAB_STATUS_MAP` in `shipment-ui.ts:113-119` (raw status → product tab). This is the exact frontend-inference-of-lifecycle the brainstorm guardrail wants to move into the backend.
- No existing `/shipments/workspace/logistics` or `/shipments/logistics-workspace` consumer exists in either repo. Greenfield for that surface.

---

## Endpoint Recommendation

| Option | Repo fit | Route consistency | Future cleanup | Client impact |
|---|---|---|---|---|
| `/shipments/workspace/logistics` | Strong. `/shipments` is already the shipment-scoped router (`shipments.routes.js`). Adds a `workspace/*` sub-family. | Best. Creates a clean future family `/shipments/workspace/{driver,logistics,customer}` the brainstorm wants. Driver stays at the legacy `/shipments/driver-workspace` until a deliberate cleanup pass. | Cleanest. New family is the cleanup target; legacy `/shipments/driver-workspace` is migrated into it later, not now. | Greenfield. No client breakage. Must be registered BEFORE `/:id` (same hazard already handled for `/driver-workspace` at `shipments.routes.js:838-839`). |
| `/shipments/logistics-workspace` | OK. Mirrors the existing `/shipments/driver-workspace` literal. | Weaker. Perpetuates the flat `*-workspace` literal pattern the brainstorm explicitly wants to evolve away from. | Worse. Two competing conventions (`driver-workspace` flat vs `workspace/logistics` nested) with no clear migration target. | Greenfield. |
| `/workspace/logistics` | Poor. Introduces a new top-level router/module. The brainstorm explicitly does not want to claim an app-wide `/workspace/...` surface yet. | N/A — new surface. | Premature abstraction; rejected by brainstorm and Implementation Law 5 (no convenience layering). | Greenfield but larger blast radius (new module/router wiring). |
| keep extending `/shipments/driver-workspace` | Wrong. It is driver-role-gated (`requireAccountRoles(['driver'])`, `shipments.routes.js:848`) and its service throws for non-driver roles (`workspace.js:345-354`). Logistics workspace is admin/operations-first. | N/A | N/A | Would force role-gate widening and a semantic overload of a driver endpoint — rejected. |

**Recommendation: `GET /shipments/workspace/logistics`.** It fits the existing shipment-scoped router, establishes the `workspace/*` family the brainstorm wants without claiming an app-wide surface, keeps the driver endpoint untouched (brainstorm decision respected), and has zero client breakage. Register the literal route before `/:id` to avoid the id-capture hazard already documented for `/driver-workspace`. Role gate should be `requireAccountRoles(['admin', 'operations', 'driver'])` and account-standing-scoped exactly like `GET /shipments` (origin / current / non-cancelled account hop) — never `current_holder.account_id`.

---

## Queue Derivation Matrix

All queues are derived inside the logistics-account standing scope (same visibility `$or` as `buildListQuery`, `shipments.repository.js:162-173`). "Active logistics account" below = `req.account._id`.

| Queue | Intended meaning | Derivable from | Missing/ambiguous facts | Task/actionability source | Persistence needed? |
|---|---|---|---|---|---|
| **incoming** | Expected to arrive to this account; this account is ahead in the route and has not finished its leg, whether or not receivable now. | `route_chain.hops[]` where a non-cancelled `account` hop matches this account with status `pending` (future leg) OR `active` with `received_at == null` (reported-to-us, not yet confirmed). Helpers: `getExpectedRouteReceiverAccountId` (`custody.js:186-201`), `findHopForAccount` (`:109-118`), `hasUnconfirmedInboundReceipt` (`:643-654`). Membership must NOT require current-receipt actionability (brainstorm decision). | Sub-state granularity (`ready_to_receive` vs `on_the_way` vs `waiting_upstream`; `next_hop` vs `future_hop`) is a **product decision**, not missing data — see "Incoming distinction" below. | `resolveShipmentNextAction` (will yield `receive_from_account` only when actually receivable; otherwise the row is membership-only with a non-actionable `queue_state`). | **No.** |
| **at_facility** | Account controls the shipment and it is NOT with a driver. | `current_account_id === account` AND `current_holder.holder_type ∈ {account, location}` (or shipment created by this account and pre-movement: `current_status === 'created'` and `origin_account_id === account`). `current_account_id` index exists (`shipments.model.js:482`). | "Starting here / passing through / final facility" chips need route-position classification — derivable from `route_chain.hops[]` index vs `isFinalAccountReceiverByRouteChain` (`custody.js:711-754`), but defer chips to a later slice (brainstorm marks them sub-filters, not tabs). | `resolveShipmentNextAction` (yields `dispatch_to_driver`, `transfer_to_account`, `transfer_to_partner`, `transfer_to_location`, `confirm_collection`, `pickup`). | **No.** |
| **with_driver** | In custody of one of this account's drivers. | `current_account_id === account` AND `current_holder.holder_type === 'driver'`. Same predicate the driver workspace + `listDriverWorkspaceShipments` already use (`shipments.repository.js:348-359`), minus the single-driver scoping. Index `current_holder` exists. | Run status / "active run state" is per-driver delivery-run data (`delivery_runs`), an extra lookup. Defer run-state enrichment; membership itself needs no run lookup. | `resolveShipmentNextAction` for admin/ops view; driver-self rows would still resolve their own descriptor. | **No.** |
| **last_mile** | Customer-facing closeout stage (out for delivery / ready for collection). | `current_status === 'out_for_delivery'` (to_address) OR `current_status === 'ready_for_pickup'` (collection_location), within account standing. Statuses are canonical (`shipments.lifecycle.constants.js:24-35`). | Open product question (brainstorm): does a driver-held OFD shipment live in `with_driver`, `last_mile`, or both? Membership overlap rule is a **product decision**. Recommend: primary bucket by custody (`with_driver` wins when holder is a driver), surface `last_mile` count/filter — matches brainstorm's leaning. | `resolveShipmentNextAction` (yields `confirm_delivery` / `confirm_collection`, with the driver run-gate `disabled_reason` already modeled at `next_action.js:464-538`). | **No.** |
| **completed** | Recently delivered/collected by this account or its drivers; read-only proof. | Either `current_status === 'delivered'` within a recency window, OR (more precise, matches driver workspace) event-driven via `shipmentEventsRepository.findRecent*` with a retention window + cap, mirroring `collectDriverWorkspaceCompletedBucket` (`workspace.js:268-325`). | Open product question (brainstorm): account-level vs driver-level recent work vs role-dependent. Recommend account-level recent `delivered` with a bounded window + cap to protect high-throughput accounts (same rationale as `workspace.js:266-269`). | None (read-only; no task). | **No.** |

Conclusion: **every queue is derivable with zero new persisted shipment fields.** Membership rules compose existing pure custody predicates and projection fields. This satisfies the brainstorm's "derived read model" guardrail and Implementation Law 5 (no authority moved down) and the no-new-fields rule.

---

## Incoming Distinction (deep dive — question C)

The brainstorm's hardest queue. Required: include shipments where the active logistics account is a *future* route participant; do NOT require current receipt actionability.

What existing data supports:

- **Membership** (account is ahead in route, leg not finished): a non-cancelled `account`-typed `route_chain` hop matching this account whose status is `pending` (future leg) or `active` with `received_at == null` (reported to us, not yet confirmed). Building blocks: `getRouteChainHops` + `isAccountHop` filter, `findHopForAccount` (`custody.js:109-118`), and the standing predicate `hasShipmentStanding` (`:150-156`) to stay inside scope. This is fully derivable and needs no actionability.
- **`ready_to_receive`**: `isReceiveFromAccountEligible(shipment, account)` is true (`eligibility.js:181-204`) — i.e. there is an unconfirmed inbound transfer to us (Path A) or we are the first pending hop with no active hop (Path B). Fully derivable.
- **`on_the_way` vs `waiting_upstream`**: distinguishable from `current_holder` + the position of the currently-active hop relative to our hop's `index`:
  - If some *other* hop is `active`/holder is in motion (driver/partner/location) and our hop is `pending` strictly after it → "on the way / upstream is moving".
  - If the route is stalled at an earlier `active`+`received_at==null` account hop → "waiting for upstream handoff".
  - All inputs (`route_chain.hops[].status`, `.received_at`, `.index`, `current_holder.holder_type`) are present on the projection. `getExpectedRouteReceiverAccountId` (`:186-201`) already encodes the "next by stable index" rule the helper-integrity law (Implementation Law 8) requires — reuse it, do not re-implement "first match".
- **`next_hop` vs `future_hop`**: `next_hop` ⇔ `getExpectedRouteReceiverAccountId(shipment) === String(account._id)` (`custody.js:186-208`). `future_hop` ⇔ this account has a pending account hop but is not the expected receiver. Fully derivable, single existing helper.

**Verdict on C:** the distinctions are *derivable from existing route-chain/status/current-holder data*. There is no missing persisted fact. What is genuinely open is the **product packaging** (row state vs chip vs both) — brainstorm's own open question, requiring product input, not schema change.

**`next_action` reuse for actionability:** `resolveShipmentNextAction` is safe to reuse as the task/actionability source for `Incoming`. It already gates `receive_from_account` correctly (`next_action.js:230-241` → `isReceiveFromAccountEligible`) and returns `null` when the account cannot act yet — which is exactly the brainstorm's "queue membership without actionability" model. The logistics workspace does **not** need its own task descriptor; it needs the existing cascade plus a backend-derived `queue_state` (membership-level, non-actionable) field. Do **not** reuse the driver workspace's `buildWorkspaceTaskDescriptor` — it only knows `deliver`/`drop_off` and is delivery-run-coupled (`workspace.js:57-128`), wrong for admin/ops logistics tasks.

---

## Response Shape Recommendation

Backend-owned, semantic, mobile-ready and portal-capable. Aligns with the brainstorm shape and rejects mobile-only fields.

```jsonc
{
  "buckets": {
    "incoming":   [ /* row */ ],
    "at_facility":[ /* row */ ],
    "with_driver":[ /* row */ ],
    "last_mile":  [ /* row */ ],
    "completed":  [ /* row */ ]
  },
  "counts": {
    "incoming": 12, "at_facility": 8, "with_driver": 5,
    "last_mile": 4, "completed": 20
  },
  "filters": {
    "cities":  [ { "id": "...", "label": "..." } ],   // data-owned names
    "drivers": [ { "id": "...", "label": "..." } ]     // data-owned names
  }
}
```

Row shape (stable core + additive `context`, no card-specific fields):

```jsonc
{
  "id": "...",
  "tracking_id": "...",
  "package_count": 3,
  "queue_state": { "key": "on_the_way", "label": "..." },     // DisplayValue, backend-owned
  "task": {                                                    // from resolveShipmentNextAction
    "key": "receive_from_account",
    "label": "...",
    "enabled": false,
    "disabled_reason": "..." | null,
    "endpoint": "/shipments/<id>/actions/receive-from-account",
    "method": "POST",
    "requires": []
  } | null,
  "display": {
    "customer": { "label": "...", "kind": "business|person|null" },
    "route": { "from_city": { "id","label" }, "to_city": { "id","label" } },
    "current_holder": { "kind_key": "driver|account|location|partner", "label": "..." },
    "next_target": { "kind_key": "account|partner|collection_location|null", "label": "..." },
    "driver": { "label": "..." } | null,
    "destination_city": { "id","label" } | null,
    "facility_role": { "key": "starting|passing_through|final|null", "label": "..." }
  },
  "timestamps": { "created_at": "...", "last_event_at": "...", "queue_since": "..." },
  "context": { /* additive, named-by-meaning, optional: route_position, queue_reason, cod, exceptions */ }
}
```

Notes:

- **Mobile:** renders a subset (tracking, customer, `queue_state.label`, `task.label`+`enabled`, destination city). Mobile's existing `WorkspaceShipment` guard pattern (`driverWorkspace.types.ts:165-172`) maps cleanly; the logistics types would be a sibling, not a reuse, because the row contract differs (DisplayValue `queue_state`, `next_action`-shaped `task`).
- **Portal:** renders more columns + uses `counts`, `filters.cities`, `filters.drivers`, and `context`. Replaces the client-side `TAB_STATUS_MAP` bucketing in `shipment-ui.ts:113-119` with backend `buckets`/`counts`.
- **Redaction:** rows expose only display-safe values. Do NOT copy the driver workspace's habit of returning raw `current_account_id` / `origin_account_id` / raw `sender` / `recipient` (`workspace.js:202-250`). `id` and `tracking_id` are the only identifiers; `current_holder.account_id` and raw route-chain internals are never emitted (brainstorm guardrail + Implementation Law 3).
- **`queue_state` and `task` are DisplayValue `{ key, label }`** per Translation Law 3/4.

---

## Translation And Data Ownership

Applying `implementation-laws.md` §2–§4.

| Text | Owner | Mechanism |
|---|---|---|
| Queue labels ("Incoming", "At Facility", "With Driver", "Last Mile", "Completed") | **Backend** — these are backend-owned workspace concepts (Law §3 row 1). New keys under `messageKeys.shared.json` (e.g. `shipmentWorkspace.queue.*`), resolved via `mapReadableMessage`, emitted as DisplayValue. Mobile/portal must NOT title-case `with_driver`. |
| Queue state labels (`ready_to_receive`, `on_the_way`, `waiting_upstream`, `next_hop`/`future_hop`) | **Backend** — workspace lifecycle state. New `shipmentWorkspace.state.*` keys + `mapReadableMessage`. DisplayValue. |
| Task labels | **Backend** — already owned. Reuse `resolveShipmentNextAction` which resolves through `messageKeys.shipmentAction.*` (`next_action.js` throughout). Do NOT add a parallel task vocabulary (Implementation Law 9 — no duplicate contract vocabulary). |
| Disabled reasons | **Backend** — already owned via the cascade's `disabled_reason` (`next_action.js:507-534`) and `messageKeys.validation.shipmentConfirmDeliveryRunRequired`. Reuse, do not duplicate. |
| City / account / driver / location / customer names | **Data** — pass through from records. Cities via locale-selected `name`/`name_ar` as the existing helpers do (`workspace.js:143-149`). Driver/account/location names via the existing data-owned resolvers (`resolveHolderDisplayName` `shipments.service.read.js:277-343`). Never catalogued. |
| Tab chrome, sort UI, chip styling, empty/loading states, column headers | **Frontend** — UI chrome (Law §3 row 4). Portal/mobile i18n catalogues. |

No frontend translation of any backend lifecycle/workspace key is permitted. The portal's current client-side status→tab mapping (`shipment-ui.ts`) is acceptable as *tab chrome* only because raw status is a `key`; once the backend owns `buckets`, the portal should consume backend membership rather than re-derive it (brainstorm guardrail + Law §3 row 1).

---

## Risks / No-Fuckery Checks

1. **Copying driver-workspace raw-dump row shape.** `formatDriverWorkspaceShipment` (`workspace.js:202-225`) leaks `current_account_id`, `origin_account_id`, raw `current_holder`, raw `sender`/`recipient`. Reusing it verbatim violates the brainstorm guardrail and Implementation Law 3. The logistics row must be a fresh redacted projection.
2. **Re-deriving queue membership in the frontend.** Portal already does status→tab bucketing client-side (`shipment-ui.ts:113-119`). Shipping the endpoint without moving membership to the backend would entrench frontend lifecycle inference (brainstorm guardrail + Law §3).
3. **Inventing a parallel task descriptor.** A second `classify*`/`buildTaskDescriptor` for logistics would duplicate `resolveShipmentNextAction` vocabulary — Implementation Law 9 violation. Reuse the cascade.
4. **"First matching hop" shortcuts.** Any custom Incoming/route-position logic must go through `getExpectedRouteReceiverAccountId` / `isFinalAccountReceiverByRouteChain`, which already enforce stable-index "next" semantics (Implementation Law 8). Hand-rolled `hops.find(...)` for "next hop" is a finding.
5. **Turning queues into statuses.** Queues are a read-model overlay. They must not become new `SHIPMENT_STATUSES` entries (`shipments.lifecycle.constants.js:24-35`) and must not be persisted. The repository visibility `$or` must remain unchanged (no widening to `current_holder.account_id`).
6. **Route registration order.** A `/shipments/workspace/logistics` literal registered after `/:id` would be captured as an id (same hazard handled at `shipments.routes.js:838-839` for `/driver-workspace`). Register before `/:id` and `/:id/view`.
7. **Role-gate / scope drift.** Logistics workspace must use the same account-standing scope as `GET /shipments` (origin/current/non-cancelled account hop), never `current_holder.account_id` — otherwise a holding-but-no-standing account sees shipments it cannot in the list (scope-consistency invariant, `shipments.repository.js:152-173`).
8. **Mixing with Smart Timeline.** Dirty Slice 1 files are on this branch. The audit must not introduce `operations_timeline` or touch timeline code; this is an independent read model.
9. **Counts vs pagination.** `counts` must reflect full per-queue totals within scope, not page size. The generic list uses `countDocuments` (`shipments.repository.js:207`); the workspace needs per-bucket counts — design the repository query to count per bucket, not infer counts from a paginated slice.
10. **`Incoming` over-claiming actionability.** Membership must be independent of `isReceiveFromAccountEligible`. Gating membership on actionability would drop "on the way / waiting upstream" shipments — directly contradicting the brainstorm's core `Incoming` decision.

---

## Suggested Implementation Slices

1. **Backend architecture finalization (this doc + product answers).** Resolve the 4 open product questions below. No code.
2. **Backend `GET /shipments/workspace/logistics` — membership + counts + redacted rows + reused `next_action` task.** New service module (sibling to driver workspace, not a fork), new route registered before `/:id`, new `shipmentWorkspace.queue.*` / `shipmentWorkspace.state.*` message keys + responseMessages EN/AR. Coarse `queue_state` only. Per-bucket counts. Backend tests proving membership rules, scope = standing (not holder), redaction, and EN/AR label resolution.
3. **Mobile consumption.** New `logisticsWorkspace.types.ts` + API client + strict response guard (sibling to `driverWorkspace.types.ts`, not shared). Cards render `queue_state.label` / `task` verbatim.
4. **Portal consumption.** Replace client-side `TAB_STATUS_MAP` bucketing with backend `buckets`/`counts`; add city/driver filters from `filters`.
5. **Later slice — Incoming fine-grained sub-state (`next_hop`/`future_hop`), facility-role chips, run-state enrichment, route cleanup migrating `/shipments/driver-workspace` into the `/shipments/workspace/*` family.** Driver workspace renaming is explicitly out of scope until this slice (brainstorm decision).

---

## Open Decisions

Genuine product/architecture decisions (NOT data gaps):

1. **Last Mile vs With Driver overlap:** does a driver-held `out_for_delivery` shipment live in `with_driver`, `last_mile`, or both (membership in one, count/filter in the other)? Audit recommendation: primary = `with_driver` when holder is a driver; `last_mile` as count/filter. Needs product confirmation.
2. **Completed semantics:** account-level recent `delivered`, driver-level recent, or role-dependent? Audit recommendation: account-level recent `delivered`, bounded window + cap. Needs product confirmation.
3. **Incoming sub-state packaging:** `ready_to_receive`/`on_the_way`/`waiting_upstream` and `next_hop`/`future_hop` as row `queue_state`, as chips, or both? Data exists either way — purely a UX/contract decision. Audit recommendation: coarse `queue_state` in slice 2, fine-grained chip in slice 5.
4. **City filter axis:** origin city, destination city, current-facility city, or all-with-labels? Brainstorm open question; affects `filters.cities` contract. Needs product input before slice 2 finalizes the filter shape.
