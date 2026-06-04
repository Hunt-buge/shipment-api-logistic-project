# Delivery Run Lifecycle Correction Plan

> **Historical note — superseded.** This plan has shipped. Current truth for the corrected `dispatch_to_driver` semantics (records `transferred`, status preserved as `in_transit`), `start_delivery_run`, `take_over_delivery`, `origin_last_mile_handoff`, the admin/operations current-controller `report_delivered` Path C, the delivery-run gate, and the active-run pickup fanout lives in [`shipment-lifecycle-architecture.md`](../../architecture/shipment-lifecycle-architecture.md) (§ Lifecycle Flows, § API Surface, § Delivery Run Subsystem, § Mobile Action Surface). This document is preserved as historical planning evidence. Code and tests remain authoritative.

## 1. Purpose

This document is the business-logic plan for correcting the shipment delivery
flow before we build Delivery Run, mobile scanner improvements, or future
manifest batching.

The core correction is:

```text
dispatch_to_driver must mean driver custody, not out for delivery.
```

`out_for_delivery` is recipient-facing truth. It should mean the driver is now
actively attempting recipient delivery. A driver can say that by starting
delivery. Admin/operations can record that delivery happened, but they should
not have to fake a driver-facing delivery step.

This document is a temporary planning document. Once the customer-create work
and delivery-run lifecycle work are complete, the final truth must be folded
back into `shipment-lifecycle-architecture.md`, and the temporary planning docs
should be archived or removed.

## 2. Current Problem

Current lifecycle behavior has a muddy action boundary:

- `pickup` correctly moves a shipment into `in_transit` and changes physical
  holder to a driver.
- `dispatch_to_driver` currently records an `out_for_delivery` event and moves
  the shipment directly to `out_for_delivery`.
- That means "give this shipment to a driver" and "the driver is now doing
  recipient-facing delivery" are treated as one thing.

Operationally those are not the same thing.

The correct lifecycle needs to separate:

```text
planned assignment
physical custody
recipient-facing delivery attempt
```

Manifest will eventually be a bulk operator over these steps, but manifest is
not the lifecycle. The single-shipment lifecycle must make sense first.

## 3. Target Business Truth

### 3.1 Driver custody is not out for delivery

When a shipment is handed to a driver, the shipment should remain:

```text
current_status = in_transit
current_holder = { holder_type: "driver", user_id: <driver> }
```

`current_account_id` stays the controlling account because drivers are physical
holders, not account controllers.

This applies whether the driver receives the shipment one by one, through a
future manifest scan, or through an admin/operations dispatch action.

### 3.2 Driver pickup is custody; Delivery Run is the OFD transition

Driver-facing language must separate two floor operations:

```text
Pick Up For Delivery / Pick Up For Dropoff
-> driver takes physical custody
-> shipment stays in_transit

Start Delivery Run
-> driver starts recipient-facing delivery for eligible held delivery parcels
-> those shipments move to out_for_delivery
```

`out_for_delivery` should be entered only when the driver starts the delivery
run, not merely when the driver takes custody.

> **Note — Scan / Track Action Parity Slice 6A.** When a driver already has a
> live delivery run, picking up a new eligible to-address shipment now fans
> directly into `out_for_delivery` from the pickup orchestrator. The
> eligibility predicate is identical to Start Delivery Run's
> (`isStartDeliveryRunShipmentEligible`) and only the trigger changes: pickup
> orchestration when a live run already exists, vs. the route-level batch
> button at run-create time. Admin/ops pickups never trigger this fanout; a
> missing or expired run preserves the legacy single-event behavior; ineligible
> shapes still stay `in_transit`.

The clean delivery flow is:

```text
created
-> pickup / receive custody
-> in_transit, holder = account / location / driver
-> dispatch_to_driver (admin dispatch OR driver pickup-for-route)
-> in_transit, holder = driver
-> Start Delivery Run (route-level batch button)
-> eligible held delivery shipments: out_for_delivery, holder = driver
-> confirm_delivery
-> delivered

# Slice 6A addition: pickup-during-active-run path
created
-> driver pickup (live run already active for this driver/account)
-> eligible delivery shape ⇒ out_for_delivery, holder = driver, same run
-> confirm_delivery
-> delivered
```

The route bag may contain delivery and dropoff parcels at the same time:

```text
driver holds:
  - delivery parcels
  - partner/location/account dropoff parcels

Start Delivery Run:
  - moves only eligible delivery parcels to out_for_delivery
  - leaves dropoff / handoff / pickup-location parcels in_transit
```

For now there is no required per-shipment `start_delivery` action. If the
product later wants a shipment-detail fallback, it must be designed as a
separate slice and must not replace the route-level Start Delivery Run.

### 3.3 Admin/operations report truth

Admin/operations should not need a delivery run.

They can:

- hand off custody to a driver;
- see that a driver holds an `in_transit` shipment;
- record delivery with `Report Delivered` when operational truth says the
  shipment was delivered.

Admin/operations `Report Delivered` should be allowed from eligible
`in_transit` or `out_for_delivery` to-address shipments when the active account
is the current controller and operational truth says delivery happened.

A pending downstream route-chain hop must not automatically block the current
controller from reporting delivery when the current controller has custody and
is completing the shipment. Instead, the action must explicitly resolve route
responsibility: close, cancel, supersede, or otherwise record why the downstream
hop is no longer the next operational owner. That rule must be designed from
code truth before implementation.

Driver language stays different:

```text
Driver: Confirm Delivery
Admin/operations: Report Delivered
```

## 4. Corrected Action Semantics

### 4.1 `dispatch_to_driver`

Target meaning:

```text
Transfer custody to a driver while preserving in_transit.
```

Effect:

- records existing `transferred` event type;
- `to_holder = { holder_type: "driver", user_id: <driver> }`;
- `current_status` stays `in_transit`;
- `current_holder` becomes the selected driver;
- `current_account_id` remains the current controlling account;
- route-chain state is not mutated.

Roles:

- admin/operations may dispatch to a selected active driver in the current
  controlling account;
- drivers may use the same backend custody action to pick up the shipment for
  their route without depending on admin/operations;
- driver-facing copy must not say "Dispatch to Driver";
- driver-facing copy should be shape-aware:
  - `Pick Up For Delivery` when the parcel is delivery-run eligible after
    custody is taken;
  - `Pick Up For Dropoff` when the parcel is being picked up so the driver can
    drop it at a partner, account, or location;
- re-dispatch from one driver holder to another is not part of
  `dispatch_to_driver`; driver takeover belongs to `take_over_delivery`.

Important compatibility note:

The existing action key may remain `dispatch_to_driver`, but its lifecycle
meaning changes. Builders must audit all current callers, tests, labels, and
scanner/detail flows before changing behavior.

### 4.2 `start_delivery_run`

Target meaning:

```text
Batch-start recipient-facing delivery for eligible in_transit shipments already
held by the authenticated driver in the active account.
```

This is not a shipment-detail action. It belongs on a route-level driver
surface such as driver home, My Route, route bag, or current custody screen.
Scanning one shipment must not secretly start the whole run.

Unlike the earlier draft, Start Delivery Run is a managed state, not just a
stateless batch event fan-out. The system only needs to know whether a
driver/account has an active delivery run. Do not add shipment-level run
membership in v1.

Effect:

- backend creates or reuses one active delivery run for the authenticated driver
  in the active account;
- backend finds eligible shipments already held by the authenticated driver in
  the active account;
- backend records one existing `out_for_delivery` event per eligible shipment;
- each eligible shipment projects to `out_for_delivery`;
- ineligible held shipments stay `in_transit`;
- `current_account_id` remains the current controlling account for each started
  shipment;
- route-chain state is not mutated.

Eligibility:

- actor is a driver;
- active account equals shipment `current_account_id`;
- shipment is `in_transit`;
- shipment `delivery_type === "to_address"`;
- shipment current holder is the authenticated driver;
- route responsibility is compatible with final-mile delivery by the current
  controller;
- shipment is not in a partner handoff shape or pickup-location terminal
  collection shape.

Pending downstream route-chain hops are not a blind blocker. They block
`start_delivery_run` only when the route is still expected to continue downstream.
If the current controller is intentionally completing final mile, the action
must either apply an explicit route responsibility cleanup/supersede rule or
stop with a product-approved error. Do not make the current holder depend on a
downstream account just to start delivery.

Visibility guidance for a held delivery parcel that is still `in_transit`
or whose driver has no live (non-expired) delivery run differs by surface:

- **Workspace card (Track list row)** — the workspace `task` is the
  list-row affordance that renders a disabled `Deliver` chip plus the
  helper copy `You must start delivery run to confirm`. The chip lives
  on the list row and explains why the parcel is in custody but not
  yet confirmable.
- **Scanner-result envelope and detail-view `next_action`** — when a
  driver is the current holder of an OFD to-address shipment under the
  current controlling account but has no live (non-expired) delivery
  run, both surfaces emit a `confirm_delivery` descriptor with
  `enabled: false` and a backend-owned `disabled_reason` resolved via
  `mapReadableMessage`:
  - missing run → `messageKeys.validation.shipmentConfirmDeliveryRunRequired`;
  - expired run → `messageKeys.validation.shipmentConfirmDeliveryRunExpired`.
    These are the same keys the `performConfirmDeliveryAction`
    orchestrator uses for its `_run_required` / `_run_expired` errors,
    so the disabled-descriptor copy and the POST-rejection copy share
    one dictionary entry per locale. Mobile renders these fields
    verbatim — never re-derives availability from status / holder / run
    / account. For any other blocker (wrong holder, wrong account,
    terminal status, ineligible delivery_type, partner/route-chain shape
    mismatch, non-driver actor) both surfaces emit **no descriptor** at
    all. The orchestrator remains the sole authority on submit and
    re-checks the run. See
    [`scan-track-action-parity-implementation-plan.md`](scan-track-action-parity-implementation-plan.md)
    § 4 — Slice 2 for the full descriptor contract.

The route-level Start Delivery Run button is what changes the resolver-
visible state by moving eligible held delivery parcels to
`out_for_delivery` and creating the live run row. The exact close/end-run
behavior must be designed before implementation. The default product rule
is that an active run remains active until the driver ends it or the run
expires. A shipment must not be confirmable solely because its status is
`out_for_delivery`; the authenticated driver must also have a non-expired
active run in the active account and hold the shipment.

The visibility resolvers (`resolveScannerConfirmDeliveryAction` and
`resolveConfirmDeliveryNextAction` driver branch) consult the run gate as
**read-only**: they query the current `delivery_runs` row but never call
`endRunIfNotEnded` and never mutate state. Lazy-ending an expired row is
owned exclusively by `ensureActiveDeliveryRun` (Start Delivery Run).
`performConfirmDeliveryAction` remains the sole authority on submit and
re-checks the run, returning the existing distinct
`shipment_confirm_delivery_run_required` (no row) and
`shipment_confirm_delivery_run_expired` (`expires_at <= now`) errors.

### 4.3 Future per-shipment delivery start

Target meaning:

```text
Optional future fallback for starting one shipment's delivery from detail view.
```

This is out of scope for the current correction. It should only be added if the
driver product later needs a shipment-level fallback. The main process remains
route-level Start Delivery Run.

### 4.4 `take_over_delivery`

Target meaning:

```text
Driver B takes over an already out_for_delivery shipment from Driver A within
the same current controlling account.
```

Effect:

- records existing `transferred` event type;
- `to_holder = { holder_type: "driver", user_id: <Driver B> }`;
- projection preserves `out_for_delivery` through the existing transferred
  preserve rule;
- `current_account_id` remains unchanged;
- audit shows the holder changed from Driver A to Driver B.

Eligibility:

- actor is an active driver in the current controlling account;
- shipment is `out_for_delivery`;
- shipment current holder is a different driver;
- shipment is `to_address`;
- route responsibility is already compatible with the shipment being
  `out_for_delivery`.

### 4.5 `origin_last_mile_handoff`

Target meaning:

```text
The shipment origin account takes final-mile custody back through a scanner-only
driver action.
```

This is a supported process, not an emergency override and not a generic
any-account takeover.

Effect:

- records existing `transferred` event type;
- `to_holder = { holder_type: "driver", user_id: <origin driver> }`;
- if shipment was `in_transit`, status stays `in_transit`;
- if shipment was `out_for_delivery`, status stays `out_for_delivery`;
- `current_account_id` becomes `origin_account_id`;
- route-chain responsibility must be explicitly handled, not silently ignored.

Important design requirement:

The origin account is trusted enough to reclaim final-mile custody. The design
must not bluntly reject all active/pending route-chain cases unless a slice audit
proves that is the only safe v1 path and the product owner accepts that tradeoff.

The right future shape is likely:

- origin scanner action records the custody return;
- route responsibility is closed, cancelled, or superseded through an explicit
  rule;
- no route-chain mutation happens silently.

This action is scanner-only in v1. It should not appear as a broad portal admin
escape hatch.

### 4.6 `report_delivered`

Target addition:

```text
Admin/operations can report delivery from in_transit or out_for_delivery when
the active account is the current controller.
```

Eligibility for the new current-controller path:

- role is admin or operations;
- shipment `delivery_type === "to_address"`;
- shipment status is `in_transit` or `out_for_delivery`;
- active account is `current_account_id`;
- route responsibility is compatible with current-controller delivery closure,
  or is explicitly closed/cancelled/superseded as part of the action.

This must not break the existing prior-custodian path or regular/off-platform
partner outcome path.

## 5. Lifecycle Effects

### 5.1 Private fleet

Clean path:

```text
created
-> pickup
-> in_transit, holder = driver
-> Start Delivery Run
-> out_for_delivery, holder = driver
-> confirm_delivery
-> delivered
```

Admin/operations can report delivered from `in_transit` or
`out_for_delivery` when needed.

### 5.2 Logistics account-backed route

Clean path:

```text
origin account
-> transfer_to_account
-> receiving logistics account
-> receive_from_account
-> in_transit under receiving account
-> dispatch_to_driver
-> in_transit, holder = receiving-account driver
-> Start Delivery Run
-> out_for_delivery
-> delivered
```

Delivery start belongs to whichever account is the current controller at that
point. If a stale or bypassed downstream route-chain hop exists, the action must
not blindly block the current holder; it must use an explicit route
responsibility rule or stop with a product-approved error.

### 5.3 Regular/off-platform partner

Clean path:

```text
current account
-> transfer_to_partner
-> holder = partner
-> report_delivered when partner outcome is known
```

Off-platform partners do not have Shanoo delivery runs. If the origin account
takes the parcel back for final-mile delivery, that must happen through
`origin_last_mile_handoff` first.

### 5.4 Customer private fleet

Clean path:

```text
customer origin
-> pickup
-> in_transit, holder = customer driver
-> Start Delivery Run
-> out_for_delivery
-> confirm_delivery
-> delivered
```

This relies on customer-create seeding `current_account_id` to the customer
origin account.

### 5.5 Customer through linked/account-backed partner

Clean path:

```text
customer origin
-> transfer_to_account
-> linked logistics account
-> receive_from_account
-> dispatch_to_driver
-> in_transit, holder = linked-account driver
-> Start Delivery Run
-> out_for_delivery
-> delivered
```

If the customer origin later takes back final-mile custody, use
`origin_last_mile_handoff`. The route-chain responsibility rule must be designed
explicitly; do not fake it as a generic transfer.

### 5.6 Customer through local/off-platform partner

Clean path when partner delivers:

```text
customer origin
-> transfer_to_partner
-> holder = partner
-> report_delivered
```

Clean path when partner returns parcel to customer origin for final mile:

```text
customer origin
-> transfer_to_partner
-> holder = partner
-> origin_last_mile_handoff
-> in_transit, holder = customer origin driver, current_account_id = origin
-> Start Delivery Run
-> out_for_delivery
-> confirm_delivery
-> delivered
```

## 6. Model Implications

### 6.1 Delivery Run needs managed state

Start Delivery Run requires explicit managed driver/account state so action
eligibility can answer "is this driver currently in an active delivery run?"

The implementation audit must choose the smallest durable model that supports:

- one active run per driver per account;
- run status such as `active` / `ended` / `cancelled`;
- `started_at` as required audit truth;
- optional `expires_at` or a backend-configured expiry derived from
  `started_at`;
- ended-at audit timestamp when the run closes manually or by expiry;
- fail-closed `Confirm Delivery` eligibility when the driver has no active run;
- fail-closed `Confirm Delivery` eligibility when the driver's active run has
  expired;
- no shipment-level run membership requirement in v1; the shipment just needs to
  be in the authenticated driver's custody and delivery-eligible;
- future manifest compatibility, where a manifest can become a bulk operator
  that adds shipments to driver custody or to a run without redefining the
  lifecycle.

Preferred minimal model direction:

- `delivery_runs` collection keyed by account and driver, with one active run
  allowed per driver/account;
- required `started_at`;
- either stored `expires_at` or a deterministic expiry rule based on
  `started_at`;
- no `active_delivery_run_id` field on shipments;
- no run-membership collection unless a later product requirement needs route
  manifest reconciliation or run history per shipment.

Do not hide this in frontend state. The backend is the authority for whether
Confirm Delivery is enabled.

### 6.2 Existing event vocabulary remains small

No new event type is required for the core correction.

Use existing event types:

- `transferred` for driver custody handoff and delivery takeover;
- `out_for_delivery` for start delivery;
- `delivered` for confirm/report delivery.

New action keys are acceptable because action semantics are more specific than
event semantics.

### 6.3 Projection remains mostly unchanged

The correction should rely on existing projection behavior:

- `transferred` keeps normal in-transit custody movement;
- `transferred` preserves `out_for_delivery` when taking over an already
  out-for-delivery shipment;
- `out_for_delivery` projects to `out_for_delivery`;
- `delivered` projects to `delivered`;
- driver holders do not move `current_account_id`.

The main additional write is expected around `origin_last_mile_handoff`, where
the origin account must regain current control through an explicit
action-local rule.

## 7. Portal And Mobile Implications

### 7.0 `next_action` is part of every slice

Every lifecycle action slice must audit and update `resolveShipmentNextAction`
and scanner action resolution as part of the same change. The product outcome is
not complete unless the correct actor sees the correct next action.

For each slice, builders must prove:

- admin/operations see the correct backend-derived `next_action`;
- drivers see the correct backend-derived `next_action`;
- scanner surfaces only scanner-appropriate actions;
- replaced actions do not leave stale labels or stale action ordering;
- frontend surfaces render backend descriptors instead of inventing eligibility.

### 7.1 Mobile

Mobile is the primary surface for:

- driver `start_delivery_run`;
- driver pickup-for-route labels rendered from backend descriptors;
- driver `take_over_delivery`;
- scanner-only `origin_last_mile_handoff`.

Scanner should remain backend-driven. The mobile app should render backend
action labels and endpoints instead of inventing eligibility locally.

After Scan / Track Action Parity Slices 4 and 5, scanner action descriptors and
Track-tap detail `next_action` descriptors share the same mobile confirmation
surface and the same `Back` / `Scan` completion/fallback choices.
`workspace.task` is not a shipment-detail action source; it remains a
workspace-list/card affordance. Delivery-run mobile follow-up should build on
that boundary instead of adding a second Track-specific action path. Driver-run
Slice 6 still owns workspace task copy ownership cleanup: labels / disabled
reasons must be backend-owned and localizable, but the UX/UI for showing blocked
guidance on workspace cards is undecided. This is not a requirement to add
per-card helper messages; detailed skipped / blocked explanations belong in the
Start Delivery Run result summary unless product chooses otherwise. Scan /
Track Slice 6 owns the focused driver action matrix for `confirm_delivery` and
drop-off parity. Slice 6A (active-run pickup fanout) and Slice 6B (driver
`transfer_to_partner` / `transfer_to_account` descriptor + endpoint parity)
close the active rows of that matrix. Mobile must never invent any of these
descriptors.

### 7.2 Portal

Portal is the primary surface for:

- admin/operations `dispatch_to_driver`;
- admin/operations `report_delivered`;
- existing account and partner handoff actions.

Portal should not own Delivery Run in v1.

Portal detail/list behavior must be audited because changing
`dispatch_to_driver` from out-for-delivery to in-transit custody will affect
existing action labels, tests, and user expectations.

## 8. Future Manifest Compatibility

Manifest is intentionally out of scope for this plan.

Future manifest should be compatible by acting as a bulk operator over the
corrected lifecycle:

```text
admin creates/prints manifest
-> no lifecycle status change
driver scans manifest
-> backend applies custody handoff per shipment
-> shipments remain in_transit with driver holder
driver starts delivery run
-> backend applies out_for_delivery per eligible held shipment
```

Manifest should not define new lifecycle semantics. It should replace repeated
scanning, not blur custody and delivery attempt.

## 9. Non-Goals

- No manifest implementation in this plan.
- No `delivery_failed`, `delivery_attempted`, return-to-hub, failed-attempt, or
  run-expiry semantics.
- No customer pickup-location delivery exposure.
- No broad portal override for origin last-mile handoff.
- No hidden route-chain mutation.
- No frontend-only eligibility inference.
