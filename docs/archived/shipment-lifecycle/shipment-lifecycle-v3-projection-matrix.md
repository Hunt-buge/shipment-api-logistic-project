# Shipment Lifecycle V3 Projection Matrix

> **Historical note.** This document is source material. For current shipment lifecycle truth, use [`shipment-lifecycle-architecture.md`](../../architecture/shipment-lifecycle-architecture.md); code and tests remain authoritative.

Date: May 2, 2026

Scope: Phase 2 projection behavior for shipment lifecycle v3. This document reformats the existing projection matrix for business review. It does not change projection logic, add event types, define endpoints, or implement code.

## 1. Executive Summary

### What Projection Does

Projection turns the ordered `shipment_events` history into the shipment's current working state.

The event history remains authoritative. The shipment document stores the latest derived view so the API can answer operational questions quickly: where the shipment is, who physically holds it, which account is responsible, and whether there are warnings, corrections, or disputes.

Projection reads events in `sequence_no` order for one shipment and applies only accepted lifecycle meaning. Later valid events update the working state unless they are rejected, corrected, or disputed.

### What Fields It Updates

Projection may update these derived shipment fields:

- `current_status`
- `current_holder`
- `current_account_id`
- latest correction summary
- latest dispute summary
- projection flags and warnings

Projection may initialize or reflect responsibility-related interpretation of `current_account_id` only when explicit context allows it.

Forward routing note: account-backed route standing belongs to `route_chain`, while `current_account_id` remains the current operational responsibility projection. `planned_account_id` is retired by the route-chain implementation and must not be updated by lifecycle projection rules.

### What Fields It Never Changes

Projection never removes or rewrites origin authority.

- `origin_account_id` is established at creation and remains authoritative.
- Sender and recipient can be physical holders, but they never grant account authority.
- Holder movement alone never proves account responsibility changed.
- Historical `shipment_events` rows are append-only and are not deleted by correction or dispute.

### The 5 Core Rules

1. `shipment_events` are the lifecycle truth; shipment fields are projection only.
2. Projection applies events in `sequence_no` order.
3. Later valid events override earlier accepted projection unless corrected or disputed.
4. `current_holder` means physical custody; `current_account_id` means operational responsibility.
5. `origin_account_id` authority is permanent and is never transferred by lifecycle events.

## 2. Simple Event Summary

| Event                | Status result                                   | Holder result                                       | Account result                                               | Can be reported? | Can be disputed?     | Can be corrected? |
| -------------------- | ----------------------------------------------- | --------------------------------------------------- | ------------------------------------------------------------ | ---------------- | -------------------- | ----------------- |
| `created`            | `created` or `awaiting_pickup`                  | Initializes from `to_holder`                        | Initializes `current_account_id`, usually origin account     | Yes              | Rarely               | Yes               |
| `picked_up`          | `in_transit`                                    | Moves to pickup holder                              | Changes only with explicit responsibility context            | Yes              | Yes                  | Yes               |
| `transferred`        | Usually `in_transit`; may preserve active phase | Moves to `to_holder`                                | Changes only with explicit responsibility context            | Yes              | Yes                  | Yes               |
| `out_for_delivery`   | `out_for_delivery`                              | Moves to delivery actor if provided                 | Changes only with explicit responsibility context            | Yes              | Yes                  | Yes               |
| `delivery_attempted` | `delivery_failed`                               | Usually unchanged; may move back to facility        | No automatic change                                          | Yes              | Yes                  | Yes               |
| `delivered`          | `delivered`                                     | Usually moves to recipient                          | No automatic change                                          | Yes              | Yes                  | Yes               |
| `delivery_failed`    | `delivery_failed`                               | Usually unchanged; may move to facility/account     | No automatic change                                          | Yes              | Yes                  | Yes               |
| `return_started`     | `returning`                                     | Moves to return-path holder if provided             | Changes only with explicit responsibility context            | Yes              | Yes                  | Yes               |
| `returned`           | `returned`                                      | Moves to sender, origin account, or origin location | Changes only with explicit responsibility context            | Yes              | Yes                  | Yes               |
| `corrected`          | Recomputed from corrected history               | Changes only if corrected path changes holder       | Changes only if correction explicitly changes responsibility | Yes              | Yes                  | Yes               |
| `disputed`           | Falls back if target affected projection        | No direct holder change; may fall back              | No direct account change; may fall back                      | Yes              | No recursive dispute | Yes               |

## 3. Detailed Event Cards

### Event: created

Purpose:
Creates the shipment's first lifecycle record and establishes the initial projected state.

Allowed before:

- No prior lifecycle event.

Result:

- `current_status`: `created` when the creating account physically holds the shipment; `awaiting_pickup` when the shipment exists but is still with the sender, unknown, or unresolved.
- `current_holder`: Initialized from `to_holder`.
- `current_account_id`: Initialized, usually to `origin_account_id`, unless explicit valid operating-account context says otherwise.
- `origin_account_id`: Established and retained permanently.
- `route_chain`: May be initialized from explicit account-backed routing context.

Rules:

- `from_holder` must be empty.
- `to_holder` must identify the initial physical holder.
- Confirmed creation means the creator physically holds or has received the shipment.
- Reported creation is allowed for non-held creation, such as awaiting pickup from sender.
- Creation must not infer planning or responsibility from holder alone.

Dispute behavior:
Creation is rarely disputed. If disputed, keep the shipment record and expose unverified holder/planning context without removing origin authority.

Correction behavior:
Recompute from the corrected creation path while preserving the original event in history.

Example:
A customer account creates a shipment while the package is still with the sender person. Projection starts as `awaiting_pickup` with `current_holder = sender`.

Warnings/flags:

- `ambiguous_initial_holder`
- `reported_creation_without_confirmed_custody`
- `missing_route_chain_when_required`
- `unresolved_initial_holder`

### Event: picked_up

Purpose:
Records the first operational pickup from the sender or prior physical holder.

Allowed before:

- `awaiting_pickup`
- `created`

Result:

- `current_status`: `in_transit`.
- `current_holder`: Moves to the accepted pickup holder.
- `current_account_id`: Changes only with explicit responsibility context.
- `origin_account_id`: Never changes.
- `route_chain`: No ordinary change.

Rules:

- `from_holder` should match sender, unknown, unresolved, or the prior accepted holder.
- `to_holder` is required.
- Reported pickup can move work forward.
- Holder movement to driver, location, partner, sender, or recipient does not by itself change account responsibility.
- Sender/recipient custody does not grant account permission.

Dispute behavior:
If disputed, projection falls back to the pre-pickup state and exposes an unresolved pickup dispute.

Correction behavior:
Skip the original pickup and apply the accepted correction path, then recompute later events.

Example:
A logistics partner collects a package from the sender. Status becomes `in_transit`, holder becomes the partner driver, and account responsibility changes only if explicitly accepted.

Warnings/flags:

- `from_holder_mismatch`
- `reported_unconfirmed_pickup`
- `unexpected_actor`
- `route_chain_mismatch`

### Event: transferred

Purpose:
Records physical custody movement between holders during an active shipment flow.

Allowed before:

- `created`
- `awaiting_pickup`
- `in_transit`
- `ready_for_pickup`
- `out_for_delivery`
- `delivery_failed`
- `returning`

Result:

- `current_status`: Usually `in_transit`; may preserve `ready_for_pickup`, `out_for_delivery`, or `returning` when the transfer is internal to that phase.
- `current_status` (pickup_location account-hop auto-transition): **any** transferred event whose `to_holder` is the final non-cancelled account hop of a `delivery_type = 'pickup_location'` shipment moves status from `in_transit` to `ready_for_pickup`. The internal status key is unchanged; the user-facing display label for `ready_for_pickup` is **"Ready for Collection"** (deliberately distinct from "Ready for Pickup" so it cannot be confused with initial pickup-from-sender language). Both reported (`transfer_to_account` / `report_handover`) and confirmed (`receive_from_account`) shapes fire the rule: A's reported handover advances status immediately; B's later confirmed receipt re-fires the rule and preserves `ready_for_pickup` (no downgrade). Final account receipt confirmation (`receive_from_account`) remains required for custody confirmation — it is what stamps `received_at` on B's hop.
- `current_status` (pickup_location location-holder close-out): a transferred event whose `to_holder` is `{ holder_type: 'location', location_id }` also moves status to `ready_for_pickup` when `delivery_type = 'pickup_location'` and `to_holder.location_id === shipment.pickup_location_id`. This covers the own-network `transfer_to_location` action. `current_holder` becomes the location holder, `current_account_id` is preserved because a location holder carries no account authority, and `route_chain` is not mutated. Do not feed a location id into account-hop helpers such as `isFinalAccountReceiverByRouteChain`; those helpers expect account ids only.
- `current_holder`: Moves to the accepted `to_holder`.
- `current_account_id`: Changes only with explicit responsibility context.
- `origin_account_id`: Never changes.
- `route_chain`: No ordinary change.

Rules:

- `from_holder` should match the previous accepted `current_holder`.
- `to_holder` is required.
- Reported transfers can advance operational truth.
- Transfer is the generic custody movement event.
- Generic `contact` holders are forbidden.

Dispute behavior:
If disputed, keep the last accepted holder/status before the transfer and expose the disputed holder path.

Correction behavior:
Skip the transfer and recompute from the corrected custody chain.

Example:
A package moves from a facility location to a driver. `current_holder` becomes driver while `current_account_id` stays unchanged.

Warnings/flags:

- `from_holder_mismatch`
- `unexpected_to_holder`
- `off_route_chain_partner`
- `unresolved_holder`

### Event: out_for_delivery

Purpose:
Marks that the shipment has entered last-mile delivery activity.

Allowed before:

- `in_transit`
- `ready_for_pickup`
- `delivery_failed`

Result:

- `current_status`: `out_for_delivery`.
- `current_holder`: Moves to the delivery actor when `to_holder` is provided; otherwise remains with the current holder.
- `current_account_id`: Changes only with explicit responsibility context.
- `origin_account_id`: Never changes.
- `route_chain`: No ordinary change.

Rules:

- `from_holder` should match the current operational holder.
- `to_holder` is expected when dispatch changes physical custody.
- Recipient is not expected as holder until delivery.
- Reported dispatch can advance projection.
- Dispatching to a driver or partner does not transfer account authority.

Dispute behavior:
If disputed, projection returns to the pre-dispatch state and exposes an unresolved dispatch dispute.

Correction behavior:
Skip the `out_for_delivery` event and recompute from the accepted correction path.

Example:
The current responsible account dispatches a driver for last-mile delivery. Status becomes `out_for_delivery`; holder becomes driver.

Warnings/flags:

- `unexpected_dispatch_actor`
- `from_holder_mismatch`
- `reported_unconfirmed_dispatch`

### Event: delivery_attempted

Purpose:
Records a delivery attempt that did not complete successfully.

Allowed before:

- `out_for_delivery`
- `in_transit` when context supports a direct attempted delivery.

Result:

- `current_status`: `delivery_failed`.
- `current_holder`: Usually unchanged; may move to account/location if the package physically returns after the attempt.
- `current_account_id`: No automatic change.
- `origin_account_id`: Never changes.
- `route_chain`: No ordinary change.

Rules:

- Expected `from_holder` is the current delivery holder.
- `to_holder` is optional.
- There is no `delivery_attempted` shipment status.
- Reported attempts can move projection to `delivery_failed`.
- Missing proof should create a warning, not block valid reported progress.

Dispute behavior:
If disputed, keep the previous accepted status/holder, usually `out_for_delivery`, and expose the disputed attempt.

Correction behavior:
Skip the attempted-delivery event and apply the accepted correction path.

Example:
A driver reports the recipient was unavailable. Status becomes `delivery_failed`; holder remains driver.

Warnings/flags:

- `attempt_reported_without_dispatch`
- `recipient_unreachable`
- `address_issue`
- `proof_missing`
- `holder_mismatch`

### Event: delivered

Purpose:
Records successful delivery to the recipient or explicitly allowed delivery destination.

Allowed before:

- `out_for_delivery`
- `in_transit`
- `ready_for_pickup`
- `delivery_failed`

Result:

- `current_status`: `delivered`.
- `current_holder`: Usually moves to recipient.
- `current_account_id`: No automatic change.
- `origin_account_id`: Never changes.
- `route_chain`: No ordinary change.

Rules:

- Expected `from_holder` is the current delivery holder.
- `to_holder` is required.
- Normal delivery target is the recipient person.
- Reported delivery can mark the shipment delivered.
- Confirmation strengthens delivery evidence but is not required for normal progress.

Dispute behavior:
If disputed, projection falls back to the last accepted pre-delivery state and exposes disputed delivery state.

Correction behavior:
Skip the delivery event and apply the corrected path, such as `delivery_failed` or continued delivery flow.

Example:
A driver delivers to the recipient person. Status becomes `delivered`; holder becomes recipient; origin authority remains.

Warnings/flags:

- `reported_unconfirmed_delivery`
- `missing_proof`
- `holder_mismatch`
- `recipient_identity_unverified`
- `disputed_delivery`

### Event: delivery_failed

Purpose:
Records that delivery cannot be completed and the shipment is in a failed-delivery state.

Allowed before:

- `out_for_delivery`
- `in_transit`
- `ready_for_pickup`
- `delivery_failed`

Result:

- `current_status`: `delivery_failed`.
- `current_holder`: Usually unchanged; may move to account/location if `to_holder` is provided.
- `current_account_id`: No automatic change.
- `origin_account_id`: Never changes.
- `route_chain`: No ordinary change.

Rules:

- Expected `from_holder` is the delivery actor or current holder.
- `to_holder` is optional.
- Repeated failure events are allowed.
- Reported failure can advance projection.
- Failure reason should be preserved as warning/review context where available.

Dispute behavior:
If disputed, keep the prior accepted projection and expose disputed failure state.

Correction behavior:
Skip the failure event and apply the accepted correction path.

Example:
The delivery account reports the address is inaccessible. Status becomes `delivery_failed`; holder remains driver.

Warnings/flags:

- `failure_reason_missing`
- `proof_missing`
- `holder_mismatch`
- `repeated_failure`

### Event: return_started

Purpose:
Marks that the shipment has entered a return flow after failed or redirected delivery activity.

Allowed before:

- `delivery_failed`
- `out_for_delivery`
- `in_transit`
- `ready_for_pickup`

Result:

- `current_status`: `returning`.
- `current_holder`: Moves to the return-path holder when `to_holder` is provided; otherwise may remain unchanged.
- `current_account_id`: Changes only with explicit responsibility context.
- `origin_account_id`: Never changes.
- `route_chain`: No ordinary change unless explicit route re-planning occurs.

Rules:

- `from_holder` should match the current accepted holder.
- `to_holder` identifies the return-path holder when custody changes.
- Reported return start can advance projection.
- Starting return does not automatically return responsibility to origin.
- Return movement may continue through later `transferred` events.

Dispute behavior:
If disputed, keep the prior accepted status/holder and expose disputed return-start state.

Correction behavior:
Skip the return-start event and apply the accepted correction path.

Example:
After failed delivery, the current account starts return movement from driver back toward an origin location. Status becomes `returning`.

Warnings/flags:

- `return_reason_missing`
- `holder_mismatch`
- `off_route_chain_return_actor`
- `reported_unconfirmed_return`

### Event: returned

Purpose:
Records completion of the return flow.

Allowed before:

- `returning`
- `delivery_failed`

Result:

- `current_status`: `returned`.
- `current_holder`: Moves to sender, origin account, or origin location depending on physical return destination.
- `current_account_id`: Changes only with explicit responsibility context.
- `origin_account_id`: Never changes.
- `route_chain`: No ordinary change.

Rules:

- Expected `from_holder` is the return-path holder.
- `to_holder` is required.
- Sender may be the physical return holder.
- Reported return completion can mark the shipment returned.
- Return completion does not automatically rewrite operational responsibility.

Dispute behavior:
If disputed, keep the prior accepted return-path projection and expose disputed returned state.

Correction behavior:
Skip the returned event and apply the accepted correction path.

Example:
The package is returned to the sender person after failed delivery. Status becomes `returned`; holder becomes sender.

Warnings/flags:

- `missing_return_start`
- `holder_mismatch`
- `returned_to_unexpected_holder`
- `reported_unconfirmed_returned`

### Event: corrected

Purpose:
Appends a repair to prior event interpretation without deleting the original historical event.

Allowed before:

- Any status, when the correction targets an existing event and produces a valid projection path.

Result:

- `current_status`: Recomputed from ordered history after applying the accepted correction effect.
- `current_holder`: Changes only if the corrected path changes holder interpretation.
- `current_account_id`: Changes only if correction explicitly changes responsibility.
- `origin_account_id`: Never changes.
- `route_chain`: Changes only if the corrected path explicitly affects account-backed route planning.

Rules:

- Correction must reference the event being corrected.
- The original event remains in history.
- The corrected target no longer determines projection.
- The correction event must itself be accepted to affect projection.
- Correction chains must remain deterministic.

Dispute behavior:
If the correction is disputed, do not apply it while unresolved; keep the last accepted non-disputed path.

Correction behavior:
A later accepted correction can supersede this correction path while preserving both rows.

Example:
An account reported delivery, then realizes the package was not actually delivered. It appends a correction that restores the shipment to `delivery_failed` or `out_for_delivery` as valid.

Warnings/flags:

- `correction_target_missing`
- `correction_target_already_corrected`
- `correction_changes_account_responsibility`
- `disputed_correction`

### Event: disputed

Purpose:
Records structured disagreement about another event that affects an account with later-phase dispute standing.

Allowed before:

- Any status, when the target event affects an account with standing to dispute.

Result:

- `current_status`: No direct forward change; falls back if the disputed target affected projection.
- `current_holder`: No direct holder change; may fall back to the holder before the disputed target.
- `current_account_id`: No direct account change; may fall back if the disputed target changed responsibility.
- `origin_account_id`: Never changes.
- `route_chain`: No direct change; unresolved route-planning dispute is surfaced if relevant.

Rules:

- Dispute is not a custody movement.
- Dispute must identify the target event context.
- Only affected accounts with later-phase dispute standing can create system-level disputes.
- Single-account mistakes should use correction, not dispute.
- Do not model recursive dispute-of-dispute behavior by default.

Dispute behavior:
The dispute itself remains visible and requires a resolution path; it is not recursively disputed.

Correction behavior:
If the dispute record is corrected or withdrawn through an accepted path, remove its projection effect while preserving the dispute event.

Example:
A delivering route_chain hop logistics account reports delivered, but the origin account disputes because the recipient says it was not received. Projection falls back to the last accepted pre-delivery state.

Warnings/flags:

- `unresolved_dispute`
- `disputed_holder_unverified`
- `disputed_status_unverified`
- `dispute_target_missing`
- `dispute_without_second_account`

## 4. Deep Edge Cases

These details should guide implementation and review, but they should not dominate the business-review flow above.

### Confirmation States

- `reported` events may advance operational truth unless later rejected, corrected, or disputed.
- `confirmed` events may advance operational truth; they mean the receiving or taking-custody side recorded or accepted the custody event.
- The `reported` versus `confirmed` distinction is evidentiary, not operational.
- A driver-recorded delivery to a recipient is normally `reported` until the recipient records or accepts receipt.
- `rejected` events do not advance accepted projection.
- `disputed` events prevent the disputed target from blindly overriding prior accepted projection while unresolved.
- `corrected` events supersede the corrected target only when the correction path is accepted.

### Holder Semantics

- `account` means physical custody by an account-level organization.
- `driver` means physical custody by a driver/user.
- `location` means physical custody at a known facility/place.
- `partner` means custody or attribution to a partner organization/actor.
- `sender` means physical custody by the sender person.
- `recipient` means physical custody by the recipient person.
- `unknown` means custody exists but holder identity is unknown.
- `unresolved` means custody cannot be confidently resolved from accepted events.
- Generic `contact` is forbidden.

### Sender And Recipient Rules

- Sender and recipient are people, identified primarily by phone/contact details.
- Sender and recipient may be physical custody holders.
- Sender and recipient never grant account authority.
- Company name is metadata on a person, not an account/location/partner identity.

Customer account sender default decision for Phase 2A:

- The system will use the customer account's primary location contact as the default sender when a shipment is created by a customer account.
- Every customer account is expected to have one primary location.
- For Phase 2A, "primary location" means the customer account's single active/default location.
- That location must contain:
  - `contact_name`
  - `phone_number`
- For customer-account-created shipments:
  - `sender.name = account.location.contact_name`
  - `sender.phone = account.location.phone_number`
  - `sender.company_name = account.name`
  - `sender.contact_id = null`
- Sender is always stored as a snapshot on the shipment.
- Sender is not structurally tied to the location after creation.
- Sender remains a shipment snapshot only.
- Sender does not gain account authority.
- Do not add `sender.customer_account_id`, `sender.location_id`, or `account.primary_contact`.
- Do not create or resolve a contact from the location contact for Phase 2A.
- Multi-location sender selection, separate account-level primary contact, and `sender.customer_account_id` are deferred.

### Account Responsibility Rules

- `origin_account_id` always retains authority.
- `current_account_id` represents current operational responsibility.
- `route_chain` represents account-backed logistics route standing.
- Physical holder changes do not automatically transfer `current_account_id`.
- Ordinary lifecycle movement does not automatically rewrite route-chain planning; route-chain transitions must be explicit.
- Local/off-platform `partner_id` does not grant account standing and does not move `current_account_id`. A `partner` holder can record physical custody or attribution, but account responsibility stays with the current Shanoo account unless an event explicitly moves to an `account` holder.

### Correction Edge Cases

- Corrections are append-only.
- Original events remain visible.
- Corrected events no longer determine projection.
- Later accepted corrections can supersede earlier correction paths.
- Phase 2 must ensure correction rows carry enough context to recompute projection without `status_before` or `status_after`.

### Dispute Edge Cases

- Disputes require a target event context.
- Disputes are for affected accounts with later-phase dispute standing, not ordinary single-account mistakes.
- Recipient/contact complaints become account review context unless another affected account is involved.
- Unresolved disputes should expose warnings and prevent the disputed target from being treated as final truth.

### Status Edge Cases

- `delivery_attempted` is an event, not a shipment status.
- Terminal statuses should generally require correction or later explicit business rule to move again.
- Direct delivery or direct return without intermediate events may be accepted when reported context supports it, but should emit warnings such as `attempt_reported_without_dispatch` or `missing_return_start`.
