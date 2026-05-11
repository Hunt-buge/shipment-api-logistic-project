# Linked-Partner / `partner_id` Model Boundary — Clean-Cut Implementation Plan

## Status

- **Type:** alternative clean-cut implementation plan derived from [`linked-partner-model-audit.md`](linked-partner-model-audit.md).
- **Date:** 2026-05-11.
- **Use:** this version intentionally removes transition / old-shape support framing from [`linked-partner-model-implementation-plan.md`](linked-partner-model-implementation-plan.md).
- **Active law contract:** [`implementation-laws.md`](implementation-laws.md). Builders/reviewers/fix agents must read it before task-specific files.

This plan implements one invariant:

- `partner_id` means regular/off-platform partner custody only.
- `route_chain.hops[].account_id` means on-platform/account-backed routing only.
- Linked partner selection resolves to `route_chain` only and must not persist top-level `partner_id`.
- `partner_id + non-cancelled route_chain` is invalid input and must not be persisted.
- No `is_partner_linked`, no third lifecycle field, no partner metadata inside hops, no data cleanup operation.

## Applicable Laws

Every slice must respect:

- **Universal Runtime Hygiene Laws.** No planning vocabulary in runtime code/comments. Slice labels in this plan are organizational only; do not bake them into runtime artifacts. No hidden defaults, dual-read fallbacks, or responsibility drift.
- **Translation Ownership Laws.** This plan should not introduce user-facing copy. If a slice touches backend-owned lifecycle copy, action labels, scanner labels, workspace labels, disabled reasons, or generated label lifecycle copy, it must use `messageKeys.shared.json` + `mapReadableMessage` with English and Arabic coverage.
- **Dynamic names rule.** Partner, account, company, city, location, and person names are data-owned and must not be translated through catalogues.

## Slice Summary

| Slice | Goal | Repos | Primary files | Risk |
|---|---|---|---|---|
| 1 — Runtime read-path invariant | Fix delivery/workspace/scanner/detail predicates so linked/on-platform final-mile shipments are delivery, not partner drop-off. | API | `shipments.service.js`; workspace, scanner/detail parity, pickup, dispatch tests | Medium |
| 2 — Clean write boundary | Portal sends single-mode payloads and API persists/rejects single-mode shapes only. | API + Portal | shipment create service/tests; customer-create form/tests | Medium |
| 3 — Labels + canonical docs | Align label fixtures and architecture docs with the invariant. | API | lifecycle doc, label doc, label template-data tests | Low |
| 4 — Final verification | Review the full diff against the audit, laws, tests, and no-regression checklist. | API + Portal as touched | full diff and targeted/full test runs | Low |

## Slice 1 — Runtime Read-Path Invariant

Goal: fix the observed delivery/workspace/scanner/detail bug without changing create payloads yet.

Primary files:

- API runtime: `src/modules/shipments/shipments.service.js`.
- Tests: `tests/shipments.driver-workspace.service.test.js`, `tests/shipments.scan-track-action-parity.contract.test.js`, `tests/shipments.actions.pickup.service.test.js`, `tests/shipments.actions.dispatch-to-driver.service.test.js`.

Implementation:

- Add one pure service helper near delivery-run predicates: `isOffPlatformPartnerShape(shipment)`.
- Definition: true only when `partner_id` is set and there are no non-cancelled `route_chain.hops`.
- Update `isStartDeliveryRunShipmentEligible`, `classifyDriverWorkspaceTask`, and `buildDropOffTargetDisplay` to use this helper instead of raw `shipment.partner_id`.
- Preserve route-chain authority: pending downstream account hop still produces account drop-off; final-hop to-address route-chain shipment produces delivery.
- Do not change action labels, disabled reason copy, endpoint contracts, event types, projection helpers, completed bucket behavior, or mobile.

Tests:

- Linked/on-platform final-hop fixture: route-chain hop on controlling account, no `partner_id`, driver-held, `to_address`, no expected receiver.
  - Workspace task is `deliver`.
  - `display.drop_off_target === null`.
  - Scan and Track/detail emit disabled `confirm_delivery` when no live run exists.
- Pending downstream account hop fixture:
  - Workspace task is `drop_off`.
  - `display.drop_off_target.type === 'account'`.
- Off-platform fixture: `partner_id` only, empty/all-cancelled hops.
  - Workspace task is `drop_off`.
  - `display.drop_off_target.type === 'partner'`.
- Active-run fanout:
  - Driver pickup or dispatch on final-hop linked/on-platform shape with live run records `out_for_delivery`.
- Predicate helper cases:
  - partner-only empty/all-cancelled hops => off-platform true.
  - route-chain non-cancelled hop with no partner => false.
  - no partner/no hops => false.

Verification:

- `git diff --check`
- `npx jest --runTestsByPath tests/shipments.driver-workspace.service.test.js`
- `npx jest --runTestsByPath tests/shipments.scan-track-action-parity.contract.test.js`
- `npx jest --runTestsByPath tests/shipments.actions.pickup.service.test.js tests/shipments.actions.dispatch-to-driver.service.test.js`
- `npx jest`
- Grep changed runtime additions for forbidden planning vocabulary.

Acceptance criteria:

- Final-hop linked/on-platform driver-held shipments show the delivery cascade, not drop-off.
- Pending downstream route-chain handoff still shows account drop-off.
- Off-platform partner-only flow still shows partner drop-off.
- The off-platform-shape helper is the single source for these predicates; no duplicate inline checks.

## Slice 2 — Clean Write Boundary

Goal: stop authoring the bad persisted shape. This is a coordinated API + portal slice so the portal does not keep sending a shape the API rejects.

Primary files:

- API runtime/tests: `src/modules/shipments/shipments.service.js`, `tests/shipments.create.routing.service.test.js`, `tests/shipments.create.endpoint-spec.test.js`, `tests/shipments.route-chain.validation.test.js`.
- Portal runtime/tests: `shanoo-portal/src/features/shipments/lib/customer-create-shipment-form.ts` and its form tests.

API:

- Linked/on-platform create persists `route_chain.hops[]` and `partner_id: null`.
- Regular/off-platform create persists `partner_id` and empty `route_chain.hops`.
- Any `partner_id + non-cancelled route_chain` input is rejected before persistence with the existing route/partner conflict error key unless current validation has a more precise existing key.
- Keep negative guardrails:
  - non-linked/off-platform partner + route_chain rejects;
  - linked partner + mismatched route_chain rejects;
  - no new error keys;
  - persistence remains dumb and receives already-clean context.

Portal:

- In customer-create shipment payload building:
  - selected carrier with `linked_account_id` sends route-chain only and omits `partner_id`;
  - selected carrier without `linked_account_id` sends `partner_id` only and omits route-chain;
  - existing `handover_method: 'drop_off'` behavior stays unchanged.
- Do not add frontend lifecycle inference or frontend translation of backend-owned labels.

Tests:

- API service create:
  - linked/on-platform create persists `partner_id: null` and route-chain hop set;
  - off-platform create persists `partner_id` and empty hops;
  - dual input rejects before `shipmentsRepository.createShipment`;
  - non-linked + route-chain and linked mismatch guardrails still reject.
- API endpoint create:
  - clean linked/on-platform request succeeds;
  - clean off-platform request succeeds;
  - invalid dual or mismatched request returns the existing error envelope.
- Route-chain validation:
  - reject dual input if validation owns the shape rule; otherwise service tests must prove rejection before persistence.
- Portal form tests:
  - linked partner payload contains `route_chain.hops[0].account_id` and no `partner_id`;
  - off-platform payload contains `partner_id` and no `route_chain`.

Verification:

- API: `git diff --check`, focused create/route-chain Jest files, then full `npx jest`.
- Portal: focused customer-create form tests, relevant shipment feature tests if present, typecheck if normally required.
- Grep API/portal create code to confirm no linked branch sends or persists top-level `partner_id`.

Acceptance criteria:

- New linked/on-platform shipments persist `route_chain` and `partner_id: null`.
- New off-platform shipments persist `partner_id` and no non-cancelled route-chain hops.
- Dual input is rejected before persistence.
- Portal no longer sends top-level `partner_id` for linked/on-platform carriers.

## Slice 3 — Labels + Canonical Docs

Goal: align tests and docs with the invariant. Label runtime code should not need a functional change because it is already route-chain-first.

Primary files:

- `tests/shipments.label-template-data.test.js`
- `docs/architecture/shipment-lifecycle-architecture.md`
- `docs/architecture/shipment-label-generation.md`

Implementation:

- Update label template-data fixtures:
  - linked/on-platform shape: no `partner_id`, route-chain hop account resolves, partner/carrier line uses account name;
  - off-platform shape: `partner_id` only, no non-cancelled hops, partner/carrier line uses partner name.
- Do not add a local linked-partner alias field. If product later wants the exact customer-selected alias, that requires separately approved non-lifecycle metadata.
- Update `shipment-lifecycle-architecture.md`:
  - remove dual-field linked-partner traceability as a canonical route mode;
  - state mutual exclusion between `partner_id` and non-cancelled route-chain hops;
  - keep off-platform partner and account-backed route-chain flows distinct.
- Update `shipment-label-generation.md`:
  - route-chain account name for on-platform/account-backed routing;
  - local partner name for off-platform `partner_id` only;
  - no raw IDs rendered.

Tests/checks:

- `npx jest --runTestsByPath tests/shipments.label-template-data.test.js`
- label builder tests if touched.
- `rg -n "linked-partner traceability|linked-traceability|partner_id\\s*\\+\\s*route_chain" docs/architecture/shipment-lifecycle-architecture.md docs/architecture/shipment-label-generation.md` should return no canonical-contract matches.
- `git diff --check`.

Acceptance criteria:

- Label tests use clean linked/on-platform and off-platform fixtures only.
- Lifecycle docs no longer describe dual-field linked-partner traceability as a route mode.
- Label docs describe route-chain account name vs off-platform partner name only.

## Slice 4 — Final Verification

Goal: verify the combined implementation against the audit and implementation laws before commit/merge/push.

Checklist:

- Read `implementation-laws.md`, `linked-partner-model-audit.md`, this clean-cut plan, lifecycle doc, label doc, and the full diff.
- Verify no runtime planning vocabulary was introduced.
- Verify no new copy violates Translation Ownership Laws.
- Verify no `is_partner_linked`, no third lifecycle field, no partner metadata inside route-chain hops.
- Verify no data cleanup scripts or old-shape support tests were introduced.
- Verify API and portal create paths author only single-mode shapes.
- Verify runtime delivery/workspace/scanner/detail behavior matches Slice 1 acceptance criteria.
- Verify docs no longer canonize `partner_id + route_chain` as linked-partner traceability.

Suggested commands:

- API focused tests from Slices 1–3.
- API full `npx jest`.
- Portal focused tests and typecheck/build checks normally used by the repo.
- `git diff --check` in each touched repo.
- `git diff --name-only` and `git ls-files --others --exclude-standard` to confirm scope.

## Dependency Graph

```text
Slice 1: Runtime read-path invariant
    ↓
Slice 2: Clean write boundary (API + Portal)
    ↓
Slice 3: Labels + canonical docs
    ↓
Slice 4: Final verification
```

Slice 2 intentionally combines API and portal because the API should not reject a shape the portal still sends, and the portal should not rely on API cleanup of a bad shape. This is a clean local cut, not a transition rollout.

## Non-Goals

- No mobile changes.
- No data cleanup operation.
- No new event types, projection behavior, route-chain helper semantics, completed-bucket behavior, or scanner/mobile descriptor contracts.
- No new message keys unless implementation unexpectedly touches backend-owned user-facing copy.
- No commits or pushes from this plan; each slice should be reviewed independently.
