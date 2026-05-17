# Shipment Action Descriptor Unification Audit

Date: 2026-05-16

Scope: `shanoo-api` shipment action descriptor read surfaces only.

Worktree audited: `/Users/Faris/shanoo/worktrees/shanoo-api-contract-hardening`

Branch audited: `codex/action-descriptor-unification-audit`

## Question

Do shipment read surfaces have one reliable backend-owned answer for "what action should this actor take next", or can scanner, detail, driver workspace, and logistics workspace drift?

## Verdict

F3 is confirmed.

The core lifecycle eligibility predicates are mostly centralized, but the emitted action descriptors are not fully unified:

- Detail Shipment View owns a canonical `next_action` descriptor through `resolveShipmentNextAction`.
- Logistics workspace already reuses that same resolver and emits it verbatim as `row.task`.
- Scanner has its own driver-only resolver and controller adapter. It is partly parity-tested against detail, but still owns its own cascade and scanner-only action vocabulary.
- Driver workspace has a separate `task` contract using `type: "deliver" | "drop_off"` instead of action keys such as `confirm_delivery`, `transfer_to_location`, `transfer_to_partner`, or `transfer_to_account`.

The highest-risk drift is driver workspace. It can only tell the mobile list "Deliver" or "Drop off"; it cannot identify the exact backend action endpoint that scanner/detail would expose for the same shipment and actor.

## Current Surface Map

| Surface | Code owner | Resolver | Emitted field | Shape |
|---|---|---|---|---|
| Detail Shipment View | `shipments.controller.js` | `resolveShipmentNextAction` | `next_action` | `{ key, label, endpoint, method, requires, enabled, disabled_reason }` |
| Logistics workspace | `workspace/shipments.workspace.logistics.js` | `resolveShipmentNextAction` | `task` | same as detail, or `null` |
| Scanner result | `shipments.service.lifecycle.scanner.js` + controller adapter | `resolveScannerAction` | `action` | `{ key, label, screen, endpoint, method, requires, enabled, disabled_reason }` |
| Driver workspace | `shipments.service.lifecycle.workspace.js` | `buildWorkspaceTaskDescriptor` | `task` | `{ type, label, enabled, disabled_reason }` |

## Findings

### F3-1 - Driver workspace uses a separate task vocabulary instead of exact action descriptors

Severity: High

Evidence:

- `src/modules/shipments/lifecycle/shipments.service.lifecycle.workspace.js:57` classifies only `deliver` vs `drop_off`.
- `src/modules/shipments/lifecycle/shipments.service.lifecycle.workspace.js:71` builds task descriptors with `type`, `label`, `enabled`, and `disabled_reason`.
- `src/modules/shipments/lifecycle/shipments.service.lifecycle.workspace.js:218` emits that task on every active driver workspace row.
- `tests/shipments.driver-workspace.service.test.js:309` pins enabled `deliver`.
- `tests/shipments.driver-workspace.service.test.js:386` pins `drop_off` for collection-location work.

Why it matters:

`drop_off` is not an action. It is a workspace UX bucket label that can hide different backend actions:

- `transfer_to_location`
- `transfer_to_partner`
- `transfer_to_account`
- potentially other driver-only handoff shapes

That means the list can say "Drop off" while scanner/detail would expose a more exact action key and endpoint. The user-visible symptom is inconsistent "next action" language across surfaces.

What should change:

Driver workspace should stop owning a separate action vocabulary for active row tasks. It should emit a canonical action descriptor for the authenticated driver, or a deliberately named display hint that is not treated as the next action.

Minimal safe shape:

- Keep driver workspace buckets and row display model.
- Add a shared backend action-descriptor adapter that produces the canonical action fields for driver workspace rows.
- Use existing eligibility predicates and existing action resolvers; do not move eligibility into the workspace.
- Preserve scanner-only actions as scanner-only unless product explicitly decides they should be broad detail/workspace actions.

### F3-2 - Scanner and detail are partially aligned, but scanner still owns a separate cascade

Severity: Medium

Evidence:

- `src/modules/shipments/lifecycle/shipments.service.lifecycle.next_action.js:94` returns detail `next_action`.
- `src/modules/shipments/lifecycle/shipments.service.lifecycle.next_action.js:122-171` owns the broad detail cascade.
- `src/modules/shipments/lifecycle/shipments.service.lifecycle.scanner.js:60` owns a separate scanner dispatcher.
- `src/modules/shipments/lifecycle/shipments.service.lifecycle.scanner.js:72-96` branches by status and calls scanner-specific resolvers.
- `src/modules/shipments/shipments.controller.js:620` adapts scanner actions to the detail-shaped envelope.

Why it matters:

The scanner resolver imports the same eligibility predicates, so it is not freehanding business rules. That is good. But it still has its own cascade order, its own descriptor construction, and controller defaults for `requires`, `enabled`, and `disabled_reason`.

The current parity tests prove important shared cases, but the duplicate resolver/adapter path remains a future drift point.

What should change:

Do not blindly replace scanner with `resolveShipmentNextAction`. Scanner currently has legitimate scanner-only actions:

- `take_over_delivery`
- `origin_last_mile_handoff`

Instead, unify the descriptor builder/normalizer first:

- one canonical action descriptor shape;
- one function that applies availability defaults;
- one formatter for scanner/detail/workspace action fields;
- scanner may still add `screen` as scanner routing metadata.

After that, decide case-by-case whether scanner-only actions should remain scanner-only or move into the broad resolver.

### F3-3 - Logistics workspace is the good pattern

Severity: Informational

Evidence:

- `src/modules/shipments/workspace/shipments.workspace.logistics.js:294-306` calls `resolveShipmentNextAction` with the active account/user context.
- `src/modules/shipments/workspace/shipments.workspace.logistics.js:321` emits that descriptor as `task`.

Why it matters:

This is the architecture we want for admin/operations workspace rows: workspace can own buckets, row state, attention, and display context, but action authority stays in the resolver.

Implementation should reuse this pattern for driver workspace where possible, not copy logistics row shape blindly.

### F3-4 - Existing parity tests protect some cases, but leave the driver workspace descriptor gap intact

Severity: Medium

Evidence:

- `tests/shipments.scan-track-action-parity.contract.test.js:228-307` asserts scanner/detail shared action fields for `confirm_delivery`.
- `tests/shipments.scan-track-action-parity.contract.test.js:333-428` asserts scanner/detail/workspace agree on disabled delivery-run states, but workspace is only asserted as `{ type: "deliver" }`.
- `tests/shipments.scan-track-action-parity.contract.test.js:1127-1187` asserts scanner/detail parity for `transfer_to_partner` and `transfer_to_account`.
- `tests/shipments.scan-track-action-parity.contract.test.js:1190-1205` asserts scanner/detail parity for `transfer_to_location`.

Why it matters:

The strongest parity tests currently compare scanner and detail. Workspace is included only for confirm-delivery availability, and even there it is tested through `type: "deliver"` rather than the canonical action key and endpoint.

What should change:

Add contract tests that pin driver workspace active rows against canonical action keys for at least:

- final-mile delivery: `confirm_delivery`
- location dropoff: `transfer_to_location`
- partner handoff: `transfer_to_partner`
- downstream account handoff: `transfer_to_account`
- no active run: disabled canonical `confirm_delivery` where appropriate

If product decides driver workspace should remain display-only, the API contract should say so explicitly and stop naming it as next-action truth.

## Descriptor Ownership Rules

These are the hard boundaries the implementation should preserve:

1. Eligibility stays in `shipments.service.lifecycle.eligibility.js` and action orchestrators.
2. Descriptor cascade ownership stays in lifecycle read/resolver modules.
3. Workspaces own buckets, row context, display fields, and attention; they should not own separate action eligibility or task vocabulary.
4. Scanner may keep scanner-routing metadata such as `screen`; that metadata must not become action authority.
5. Backend owns action labels and disabled reasons through `messageKeys.shared.json` and `mapReadableMessage`.
6. Clients render backend descriptors verbatim and must not infer action behavior from status, holder, route, or workspace bucket.

## Recommended Implementation Path

### F3A - Create one canonical action descriptor builder

Goal: no behavior change.

Do:

- Extract `withAvailabilityDefaults` and descriptor normalization into a lifecycle-owned action descriptor module.
- Make detail and scanner use the same normalization path.
- Keep scanner `screen` as scanner-only metadata.
- Add tests that malformed/partial descriptors are normalized the same way for detail and scanner.

Do not:

- Change action cascade order.
- Add frontend translations.
- Move eligibility policy into controller/workspace/adapter code.

### F3B - Convert driver workspace active row `task` to canonical action descriptor

Goal: make driver workspace stop saying generic `deliver/drop_off` as if it is the exact next action.

Do:

- For active driver workspace rows, derive the task from the canonical driver action descriptor path.
- Preserve existing bucket logic and completed bucket behavior.
- Preserve driver workspace response redaction rules.
- Include tests for delivery, account handoff, partner handoff, and location dropoff.

Decision needed before implementation:

Should the driver workspace keep a separate visual hint like `task_hint: { type: "deliver" | "drop_off" }` for card grouping/icons, or should UI derive icons only from canonical `task.key`?

Recommendation:

Prefer no new public `task_hint` unless mobile truly needs it. If it does, name it as display metadata, not action authority.

### F3C - Decide scanner-only actions deliberately

Goal: prevent accidental broadening.

Scanner-only actions currently appear intentional:

- `take_over_delivery`
- `origin_last_mile_handoff`

Before moving either into detail/workspace, product should decide whether these actions should be visible without scanning.

Until that decision:

- Keep them scanner-only.
- Add explicit tests saying broad `next_action` does not expose them.
- Keep their descriptor shape canonical when scanner emits them.

## What Not To Do

- Do not create a generic rules engine.
- Do not copy scanner cascade into driver workspace.
- Do not make mobile or portal infer action keys from `current_status`, `bucket`, `holder`, or route-chain fields.
- Do not make `deliver/drop_off` aliases for canonical action keys.
- Do not add hidden compatibility fields that allow both old and new action shapes forever.
- Do not change reported/confirmed event semantics.
- Do not touch integrations, Bird, Hawak, OTP delivery, or integration worktrees.

## Test Strategy For The Builder

Required focused tests:

- Detail/scanner shared descriptor normalization still matches.
- Logistics workspace still emits resolver-owned `task` unchanged.
- Driver workspace emits canonical task keys/endpoints for:
  - `confirm_delivery`
  - `transfer_to_location`
  - `transfer_to_partner`
  - `transfer_to_account`
- Driver workspace no longer treats generic `drop_off` as the action key.
- Scanner-only actions remain scanner-only unless explicitly approved.
- Arabic labels still come from backend message keys.
- No raw account/user/location/route-chain IDs leak through new task fields.

Required broad checks:

- `git diff --check`
- focused shipment action/driver workspace/logistics workspace tests
- `npx jest tests/shipments. --runInBand`

## Code-Backed Evidence Commands

Commands used while preparing this audit:

```bash
git status --short --branch
sed -n '1,340p' src/modules/shipments/lifecycle/shipments.service.lifecycle.next_action.js
sed -n '340,760p' src/modules/shipments/lifecycle/shipments.service.lifecycle.next_action.js
sed -n '1,660p' src/modules/shipments/lifecycle/shipments.service.lifecycle.scanner.js
sed -n '1,360p' src/modules/shipments/lifecycle/shipments.service.lifecycle.workspace.js
sed -n '280,330p' src/modules/shipments/workspace/shipments.workspace.logistics.js
sed -n '620,655p' src/modules/shipments/shipments.controller.js
sed -n '1178,1205p' src/modules/shipments/shipments.controller.js
sed -n '1,760p' tests/shipments.scan-track-action-parity.contract.test.js
sed -n '290,405p' tests/shipments.driver-workspace.service.test.js
rg -n "resolveShipmentNextAction|buildWorkspaceTaskDescriptor|classifyDriverWorkspaceTask|resolveScannerAction|buildScannerActionEnvelope|next_action|task:" src/modules/shipments tests -g '*.js'
```

