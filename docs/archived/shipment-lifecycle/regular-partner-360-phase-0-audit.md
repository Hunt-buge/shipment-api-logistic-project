# Regular Partner 360 — Phase 0 Audit

> **Historical note.** This document is source material. For current shipment lifecycle truth, use [`shipment-lifecycle-architecture.md`](../../architecture/shipment-lifecycle-architecture.md); code and tests remain authoritative.

Date: 2026-05-06

Scope: confirm assumptions in
[regular-partner-360-completion-plan.md](regular-partner-360-completion-plan.md)
against current code, fixtures, and tests before any Phase 1 implementation.

This is an audit-only document. It captures the state of the codebase
_before_ Slice 1 and Slice 2 landed. It is preserved as the Phase 0
baseline; the matrix and assumption checks below describe pre-Slice-1
behavior.

> **Post-Slice-1 / Slice-2 update.** Slice 1 added
> `isRegularPartnerOutcomeReportEligible` and a second branch on
> `report_delivered` (same key, same endpoint, label `Report Delivered`
> for `to_address` and `Report Collected` for `pickup_location`). Slice
> 2 widened the portal `NextActionKey` union to the full backend
> contract. Where the audit predicted `next_action: null` post-handoff,
> the merged behavior is now `next_action.key = 'report_delivered'` for
> eligible admin/operations on the current Shanoo controlling account.
> Drivers remain ineligible after partner handoff. For the current
> contract see
> [regular-partner-360-completion-plan.md](regular-partner-360-completion-plan.md)
> and
> [shipment-actions-button-plan.md § "Action: report_delivered (Path A / Path B)"](shipment-actions-button-plan.md).
> The preserved audit matrix and Phase 1 file-change notes below still
> contain pre-Slice-1 phrases such as post-handoff `next_action: null`
> and deferred post-handoff behavior; those phrases are baseline
> evidence, not the current contract.

## 1. Audit Matrix

Pure regular/off-platform partner shape, baseline:

- `partner_id` present
- `route_chain.hops = []`
- `origin_account_id = current_account_id = A`
- no `pickup_location_id` (to_address) or a non-account-owned id (pickup_location)
- delivery type varies per row

| Row / State                                                                    | `to_address`                                                                                                                                               | `pickup_location`                                                                                                                                                                                             | admin (A)                                         | operations (A)            | current driver                                                                                         | non-current driver |
| ------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------- | ------------------------- | ------------------------------------------------------------------------------------------------------ | ------------------ |
| **`created`** (current_holder = sender)                                        | resolver returns `pickup` (Record Pickup, requires driver_user_id)                                                                                         | same                                                                                                                                                                                                          | `pickup` w/ driver_select                         | `pickup` w/ driver_select | `pickup` _Confirm Pickup_ (no body) when active driver role + controlling account                      | `null`             |
| **`in_transit` w/ driver holder, pre-partner handoff**                         | resolver returns `transfer_to_partner` _Report Handover_                                                                                                   | same                                                                                                                                                                                                          | `transfer_to_partner` _Report Handover_ (no body) | same                      | `transfer_to_partner` _Confirm Handover_ (no body) ONLY when `current_holder.user_id === user.user_id` | `null`             |
| **post-`transfer_to_partner` (current_holder = partner, status `in_transit`)** | resolver returns `null` (out_for_delivery deferred)                                                                                                        | resolver returns `null` (auto-transition to ready_for_pickup does NOT fire — projection rule keys on account holder, not partner holder)                                                                      | `null` (Phase 1 should surface outcome report)    | same                      | `null` (driver no longer current holder; never eligible after handoff)                                 | `null`             |
| **`out_for_delivery`**                                                         | not currently reachable in the regular partner flow (dispatch_to_driver predicate excludes `current_holder.holder_type === 'partner'`); stays out of scope | not applicable to pickup_location at all (`dispatch_to_driver` requires `delivery_type === 'to_address'`)                                                                                                     | n/a in Phase 1                                    | n/a                       | n/a                                                                                                    | n/a                |
| **`ready_for_pickup`**                                                         | not produced for to_address                                                                                                                                | not produced via projection for the regular partner flow (rule fires on a final account hop, but the partner shape has no hops). The status only appears here if a future slice adds a partner→location step. | not currently applicable                          | n/a                       | n/a                                                                                                    | n/a                |
| **`delivered`** (post outcome report)                                          | `null`                                                                                                                                                     | `null`                                                                                                                                                                                                        | `null`                                            | `null`                    | `null` (driver was not actor)                                                                          | `null`             |

Column legend / per-cell facts (unchanged across rows unless noted):

- **active account context** = `A` (origin = current_account_id); other accounts have no standing.
- **endpoint/body where action exists**:
  - `pickup` → `POST /shipments/:id/actions/pickup`; admin/operations body `{ driver_user_id }`, driver body `{}`.
  - `transfer_to_partner` → `POST /shipments/:id/actions/transfer-to-partner`; body `{}` (any field rejected by `accountCustodyActionValidation`).
  - **Phase 1 target**: `report_delivered` → `POST /shipments/:id/actions/report-delivered`; body `{}`. See §3.4 — eligibility predicate must be NEW; cannot reuse `isReportDeliveredEligible` as-is.
- **scanner-result** for the regular partner flow:
  - `created` → `pickup` action envelope for the eligible driver; `shipment_view` otherwise.
  - `in_transit` w/ driver holder + `partner_id` + empty hops → `shipment_view` (scanner skips `transfer_to_partner` by design — `resolveScannerAction` only dispatches `created → pickup`, `in_transit → transfer_to_location`, `out_for_delivery → confirm_delivery`).
  - post-`transfer_to_partner` (partner holder) → `shipment_view`.
  - `delivered` → `shipment_view`.

References:

- Resolver cascade and predicates: [shipments.service.js:2205](src/modules/shipments/shipments.service.js#L2205), [shipments.service.js:2522](src/modules/shipments/shipments.service.js#L2522), [shipments.service.js:2654](src/modules/shipments/shipments.service.js#L2654).
- Scanner dispatch: [shipments.service.js:2044](src/modules/shipments/shipments.service.js#L2044).
- Projection rules: [shipment_events.projection.js:219](src/modules/shipments/shipment_events.projection.js#L219), [shipment_events.projection.js:300](src/modules/shipments/shipment_events.projection.js#L300).
- Existing tests: [shipments.actions.transfer-to-partner.service.test.js](tests/shipments.actions.transfer-to-partner.service.test.js), [shipments.detail-view.next-action.integration.test.js:212-334](tests/shipments.detail-view.next-action.integration.test.js#L212-L334), [shipments.scanner-result.slice-4.test.js:286-309](tests/shipments.scanner-result.slice-4.test.js#L286-L309).

## 2. Assumption Checks

### Assumption 1 — Pure regular/off-platform partner route shape

**Confirmed.** Create flow stores `partner_id`, leaves `route_chain.hops = []`, and keeps `current_account_id = origin_account_id` for logistics-self-handling routes. Coexistence rule (`partner_id` + non-empty hops only when `partner.linked_account_id` matches a hop) is enforced at create time. See [shipments.service.js:300-376](src/modules/shipments/shipments.service.js#L300-L376) and [shipments.service.js:406-453](src/modules/shipments/shipments.service.js#L406-L453).

### Assumption 2 — `transfer_to_partner` eligibility

**Confirmed.** `isTransferToPartnerEligible` requires:

- `current_status === 'in_transit'`
- `partner_id` present
- `isCurrentControllingAccount(shipment, accountId)` true
- `route_chain.hops.length === 0` (linked-partner traceability hops are not allowed to pass — see test "account route_chain shipment with partner_id still surfaces transfer_to_account")
- `current_holder.holder_type === 'driver'`

[shipments.service.js:2654-2667](src/modules/shipments/shipments.service.js#L2654-L2667). Tests cover every clause: [shipments.actions.transfer-to-partner.service.test.js:86-181](tests/shipments.actions.transfer-to-partner.service.test.js#L86-L181).

Note: the eligibility predicate uses `hops.length === 0`, so any linked-partner traceability hop (even cancelled) blocks `transfer_to_partner`. The plan reads "no route-chain hops exist", which matches this stricter rule. No drift.

### Assumption 3 — `transfer_to_partner` behavior

**Confirmed.** `performTransferToPartnerAction` ([shipments.service.js:3592-3661](src/modules/shipments/shipments.service.js#L3592-L3661)):

- records `event_type: 'transferred'` with `to_holder = { holder_type: 'partner', partner_id: shipment.partner_id }`
- never passes `afterProjectionWrite` → `route_chain` not mutated (asserted in test at [shipments.actions.transfer-to-partner.service.test.js:237-245](tests/shipments.actions.transfer-to-partner.service.test.js#L237-L245))
- `applyAccountResponsibility` is a no-op for non-account `to_holder` → `current_account_id` preserved (asserted in test at [shipments.actions.transfer-to-partner.service.test.js:247-256](tests/shipments.actions.transfer-to-partner.service.test.js#L247-L256))
- admin/operations label `Report Handover`, current driver label `Confirm Handover` ([shipments.service.js:2674-2701](src/modules/shipments/shipments.service.js#L2674-L2701))

### Assumption 4 — Post-`transfer_to_partner` current behavior

**Confirmed.**

- `current_holder.holder_type = 'partner'` set by projection's `applyTransferred` ([shipment_events.projection.js:281-287](src/modules/shipments/shipment_events.projection.js#L281-L287)).
- `current_status = 'in_transit'` preserved (transferred to partner is not a final-pickup-location-account handover, so the `ready_for_pickup` auto-transition rule does not fire — it requires `to_holder.holder_type === 'account'`).
- `next_action: null` for admin/operations (no resolver branch fires; cascade falls through to the end). Pinned at [shipments.actions.transfer-to-partner.service.test.js:383-394](tests/shipments.actions.transfer-to-partner.service.test.js#L383-L394) and [shipments.detail-view.next-action.integration.test.js:322-333](tests/shipments.detail-view.next-action.integration.test.js#L322-L333).
- scanner-result returns `shipment_view` for partner-held shipments — pinned at [shipments.scanner-result.slice-4.test.js:297-309](tests/shipments.scanner-result.slice-4.test.js#L297-L309).

### Assumption 5 — Reuse of `POST /shipments/:id/actions/report-delivered`

**Reuse the endpoint, but add a NEW eligibility predicate. The existing `isReportDeliveredEligible` is structurally INCOMPATIBLE with the regular partner outcome-report shape and must NOT be widened.**

Why the existing predicate fails: [shipments.service.js:2522-2534](src/modules/shipments/shipments.service.js#L2522-L2534) requires `!isCurrentControllingAccount(shipment, accountId)` and `hasAcceptedCustodyHistory(shipment, accountId)` AND `getExpectedRouteReceiverAccountId(shipment) === null`.

For the regular partner outcome-report shape post-handoff:

- active account A IS the current controller (`current_account_id = A`) → existing predicate immediately rejects on the first clause.
- so the orchestrator at [shipments.service.js:3448-3450](src/modules/shipments/shipments.service.js#L3448-L3450) throws `shipment_report_delivered_not_eligible` for the partner-held outcome report.

Implication: reusing the endpoint **and** keeping account-route escape-hatch invariants requires a separate predicate, e.g. `isRegularPartnerOutcomeReportEligible(shipment, accountId)` checked in DISJUNCTION with `isReportDeliveredEligible` at both the resolver and the orchestrator. The plan §7 already commits to this — the audit confirms the direction is the only safe one.

Shape of the new predicate:

- `current_status === 'in_transit'`
- `current_holder?.holder_type === 'partner'`
- `current_holder?.partner_id` matches `shipment.partner_id`
- `partner_id` present
- `route_chain.hops.length === 0` (mirror `transfer_to_partner` to avoid linked-partner crossover; cancelled-only hops should NOT make this eligible because the symmetry with handoff matters more than the cancelled-fallback rule already used at create time)
- `isCurrentControllingAccount(shipment, accountId)` true
- role is `admin` or `operations` (driver false — see Assumption 3 / plan §5 Driver eligibility)

This predicate is mutually exclusive with `isReportDeliveredEligible` on `isCurrentControllingAccount`, so the two cannot fire together. See §3 below for risks.

### Assumption 6 — `pickup_location` outcome copy is label-level only

**Confirmed safe.** `applyDelivered` ([shipment_events.projection.js:300-310](src/modules/shipments/shipment_events.projection.js#L300-L310)) sets `current_status = 'delivered'` regardless of `delivery_type`. No projection branch needs the `pickup_location` distinction. The plan's "Report Collected" copy is purely a per-label override at the resolver — implementation can be `delivery_type === 'pickup_location' ? 'Report Collected' : 'Report Delivered'`.

`deriveConfirmationState` always returns `'reported'` for `event_type === 'delivered'` ([shipments.service.js:4399-4404](src/modules/shipments/shipments.service.js#L4399-L4404)) — admin/ops actor identity vs. recipient is irrelevant.

### Assumption 7 — No account-route escape hatch is weakened

**Confirmed, with one design constraint.**

- `report_handover` predicate ([shipments.service.js:2572-2579](src/modules/shipments/shipments.service.js#L2572-L2579)) requires both an active-unresolved hop AND a pending hop strictly after it. Pure regular-partner shape has zero hops → predicate never fires. ✓
- `report_delivered` predicate (existing) requires `!isCurrentControllingAccount` AND `getExpectedRouteReceiverAccountId === null`. For regular partner, the active account IS the controller → predicate never fires. ✓
- New `isRegularPartnerOutcomeReportEligible` requires `isCurrentControllingAccount === true` AND `route_chain.hops.length === 0` AND `current_holder.holder_type === 'partner'`. For an account-route shipment with pending hops, this predicate cannot fire (hops nonzero). For a stuck-account-receiver case with origin actor, this predicate cannot fire (origin is not current controller). ✓
- `partner_id` does not grant standing today and must not in Phase 1; the new predicate keys on `current_account_id` standing only.

Design constraint: the resolver cascade order must keep `report_handover` BEFORE `report_delivered` AND keep both BEFORE the new partner outcome-report branch. As long as `isCurrentControllingAccount` is the discriminator, ordering is safe — but a future predicate refactor that drops the `isCurrentControllingAccount === true` clause from the new helper would silently let a regular partner outcome report fire from a non-current account. This belongs in the predicate's comment block.

### Assumption 8 — Portal action keys

**Plan reads correctly: portal currently lacks alignment for 5 of the 10 backend action keys.**

Current `NextActionKey` union at [ShipmentDetailView.tsx:69-74](shanoo-portal/src/features/shipments/components/ShipmentDetailView.tsx#L69-L74):

```
'pickup' | 'dispatch_to_driver' | 'confirm_delivery' | 'confirm_collection' | 'transfer_to_location'
```

Missing keys backend already emits today (every one is exercised in API tests):

- `receive_from_account` (Confirm Receipt)
- `report_handover`
- `report_delivered`
- `transfer_to_account`
- `transfer_to_partner`

Effect: the `ShipmentActionCard` component itself is data-driven (reads `endpoint` / `method` / `label` / `requires`) so it functionally renders these actions today. The TypeScript narrowing at [ShipmentDetailView.tsx:76-82](shanoo-portal/src/features/shipments/components/ShipmentDetailView.tsx#L76-L82) is the only gap — any consumer that switches on `key` would type-error, and the union currently misrepresents the contract.

Two ancillary issues found while reading the portal:

- The two-step driver-select branch ([ShipmentDetailView.tsx:843](shanoo-portal/src/features/shipments/components/ShipmentDetailView.tsx#L843)) hard-codes `t('shipments_detail.action_confirm_pickup')` for the inner Confirm button. For `dispatch_to_driver` (admin/ops) — already shipped — that copy reads "Confirm pickup" instead of "Dispatch to <Name>". Phase 1 doesn't introduce this bug, but if portal copy is touched anyway it's worth fixing in the same PR.
- The aria-label on the dropdown trigger ([ShipmentDetailView.tsx:742](shanoo-portal/src/features/shipments/components/ShipmentDetailView.tsx#L742)) falls back to `t('shipments_detail.action_record_pickup')` for the same reason. Backend always supplies a label; the fallback is dead path, but Phase 1 should drop the fallback to avoid drift.

Mobile scanner does not need widening: `ScannerAction.key` is `string` ([shanoo-mobile/src/features/scanner/lib/scannerResult.types.ts:10](shanoo-mobile/src/features/scanner/lib/scannerResult.types.ts#L10)), and the backend never emits new scanner actions in this phase.

### Assumption 9 — Scanner scope unchanged

**Confirmed.** `resolveScannerAction` ([shipments.service.js:2044-2075](src/modules/shipments/shipments.service.js#L2044-L2075)) is a status-disjoint dispatch:

- `created` → `pickup`
- `in_transit` → `transfer_to_location`
- `out_for_delivery` → `confirm_delivery`

Nothing else, ever. There is no branch for `transfer_to_partner`, `report_delivered`, `report_handover`, or `confirm_collection`. Tests pin every fall-through at [shipments.scanner-result.slice-4.test.js:286-343](tests/shipments.scanner-result.slice-4.test.js#L286-L343).

## 3. Risks, Drift, and Recommended Plan Adjustments

### 3.1 (No drift) — `transfer_to_partner` is fully implemented

The plan's Ground Truth section is accurate. The only remaining gap is the post-handoff regular partner outcome report.

### 3.2 Reused-endpoint design is the right call, but document the disjunction

Plan §5 says "reuse the existing business action endpoint when it does not blur semantics" and §7 says "Use separate helpers/predicates." Reading them together is correct, but the orchestrator-side disjunction is the part that needs an inline comment so a future reader does not collapse the predicates. Suggested resolver-cascade ordering remains:

```
pickup
  → receive_from_account
  → report_handover
  → report_delivered  (existing escape hatch — final-only, !isCurrentControllingAccount)
  → transfer_to_account
  → transfer_to_partner
  → report_delivered  (NEW partner outcome report — current controller, partner holder, empty hops)
  → transfer_to_location
  → dispatch_to_driver
  → confirm_delivery
  → confirm_collection
```

The two `report_delivered` resolver branches both emit the same `key: 'report_delivered'` and `endpoint`. Differing labels (`Report Delivered` for to_address, `Report Collected` for pickup_location) come only from the partner outcome-report branch.

### 3.3 Plan §5 driver-eligibility wording is correct

> Driver eligibility after partner handoff is intentionally false. Once custody is reported with the off-platform partner, a Shanoo driver is no longer the current holder.

This is stronger than just role-gating: even if a driver belongs to A, they are excluded structurally because `current_holder.holder_type === 'partner'` (not driver) — `transfer_to_partner` already narrowed driver eligibility to "current driver holder," and that pathway disappears the moment the partner becomes the holder. The new predicate stays admin/operations only; no role-narrowing helper is needed beyond the explicit role check.

### 3.4 Single small adjustment to the plan

Plan §5 currently lists eligibility but does NOT spell out that the existing `isReportDeliveredEligible` predicate is mutually exclusive with the new one. Recommend adding one bullet to §7 (or a one-liner to §5) along the lines of:

> The new `isRegularPartnerOutcomeReportEligible` is structurally disjoint from `isReportDeliveredEligible` on `isCurrentControllingAccount` — the predicates can never fire together, so the orchestrator's accept-either logic cannot conflate them. The accept-either logic must use neutral error keys when constructing the not-eligible failure (do NOT throw `shipment_report_delivered_not_eligible` from the partner outcome-report branch and `shipment_partner_outcome_report_not_eligible` from the legacy branch — pick one error key shared by both branches, since clients only see "your action is not the current available action").

This is the only doc clarification the audit recommends. No other plan content is wrong.

### 3.5 Out-of-scope discoveries (not required for Phase 1)

- The portal's two-step driver-select inner button hard-codes "Confirm pickup" copy — flagged in Assumption 8. Worth fixing if the portal is touched anyway.
- `ShipmentActionCard` does not yet have a test scenario for `transfer_to_partner` admin label vs current-driver label, even though the backend integration test pins both. The portal test plan in plan §13 already covers this.

## 4. Phase 1 Files to Change

Backend (`shanoo-api`):

- **[src/modules/shipments/shipments.service.js](shanoo-api/src/modules/shipments/shipments.service.js)** —
  - add `isRegularPartnerOutcomeReportEligible(shipment, accountId)` near `isReportDeliveredEligible` (with full predicate-comment block including the non-mutation invariants and the cross-branch disjunction note)
  - extend `resolveReportDeliveredNextAction` to also fire when the new predicate is true; pick the label per `delivery_type`
  - extend `performReportDeliveredAction` to accept either predicate; switch the `from_holder` snapshot construction to read from `current_holder` (already neutral — `buildHolderSnapshotOrThrow` works for partner holders too)
  - keep `recordShipmentEvent` unchanged
- **[src/modules/shipments/shipment_events.projection.js](shanoo-api/src/modules/shipments/shipment_events.projection.js)** — no changes needed; `applyDelivered` already covers the partner→recipient case.
- **[src/modules/shipments/shipments.routes.js](shanoo-api/src/modules/shipments/shipments.routes.js)** — no new route. Update the existing `report-delivered` route's swagger description to mention the partner outcome-report branch.
- **[src/modules/shipments/shipments.validation.js](shanoo-api/src/modules/shipments/shipments.validation.js)** — `accountCustodyActionValidation` already enforces empty body. No change.

Backend tests (`shanoo-api`):

- **[tests/shipments.actions.report-delivered.service.test.js](shanoo-api/tests/shipments.actions.report-delivered.service.test.js)** — add a "regular partner outcome report" describe block:
  - `to_address` partner-held + admin/ops → resolver returns `report_delivered` (label `Report Delivered`)
  - `pickup_location` partner-held + admin/ops → resolver returns `report_delivered` (label `Report Collected`)
  - driver after partner handoff → resolver returns `null`
  - non-current account (no standing) → resolver returns `null`
  - orchestrator `performReportDeliveredAction` records `delivered` event with `from_holder = { holder_type: 'partner', partner_id }` and `to_holder = { holder_type: 'recipient' }`; result `current_status = 'delivered'`; `route_chain` not mutated; `current_account_id` unchanged; `partner_id` unchanged
  - second submit after `delivered` → predicate rejects (status no longer `in_transit`)
- **[tests/shipments.actions.report-delivered.endpoint-spec.test.js](shanoo-api/tests/shipments.actions.report-delivered.endpoint-spec.test.js)** — add: HTTP 200 for partner-held shape; HTTP 400 + `shipment_action_field_not_allowed` for any body field.
- **[tests/shipments.actions.report-handover.endpoint-spec.test.js](shanoo-api/tests/shipments.actions.report-handover.endpoint-spec.test.js)** — already exists (plan §12 marks it as "add if missing"; audit confirms it does exist, no action needed).
- **[tests/shipments.actions.transfer-to-partner.service.test.js](shanoo-api/tests/shipments.actions.transfer-to-partner.service.test.js)** —
  - update the post-handoff `null` test to assert resolver returns `report_delivered` instead, OR keep the `null` assertion + add a sibling test for the new shape (preferred to keep regression coverage for "out-for-delivery is still deferred").
- **[tests/shipments.detail-view.next-action.integration.test.js](shanoo-api/tests/shipments.detail-view.next-action.integration.test.js)** —
  - add `describe('post-partner-handoff outcome report')`: regular partner shape with `current_holder.holder_type = 'partner'` → admin sees `report_delivered`; pickup_location variant sees same key with `Report Collected` label.
  - add: post-outcome-report (status `delivered`, holder `recipient`) → `next_action: null`.
- **[tests/shipments.scanner-result.slice-4.test.js](shanoo-api/tests/shipments.scanner-result.slice-4.test.js)** —
  - add: status `in_transit` + partner holder + driver context → `shipment_view` (regression on scanner read-only).

Portal (`shanoo-portal`):

- **[src/features/shipments/components/ShipmentDetailView.tsx](shanoo-portal/src/features/shipments/components/ShipmentDetailView.tsx)** — widen `NextActionKey` union to include `receive_from_account | report_handover | report_delivered | transfer_to_account | transfer_to_partner`.
- **[src/features/shipments/components/ShipmentDetailView.test.tsx](shanoo-portal/src/features/shipments/components/ShipmentDetailView.test.tsx)** — add render tests for `transfer_to_partner` (admin label `Report Handover`; driver label `Confirm Handover`); `report_delivered` (label `Report Delivered` and `Report Collected`); `receive_from_account`; `report_handover`; `transfer_to_account`. All `requires: []` so they share the no-input button branch — one parameterized test is fine.

Mobile (`shanoo-mobile`):

- **No changes.** Scanner contract already accepts arbitrary `key: string`; backend does not emit new scanner actions in this phase.

Docs:

- **[docs/architecture/regular-partner-360-completion-plan.md](shanoo-api/docs/architecture/regular-partner-360-completion-plan.md)** — append the §3.4 clarification from this audit (predicate disjunction note + neutral error key).
- **[docs/architecture/shipment-actions-button-plan.md](shanoo-api/docs/architecture/shipment-actions-button-plan.md)** — under "Future Actions" item 8 ("out-for-delivery after `transfer_to_partner` — deferred"), add a sibling line documenting that `report_delivered` now has a partner outcome-report branch surfaced after `transfer_to_partner`. Cascade comment in the resolver should mirror this.
- **[docs/architecture/shipment-routing-plan.md](shanoo-api/docs/architecture/shipment-routing-plan.md)** — confirm the "Local Partner Transfer" event-behavior section already implies a follow-up `delivered` event; reaffirm `partner_id` does not grant standing for the outcome report (the active account standing comes from `current_account_id`).

## 5. Verification Commands

From `shanoo-api`:

```bash
npm test -- tests/shipments.actions.report-delivered.service.test.js
npm test -- tests/shipments.actions.report-delivered.endpoint-spec.test.js
npm test -- tests/shipments.actions.report-handover.endpoint-spec.test.js
npm test -- tests/shipments.actions.report-handover.service.test.js
npm test -- tests/shipments.actions.transfer-to-partner.service.test.js
npm test -- tests/shipments.actions.transfer-to-partner.endpoint-spec.test.js
npm test -- tests/shipments.detail-view.next-action.integration.test.js
npm test -- tests/shipments.detail-view.endpoint-spec.test.js
npm test -- tests/shipments.scanner-result.pickup.test.js
npm test -- tests/shipments.scanner-result.slice-4.test.js
git diff --check
```

From `shanoo-portal`:

```bash
npm test -- src/features/shipments/components/ShipmentDetailView.test.tsx
git diff --check
```

From `shanoo-mobile` (no expected changes):

```bash
npm test -- src/features/scanner
git diff --check
```

Manual smoke (reuses plan §15):

1. Create regular partner `to_address` shipment; record pickup; report/confirm handoff to partner.
2. Verify admin/ops detail surfaces `Report Delivered`; submit; status `delivered`, `route_chain` empty (unchanged), `current_account_id` unchanged, `partner_id` unchanged.
3. Repeat for `pickup_location` shipment; verify the label reads `Report Collected` while the resolved `event_type` is still `delivered`.
4. Verify scanner returns `shipment_view` (read-only) at every regular-partner state: pre-pickup, pre-partner-handoff, post-partner-handoff, post-outcome-report.
5. Verify driver portal/mobile detail returns `next_action: null` after partner handoff (driver is no longer the current holder).
