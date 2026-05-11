# Linked-Partner / `partner_id` Model Boundary Audit

## Status

- **Type:** read-only architecture audit. No source files were modified.
- **Date:** 2026-05-11.
- **Branch at time of audit:** `main` (HEAD `32d32c0 Fix driver pre-run delivery visibility`); clean tree.
- **Active law contract:** [`implementation-laws.md`](implementation-laws.md).
- **Lifecycle source of truth:** [`shipment-lifecycle-architecture.md`](shipment-lifecycle-architecture.md).
- **Label source of truth:** [`shipment-label-generation.md`](shipment-label-generation.md).
- **Scope:** every code path that reads or writes `shipment.partner_id` for routing/lifecycle purposes, plus every doc/test that pins the old "`partner_id` + `route_chain` coexistence" shape.
- **Observed bug that motivated the audit:** customer-origin → customer driver pickup → handoff/dropoff at logistics → logistics driver pickup before admin receipt → logistics driver sees `drop_off` (or read-only `shipment_view`) instead of delivery / `confirm_delivery`.

## Decision Already Made (input to the audit)

- `partner_id` means **regular/off-platform partner custody only**.
- `route_chain.hops[].account_id` means **on-platform / account-backed routing only**.
- Linked partner selection resolves to `route_chain` only. It must not persist top-level `partner_id` as lifecycle state.
- Do not introduce `is_partner_linked`.
- Do not introduce a third lifecycle mode.
- Do not put partner metadata inside `route_chain` hops.
- Local linked-partner alias (if ever needed) belongs in non-lifecycle metadata (e.g., create-event payload), not in top-level shipment fields.

## Current Truth

**Linked partners today:** the portal sends BOTH a top-level `partner_id` AND a single-hop `route_chain` whenever the chosen carrier has `linked_account_id` set. API accepts and persists both fields.

- Portal: [customer-create-shipment-form.ts:383-400](../../../shanoo-portal/src/features/shipments/lib/customer-create-shipment-form.ts) — `payload.partner_id = selected.partner_id;` then `if (selected.linked_account_id) payload.route_chain = { hops: [{ index: 0, account_id: selected.linked_account_id, status: 'pending' }] };`.
- API coexistence rule: [shipments.service.js:542-572](../../src/modules/shipments/shipments.service.js) — requires `partner.linked_account_id` to equal one of the hop `account_id`s, otherwise throws `shipment_partner_route_chain_conflict`. Coexistence is explicitly allowed when matched.
- Persistence: [shipments.service.js:1047-1052](../../src/modules/shipments/shipments.service.js) — `route_chain: { hops: context.route_chain_hops || [] }, partner_id: context.partner_id` written together unconditionally.

**Off-platform / regular partners today:** portal sends `partner_id` only; API writes `partner_id` + empty `route_chain.hops`. This is the only shape where the partner action surfaces fire — `isTransferToPartnerEligible` and `isRegularPartnerOutcomeReportEligible` both require `hops.length === 0`.

**Where the code confuses the two:** three lifecycle predicates branch on raw `shipment.partner_id` without consulting `route_chain`, so a linked-partner shipment (which the API guaranteed has both fields) is misread as off-platform. This is the root cause of the observed bug.

The cascade- and predicate-level mutual-exclusion guards used by `transfer_to_partner` and `report_delivered` Path B are correct (they require empty hops). The leak is in three other predicates and one fanout call site.

## Findings

### S1 — CRITICAL: Lifecycle predicates classify linked-partner shipments as off-platform handoff

**[shipments.service.js:5486-5491 `isStartDeliveryRunShipmentEligible`](../../src/modules/shipments/shipments.service.js):**

```
if (shipment.partner_id) {
    return START_DELIVERY_RUN_SKIP_REASONS.PENDING_PARTNER_HANDOFF;
}
```

Returns the partner-handoff skip reason even when `route_chain.hops` carries an active linked-account hop. The Start-Run fanout AND the active-run dispatch fanout both check this predicate; they will silently refuse to advance linked-partner shipments to `out_for_delivery`.

**[shipments.service.js:5943-5955 `classifyDriverWorkspaceTask`](../../src/modules/shipments/shipments.service.js):**

```
if (
    shipment.delivery_type === 'to_address'
    && !shipment.partner_id
    && !shipment.pickup_location_id
    && expectedReceiver === null
) {
    return { type: 'deliver' };
}
return { type: 'drop_off' };
```

The `!shipment.partner_id` clause forces every linked-partner shipment into the `drop_off` bucket. Workspace label and disabled-reason copy follow from this misclassification.

**[shipments.service.js:6030-6049 `buildDropOffTargetDisplay`](../../src/modules/shipments/shipments.service.js):**

```
if (shipment.partner_id) {
    return { type: 'partner', id: String(shipment.partner_id), label: refs.partner?.name ?? null };
}
const routeReceiverAccountId = getExpectedRouteReceiverAccountId(shipment);
if (routeReceiverAccountId) { ... type: 'account' ... }
```

`partner_id` is consulted FIRST, so the workspace card shows the off-platform partner identity instead of the linked logistics account name from `route_chain`.

### S2 — HIGH: Active-run dispatch fanout is shielded by the S1 bug

[shipments.service.js performDispatchToDriverAction fanout, around line 4886](../../src/modules/shipments/shipments.service.js) — the fanout that records `out_for_delivery` immediately after driver self-pickup calls `isStartDeliveryRunShipmentEligible`. Because of S1, this returns `PENDING_PARTNER_HANDOFF` for the linked-partner shape, so the shipment is dispatched (driver-held `in_transit`) but never fans out to OFD.

### S3 — HIGH: Pre-run `confirm_delivery` visibility is shielded by the same bug

[shipments.service.js:5503-5520 `isDriverHeldPreRunConfirmDeliveryShape`](../../src/modules/shipments/shipments.service.js) is defined as `isStartDeliveryRunShipmentEligible(...) === null`. For linked-partner shipments S1 makes that helper non-null, so:

- Scan and Track/detail emit **no** `confirm_delivery` descriptor;
- The response falls back to read-only `shipment_view`.

This is the exact symptom the user observed: "driver sees `drop_off` / nothing".

### S4 — MEDIUM: Create path persists the dual shape that authored the bug

- [shipments.service.js:1047-1052](../../src/modules/shipments/shipments.service.js) unconditionally writes `partner_id: context.partner_id` alongside `route_chain.hops`. The coexistence check at [542-572](../../src/modules/shipments/shipments.service.js) explicitly approves the dual shape when `linked_account_id` matches a hop. No call site clears `partner_id` for linked partners. The comment at 1047-1049 already concedes "partner_id grants no standing" — yet it is still persisted.
- Portal side: [customer-create-shipment-form.ts:383-400](../../../shanoo-portal/src/features/shipments/lib/customer-create-shipment-form.ts) sends `partner_id` for every carrier selection regardless of `linked_account_id`.

### S5 — MEDIUM: Docs codify `partner_id + route_chain` as a canonical mode

- [shipment-lifecycle-architecture.md lines 380-396](shipment-lifecycle-architecture.md) — "Coexistence is permitted only as linked-partner traceability… `partner_id` does not grant standing — the account hop does."
- [shipment-lifecycle-architecture.md line 836](shipment-lifecycle-architecture.md) — entire **Linked-partner traceability** row of the Route Mode Matrix encodes the dual-write shape with "absent or linked-traceability only" in the `partner_id` column for account-backed rows (833-834).
- [shipment-lifecycle-architecture.md lines 475-501](shipment-lifecycle-architecture.md) — Authority Model § Regular/Off-Platform Partners repeats the coexistence allowance.
- [shipment-label-generation.md lines 133-137](shipment-label-generation.md) — partner/hop line resolution: "If a route-chain exists and the first hop account resolves… Otherwise, if local `partner_id` resolves…". Today the "otherwise" path can be reached for a linked-partner shipment if the hop account ref fails to resolve.

### S6 — MEDIUM: Label code is already route-first; the fallback should be off-platform only

[src/modules/shipments/label/helpers/labelTemplateData.js:144-172 `resolvePartnerLineText`](../../src/modules/shipments/label/helpers/labelTemplateData.js) — already prefers `route_chain.hops[0]` account name and falls back to `routingRefs.partner.name` only when hops are empty or unresolved. Under the new invariant, the fallback is the correct off-platform path; no functional change needed. The "fallback when hop unresolved AND `partner_id` set" branch becomes dead code for linked-partner shipments (which won't carry `partner_id`).

No metadata captures the originally-selected local partner alias today. `shipment_events.projection.js:31` explicitly notes "route_chain and partner_id are intentionally NOT in the projection". The audit found NO `partner_name` / `partner_alias` / `routing_selection` field on the `created` event payload or anywhere else. If product wants to preserve the alias, that would be a new metadata field — out of scope for this audit and explicitly forbidden as a lifecycle field by the task.

### S7 — MEDIUM: Tests pin the stale shape

Negative guardrail coverage stays. Positive coexistence tests should be rewritten so linked/on-platform shipments persist a route-chain-only shape and off-platform shipments persist a partner-only shape.

| Test file | Test name (excerpt) | What it pins | Recommended change |
|---|---|---|---|
| `tests/shipments.create.endpoint-spec.test.js:247` | "accepts a network payload with both partner_id and route_chain (shape-level allowed; service validates linked_account_id match)" | endpoint accepts coexistence at the request layer | Rewrite to assert the clean contract: linked/on-platform request shape is route-chain only; `partner_id + route_chain` is rejected or never forwarded as a persisted dual shape. |
| `tests/shipments.create.routing.service.test.js:671` | "accepts partner_id alongside a route_chain when partner.linked_account_id matches a hop" | service accepts and persists both fields | Rewrite to assert linked/on-platform create persists `partner_id: null` AND `route_chain.hops[0]` set; no test should bless a persisted dual-field shape. |
| `tests/shipments.create.routing.service.test.js:633` | "rejects partner_id alongside a route_chain when partner has no linked_account_id" | non-linked partner + route_chain rejects | **Keep as a negative guardrail.** The rejection rule is unchanged across the sequence. |
| `tests/shipments.create.routing.service.test.js:648` | "rejects partner_id alongside a route_chain when the linked account does not match any hop" | linked-account mismatch rejects | **Keep as a negative guardrail.** The rejection rule is unchanged across the sequence. |
| `tests/shipments.route-chain.validation.test.js:284` | "accepts partner_id alongside a route_chain (coexistence at shape level)" | schema-level acceptance of the dual shape | Flip to reject if validation owns the shape rule; otherwise ensure the service-level tests reject before persistence. |
| `tests/shipments.label-template-data.test.js:571` | "chooses the first route-chain hop account name when route_chain has a resolved hop" | hop > partner priority with both fields present | Rewrite the fixture as a clean linked/on-platform shape: no `partner_id`, route-chain hop account resolves, account name renders. |
| `tests/shipments.label-template-data.test.js:636` | "falls back to local partner name when the first hop account cannot be resolved" | unresolved-hop fallback when both fields present | Rewrite the fixture as an off-platform shape: `partner_id` set AND no non-cancelled hops. |

### S8 — LOW: Pre-existing unrelated hygiene (not part of this audit)

Workspace `disabled_reason` strings at [shipments.service.js lines 5966, 5987, 5996](../../src/modules/shipments/shipments.service.js) are hardcoded English. These are backend-owned and would normally violate Translation Ownership Law 2, but they were called out as pre-existing in earlier work and are explicitly out of scope here.

## Recommended Target Contract

**Backend-authoritative single invariant.** This is the contract every consumer (service code, predicates, label renderer, scanner, detail, workspace) reads against.

- `partner_id` ⇒ **off-platform / regular partner only.** When `partner_id` is non-null, no non-cancelled `route_chain` hop exists.
- `route_chain.hops` containing any non-cancelled hop ⇒ **on-platform / account-backed routing only.** `partner_id` is null on these shipments.
- Linked-partner selection is resolved at the create boundary into `route_chain` only. The chosen partner's `linked_account_id` becomes `route_chain.hops[0].account_id`; `partner_id` is not persisted.
- Authority always flows from `route_chain` when a non-cancelled hop exists; the off-platform action paths (`transfer_to_partner`, `report_delivered` Path B) fire only when no non-cancelled hop exists.
- No `is_partner_linked` field. No third lifecycle mode. No partner metadata stored inside `route_chain` hops.
- If product later wants to render the local-partner alias the customer originally selected, that lives in non-lifecycle metadata (e.g., the create-event payload). Out of scope here; do not invent.

## Create-Boundary Contract

This is local product development. Do not preserve the dual-field shape as a
supported contract.

- The portal customer-create form must send a single-mode payload:
  - linked/on-platform carrier: `route_chain` only, no `partner_id`;
  - regular/off-platform partner: `partner_id` only, no non-cancelled
    `route_chain` hops.
- The API create boundary must persist a single-mode shape:
  - linked/on-platform route: `route_chain.hops[]` populated,
    `partner_id: null`;
  - regular/off-platform partner: `partner_id` populated,
    `route_chain.hops: []`.
- Any `partner_id + non-cancelled route_chain` payload should be treated as
  invalid input.
- There is no old-data preservation requirement for this local-development
  cleanup.

## Implementation Impact Map

| File | Expected change | Reason | Risk | Tests to add / update |
|---|---|---|---|---|
| [shipments.service.js:5489](../../src/modules/shipments/shipments.service.js) (`isStartDeliveryRunShipmentEligible`) | Replace `if (shipment.partner_id)` with an off-platform-shape predicate: `partner_id` set AND no non-cancelled hops. | The skip is meant for off-platform partner handoff only; linked-account shapes must advance. | MEDIUM — corrects observed bug and enforces the clean invariant. | service test: linked/on-platform driver-held shape (non-cancelled hop, no `partner_id`) returns `null` (eligible); off-platform shape (`partner_id` only, hops empty or all cancelled) still returns `PENDING_PARTNER_HANDOFF`. |
| [shipments.service.js:5948](../../src/modules/shipments/shipments.service.js) (`classifyDriverWorkspaceTask`) | Replace `!shipment.partner_id` with "not off-platform-partner-shape" (i.e., the predicate above returns false). | Linked-partner final-mile is a delivery, not a drop-off. | MEDIUM. | workspace test, final-hop case: `partner_id` persisted + non-cancelled hop on the active controlling account + driver-held + `delivery_type: 'to_address'` + no expected route receiver → `task.type === 'deliver'`. Pending-downstream-hop case stays `task.type === 'drop_off'` (regression pin). |
| [shipments.service.js:6033](../../src/modules/shipments/shipments.service.js) (`buildDropOffTargetDisplay`) | Re-order so `getExpectedRouteReceiverAccountId` is consulted before `partner_id`; fall back to `partner_id` only when the shape is off-platform. The early `classifyDriverWorkspaceTask(shipment).type !== 'drop_off'` short-circuit at the function head is unchanged. | Match the route-first authority model. | LOW — display-only. | display test, final-hop case: linked-partner driver-held shape → `display.drop_off_target === null` (the task is `deliver`, so the function short-circuits at the head). Pending-downstream-hop case: same fixture but with a pending downstream hop → `display.drop_off_target.type === 'account'` with the next hop's account name. Off-platform-only case: `display.drop_off_target.type === 'partner'`. |
| [shipments.service.js performDispatchToDriverAction fanout](../../src/modules/shipments/shipments.service.js) (around line 4886) | No direct change. Inherits the fix from `isStartDeliveryRunShipmentEligible`. | Single source of truth. | LOW. | end-to-end test: linked-partner final-hop dispatch with live run → fans out to OFD. |
| [shipments.service.js:542-572](../../src/modules/shipments/shipments.service.js) (create coexistence rule) | Remove the matched-linked coexistence allowance as a persisted shape. Linked/on-platform create must resolve to route-chain-only persistence (`partner_id: null`). Non-linked/off-platform partner + route_chain rejects; linked-account mismatch rejects (same `shipment_partner_route_chain_conflict` key). | Enforce the mutual-exclusion invariant at the boundary. | LOW. | service test: linked/on-platform create → persisted shipment has `partner_id: null` AND `route_chain.hops[0]` set; any persisted `partner_id + non-cancelled route_chain` shape fails. |
| [shipments.service.js:1047-1052](../../src/modules/shipments/shipments.service.js) (persistence) | Keep persistence dumb, but ensure upstream create context for linked/on-platform selections carries `partner_id: null` before this line runs. | The persisted shape must be single-mode. | LOW. | covered by the service test above. |
| [shanoo-portal/src/features/shipments/lib/customer-create-shipment-form.ts:383-400](../../../shanoo-portal/src/features/shipments/lib/customer-create-shipment-form.ts) | When `selected.linked_account_id` is set, send `route_chain` only and omit `partner_id`. When it is null, send `partner_id` only and no `route_chain`. | Portal aligns to invariant and stops authoring the bad shape. | LOW (UI only). | update `customer-create-shipment-form.test.ts` payload assertions. |
| [src/modules/shipments/label/helpers/labelTemplateData.js:144-172](../../src/modules/shipments/label/helpers/labelTemplateData.js) | No functional change. Optionally tighten the partner-fallback comment to reflect the new invariant. | Existing `route_chain`-first priority is already correct. | LOW. | label tests rewritten to single-mode shapes (see Test Plan). |
| [shipment-lifecycle-architecture.md lines 380-396, 475-501, 833-836](shipment-lifecycle-architecture.md) | Remove "Linked-partner traceability" row from the Route Mode Matrix. Rewrite the disjointness rule and Authority Model § Regular/Off-Platform Partners paragraphs to state mutual exclusion. | Doc canonicalizes the invariant after runtime and portal land. | LOW. | n/a |
| [shipment-label-generation.md lines 133-137](shipment-label-generation.md) | Reframe partner/hop line: "route-chain account name for on-platform routing; local partner name for off-platform `partner_id` only." | Doc must match code. | LOW. | n/a |
| `tests/shipments.create.endpoint-spec.test.js:247` | Replace the coexistence-positive endpoint test with clean linked/on-platform and off-platform request shapes; add rejection coverage for `partner_id + non-cancelled route_chain` if validation/service owns that envelope at endpoint level. | Endpoint tests prove request/response contract; persistence shape is a service-test responsibility. | LOW. | self |
| `tests/shipments.create.routing.service.test.js:633, 648, 671` | Rewrite 671 to assert clean linked/on-platform persistence (`partner_id: null` + `route_chain.hops[0]` set). Keep 633 and 648 as negative guardrails (non-linked + route_chain; linked-account mismatch). Add explicit rejection/no-persistence assertion for any dual persisted shape. | Negative guardrails stay; persisted shape becomes single-mode. | LOW. | self |
| `tests/shipments.route-chain.validation.test.js:284` | Flip to reject if validation owns this shape rule; otherwise service-level tests must reject before persistence. | The dual input shape should not remain accepted as a valid contract. | LOW. | self |
| `tests/shipments.label-template-data.test.js:571, 636` | Rewrite both fixtures (do not drop them): keep (a) linked/on-platform shape (no `partner_id`, `route_chain.hops[0]` set) → first hop account name; (b) off-platform shape (`partner_id` only, empty hops) → partner name. | Reflects the new invariant while preserving the important label assertions. | LOW. | self |

## Bad-Shape Strategy

This project is still local, so there is no old-data support contract for
`partner_id + non-cancelled route_chain`.

- New writes must not persist the dual shape.
- Tests should not bless the dual shape as a supported runtime state.
- Runtime predicates may still express the invariant defensively as
  "off-platform partner shape = `partner_id` set AND no non-cancelled hops",
  because that is the current behavior rule, not old-shape support.
- If a persisted dual shape appears after the cleanup, treat it as a bug in
  create/write validation or test fixtures.
- No data cleanup operation is required for this local-development work.

## Label Behavior

- Route-chain account name wins for any account-backed routing — every shipment with a non-cancelled `route_chain` hop renders the resolved hop account name on the partner/carrier line.
- The off-platform partner name renders only when `partner_id` is set AND there are no non-cancelled hops.
- Empty when neither shape applies.
- No raw IDs are rendered (already enforced by `labelTemplateData.js`).
- The local linked-partner alias the customer originally selected is NOT preserved on the label. A future explicit non-lifecycle metadata field on the create event could enable that, but it requires product approval and is out of scope here.

## Test Plan

Service-layer tests prove the persisted shape. Endpoint-layer tests prove the request/response contract and service-forwarding behavior. Do not duplicate persistence assertions in endpoint specs.

### Create / validation

- `tests/shipments.create.routing.service.test.js` — service-layer proves persisted shape:
  - linked/on-platform payload → persisted shipment has `partner_id: null` AND `route_chain.hops[0]` set;
  - off-platform payload (`partner_id` only, no hops) → persisted shipment has `partner_id` set AND empty hops;
  - any `partner_id + non-cancelled route_chain` shape is rejected before persistence;
  - **keep** the existing negative guardrails: non-linked partner + route_chain rejects with `shipment_partner_route_chain_conflict`; linked-account mismatch rejects with the same key.
- `tests/shipments.create.endpoint-spec.test.js` — endpoint-layer proves request/response contract or service-forwarding only:
  - clean linked/on-platform payload returns 201;
  - non-linked partner + route_chain payload returns the validation error envelope;
  - linked-account mismatch payload returns the validation error envelope.
  - Persistence shape is **not** asserted here; that is owned by the service test.
- `tests/shipments.route-chain.validation.test.js:284` — flip to reject if validation owns this shape rule; otherwise the service layer must reject before persistence.

### Lifecycle predicates / workspace / scanner / detail (regression)

The user-reported bug is the final-hop case: the logistics driver has picked up custody and the controlling-account hop is `active` with `received_at` set; there is no expected route receiver. Two scenarios must be covered separately:

- **Workspace, final-hop / final-mile delivery case (the bug)** — fixture: non-cancelled hop on the active controlling account + `received_at` set + driver-held + `delivery_type: 'to_address'` + no expected route receiver + no `partner_id`.
  - `task.type === 'deliver'` (currently returns `drop_off`).
  - `display.drop_off_target === null` (because `buildDropOffTargetDisplay` short-circuits to `null` when `classifyDriverWorkspaceTask(...).type !== 'drop_off'`).
- **Workspace, pending downstream account hop case** — fixture: same as above but with a non-cancelled pending downstream hop on a different account.
  - `task.type === 'drop_off'`.
  - `display.drop_off_target.type === 'account'` with the next hop's account name resolved.
  - This case is already correct today; the test pins it against regression.
- **Off-platform-only case** — fixture: `partner_id` only, hops empty or all cancelled, driver-held.
  - `task.type === 'drop_off'`.
  - `display.drop_off_target.type === 'partner'`.
- **Scanner / detail parity, final-hop case** — `tests/shipments.scan-track-action-parity.contract.test.js`: linked-partner driver-held `in_transit` + no live run → Scan and detail both emit a disabled `confirm_delivery` descriptor with the start-delivery-run reason. Today they fall back to `shipment_view` (S3).
- **Active-run fanout, final-hop case** — `tests/shipments.actions.pickup.service.test.js` and `tests/shipments.actions.dispatch-to-driver.service.test.js`: linked-partner final-hop driver-held + live run → pickup/dispatch records both the custody transfer event and `out_for_delivery`. Today the fanout silently skips because of S1.

### Label

- `tests/shipments.label-template-data.test.js` — rewrite the fixtures at lines 571 and 636 (do not delete them):
  - (a) **linked-partner shape**: no `partner_id`, `route_chain.hops[0]` set → first hop account name on the partner/carrier line.
  - (b) **off-platform shape**: `partner_id` only, no non-cancelled hops → partner name on the partner/carrier line.
  - Local linked-partner alias is not preserved on the label; no test should assert otherwise.

### Off-platform regression

- `tests/shipments.actions.transfer-to-partner.*` continues to pass without modification — predicate requires `hops.length === 0`, unchanged.
- `tests/shipments.actions.report-delivered.*` Path B continues to pass — same predicate.

## Non-Goals

- No source code edited. No tests edited. Only this audit file (`linked-partner-model-audit.md`) is being revised; no other docs are touched.
- No staging, no commits, no pushes.
- No new fields proposed for the shipment schema. No `is_partner_linked` field. No third durable lifecycle field. No partner metadata stored inside `route_chain` hops. No frontend inference of lifecycle state. No hidden fallback that masks a missing decision — the runtime predicate change is the new invariant, not a shim.

## Final Verdict

**Cleanup is multi-scope: runtime, API, portal, tests, and docs. No data cleanup operation is required for this local-development cleanup.**

It is NOT API-only because the portal currently sends the dual-write shape, and the persisted dual-write shape is the source of the runtime bug. It is NOT too risky for a single design decision — the decision is already made (`partner_id` = off-platform only). The risk is execution sequencing, not design.

Recommended ordering:

1. **Runtime invariant fix** (S1, S2, S3) — corrects the off-platform-shape predicate inside `isStartDeliveryRunShipmentEligible`, `classifyDriverWorkspaceTask`, and `buildDropOffTargetDisplay`. Resolves the user-reported final-hop delivery bug.
2. **API create boundary** — linked/on-platform selections persist `route_chain` only (`partner_id: null`); regular/off-platform selections persist `partner_id` only; the dual persisted shape is invalid.
3. **Portal payload shape** — portal sends single-mode payloads: route-chain-only for linked/on-platform carriers, partner-only for off-platform partners.
4. **Tests rewritten around the new invariant** — service tests prove persisted shape; endpoint tests prove request/response contract; predicate tests cover both the final-hop and pending-downstream-hop cases; label tests cover linked and off-platform shapes.
5. **Docs canonicalize the invariant** — `shipment-lifecycle-architecture.md` removes the "Linked-partner traceability" row and the coexistence allowances; `shipment-label-generation.md` reframes the partner/hop line.

Risk level overall: **moderate**. The new invariant is a clean simplification and the `route_chain` authority predicates are already `partner_id`-agnostic, so most of the system already behaves correctly. The three leaking predicates are localised and easy to test. The portal change is small.
