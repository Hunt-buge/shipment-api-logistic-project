# Regular Partner 360 Completion Plan

> **Historical note.** This document is source material. For current shipment lifecycle truth, use [`shipment-lifecycle-architecture.md`](../../architecture/shipment-lifecycle-architecture.md); code and tests remain authoritative.

Date: 2026-05-06

## 1. Purpose

Finish the regular/off-platform partner shipment flow after the already
implemented `transfer_to_partner` handoff.

The goal is a complete 360 flow where admins, operations users, and
drivers can correctly view, confirm, report, scan, and submit the right
action at each step without duplicating backend authority in the
frontend.

This plan covers regular/off-platform partners represented by
`partner_id`, not account-backed logistics partners represented by
`route_chain` hops.

## 2. Current Ground Truth

Current implementation covers the full Slice 1 + Slice 2 flow:

- shipment create can store a local/off-platform `partner_id`
- the shipment has no account-backed `route_chain` hops for a pure
  regular partner route
- after pickup, backend can surface `transfer_to_partner`
- admin/operations label is `Report Handover`
- current-driver label is `Confirm Handover`
- submitting `transfer_to_partner` records a `transferred` event to
  `to_holder = { holder_type: 'partner', partner_id }`
- `current_account_id` remains the current Shanoo account
- `route_chain` is not mutated
- `partner_id` grants no account standing

Post-`transfer_to_partner` projection (unchanged from pre-Slice-1):

- `current_holder.holder_type = 'partner'`
- `current_status = 'in_transit'`

Post-`transfer_to_partner` next action (Slice 1):

- eligible admin/operations on the current Shanoo controlling account
  receive `next_action.key = 'report_delivered'`
- label is `Report Delivered` for `delivery_type = 'to_address'`
- label is `Report Collected` for `delivery_type = 'pickup_location'`
- endpoint stays `POST /shipments/:id/actions/report-delivered`
- request body is `{}`; any field is rejected at the validator
- drivers are intentionally ineligible — once custody is reported with
  the off-platform partner, a Shanoo driver is no longer the current
  holder
- after a successful submit, `current_status = 'delivered'`,
  `current_holder = { holder_type: 'recipient' }`, and `route_chain`,
  `current_account_id`, and `partner_id` are unchanged

Portal alignment (Slice 2):

- `ShipmentDetailView` accepts the full backend `next_action` key union
  including `report_delivered`, `transfer_to_partner`,
  `receive_from_account`, `report_handover`, and `transfer_to_account`
- the action card renders `nextAction.label` for both no-input and
  driver-select branches; no key-based switching, no frontend
  eligibility logic
- the inner Confirm button on the driver-select branch reuses the
  backend label rather than the previous hard-coded pickup copy

## 3. Scope Decisions

In scope:

- Phase 0 audit matrix before implementation.
- Backend regular partner outcome report after partner handoff.
- Portal Shipment Detail / 360 action rendering for all backend-derived
  action keys.
- Focused API and portal tests.
- Scanner regression checks that scanner scope did not widen.
- Docs update for regular partner outcome reporting.

Out of scope:

- New scanner support for `transfer_to_partner`.
- New scanner support for `report_delivered`, `report_handover`, or
  `confirm_collection`.
- Giving local/off-platform partners Shanoo account standing.
- Moving `current_account_id` to a local/off-platform partner.
- Turning regular partners into locations or route-chain hops.
- Adding `available_actions` or a broad frontend action menu.

## 4. Phase 0 Audit Matrix

Before changing code, build a current-state action matrix from code,
fixtures, and tests.

Rows:

- `created`
- `in_transit` with driver holder
- post-`transfer_to_partner` with partner holder
- `out_for_delivery`
- `ready_for_pickup`
- `delivered`

Columns:

- `to_address`
- `pickup_location`
- admin
- operations
- current driver
- non-current driver

For each cell, record:

- active account context
- current holder
- route-chain shape
- expected `next_action.key` or `null`
- endpoint and request body
- expected scanner-result behavior

This audit should confirm that the new partner outcome report does
not collide with account-route escape hatches or own-network close-out
actions.

## 5. Backend Regular Partner Outcome Report

Add an outcome-report surface for the post-partner-handoff state.

Business meaning:

- for `to_address`, the current Shanoo controlling account reports that
  the off-platform partner delivered the shipment to the recipient
- for `pickup_location`, the current Shanoo controlling account reports
  that the recipient collected the shipment from the off-platform
  partner

The customer is not the actor for this action. The regular partner is
also not the actor in Shanoo, because it is off-platform and has no
Shanoo account standing. The actor is the Shanoo account that still
controls the shipment in the system after handing physical custody to
the partner.

Preferred approach: reuse the existing business action endpoint when it
does not blur semantics:

```text
POST /shipments/:id/actions/report-delivered
```

Eligible regular partner outcome-report state:

- `partner_id` is present
- `route_chain.hops` is empty or absent
- `current_holder.holder_type === 'partner'`
- `current_holder.partner_id` matches shipment `partner_id`
- `current_status === 'in_transit'`
- active account has standing through `current_account_id`
- active account is still the current controlling Shanoo account
- actor role is `admin` or `operations`

Driver eligibility after partner handoff is intentionally false. Once
custody is reported with the off-platform partner, a Shanoo driver is no
longer the current holder.

## 6. Event And Projection Behavior

The regular partner outcome report records a `delivered` event:

```json
{
  "event_type": "delivered",
  "from_holder": {
    "holder_type": "partner",
    "partner_id": "<shipment.partner_id>"
  },
  "to_holder": {
    "holder_type": "recipient"
  }
}
```

Expected projection:

- `current_status = 'delivered'`
- `current_holder = { holder_type: 'recipient' }`
- `confirmation_state = 'reported'`
- `current_account_id` unchanged
- `partner_id` unchanged
- `route_chain` unchanged

For `pickup_location` shipments, the operational outcome event is still
`delivered` to the recipient holder. Product copy may label the action
as `Report Collected`, but the event type does not need a new value.

## 7. Keep Escape Hatches Separate

Do not widen the existing prior-custodian `report_delivered` predicate
in place if that would blur account-route behavior.

Use separate helpers/predicates, for example:

- `isReportDeliveredEligible(...)` for current final-only
  accepted-custody escape hatch
- `isRegularPartnerOutcomeReportEligible(...)` for the partner-held
  outcome report

These predicates are structurally disjoint:

- `isReportDeliveredEligible(...)` requires the active account not to be
  the current controlling account
- `isRegularPartnerOutcomeReportEligible(...)` requires the active
  account to be the current controlling account

The action endpoint can accept either predicate, but it should use the
same client-facing not-eligible error key for both branches. Clients only
need to know that the requested action is not currently available; they
do not need a different error vocabulary for the partner outcome branch.

The existing account-route rules must remain true:

- `report_handover` owns non-final stuck receiver states when a pending
  downstream account hop remains
- `report_delivered` escape hatch remains final-only for prior accepted
  custodians
- no action may skip a pending account-backed route hop
- local/off-platform `partner_id` grants no Shanoo standing

## 8. Backend Action Cascade

The `resolveShipmentNextAction` cascade should remain backend-owned and
emit only one strict next action.

Regular partner flow target:

```text
created
  -> pickup
  -> transfer_to_partner
  -> report_delivered (Report Delivered / Report Collected)
  -> delivered
```

Implementation slices:

1. **Slice 1 — API regular partner outcome report (implemented)**
   - added `isRegularPartnerOutcomeReportEligible`
   - reused `POST /shipments/:id/actions/report-delivered`
   - kept `isReportDeliveredEligible` separate
   - added service, endpoint, detail-view integration, and scanner
     regression tests
   - updated route docs/comments for the widened report-delivered
     surface

2. **Slice 2 — Portal 360 action alignment (implemented)**
   - widened `ShipmentDetailView` action typing to all backend
     `next_action` keys
   - added action rendering/submission tests for the missing no-input
     backend actions
   - covered role-specific `transfer_to_partner` labels
   - covered `Report Delivered` and `Report Collected`
   - replaced the stale hard-coded pickup copy on the driver-select
     branch with the backend `nextAction.label`

3. **Slice 3 — Docs and verification sweep (in progress)**
   - update active architecture docs to reflect merged Slice 1/2
     behavior
   - run focused API, portal, and scanner regression suites
   - run manual smoke for both `to_address` and `pickup_location`
     regular partner flows

Do not combine Slice 1 and Slice 2 unless the API tests are already
green. The backend action contract should be pinned before the portal
renders the new state.

Account-backed route flow remains separate:

```text
pickup
  -> receive_from_account
  -> report_handover
  -> report_delivered
  -> transfer_to_account
```

Own-network flow remains separate:

```text
transfer_to_location
  -> confirm_collection

dispatch_to_driver
  -> confirm_delivery
```

## 9. Portal Detail / 360 Surface

Portal must stay a thin renderer of backend `next_action`.

Update `ShipmentDetailView` action typing to accept every backend action
key it can receive:

- `pickup`
- `receive_from_account`
- `report_handover`
- `report_delivered`
- `transfer_to_account`
- `transfer_to_partner`
- `dispatch_to_driver`
- `transfer_to_location`
- `confirm_delivery`
- `confirm_collection`

Rules:

- frontend does not decide eligibility
- frontend uses backend `label`
- frontend uses backend `endpoint`
- frontend uses backend `method`
- `requires: []` submits `{}`
- `driver_select` submits `{ driver_user_id }`
- success invalidates/refetches shipment detail
- error copy comes from API message resolution

## 10. Portal Role Behavior

Portal tests should pin behavior for:

- admin sees backend-provided report/confirm surfaces
- operations sees the same account-level surfaces as admin
- current driver can submit backend-returned driver actions in detail
  view, including `transfer_to_partner` when backend returns it
- non-current driver does not see or submit incorrect actions
- after partner handoff, driver no longer gets the outcome report action
- after the outcome report, detail returns no next action

Do not add frontend-side role gates beyond rendering the backend detail
response.

## 11. Scanner Boundary

Scanner scope does not widen in this phase.

Current scanner-supported driver actions remain:

- `pickup`
- `transfer_to_location`
- `confirm_delivery`

Scanner should continue to return or render read-only shipment view for:

- `transfer_to_partner` eligible states
- post-partner-handoff states
- `report_handover`
- `report_delivered`
- `confirm_collection`

Mobile can already submit generic no-body action descriptors, but the
backend must not emit regular-partner handoff/report scanner actions in
this phase.

## 12. API Test Plan

Add or update focused API coverage:

- `tests/shipments.actions.report-delivered.service.test.js`
  - partner-held `to_address` can report delivered
  - partner-held `pickup_location` can report collected/delivered
  - admin/operations eligible
  - driver ineligible after partner handoff
  - route-chain not mutated
  - `current_account_id` not mutated
  - status becomes `delivered`
  - current holder becomes recipient
- `tests/shipments.actions.report-delivered.endpoint-spec.test.js`
  - HTTP success and error mapping for partner-held state
  - empty body only
- `tests/shipments.actions.report-handover.endpoint-spec.test.js`
  - add if missing; current audit found service coverage but no
    dedicated endpoint-spec coverage
- `tests/shipments.actions.transfer-to-partner.service.test.js`
  - keep post-handoff state from surfacing transfer again
  - update expected next action after partner handoff when outcome
    report lands
- `tests/shipments.detail-view.next-action.integration.test.js`
  - before handoff: `transfer_to_partner`
  - after handoff: outcome report action
  - after outcome report: `next_action: null`
- `tests/shipments.scanner-result.slice-4.test.js`
  - scanner remains read-only for partner handoff and post-partner
    outcome report states

## 13. Portal Test Plan

Add or update `ShipmentDetailView` tests for:

- no-input actions submit `{}`
- driver-select actions submit `{ driver_user_id }`
- `transfer_to_partner` admin label `Report Handover`
- `transfer_to_partner` driver label `Confirm Handover`
- `report_delivered` / `Report Collected` outcome action after partner
  handoff
- endpoint correctness for each action
- detail refetch after success
- API error rendering
- no accidental driver picker for no-input actions
- no accidental location picker

## 14. Docs Updates

Update active architecture docs after implementation:

- `shipment-actions-button-plan.md`
  - replace deferred post-`transfer_to_partner` note
  - document partner-held outcome report action
  - clarify scanner remains unchanged
- `shipment-routing-plan.md`
  - clarify local/off-platform partner outcome reporting
  - reaffirm `partner_id` does not grant standing

Avoid rewriting historical prompt docs unless they actively mislead the
current implementation section.

## 15. Verification Commands

From `shanoo-api`:

```bash
npm test -- tests/shipments.actions.report-delivered.service.test.js
npm test -- tests/shipments.actions.report-delivered.endpoint-spec.test.js
npm test -- tests/shipments.actions.report-handover.endpoint-spec.test.js
npm test -- tests/shipments.actions.transfer-to-partner.service.test.js
npm test -- tests/shipments.actions.transfer-to-partner.endpoint-spec.test.js
npm test -- tests/shipments.detail-view.next-action.integration.test.js
npm test -- tests/shipments.scanner-result.pickup.test.js
npm test -- tests/shipments.scanner-result.slice-4.test.js
git diff --check
```

From `shanoo-portal`:

```bash
npm test -- src/features/shipments/components/ShipmentDetailView.test.tsx
git diff --check
```

From `shanoo-mobile`, only if scanner files are touched or audit finds
drift:

```bash
npm test -- src/features/scanner
git diff --check
```

Manual smoke:

1. Create regular partner `to_address` shipment.
2. Record pickup.
3. Report/confirm handoff to partner.
4. Verify admin/ops detail shows the outcome report.
5. Submit the outcome report and verify delivered detail.
6. Repeat for `pickup_location` copy.
7. Verify scanner remains read-only for partner handoff/post-handoff
   states.

## 16. Open Product Copy Decision

For `pickup_location`, decide whether the backend label should be:

- `Report Delivered`
- `Report Collected`

The recommended copy is `Report Collected`, while preserving the same
event type and endpoint as the delivered outcome report.
