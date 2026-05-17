# Shipment Status Canonicalization Plan

- **Type:** architecture plan for shipment status cleanup.
- **Date:** 2026-05-17.
- **Status:** planning artifact, not implementation.
- **Inputs:** `shipment-status-display-contract-audit.md` and `shipment-status-vocabulary-cleanup-audit.md`.
- **Scope:** shanoo-api as source of truth, with portal/mobile lockstep notes where response contracts change.

## 1. Canonical Model

The status model should separate timeline facts from operational queues.

| Concept | Canonical meaning |
|---|---|
| `created` | Shipment record birth / timeline event. Not the first operational queue status. |
| `awaiting_pickup` | First-mile operational status after creation. Shipment is waiting for first pickup. |
| `ready_for_collection` | Last-mile collection operational status. Shipment is available for recipient collection. |
| `ready_for_pickup` | Retired persisted vocabulary. It currently means collection, so it should be migrated away rather than preserved. |

## 2. Strategy

Default strategy is cutover and cleanup, not long-running compatibility.

- Pick one canonical model and move the system to it.
- Migrate persisted data when needed.
- Update API, portal, mobile, and tests in lockstep where contracts change.
- Delete old vocabulary and old client-owned lifecycle labels after cutover.
- Fold the accepted status model back into `shipment-lifecycle-architecture.md` once runtime and tests establish it as current truth.
- Do not keep normal runtime code that accepts both old and new status names.
- Do not add frontend translation or prettifying as a substitute for backend-owned lifecycle labels.
- A one-time migration or recompute path may read old persisted values only to convert them to the canonical model.

## 3. Stage Decisions

### Stage 0: Product And Migration Decisions

Required decisions before implementation:

1. Confirm `created` becomes timeline/event-only and `awaiting_pickup` becomes the first-mile operational status.
2. Confirm persisted `ready_for_pickup` is renamed to `ready_for_collection`.
3. Choose migration mechanism for existing `ready_for_pickup` rows:
   - deterministic projection recompute, preferred if feasible;
   - or a bounded one-shot migration script.
4. Decide how to handle existing pre-pickup rows currently stored as `created`:
   - migrate them to `awaiting_pickup`; or
   - explicitly accept a short-lived transition plan, with deletion required.

### Stage A: First-Mile Operational Status

Goal: make newly-created shipments enter the operational queue as `awaiting_pickup`, while preserving the `created` event for timeline display.

Expected runtime changes:

- `createShipment` writes `current_status: 'awaiting_pickup'`.
- Creation still appends the existing `created` event.
- Pickup eligibility, scanner pickup, and detail next-action pickup gates move from `created` to `awaiting_pickup`.
- Tests prove the timeline still has Created, while current status is Awaiting Pickup.

Risk:

- Existing operational rows with `current_status: 'created'` need a migration or explicit transition decision.

Audit need:

- No new focused audit required. The vocabulary audit already mapped the core writers/readers. A builder prompt should still require a pre-edit grep and stop if it finds additional `created` operational dependencies.

### Stage B: Last-Mile Collection Status Rename

Goal: replace persisted `ready_for_pickup` with `ready_for_collection` for collection-location readiness.

Expected runtime changes:

- Canonical status constants and Mongoose enum use `ready_for_collection`.
- Projection writes `ready_for_collection` in the collection-location final account-hop and location-holder branches.
- `confirm_collection`, receive Path A, report-delivered Path A, logistics workspace bucketing, timeline readiness, and response DisplayValue paths read `ready_for_collection`.
- Existing `ready_for_pickup` persisted rows are migrated or recomputed.
- Old `ready_for_pickup` runtime support is deleted after migration.

Risk:

- This touches projection, eligibility, workspace, timeline, portal filters, and many tests.
- This is the only stage with a clear persisted-data migration requirement.

Audit need:

- A focused per-stage implementation audit is required before code. It should produce the exact cutover and migration plan for `ready_for_pickup` to `ready_for_collection` with no normal runtime compatibility path.

### Stage C: DisplayValue Response Contract Cleanup

Goal: make API read surfaces emit backend-owned lifecycle DisplayValues consistently.

Expected runtime/API changes:

- Shipments list emits `current_status` as DisplayValue.
- Shipments list emits holder using the canonical holder display shape or a documented distinct display shape.
- Raw shipment and driver workspace lifecycle fields are either canonicalized to DisplayValue or removed from client-facing contracts if unused.
- Portal renders backend `.label` verbatim and stops translating lifecycle status keys.
- Mobile driver workspace validator updates if the driver workspace response shape changes.

Risk:

- The prior F2 audit was written against the old vocabulary. It must be refreshed after Stage A and Stage B.

Audit need:

- Re-audit after Stage A and Stage B before implementation.

### Stage D: Portal Cleanup

Goal: remove client-owned lifecycle status vocabulary after API response contracts are corrected.

Expected client changes:

- Portal list renders `row.current_status.label` from the API.
- Delete `shipments_ui.status.*` from EN/AR catalogues.
- Delete drifted/dead `shipmentStatusOptions()` rather than correcting it.
- Keep tab labels only if tab grouping remains frontend chrome.

Audit need:

- No separate audit if Stage C defines the API shape. A code-backed builder prompt is enough.

### Stage E: Canonical Architecture Fold-In

Goal: update the canonical shipment lifecycle architecture doc after the runtime cutover is real.

Expected doc changes:

- Update `shipment-lifecycle-architecture.md` so it describes the final status model as current truth.
- Ensure the doc says `created` is a birth/timeline event, `awaiting_pickup` is first-mile operational status, and `ready_for_collection` is last-mile collection status.
- Remove or rewrite any architectural wording that still treats `ready_for_pickup` as a live persisted status.
- Keep the audit and plan docs as historical scaffolding; do not make them the canonical source after the lifecycle doc is updated.

Audit need:

- No separate audit required if Stage A, Stage B, and Stage C reviews already verified the runtime truth. A docs-focused prompt is enough, but it must read current code/tests first and update the architecture doc from the implemented state.

## 4. Recommended Order

1. Commit the two audit docs and this plan.
2. Stage A builder prompt.
3. Review Stage A.
4. Focused Stage B implementation audit.
5. Stage B builder prompt and migration plan.
6. Review Stage B and migration evidence.
7. Refresh F2 DisplayValue audit against the new status truth.
8. Stage C API/client response-contract prompt.
9. Stage D portal cleanup prompt if not included in Stage C.
10. Stage E fold-in to `shipment-lifecycle-architecture.md` after runtime/tests are final.

## 5. Non-Goals

- No action descriptor changes.
- No shipment package-type changes.
- No Bird, OTP, integrations, or auth changes.
- No SQL or service split.
- No frontend translation table for backend lifecycle status.
- No hidden fallback from old status vocabulary to new status vocabulary.
- No long-running runtime compatibility bridge.

## 6. Builder Readiness

Stage A is ready for a surgical builder prompt once Stage 0 decision 1 is approved.

Stage B is not builder-ready until its focused implementation audit answers migration mechanism and complete cutover scope.

Stage C is not builder-ready until Stage A and Stage B establish the final status vocabulary.

Stage E is not ready until the runtime implementation and client cleanup are complete and reviewed.
