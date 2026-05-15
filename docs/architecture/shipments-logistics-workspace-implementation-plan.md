# Shipments Logistics Workspace Implementation Plan

Status: active implementation plan for `shipments-logistics-workspace-architecture.md`.

This plan builds `GET /shipments/workspace/logistics` as a backend-owned derived read model, then wires mobile and portal to consume it without frontend lifecycle inference.

## Code Truth Anchors

Current code already provides the building blocks:

- Route placement pattern: `src/modules/shipments/shipments.routes.js` registers `/driver-workspace` before `/:id` so literal workspace paths are not captured as IDs.
- Generic list standing: `shipments.repository.js` `buildListQuery` scopes visibility to `origin_account_id`, `current_account_id`, or a non-cancelled account route-chain hop. It intentionally excludes `current_holder.account_id` from standing.
- Read assembly: `shipments.service.read.js` `listShipments` is a flat inventory endpoint, not a workspace read model.
- Driver workspace precedent: `lifecycle/shipments.service.lifecycle.workspace.js` is read-only and bucketed, but its task classifier is driver-specific and its row shape must not be copied for logistics. Leave it in place for now; new logistics workspace code should use the `workspace/` read-model folder.
- Task authority: `lifecycle/shipments.service.lifecycle.next_action.js` `resolveShipmentNextAction` already emits the single backend-owned action descriptor for the active account/role.
- Route-chain helpers: `route_chain/shipments.route_chain.custody.js` owns standing, expected receiver, unconfirmed receipt, accepted custody, and final receiver predicates.
- Existing receipt/action gates: `isReceiveFromAccountEligible`, `isDispatchToDriverEligibleAdmin`, `isDispatchToDriverEligibleDriver`, and `isConfirmCollectionEligible` encode the receipt-vs-action overlap the workspace must surface without inventing policy.
- Translation owner: `messageKeys.shared.json` already has `shipmentAction.*` and `shipmentWorkspace.*`; new queue/state/attention keys should extend this backend-owned family.

## Global Rules

- No persisted shipment queue fields.
- No lifecycle mutation from workspace code.
- Workspace read models live under `src/modules/shipments/workspace/`; lifecycle process/action modules stay under `src/modules/shipments/lifecycle/`.
- No frontend queue inference once the endpoint exists.
- No duplicate task engine; reuse `resolveShipmentNextAction`.
- No raw shipment document dumps, raw route-chain rows, raw events, or private holder/user/account IDs in workspace rows.
- Queue membership is stage-based. Task/actionability is separate. Attention marks cross-bucket work debt.
- Buckets are mutually exclusive in V1.
- Collection-location `ready_for_pickup` is `last_mile`.
- `out_for_delivery` is `last_mile`, even when a driver is the current holder.
- `receive_from_account` can appear as the task/attention on a `last_mile` row when receipt is still pending.

## Slice 0 — Docs Finalization

Goal: land the canonical architecture + implementation plan and remove temporary notes.

Scope:

- `docs/architecture/shipments-logistics-workspace-architecture.md`
- `docs/architecture/shipments-logistics-workspace-implementation-plan.md`
- remove `docs/architecture/shipments-list-work-queues-audit.md`
- remove `docs/architecture/shipments-list-work-queues-brainstorm.md`
- remove `docs/architecture/shipments-list-workspace-focused-audit.md`

Acceptance:

- One active architecture doc and one active implementation plan exist.
- Temporary brainstorm/audit docs are gone.
- No runtime/test files changed.

Verification:

```bash
git diff --check
rg -n "pickup_location|With Driver" docs/architecture/shipments-logistics-workspace-architecture.md docs/architecture/shipments-logistics-workspace-implementation-plan.md
```

Expected: no stale `pickup_location`; `With Driver` may appear only as a rejected old name.

## Slice 1 — Backend Endpoint, Auth, Standing, And Empty Shape

Goal: create the logistics workspace endpoint and standing-scoped read path before implementing full bucket policy.

Implementation:

- Add `GET /shipments/workspace/logistics` in `shipments.routes.js` before `/:id` and `/:id/view` routes.
- Use existing auth/account context middleware and a logistics-appropriate role/capability gate.
- Add controller method that injects active account, user, membership/role, and locale, but does not classify rows itself.
- Add `src/modules/shipments/workspace/shipments.workspace.logistics.js` as the new read-model owner.
- Add a repository feeder or shared standing query helper that matches `buildListQuery` standing: origin/current/non-cancelled account route-chain hop.
- Do not use `current_holder.account_id` as visibility standing.
- Return the stable response envelope with five bucket arrays and counts, even if rows are initially empty/minimal.

Acceptance:

- Literal route is not captured as `/:id`.
- Visibility matches list standing and cannot be widened by client input/search.
- Response shape has `buckets` and `counts` for `incoming`, `at_facility`, `on_route`, `last_mile`, `completed`.
- No lifecycle/action/projection behavior changes.

Tests:

- Endpoint spec for route/auth/empty shape.
- Service/repository tests proving standing parity with `GET /shipments`.
- Negative test: holder-only account without origin/current/route-hop standing is excluded.
- Search/filter cannot widen account scope.

Run:

```bash
npx jest tests/shipments.logistics-workspace.endpoint-spec.test.js tests/shipments.logistics-workspace.service.test.js --runInBand
npx jest tests/shipments. --runInBand
```

## Slice 2 — Backend Buckets, Row Shape, Queue State, Attention, And Labels

Goal: implement the V1 bucket classifier and display-safe rows.

Bucket priority:

```text
1. completed
2. last_mile
3. incoming
4. at_facility
5. on_route
```

Classification:

- `completed`: terminal/recent delivered or collected rows in the configured V1 window/cap.
- `last_mile`: `current_status === 'out_for_delivery'` or `current_status === 'ready_for_pickup'`.
- `incoming`: account is an unfinished route participant and the row is not already completed/last_mile/current-controller stage.
- `at_facility`: account is current controller and holder is account/location/facility shape, pre-last-mile.
- `on_route`: account is current controller and holder is driver, pre-last-mile.

Implementation:

- Use route-chain custody helpers for standing, expected receiver, unconfirmed receipt, accepted custody, final receiver, and route position.
- Add backend DisplayValues for `bucket`, `queue_state`, and `attention`.
- Add `receipt_pending` attention when the active account has unconfirmed inbound receipt.
- Add coarse queue states only: `ready_to_receive`, `on_the_way`, `waiting_upstream`, `at_facility`, `on_route`, `out_for_delivery`, `ready_for_collection`, `completed`.
- Add backend message keys and EN/AR strings under the existing shipment workspace language family.
- Build display-safe row fields only: tracking ID, package count, customer label, route city labels, holder display label, next target label, driver label when visible to active account, timestamps.
- Do not emit raw `current_account_id`, `origin_account_id`, raw `current_holder`, raw `route_chain`, raw sender/recipient docs, raw events, or user IDs.

Acceptance:

- Buckets are mutually exclusive.
- Last mile wins over driver custody for `out_for_delivery`.
- Collection-location `ready_for_pickup` appears in `last_mile`.
- Receipt-pending `ready_for_pickup` remains `last_mile`, not `incoming`, and carries `attention: receipt_pending`.
- Incoming includes non-actionable future/next-hop shipments.
- Rows are mobile-ready and portal-capable.
- Labels resolve through backend `messageKeys.shared.json` + `mapReadableMessage`.
- Dynamic names stay data-owned.
- Serialized rows do not leak raw internal IDs or route-chain/event internals.

Tests:

- Unit/service tests for each bucket shape.
- Flow-backed tests for logistics-to-logistics to-address and collection-location.
- `ready_for_pickup` + unconfirmed receipt: bucket `last_mile`, attention `receipt_pending`.
- `out_for_delivery` driver-held: bucket `last_mile`, not `on_route`.
- EN/AR label resolution for bucket/state/attention.
- Redaction serialization tests.

Run:

```bash
npx jest tests/shipments.logistics-workspace.service.test.js tests/shipments.logistics-workspace.endpoint-spec.test.js --runInBand
npx jest tests/flows/shipments.flows.logistics-to-logistics.test.js --runInBand
npx jest tests/shipments. --runInBand
```

## Slice 3 — Backend Task Integration, Counts, And Completed Hardening

Goal: finish backend V1 by attaching authoritative tasks and making counts/completed production-safe.

Implementation:

- For each row, call `resolveShipmentNextAction` with active account, user, roles/membership, locale, and any needed existing read-only gates.
- Preserve descriptor fields: `key`, `label`, `endpoint`, `method`, `requires`, `enabled`, `disabled_reason`.
- Do not create a logistics-specific task descriptor or copy driver workspace `buildWorkspaceTaskDescriptor`.
- Counts must represent full bucket totals inside active-account scope, not only returned page size.
- Completed is account-level recent delivered/collected work, bounded by a V1 window and cap.
- Completed rows are read-only with `task: null` unless an existing next-action descriptor legitimately applies.

Acceptance:

- `receive_from_account` surfaces as task for receipt-pending rows, including `last_mile` rows.
- Confirmed receipt ready-for-collection row surfaces `confirm_collection`.
- Admin/operations dispatch respects accepted-custody rule.
- Driver no-reliance remains owned by existing eligibility, not reimplemented in workspace code.
- Counts match full bucket totals within scope.
- Completed rows are bounded, account-scoped, and do not include stale terminal rows outside the V1 window.

Tests:

- Receipt-pending last-mile row: bucket `last_mile`, attention `receipt_pending`, task `receive_from_account`.
- Confirmed receipt ready-for-collection row: bucket `last_mile`, task `confirm_collection`.
- At-facility handoff/dispatch rows use existing next-action labels.
- Count correctness with multiple rows per bucket.
- Completed recency/cap/account-scope tests.
- No duplicate task labels or hardcoded frontend labels.

Run:

```bash
npx jest tests/shipments.logistics-workspace.service.test.js tests/shipments.logistics-workspace.endpoint-spec.test.js tests/shipments.detail-view.next-action.integration.test.js --runInBand
npx jest tests/shipments. --runInBand
```

## Slice 4 — Mobile Consumption

Goal: consume the logistics workspace endpoint in mobile without moving backend policy to mobile.

Implementation:

- Add a strict mobile response guard for the logistics workspace response.
- Render bucket tabs/counts, row display fields, `queue_state.label`, `attention.label`, and `task` verbatim.
- Mobile may use keys for icons/tests/branching only.
- Mobile must not translate backend workspace keys or infer queue membership.

Acceptance:

- Mobile accepts the API shape and rejects malformed/raw rows.
- No frontend lifecycle/workspace translation is added.
- No `current_status`/route-chain local bucket inference.

Tests:

- API guard accepts valid response and rejects raw/private fields.
- UI renders backend labels verbatim.
- UI does not derive labels from keys.

Run mobile focused tests plus full mobile test suite.

## Slice 5 — Portal Consumption

Goal: replace portal client-side lifecycle bucketing with backend workspace buckets.

Implementation:

- Portal calls `GET /shipments/workspace/logistics` for the logistics workspace surface.
- Render backend buckets/counts and row fields.
- Use backend task descriptors for action controls.
- Remove or bypass `TAB_STATUS_MAP` lifecycle bucketing for this workspace surface.

Acceptance:

- Portal does not infer bucket membership from raw status.
- Portal renders queue/task/attention labels from backend output.
- Portal does not translate backend workspace keys.

Tests:

- Portal renders bucket counts from backend.
- Portal renders receipt-pending attention inside last mile.
- Portal does not call the old generic list endpoint for workspace buckets.

Run portal focused tests plus full portal test suite.

## Deferred Work

Do not bundle these into V1:

- migrating `/shipments/driver-workspace` into `/shipments/workspace/driver`;
- customer workspace;
- top-level `/workspace/...` router;
- advanced exception engine;
- rich driver run-state enrichment;
- advanced city/driver filters;
- overlapping buckets;
- persisted queue fields.

## Backend V1 Done Means

Backend V1 is complete when:

- `GET /shipments/workspace/logistics` returns the five buckets and counts.
- Rows are mutually exclusive by bucket.
- Last mile includes `out_for_delivery` and `ready_for_pickup`.
- Receipt-pending last-mile rows keep `last_mile` bucket and expose `attention + task`.
- Incoming includes expected future/next-hop rows even when not actionable.
- Task comes from `resolveShipmentNextAction`.
- Labels are backend-resolved and tested in EN/AR.
- Response rows are display-safe and redacted.
- No lifecycle mutation or persisted queue field is introduced.
