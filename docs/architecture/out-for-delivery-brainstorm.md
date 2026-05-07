# Out For Delivery Brainstorm

This is a future mobile/process note, not current implemented behavior.

The goal is to make `out_for_delivery` meaningful without forcing drivers to
tap a fake step "because the system said so." The current lifecycle already has
the primitives, but it does not yet have the scanner/process action described
below.

## Current Code Truth

These are the code-backed anchors this brainstorm must respect:

- `dispatch_to_driver` is the current action that moves an eligible shipment from
  `in_transit` to `out_for_delivery` with a driver `current_holder`.
  Code anchors: `performDispatchToDriverAction`,
  `isDispatchToDriverEligibleCommon`, and the lifecycle action table in
  `shipment-lifecycle-architecture.md`.
- Driver delivery confirmation currently belongs to `confirm_delivery` and is
  eligible only from `out_for_delivery` on `to_address` shipments. The driver
  branch also requires the authenticated driver to match the current driver
  holder. Code anchors: `performConfirmDeliveryAction`,
  `isConfirmDeliveryEligible`, and the lifecycle action table.
- Scanner action resolution is status-disjoint today:
  `created -> pickup`, `in_transit -> transfer_to_location`, and
  `out_for_delivery -> confirm_delivery`. Scanner does not currently expose
  `dispatch_to_driver` or any origin-managed last-mile handoff action. Code anchor:
  `resolveScannerAction`.
- A normal `transferred` event usually projects to `in_transit`, but projection
  preserves status when the previous status is `out_for_delivery` or
  `delivered`. Code/doc anchor: `PRESERVE_ON_TRANSFERRED` in the projection
  docs.
- Partner-held or downstream-held shipments are not currently claimable by
  origin drivers through scanner. Any future origin-managed last-mile handoff
  must be explicit, auditable, and origin-scoped.

## Core Idea

`Start Delivery` should mean the driver is opening a recipient-facing delivery
attempt window.

It is not the same as pickup:

- Pickup means the driver has custody of the parcel.
- `out_for_delivery` means the recipient-facing attempt has started.
- Delivered should be the end of an attempt, so driver delivery should happen
  from `out_for_delivery`, not directly from generic `in_transit`.

This protects recipient truth. We should not tell a recipient "out for delivery"
just because a driver picked up a batch.

## Driver Semantics

Future mobile driver rule:

- Drivers may confirm delivery only when the shipment is already
  `out_for_delivery`.
- A driver action labeled `Start Delivery` may move an eligible held
  `in_transit + to_address` shipment into `out_for_delivery`.
- `Start Delivery` should feel like starting a delivery run, not like a
  meaningless per-shipment ritual.
- If a shipment is already `out_for_delivery`, another active driver in the same
  controlling account may scan and take custody.
- That takeover changes `current_holder` to the new driver but preserves
  `current_status: 'out_for_delivery'`.
- The takeover must be auditable. It must not silently rewrite custody.

Example:

```text
created
-> pickup from customer/sender
-> in_transit, holder Driver A
-> Start Delivery
-> out_for_delivery, holder Driver A
-> Driver B scans and takes over
-> out_for_delivery, holder Driver B
-> Driver B confirms delivery
-> delivered
```

## Origin-Managed Last-Mile Handoff

Customer-origin shipments can be created through linked or unlinked partners,
then operationally return to a driver from the origin account for last mile. That
should be modeled as a real process, not as an emergency override or a fake
route-chain hop that had to be known at create time.

The clean future shape is a separate scanner-only action/event for this handoff,
not a generic `transfer_to_location` or normal `transferred` shortcut.

Working name:

```text
origin_last_mile_handoff
```

UI label:

```text
Accept Last-Mile Handoff
```

Why separate:

- It is a real operational handoff back to the shipment origin for final
  delivery.
- It is not a generic any-account takeover.
- It avoids forcing origin last-mile participation to be pre-planned as a later
  route-chain hop.
- The audit log should say this was an origin last-mile handoff instead of
  hiding it under a generic transfer shape.

Future eligibility:

- Actor is an active driver on `shipment.origin_account_id`.
- Active account is the shipment origin account.
- Shipment is `to_address`.
- Shipment is not terminal: not delivered, cancelled, returned, or otherwise
  closed.
- Shipment is currently `in_transit` or `out_for_delivery`.
- Current holder is not already the same driver.
- Action is scanner-only in the first version. Do not expose it as a broad portal
  next action.

Future effect:

- If current status is `in_transit`, record an explicit
  `origin_last_mile_handoff` event that moves custody to the origin driver and
  keeps the shipment `in_transit`. The driver must still use `Start Delivery` to
  enter `out_for_delivery` before confirming delivery.
- If current status is `out_for_delivery`, record an explicit
  `origin_last_mile_handoff` event that moves custody to the origin driver and
  preserves `out_for_delivery`. The driver can then confirm delivery.
- `current_account_id` should become or remain `origin_account_id` because the
  origin account is now the controlling last-mile actor.
- Route-chain state must not be silently mutated. If the shipment has an active
  or pending downstream route-chain, the handoff must advance or close that
  operational responsibility through an explicit rule. If that rule is not
  designed yet, reject the action rather than pretending it is a normal transfer.

Important boundary:

```text
Origin last-mile handoff is planned as a supported process, not an override.
```

The origin account is allowed to participate because it is the shipment source
and may operationally own final delivery. The system still needs a first-class
event so custody, route responsibility, and recipient-facing status remain
explainable.

## Admin / Operations Semantics

Admin and operations users are intentionally different from drivers.

- Drivers confirm physical work they are doing.
- Admin/operations record operational truth after the fact.
- Admin/operations may report delivery from `in_transit` or
  `out_for_delivery` when the account has standing/control.
- They should not be forced to perform a fake `Start Delivery` step just to
  record something that already happened.

Suggested wording:

```text
Driver action: Start Delivery / Confirm Delivery
Admin action: Report Delivered
```

That keeps the mental model clean:

- Confirm = the actor is the physical party doing it now.
- Report = the operator records that it happened.

## Open Design Point

For now, an undelivered shipment that entered `out_for_delivery` can remain
`out_for_delivery` until delivered.

That is acceptable for the first mobile/process pass, but it leaves a future
design gap:

- delivery failed
- delivery attempted
- return to account / back to hub
- reassignment / unresolved delivery runs

Do not invent those semantics inside the first mobile slice. They need their own
process design.

## Non-Goals

- No implementation is requested by this brainstorm.
- Do not change scanner behavior from this document alone.
- Do not add delivery-failed, attempted, return, or run-expiry states yet.
- Do not force admin/operations into driver-only process steps.
- Do not implement origin last-mile handoff as a silent generic transfer.
- Do not let any non-origin account scan and take custody just because it has a
  driver.
