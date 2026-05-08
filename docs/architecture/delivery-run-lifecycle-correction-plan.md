# Delivery Run Lifecycle Correction Plan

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

### 3.2 Start Delivery is the out-for-delivery transition

`out_for_delivery` should be entered only when a driver starts recipient-facing
delivery.

The clean single-shipment flow is:

```text
created
-> pickup / receive custody
-> in_transit, holder = account / location / driver
-> dispatch_to_driver
-> in_transit, holder = driver
-> start_delivery
-> out_for_delivery, holder = driver
-> confirm_delivery
-> delivered
```

The clean batch flow is:

```text
driver holds multiple in_transit shipments
-> Start Delivery Run
-> each eligible held shipment records out_for_delivery
```

The batch is a convenience over the corrected single-shipment action. It must
not redefine what the lifecycle states mean.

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
- driver self-dispatch is not part of corrected `dispatch_to_driver`; driver
  "Start Delivery" belongs to the separate `start_delivery` action;
- re-dispatch from one driver holder to another is not part of
  `dispatch_to_driver`; driver takeover belongs to `take_over_delivery`.

Important compatibility note:

The existing action key may remain `dispatch_to_driver`, but its lifecycle
meaning changes. Builders must audit all current callers, tests, labels, and
scanner/detail flows before changing behavior.

### 4.2 `start_delivery`

Target meaning:

```text
The current driver holder starts recipient-facing delivery for one shipment.
```

Effect:

- records existing `out_for_delivery` event type;
- `to_holder = current driver holder`;
- `current_status` becomes `out_for_delivery`;
- `current_holder` remains the same driver;
- `current_account_id` remains the current controlling account;
- route-chain state is not mutated.

Eligibility:

- actor is a driver;
- active account is the shipment `current_account_id`;
- shipment is `in_transit`;
- shipment `delivery_type === "to_address"`;
- shipment current holder is the authenticated driver;
- route responsibility is compatible with final-mile delivery by the current
  controller;
- shipment is not in a partner handoff shape or pickup-location terminal
  collection shape.

Pending downstream route-chain hops are not a blind blocker. They block
`start_delivery` only when the route is still expected to continue downstream.
If the current controller is intentionally completing final mile, the action
must either apply an explicit route responsibility cleanup/supersede rule or
stop with a product-approved error. Do not make the current holder depend on a
downstream account just to start delivery.

### 4.3 `start_delivery_run`

Target meaning:

```text
Batch start_delivery for eligible in_transit shipments currently held by the
authenticated driver in the active account.
```

This is not a new shipment status and does not require a delivery-run model in
v1.

Effect:

- backend finds eligible shipments already held by the authenticated driver in
  the active account;
- backend records one existing `out_for_delivery` event per eligible shipment;
- each shipment independently projects to `out_for_delivery`;
- partial success may be allowed, but the exact zero-eligible behavior must be
  decided in the slice prompt after audit.

Account scoping is mandatory:

- active account must equal shipment `current_account_id`;
- current holder must be the authenticated driver;
- the query must not batch shipments across workspaces for a multi-account
  driver.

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
-> start_delivery / start_delivery_run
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
-> start_delivery / start_delivery_run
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
-> start_delivery / start_delivery_run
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
-> start_delivery / start_delivery_run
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
-> start_delivery / start_delivery_run
-> out_for_delivery
-> confirm_delivery
-> delivered
```

## 6. Model Implications

### 6.1 No delivery-run collection in v1 unless audit proves it reduces logic

Default v1 design:

- no `delivery_runs` collection;
- no `delivery_run_id` field;
- no shipment schema field for run identity;
- Start Delivery Run is a batch operation over current driver custody.

A delivery-run collection should be introduced only if the audit proves it
reduces conditional complexity or is needed for a hard product requirement such
as run history, run closeout, settlement, or manifest reconciliation.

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

- driver `start_delivery`;
- driver `start_delivery_run`;
- driver `take_over_delivery`;
- scanner-only `origin_last_mile_handoff`.

Scanner should remain backend-driven. The mobile app should render backend
action labels and endpoints instead of inventing eligibility locally.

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
