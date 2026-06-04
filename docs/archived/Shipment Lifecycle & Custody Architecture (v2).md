````md
# Shipment Lifecycle & Custody Architecture (V2)

> **Historical naming notice (May 2026).** V2 referred to the lifecycle
> history table as `shipment_transfer_logs` and to event rows as
> `ShipmentTransferLog`. The collection has since been renamed to
> `shipment_events` and the rows to shipment events
> (see `chore/shipment-events-naming`). The names below are preserved as
> the V2 contract; the active terminology is `shipment_events`. For the
> current/forward plan see
> `docs/architecture/shipment-lifecycle-v3-implementation-plan.md`.

## 1. Purpose

This document defines the shipment lifecycle and custody model for Shanoo.

It describes the shipment domain model, lifecycle states, custody rules, transfer model, assignment model, and the invariants that keep shipment state and physical custody aligned.

The model is designed to support one unified shipment concept across different fulfillment patterns while keeping custody explicit and auditable.

## 2. Core Concepts

### Shipment

A shipment is the primary operational entity. It represents a single transport job that may contain one or more physical packages.

A shipment always carries:

- a lifecycle state
- a current physical holder
- shipment-level routing and fulfillment data
- optional planning-only assignment data

### Lifecycle state

`current_status` describes the shipment’s operational stage.

It does not describe planning state.

### Current holder

`current_holder` describes who physically has the shipment now.

It is the source of truth for physical custody.

### Transfer

A transfer is the change of custody from one holder to another.

A transfer is valid only when the receiver confirms receipt and the shipment’s live `current_holder` matches the expected `from_holder`.

### Assignment

`active_assignment` is planning state only.

It may indicate who is expected to handle the shipment next, but it does not change physical custody on its own.

### Fulfillment

`fulfillment_type` describes the fulfillment model under which the shipment is being handled.

Allowed values:

- `network`
- `private`

## 3. Shipment Model

The shipment model includes these logical fields.

### Core shipment identity and routing

- `tracking_id`
- `sender`
- `recipient`
- `from_city_id`
- `to_city_id`
- `delivery_type`
- `handover_method`
- `area`
- `address`
- `package_type_id`
- `package_count`
- `reference_number`

`sender` may represent either an account-linked sender or an external sender represented through contact data.

- An account-linked sender carries `sender.account_id` and may also carry `sender.location_id`.
- Contact lifecycle, shipment contact references, and sender/receiver snapshot behavior are defined in [contacts.md](contacts.md).
- Logistics-created external-sender shipments may omit `sender.account_id` and `sender.location_id`. In that case initial custody defaults to `owner_account_id`.

### Commercial and account context

- `owner_account_id`
- `operator_account_id`
- `fulfillment_account_id`
- `fulfillment_type`

### Delivery and custody location

- `pickup_location_id`

### Lifecycle and operational state

- `current_status`
- `current_holder`
- `active_assignment`
- `status_reason_code`
- `last_transfer_at`

### Pricing and collection fields

- `is_cod`
- `cod_amount`
- `unit_price`
- `total_amount`

### Audit fields

- `created_by`
- `created_at`
- `updated_at`

### Enumerated values

`delivery_type`

- `pickup_location`
- `to_address`

`handover_method`

- `request_pickup`
- `drop_off`

For v3 create behavior, `handover_method` is customer intake intent. It is required for customer-created shipments and may be null/omitted for logistics-created shipments.

`fulfillment_type`

- `network`
- `private`

`assignment_type`

- `pickup`
- `linehaul`
- `delivery`
- `return`

`confirmation_method`

- `scan`
- `otp`
- `signature`
- `manual_override`

## 4. Lifecycle States

`current_status` may be one of the following:

- `created`
- `in_transit`
- `ready_for_pickup`
- `out_for_delivery`
- `delivery_failed`
- `delivered`
- `returning`
- `returned`
- `cancelled`

### State meanings

`created`

- Shipment exists but has not entered transport custody.

`in_transit`

- Shipment is moving within the network but is not yet in final-mile delivery state.

`ready_for_pickup`

- Shipment is at the destination pickup location waiting for recipient collection.

`out_for_delivery`

- Shipment is loaded with the final-mile driver for delivery.

`delivery_failed`

- A delivery attempt failed and the shipment is in exception handling.

`delivered`

- Shipment has been handed to the recipient.

`returning`

- Shipment is moving back toward sender-side custody after exception or rejection.

`returned`

- Shipment has been handed back to sender-side custody.

`cancelled`

- Shipment was cancelled before physical custody transfer.

### State intent

- `assigned` is not a shipment state.
- Pickup, intake, dispatch, and handover are actions, not states.
- Terminal states are `delivered`, `returned`, and `cancelled`.

## 5. Custody Model

`current_holder` describes who physically holds the shipment now.

### Current holder shape

```ts
type CurrentHolder = {
  holder_type: 'account' | 'location' | 'driver' | 'recipient';
  account_id: string | null;
  location_id: string | null;
  user_id: string | null;
  acquired_at: string;
};
```
````

### Holder types

`account`

- The shipment is with an organization, but no specific location or driver is recorded.

`location`

- The shipment is physically inside a branch, pickup point, or facility.

`driver`

- The shipment is physically with a driver.

`recipient`

- The shipment has been delivered and is now in terminal recipient custody.

### Holder rules

- Always store the most specific holder known.
- If a driver has the shipment, the holder must be `driver`.
- If the shipment is inside a facility, the holder should be `location`.
- If no location or driver is known, use `account`.
- Delivered shipments use `recipient` so custody remains explicit in the terminal state.

## 6. Transfer Model

A transfer is a custody change recorded between a `from_holder` and a `to_holder`.

### Transfer log shape

```ts
type ShipmentTransferLog = {
  shipment_id: string;
  sequence_no: number;
  action: string;
  from_holder: CurrentHolder | null;
  to_holder: CurrentHolder | null;
  status_before: string | null;
  status_after: string;
  initiated_by_user_id: string;
  confirmed_by_user_id: string | null;
  confirmation_method: 'scan' | 'otp' | 'signature' | 'manual_override' | null;
  reason_code: string | null;
  proof_ref: string | null;
  override_reason: string | null;
  occurred_at: string;
  confirmed_at: string | null;
};
```

### Transfer principles

- A transfer is an audit record of custody and status change.
- A transfer is not a replacement for the shipment’s current state.
- Custody-changing actions must create a transfer record.
- Transfers may be initiated by the sender, confirmed by the receiver, or completed by receiver-only confirmation, but must always validate against the live `current_holder`.
- Manual overrides must be explicitly marked.

### Transfer meaning

A transfer becomes effective when receipt is confirmed from the live current holder.

Sender-side preparation or handover intent alone does not change custody.

Receiver confirmation is the event that changes custody.

## 7. Assignment Model

`active_assignment` is a planning-only structure.

It describes intended operational responsibility without changing physical custody.

### Active assignment shape

```ts
type ActiveAssignment = {
  driver_user_id: string;
  account_id: string;
  assignment_type: 'pickup' | 'linehaul' | 'delivery' | 'return';
  assigned_by: string;
  assigned_at: string;
};
```

### Assignment rules

- Assignment may exist while the shipment remains with its current holder.
- Reassignment is allowed as long as custody has not changed.
- Once a driver physically has the shipment, reassignment requires a real custody transfer.
- Responsibility is derived from `current_holder` together with `active_assignment`.
- When assigning a driver or moving custody to a `driver` holder, the target driver must be an active driver member of the controlling account. The controlling account is normally `current_holder.account_id`. For the first network request-pickup transfer, the controlling account is `fulfillment_account_id` (see Section 8).

## 8. Invariants and Rules

### Lifecycle and holder alignment

- A shipment’s `current_status` and `current_holder` must always be valid together.
- `current_status` describes operational stage.
- `current_holder` describes physical custody.

### Fulfillment semantics

`private`

- `owner_account_id` and `fulfillment_account_id` refer to the customer account.
- Fulfillment is handled within the customer’s own operational structure.

`network`

- `owner_account_id` identifies the customer account.
- `operator_account_id` identifies the operator account when relevant.
- `fulfillment_account_id` identifies the account responsible for fulfillment internally.

For customer-created network shipments, the customer chooses Shanoo Network. The customer does not select a logistics partner.

When `handover_method = request_pickup` on a customer-created network shipment:

- The customer does not provide `fulfillment_account_id`.
- The operator/Shanoo account becomes `operator_account_id` as the network manager.
- `fulfillment_account_id` is resolved from the operator's active `operator_settings.preferred_logistics_partner_account_id`.
- The customer remains the initial `current_holder` until first pickup is confirmed.

Customer-side selection of a logistics partner is not part of the customer create contract.

### Handover and confirmation rules

- `handover_method` and `confirmation_method` are separate concepts.
- `handover_method` describes operational intake intent.
- `confirmation_method` describes custody proof.

`handover_method`

- `request_pickup`
- `drop_off`

`confirmation_method`

- `scan`
- `otp`
- `signature`
- `manual_override`

### Custody rules

- Sender-only handover does not change custody.
- Receiver confirmation changes custody.
- The shipment’s live `current_holder` must match the expected `from_holder` before a transfer can complete.
- A receiver action alone may complete a transfer if it confirms receipt from the live current holder.
- Transfers must be validated against the live `current_holder`.
- A transfer is valid only when it results in a custody change that is consistent with the live current_holder.
- Non-custody actions do not change `current_holder`.
- `active_assignment` may describe intended responsibility, but it does not approve, block, or complete custody transfer.
- Some custody transfers are receiver-pull movements: the receiving holder’s confirmation is enough to complete the transfer when all lifecycle, holder, account, and proof rules are satisfied.
- By default, custody-changing operations require the active account context to match `current_holder.account_id`. The only exception is the first pickup for customer-created network request-pickup shipments described below.

### Network request-pickup first custody

For customer-created network shipments with `handover_method = request_pickup`, initial custody remains with the customer owner account.

The preferred logistics partner resolved from operator settings owns the pickup promise by default.

The first pickup transfer may be executed by the current `fulfillment_account_id` even though the live `current_holder.account_id` is still `owner_account_id`, but only when all of the following are true:

- `fulfillment_type = network`
- `handover_method = request_pickup`
- `current_status = created`
- `current_holder.holder_type = account`
- `current_holder.account_id = owner_account_id`
- active account context equals `fulfillment_account_id`

After the first pickup, normal holder rules apply and custody-changing operations again require the active account to match the live `current_holder.account_id`.

### Receiver-confirmed custody patterns

These patterns clarify how receiver confirmation applies to common custody movements. They do not change the general rule that `current_holder` is the source of truth.

`location` → `driver`

- A shipment may move from a `location` holder to a `driver` holder when the driver physically receives the shipment from an account-controlled location.
- This movement is completed by the receiving driver’s confirmation.
- No prior location approval, release, or assignment is required.
- `active_assignment` is optional and does not gate this custody movement.
- Required alignment: `current_status = in_transit`, `current_holder.holder_type = location`, active account context equals `current_holder.account_id`, and the receiving driver belongs to the controlling account.
- Custody result: `current_holder.holder_type = driver`, `current_holder.account_id` remains the controlling account, `current_holder.location_id = null`, and `current_holder.user_id` is the receiving driver.
- `current_status` remains `in_transit`.

`driver` → `recipient`

- A `to_address` shipment may move from a `driver` holder to a `recipient` holder when the driver confirms physical delivery to the recipient.
- Required alignment: `delivery_type = to_address`, `current_status = in_transit`, `current_holder.holder_type = driver`, and active account context equals `current_holder.account_id`.
- Custody result: `current_status = delivered`, `current_holder.holder_type = recipient`, `current_holder.location_id = null`, and `current_holder.user_id = null`.
- Delivery confirmation is low-friction by default. If no explicit `confirmation_method` is provided, it defaults to `scan`.
- A driver tap or scan of “Deliver” is sufficient to record delivery as `scan`.
- `proof_ref` is optional and may reference supporting proof when available.
- `otp` and `signature` may be used when stronger proof is required.
- `manual_override` requires `override_reason`.
- Assignment may express the planned delivery driver or delivery leg, but delivery is based on live driver custody and confirmed transfer.

### State transition intent

These actions describe allowed operational movement through the state model:

- `create_shipment`
- `assign_driver`
- `unassign_driver`
- `pickup_from_sender`
- `handover_to_location`
- `dispatch_to_driver`
- `handover_between_parties`
- `mark_ready_for_pickup`
- `deliver_to_recipient`
- `fail_delivery_attempt`
- `return_to_location_after_failure`
- `reattempt_delivery`
- `start_return`
- `complete_return`
- `cancel_shipment`

### Transition rules

- Assignment actions do not affect `current_status` or `current_holder`.
- `out_for_delivery` should only be used when a delivery driver physically has the shipment.
- `ready_for_pickup` should only be used when the shipment is waiting at a destination pickup location for recipient collection.
- `cancelled` is valid only before physical custody transfer.

## 9. Non-Goals / Out of Scope

- Package-level custody tracking
- Package-level lifecycle divergence within a shipment
- Event-sourced shipment state
- Treating assignment as custody
- Implicit custody changes without receiver confirmation
- Collapsing operational planning state into lifecycle state
- Removing explicit holder identity from delivered shipments
- Customer-side selection of a logistics partner for network shipments
- Coverage, pricing, or SLA-based logistics partner routing beyond the operator preferred logistics partner setting
