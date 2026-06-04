# Delivery Run Lifecycle Correction Slices

> **Historical note — superseded.** Slices 1–5 have shipped. Slice 8 (this canonical reconciliation) folded the implementation truth into [`shipment-lifecycle-architecture.md`](../../architecture/shipment-lifecycle-architecture.md). Remaining open work (per-shipment Start Delivery Run result summary UX, workspace task copy ownership cleanup, workspace-card blocked-guidance UX/UI, portal alignment Slice 7) is now tracked in the canonical doc § Reserved / Deferred → Open Lifecycle Decisions. This document is preserved as historical planning evidence. Code and tests remain authoritative.

## 1. Purpose

This document breaks the Delivery Run lifecycle correction into implementation
slices.

Every slice prompt must do proper digging before asking a builder to code. The
slice descriptions below are not enough by themselves to implement safely. Each
builder prompt must re-check current code, tests, docs, routes, validators,
portal/mobile callers, and action cascade behavior before editing files.

The final slice must fold the completed customer-create lifecycle truth and the
completed delivery-run correction truth into `shipment-lifecycle-architecture.md`
and archive or retire temporary planning docs.

## 2. Slice Rules

- Code and tests are authoritative for current behavior.
- Docs are planning material until the final lifecycle doc update lands.
- Do not code from this slice plan directly.
- Before each coding slice, write a dedicated builder prompt using
  `ai-development-prompting-guide.md`.
- Each slice must have a reviewer prompt before commit.
- Keep lifecycle action changes backend-authoritative; portal/mobile must not
  invent eligibility.
- Every slice that changes lifecycle behavior must audit and update
  `resolveShipmentNextAction` and scanner action resolution where applicable.
  A slice is not complete if the backend behavior changes but admin/operations
  or drivers see the wrong next action.
- No manifest implementation in this slice set. Manifest remains a future bulk
  operator over corrected single-shipment actions.

## 3. Slice 0 — Audit Current `dispatch_to_driver` Contract

### Goal

Produce a code-backed audit of everything that depends on the current
`dispatch_to_driver -> out_for_delivery` behavior.

No production behavior changes.

### Questions to answer

- Which service predicates assume `dispatch_to_driver` emits
  `out_for_delivery`?
- Which endpoint/controller/error mappings assume the old behavior?
- Which route validators or body contracts exist for `dispatch_to_driver`?
- Which tests pin old status, holder, label, event type, and projection?
- Which portal components render or submit `dispatch_to_driver`?
- Which mobile scanner/detail flows render or submit `dispatch_to_driver`?
- Which docs currently describe the old behavior?
- Which customer-create tests depend on post-create dispatch surfacing?
- Which report-delivered paths would need extension once dispatch preserves
  `in_transit`?
- Which `resolveShipmentNextAction` branches and scanner branches depend on the
  old dispatch behavior?
- Which actor/role should see each next action after the correction?
- What exact compatibility risk exists if the action key stays
  `dispatch_to_driver` but the event type changes from `out_for_delivery` to
  `transferred`?

### Expected output

An audit document or report with:

- current behavior map;
- exact file/test anchors;
- required changes for Slice 1;
- risk list;
- recommended test list;
- next-action impact map for admin/operations, driver, and scanner;
- no code edits.

### Acceptance criteria

- The audit identifies all backend, portal, and mobile dependencies.
- The audit explicitly names old tests that must change and new tests that must
  be added.
- The audit decides whether Slice 1 can safely keep the existing action key
  `dispatch_to_driver`.
- The audit confirms the driver-facing "Start Delivery" label must be removed
  from `dispatch_to_driver`, but driver self-custody must remain supported as a
  pickup-for-route flow.
- The audit identifies every stale `next_action` label/order/eligibility case
  that Slice 1 must address.

## 4. Slice 1 — Correct `dispatch_to_driver` To Driver Custody

### Goal

Change `dispatch_to_driver` so it transfers custody to a driver while preserving
`in_transit`.

### Target behavior

`dispatch_to_driver`:

- records existing `transferred` event type;
- writes `to_holder = { holder_type: "driver", user_id: <driver> }`;
- preserves `current_status: "in_transit"`;
- changes `current_holder` to the selected driver;
- preserves `current_account_id`;
- does not mutate route-chain state;
- supports admin/operations dispatch to a selected driver;
- supports driver self-custody without admin/operations dependency;
- never labels the driver path "Dispatch to Driver" or "Start Delivery";
- uses driver-facing pickup copy:
  - `Pick Up For Delivery` for delivery-run eligible parcels;
  - `Pick Up For Dropoff` for parcels the driver is carrying to a partner,
    account, or location handoff;
- rejects re-dispatch when `current_holder.holder_type === "driver"` because
  driver-to-driver movement belongs to Slice 4's `take_over_delivery`.

### Backend areas to inspect before prompting

- `performDispatchToDriverAction`;
- `isDispatchToDriverEligibleCommon`;
- `isDispatchToDriverEligibleAdmin`;
- `isDispatchToDriverEligibleDriver` or the corrected driver self-custody
  predicate;
- `resolveDispatchToDriverNextAction`;
- `recordShipmentEvent`;
- transferred projection behavior;
- action error mappings;
- endpoint specs;
- action cascade ordering.
- scanner action resolution.

### Tests required

- admin/operations dispatch records `transferred`, not `out_for_delivery`;
- dispatched shipment remains `in_transit`;
- current holder becomes selected driver;
- current account stays unchanged;
- route-chain is not mutated;
- logistics existing handoff actions remain green;
- customer private and network post-create flows still surface the expected next
  action after pickup;
- old tests expecting out-for-delivery from dispatch are updated or replaced.
- `resolveShipmentNextAction` surfaces the corrected action for the correct
  admin/operations and driver self-custody shapes;
- driver-facing stale `Start Delivery` behavior is removed from
  `dispatch_to_driver`;
- driver self-custody remains available without admin/operations dispatch;
- driver-held shipments do not surface `dispatch_to_driver` for re-dispatch.

### Explicit non-goals

- Do not add Start Delivery Run.
- Do not add origin last-mile handoff.
- Do not add manifest.
- Do not add delivery-failed/attempted semantics.

## 5. Slice 2 — Add Driver `start_delivery_run`

### Goal

Add the route-level driver action that moves eligible driver-held `in_transit`
delivery parcels to `out_for_delivery` as a batch.

> **Update — Scan / Track Action Parity Slice 6A (implemented).** Start Delivery
> Run is no longer the _only_ path that produces `out_for_delivery`. After Slice
> 6A, `performPickupAction` re-uses `isStartDeliveryRunShipmentEligible` to fan
> a freshly-picked-up shipment into `out_for_delivery` when the driver actor
> already has a live run for `(active account, driver_user_id)`. This is the
> same predicate, the same event payload shape, and the same
> `current_account_id` preservation rule used by Slice 2; only the trigger
> changes (pickup orchestration vs. route-level batch). Admin/ops pickups,
> missing/expired runs, and ineligible shapes (partner_id, pickup_location_id,
> pending downstream hop, pickup_location delivery type) all preserve the
> legacy single-event behavior. No lazy run end is ever triggered from the
> pickup path; lazy end remains owned exclusively by `ensureActiveDeliveryRun`.

### Target behavior

`start_delivery_run`:

- driver-only;
- route-level button, not a shipment-detail action;
- managed backend state, not frontend-only state and not a stateless fan-out;
- active account scoped;
- creates or reuses one active delivery run for the authenticated driver in the
  active account;
- finds shipments where current holder is the authenticated driver and
  `current_account_id` is the active account;
- starts only eligible `to_address` delivery parcels;
- excludes partner/account/location dropoff parcels and pickup-location
  collection shapes;
- records one existing `out_for_delivery` event per started shipment;
- preserves `current_account_id`;
- does not mutate route-chain state.

Pending downstream hops are not a blind blocker. They block `start_delivery_run`
only when the route is still expected to continue downstream. If the current
controller is intentionally completing final mile, the slice must either apply
an explicit route responsibility cleanup/supersede rule or reject with a
product-approved error. This must be audited before coding.

The implementation audit must decide the durable run model before coding. Keep
it minimal: one active run per driver/account, no shipment-level run membership
in v1. `Confirm Delivery` must fail closed when the authenticated driver has no
active, non-expired run in the active account. The run state must include
`started_at` and either `expires_at` or a deterministic expiry rule derived from
`started_at`.

### Surfaces

- backend batch action endpoint;
- backend run-state read surface for the mobile route/home screen;
- driver route/home/current-custody surface;
- per-surface confirm-delivery visibility for an individual held delivery
  parcel (Scan / Track Action Parity Slice 2 — see
  [`scan-track-action-parity-implementation-plan.md`](scan-track-action-parity-implementation-plan.md)
  § 4 — Slice 2):
  - **workspace card / Track list row** — may show a disabled `Deliver`
    chip plus helper copy `You must start delivery run to confirm`.
  - **scanner-result envelope** and **detail-view `next_action`** —
    when a driver is the current holder of an OFD to-address shipment
    under the current controlling account but the only blocker is the
    delivery run, both surfaces emit a `confirm_delivery` descriptor
    with `enabled: false` and a backend-owned `disabled_reason`
    resolved via `mapReadableMessage` against
    `messageKeys.validation.shipmentConfirmDeliveryRunRequired`
    (missing run) or `…RunExpired` (expired run). The same keys back
    the `performConfirmDeliveryAction` orchestrator's `_run_required`
    / `_run_expired` errors, so the descriptor copy and the
    POST-rejection copy stay aligned. Mobile renders the disabled
    descriptor verbatim. For any other blocker (wrong holder, wrong
    account, terminal status, ineligible delivery_type, etc.) both
    surfaces emit no descriptor.
- portal should not own this action for admin/operations.

### Tests required

- eligible current-holder driver can start a delivery run;
- only eligible held delivery parcels move to `out_for_delivery`;
- dropoff / handoff / pickup-location parcels stay `in_transit`;
- non-holder driver cannot start another driver's parcels;
- admin/operations cannot use `start_delivery_run`;
- route responsibility cases follow the approved rule;
- pickup-location delivery type blocks action;
- each started shipment projects to `out_for_delivery`;
- driver can then `confirm_delivery`;
- driver cannot `confirm_delivery` without an active run, even if the shipment
  is otherwise held by that driver;
- driver cannot `confirm_delivery` after the active run has expired;
- existing `confirm_delivery` tests remain green.
- driver scanner/detail does not expose `Start Delivery Run` as a shipment
  action;
- driver scanner-result and detail-view `next_action` emit a
  **disabled** `confirm_delivery` descriptor (`enabled: false` with a
  backend-owned `disabled_reason`) when the only blocker is a missing
  or expired delivery run; for any other blocker (wrong holder, wrong
  account, terminal status, ineligible delivery_type, etc.) both
  surfaces emit no descriptor. Workspace `task` continues to render
  the disabled `Deliver` chip with the existing helper copy on the
  list row. Resolver visibility remains read-only — it must not
  lazy-end an expired `delivery_runs` row;
- admin/operations do not see driver-only `start_delivery_run`.

## 6. Slice 3 — Extend Admin/Operations `report_delivered`

### Goal

Allow admin/operations to report delivery without forcing a fake driver
out-for-delivery step.

### Target behavior

Add a current-controller `report_delivered` path for to-address shipments:

- role is admin or operations;
- active account is `current_account_id`;
- `current_status` is `in_transit` or `out_for_delivery`;
- `delivery_type === "to_address"`;
- route responsibility is compatible with current-controller delivery closure,
  or is explicitly closed/cancelled/superseded by the action;
- records existing `delivered` event type with recipient holder;
- preserves existing prior-custodian Path A and regular/off-platform partner
  Path B behavior.

This path must not make a current controller with custody depend on another
account before reporting delivery. If stale/planned downstream route
responsibility exists, the slice must design the explicit cleanup/supersede rule
before coding.

### Tests required

- current controller can report delivered from `in_transit`;
- current controller can report delivered from `out_for_delivery`;
- route responsibility cases follow the approved cleanup/supersede rule;
- pickup-location shipment is rejected;
- existing Path A remains final-only;
- existing regular partner outcome Path B remains unchanged;
- portal action card renders `Report Delivered` from backend next action.
- `resolveShipmentNextAction` ranks current-controller `Report Delivered`
  without hiding higher-priority required receipt/handoff actions incorrectly.

## 7. Slice 4 — Add Driver `take_over_delivery`

### Goal

Allow a driver in the same controlling account to take over an already
out-for-delivery shipment from another driver through scanner/mobile.

### Target behavior

`take_over_delivery`:

- driver-only;
- shipment status is `out_for_delivery`;
- current holder is a different driver;
- actor is an active driver in `current_account_id`;
- records existing `transferred` event type;
- projection preserves `out_for_delivery`;
- holder changes to the new driver;
- current account stays unchanged.

### Tests required

- same-account driver can take over;
- original holder loses custody;
- status remains `out_for_delivery`;
- current account remains unchanged;
- non-driver or foreign-account driver is rejected;
- already-current holder is rejected as no-op;
- scanner result surfaces `Take Over Delivery` only when eligible.
- normal detail `next_action` does not expose takeover as a broad portal/admin
  action.

## 8. Slice 5 — Add Origin Last-Mile Handoff

### Goal

Support the origin account taking final-mile custody back through a scanner-only
driver action.

### Target behavior

`origin_last_mile_handoff`:

- scanner/mobile-only in v1;
- actor is an active driver in `origin_account_id`;
- active account context is the shipment origin account;
- shipment is `to_address`;
- shipment is `in_transit` or `out_for_delivery`;
- current holder is not already the same driver;
- records existing `transferred` event type;
- custody moves to the origin driver;
- `current_account_id` becomes `origin_account_id`;
- if status was `in_transit`, it stays `in_transit`;
- if status was `out_for_delivery`, it stays `out_for_delivery`;
- route-chain responsibility is explicitly handled.

### Required pre-coding design work

This slice cannot be prompted to a builder until the route-chain responsibility
rule is decided from code truth.

The prompt must inspect:

- route-chain hop status transitions;
- `transfer_to_account`;
- `receive_from_account`;
- `report_handover`;
- stuck active-hop behavior;
- customer linked-carrier create flows;
- local/off-platform partner flows;
- projection and `afterProjectionWrite` seams.

The design must not simply reject all active/pending route-chain cases unless
the audit proves that is the only safe v1 path and the product owner approves
the tradeoff. The product intent is that the origin account can reclaim
final-mile custody as a supported process.

### Tests required

- origin driver can reclaim local/off-platform partner-held shipment;
- `current_account_id` snaps back to origin;
- in-transit status remains in-transit;
- out-for-delivery status is preserved;
- route-chain active/pending behavior follows the approved explicit rule;
- non-origin driver cannot use the action;
- portal does not surface this as broad admin override;
- scanner result surfaces `Accept Last-Mile Handoff` only when eligible.
- post-handoff `next_action` is correct for the origin driver/admin depending
  on whether status is still `in_transit` or already `out_for_delivery`.

## 9. Slice 6 — Mobile Scanner And Run UX

### Goal

Wire mobile UX to the backend-correct lifecycle actions without frontend
eligibility invention.

### Status After Scan / Track Slice 5

Scan / Track Action Parity Slices 4 and 5 own the shared mobile action/detail
surface and completion/fallback CTA work for this slice:

- scanner action descriptors and Track-tap detail `next_action` descriptors now
  render through the same mobile action surface;
- Track-tap detail uses `shipment.next_action` for action authority and no
  longer receives `workspace.task`;
- `workspace.task` remains workspace-list/card only;
- backend `action.label`, `endpoint`, and scanner/detail `disabled_reason`
  remain authoritative and are rendered/submitted verbatim;
- disabled scanner/detail actions render the backend reason and do not submit;
- the mobile action surfaces do not duplicate backend lifecycle eligibility;
- Scan / Track Slice 5 owns the final shared `Back` / `Scan`
  completion/fallback button behavior. Delivery Run Slice 6 must not implement a
  parallel mobile CTA surface.

Still open for this slice:

- workspace task copy ownership cleanup: labels / disabled reasons must be
  backend-owned and localizable, but the UX/UI for showing blocked guidance on
  workspace cards is undecided. This must not be interpreted as a requirement
  to add per-card helper messages; detailed skipped / blocked explanations
  belong in the Start Delivery Run result summary unless product decides
  otherwise;
- per-shipment result summaries after a delivery-run batch action.

> **Update — Scan / Track Action Parity Slice 6B (implemented).** Driver
> drop-off / handover descriptor support is now covered by backend
> descriptors and endpoints:
>
> - partner handoff (`transfer_to_partner`) — both Scan and Track expose the
>   driver `Confirm Handover` descriptor; the existing endpoint already
>   accepted `driver` from Slice 1;
> - downstream account-hop (`transfer_to_account`) — both Scan and Track
>   expose the driver `Confirm Handover` descriptor; the route gate now
>   allows `driver` and the orchestrator gates current-holder + active-driver-
>   role at the service layer;
> - pickup-location drop-off (`transfer_to_location`) was already supported
>   and remains the positive control.
>
> Mobile inference is still forbidden — these descriptors come from the
> backend or they don't appear at all.

No portal work is introduced by this mobile slice; Slice 7 remains a separate
portal alignment pass.

### Target behavior

Mobile:

- renders backend scanner action descriptors for driver pickup-for-route,
  `take_over_delivery`, and `origin_last_mile_handoff`;
- adds a driver surface for `Start Delivery Run`;
- keeps driver workspace/task copy backend-owned and localizable. The exact
  workspace-card UX/UI for blocked guidance remains undecided; avoid cluttering
  each card with helper text unless product explicitly chooses that pattern;
- follows the Scan / Track action parity plan for scanner and detail action
  visibility: scanner/detail descriptors must not over-promise
  `Confirm Delivery` when the active-run rule would reject the action;
- displays per-shipment result summaries after a batch run, including which
  shipments were started and which were skipped / blocked;
- keeps backend labels/endpoints authoritative;
- does not implement manifest.

### Tests required

- scanner renders new action labels from backend response;
- scanner submits empty-body actions to backend endpoint;
- Start Delivery Run button calls backend batch endpoint;
- result summary handles started/skipped/error items;
- no mobile-side eligibility matrix duplicates backend rules.
- mobile does not hard-code action ordering that can drift from backend
  `next_action` / scanner descriptors.
- workspace/task copy ownership agrees with backend localization rules; any
  workspace-card blocked-guidance UI remains a product UX/UI decision, while
  scanner/detail action descriptors continue to agree with the backend
  active-run rule.

## 10. Slice 7 — Portal Alignment

### Goal

Align portal admin/operations behavior with corrected lifecycle semantics.

### Target behavior

Portal:

- `dispatch_to_driver` means handoff/custody to driver, not out for delivery;
- `Report Delivered` appears when backend next action says so;
- portal does not invent Delivery Run eligibility;
- portal does not expose scanner-only origin handoff as a broad override;
- shipment detail/list labels should not imply that driver custody is already
  recipient-facing out-for-delivery.

### Tests required

- shipment detail renders corrected `dispatch_to_driver` label/requirements;
- shipment remains in transit after dispatch in mocked/fixture expectations;
- `Report Delivered` action renders from backend for eligible in-transit and
  out-for-delivery shapes;
- no portal batch run UI for admin/operations;
- logistics and customer detail flows remain green.
- portal tests cover the corrected backend next-action descriptors instead of
  asserting old lifecycle assumptions.

## 11. Slice 8 — Final Lifecycle Architecture Reconciliation

### Goal

Make `shipment-lifecycle-architecture.md` the final current-truth document for
both customer-create lifecycle behavior and Delivery Run lifecycle correction.

This is the last slice.

### Required work

Update `shipment-lifecycle-architecture.md` with final code-backed truth for:

- corrected `dispatch_to_driver` semantics;
- `start_delivery_run`;
- `take_over_delivery`;
- `origin_last_mile_handoff`;
- admin/operations `report_delivered` current-controller path;
- customer-create lifecycle seeding;
- customer private fleet flow;
- customer linked/account-backed partner flow;
- customer local/off-platform partner flow;
- portal/mobile action surface boundaries;
- next-action cascade and scanner cascade truth after every slice;
- manifest future compatibility note.

Mobile action-surface reconciliation after Scan / Track Slice 4 must include:

- scanner and Track-tap detail share the same mobile shipment action surface;
- `workspace.task` is a workspace-list/card affordance only;
- shipment detail action authority comes from `shipment.next_action`;
- mobile does not infer action eligibility from lifecycle fields;
- Scan / Track Slice 5 replaces the temporary post-success behavior with the
  final shared `Back` / `Scan` completion/fallback actions;
- Scan / Track Slice 6 owns the focused driver action matrix for
  `confirm_delivery` and drop-off parity. If that matrix proves a missing
  backend drop-off action contract, Delivery Run implementation must pick it up
  as backend lifecycle work.

Then archive or remove temporary planning docs as appropriate:

- customer-create planning docs;
- delivery-run brainstorm docs;
- delivery-run correction planning docs;
- any superseded generated plans.

### Acceptance criteria

- Every final-truth claim in `shipment-lifecycle-architecture.md` has a current
  code/test anchor.
- Temporary docs are no longer required to understand current behavior.
- The final doc distinguishes current truth from deferred future work.
- No stale claim says `dispatch_to_driver` means `out_for_delivery`.
- No stale claim says customer lifecycle truth is outside the canonical
  lifecycle doc.

## 13. Slice Order Summary

1. Slice 0 — Audit current `dispatch_to_driver` contract.
2. Slice 1 — Correct `dispatch_to_driver` to driver custody.
3. Slice 1 correction — restore driver self-custody pickup semantics and remove
   stale driver `Start Delivery` copy.
4. Slice 2 — Add driver `start_delivery_run`.
5. Slice 3 — Extend admin/operations `report_delivered`.
6. Slice 4 — Add driver `take_over_delivery`.
7. Slice 5 — Add origin last-mile handoff.
8. Slice 6 — Mobile scanner and run UX.
9. Slice 7 — Portal alignment.
10. Slice 8 — Final lifecycle architecture reconciliation.
