# Shipment Actions Button Plan

> **Historical note.** This document is source material. For current shipment lifecycle truth, use [`shipment-lifecycle-architecture.md`](../../architecture/shipment-lifecycle-architecture.md); code and tests remain authoritative.

Date: May 3, 2026

Updated: May 4, 2026 - account custody action names and reliance rules clarified.
Updated: May 5, 2026 - implemented custody cascade and regular partner handoff status clarified.

Scope: backend-derived shipment detail action availability and the portal action button. This plan introduces `next_action` only. It does not introduce `available_actions`.

## Goal

Show the correct next shipment action to the logged-in user on the Shipment Detail page without duplicating lifecycle authority in the frontend.

The portal renders what the backend says is currently actionable. The backend remains responsible for:

- account standing
- current-control / expected-receiver authority
- role checks
- current shipment state checks
- physical actor checks for driver actions
- holder snapshot construction
- action validity
- event recording
- confirmation state derivation

The frontend must not decide whether an event is `reported` or `confirmed`.

## Current System Context

The system already has these foundations:

- `POST /shipments/:id/events` records v3 shipment events.
- Backend derives `confirmation_state`.
- `POST /shipments/:id/events` is the lower-level event recording path. User-facing action endpoints must perform action-specific authority checks before delegating to it; standing-only event authority must not be treated as sufficient for `next_action` eligibility.
- Active account standing is based on:
  - `origin_account_id`
  - `current_account_id`
  - eligible account-backed `route_chain` hops
- `current_holder.account_id` is not account standing.
- Scanner action infrastructure exists conceptually through `resolveScannerAction`, but it currently returns `null`.
- Legacy lifecycle endpoints such as `/pickup-from-sender` were removed.
- Pickup was the first implemented `next_action` surface. V1 now also includes `receive_from_account`, `report_handover`, `report_delivered`, `transfer_to_account`, and `transfer_to_partner` in the same backend-derived model.

## Design Decision

Add a single backend-derived field to the account-scoped shipment detail response:

```json
{
  "next_action": null
}
```

or:

```json
{
  "next_action": {
    "key": "pickup",
    "label": "Record Pickup",
    "endpoint": "/shipments/123/actions/pickup",
    "method": "POST",
    "requires": [
      {
        "key": "driver_user_id",
        "type": "driver_select",
        "label": "Picked up by",
        "required": true
      }
    ]
  }
}
```

Do not add `available_actions` yet.

Reason: for each viewer, only one strict next action should be shown. The portal detail page is not an open action menu. Historical confirmations, if added later, must be modeled separately from `next_action`.

## Endpoint Naming

Use business action names only.

Allowed pattern:

```text
POST /shipments/:id/actions/pickup
```

Do not use endpoint names such as:

```text
/report-pickup
/confirm-pickup
```

The backend may record the resulting event as `reported` or `confirmed`, but the route name describes the business action, not the trust level.

## Actor Model

### Admin / Operations

Admin and operations users are strict sequential actors in the portal.

They are account-level actors. They may record operational truth for the active account when that account has the relevant current-control or expected-receiver authority, but they must not skip the lifecycle.

For the first action:

- Action key: `pickup`
- Label: `Record Pickup`
- Required input: `driver_user_id`
- UI input label: `Picked up by`

Admin/operations cannot record pickup without selecting the person who physically picked it up.

Admin/operations must not be given delivery or later lifecycle actions while the shipment is still at the pickup step.

For route-chain actions:

- admin/operations of the current/origin/active-hop account may record the next outbound movement when that account currently controls the shipment.
- admin/operations of the first pending hop may receive or accept the incoming account custody when that hop is the expected receiver.
- admin/operations of completed hops keep visibility/standing but do not keep current-control actions.
- admin/operations of local/off-platform `partner_id` records do not gain Shanoo account authority from that partner reference.

### Driver

Drivers are physical actors. They do not have to be pre-assigned by admin to become actors. A driver can receive `next_action` when the shipment state expects a driver as the next physical actor for the current controlling account, and the authenticated user has an active driver role in that account.

Driver action authority is state-derived and account-scoped:

- the authenticated driver is always the actor; clients cannot submit another `driver_user_id` for driver actions.
- the driver must belong to the account that currently has movement authority, such as the origin/current account or the active route-chain hop aligned with `current_account_id`.
- a driver of the next pending hop does not receive action authority merely because that account has route-chain standing.
- pending-hop driver standing is visibility/route participation only until the shipment reaches a state where that account is the current/active controlling account and the next physical movement expects a driver.

Examples:

- A driver of the origin/current account may perform pickup or outbound transfer when that account controls the next move and the movement expects a driver holder.
- A driver of `hop[0]` may perform the transfer from `hop[0]` to `hop[1]` when `hop[0]` is the active/current controlling account and the next move expects a driver.
- A driver of `hop[0]` may perform out-for-delivery or delivery flow when `hop[0]` is the active/current controlling account and delivery is the expected next physical move.
- A driver of pending `hop[1]` must not get the next action just because `hop[1]` is the expected receiving account.

For pickup:

- Action key: `pickup`
- Label: `Confirm Pickup`
- Required input: none
- Backend uses authenticated `user.user_id`

The backend may derive `confirmed` when the authenticated user matches the driver holder.

Future driver/scanner/mobile flows may be more physically lenient than the admin portal, but that must be explicit and backend-controlled. Catch-up behavior is not part of this first implementation.

## Strict vs Lenient Rule

Admin/operations portal detail:

- strict `next_action`
- no skipping
- no delivery from `created`
- no arbitrary action list

Driver/scanner/mobile later:

- may support explicit catch-up actions
- may allow state-derived driver action without admin assignment when the current movement expects a driver
- must be backend-controlled
- must be audited
- must not be silently treated as normal next-step behavior

## Route-Chain Next-Action Authority

Route-chain standing and route-chain action authority are separate.

Standing grants visibility and participation in the route history. It does not grant every next move.

The normal route-chain action authority rules are:

- origin/current account: may act when it controls the next movement.
- active route-chain hop: may act when aligned with `current_account_id` and the route state expects that hop to move the shipment onward.
- first pending route-chain hop: may receive or accept the incoming account custody as the expected receiver.
- completed route-chain hop: keeps standing, but does not keep current-control actions.
- cancelled route-chain hop: no standing and no action authority.
- local/off-platform `partner_id`: no Shanoo account standing and no account action authority.

Role-specific route-chain behavior:

- admin/operations are account-level actors for the current controlling account or expected receiving account.
- drivers are physical actors for the current controlling account when the state expects a driver; they are not generic account authorities.
- drivers of a pending receiving hop do not get `next_action` from pending-hop standing alone.

Account custody action keys use account language, not route-chain implementation language:

- `transfer_to_account`: the current controlling Shanoo account reports handoff to the next account-backed route participant.
- `receive_from_account`: the expected receiving Shanoo account confirms receipt from another Shanoo account.
- `report_handover`: V1 multi-hop escape hatch for a stuck account receiver. Distinct from `transfer_to_partner`; both are about reporting a handoff but to different recipient types (next account hop vs. regular partner).
- `transfer_to_partner`: V1 regular/off-platform partner handoff action. Records a `transferred` event with `to_holder = { holder_type: 'partner', partner_id }`. Eligible only when `partner_id` is present, no account route hops remain, status is `in_transit`, and `current_holder` is a driver after pickup. Does not mutate `route_chain` and does not move `current_account_id`. **(Implemented in V1 for regular/off-platform partner handoff.)**

Use `route_chain.hops` only when describing the data structure. Do not use `hop` in action keys. Do not use `dispatch` or `handover` as internal action keys for these account custody actions.

User-facing labels should be operational language:

- `transfer_to_account`: `Handover Shipment` or `Handover to {Account Name}`.
- `receive_from_account`: `Confirm Receipt`.
- `report_handover`: `Report Handover` (admin/operations escape hatch).
- `transfer_to_partner`: admin/operations sees `Report Handover`; the current driver sees `Confirm Handover`. Same key/endpoint; the label varies by role.

Distinct surfaces, not synonyms:

- `transfer_to_partner` = regular/off-platform partner handoff (no account hop downstream; `partner_id` is the recipient).
- `transfer_to_account` = account route-chain handoff (next pending hop is the recipient).
- `report_handover` = stuck-account-receiver escape hatch for prior accepted custodians, advancing the route past an unconfirmed account hop.

A reported inbound account transfer may make the receiving account the `current_account_id` so that account can see and manage the shipment. That reported transfer is not the same as confirmed receipt. Admin/operations for the receiving account should see `receive_from_account` as the next administrative action before outward account-level movement. Driver physical actions are different: if a receiving-account driver is otherwise eligible for a physical next step, lack of a prior admin/operations receipt confirmation must not automatically block the driver. The driver action is its own physical custody claim and remains backend-authorized per action.

The underlying event command may still be `transferred`; action endpoint names should describe the business action and the backend should build the event payload.

`receive_from_account` must use route-chain-specific authority. Do not reuse older broad receive/claim helpers unless they have first been narrowed to the expected route receiver. In particular, no off-route operator/logistics account may claim receive authority merely because it is an operator/logistics account.

`POST /shipments/:id/events` remains the event recording primitive, but it is not the product authority model for action buttons. Action endpoints must enforce their own current-control / expected-receiver / driver-actor predicates before calling the event recording path.

## Pickup Action V1

### Backend Detail Response

For eligible admin/operations:

```json
{
  "next_action": {
    "key": "pickup",
    "label": "Record Pickup",
    "endpoint": "/shipments/123/actions/pickup",
    "method": "POST",
    "requires": [
      {
        "key": "driver_user_id",
        "type": "driver_select",
        "label": "Picked up by",
        "required": true
      }
    ]
  }
}
```

For eligible driver:

```json
{
  "next_action": {
    "key": "pickup",
    "label": "Confirm Pickup",
    "endpoint": "/shipments/123/actions/pickup",
    "method": "POST",
    "requires": []
  }
}
```

For no available action:

```json
{
  "next_action": null
}
```

### Pickup Submit Endpoint

```text
POST /shipments/:id/actions/pickup
```

Admin/operations request body:

```json
{
  "driver_user_id": "..."
}
```

Driver request body:

```json
{}
```

### Backend Responsibilities

The pickup endpoint must:

1. Load the shipment.
2. Require active account context.
3. Require standing through `origin_account_id`, `current_account_id`, or eligible account-backed `route_chain` hops.
4. Resolve the controlling account using existing pickup custody rules where applicable.
5. Validate pickup is the correct current action.
6. For admin/operations:
   - require `driver_user_id`
   - validate selected driver belongs to the controlling account
   - validate selected driver is active and not deleted
7. For driver:
   - use authenticated `user.user_id`
   - validate the user has an active driver role in the controlling account
8. Build the event payload server-side.
9. Call the existing event recording path.
10. Let backend confirmation derivation decide `reported` vs `confirmed`.
11. Return a result that lets the portal refetch or update the detail page.

The portal must not construct raw `from_holder` or `to_holder` event snapshots.

## Reporting Authority vs Current Control

V1 distinguishes three independent capabilities. They must not be conflated.

- **Standing** — authority to _see_ the shipment. Granted by `origin_account_id`, `current_account_id`, or any non-cancelled `route_chain.hops[].account_id`.
- **Accepted-custody history** — authority to _report final outcomes_ on the shipment after handoff. Granted by `origin_account_id`, or by a non-cancelled `route_chain.hops[]` entry whose `received_at != null`.
- **Current control** — authority to perform the _normal next operational step_. Held by the account that equals `current_account_id`.

A reported `transfer_to_account` does NOT prove that the receiver accepted custody. The receiver must still confirm via `receive_from_account` to record accepted custody (`received_at` stamped). A pending or active hop without `received_at` does not gain reporting authority just because reported transfer moved `current_account_id`.

## Action: report_delivered (Path A: final-only escape hatch / Path B: regular partner outcome)

`report_delivered` is the single shipment action key with two structurally disjoint branches that share the SAME endpoint, the same `key`, and the same client-facing not-eligible error key (`shipment_report_delivered_not_eligible`). The two predicates are mutually exclusive on `isCurrentControllingAccount` (Path A requires false; Path B requires true) so they cannot fire together. Clients only see "your action is not the current available action" and do not need to discriminate between the two ineligibility shapes.

### Path A — final-only escape hatch (V1)

V1 escape hatch for prior accepted custodians (origin or any non-cancelled `route_chain` hop with `received_at`) when a downstream receiver never confirms a reported transfer **and the route is exhausted (no pending downstream hop remains)**. When a pending downstream hop still exists, the cascade surfaces `report_handover` instead — see the next subsection.

`report_delivered` applies to **both `to_address` and `pickup_location`** delivery types. The cross-account no-reliance invariant — no account may depend on another account confirming before it can report its own operational truth — applies regardless of delivery type. For pickup_location shipments, A's reported handover advances status to `ready_for_pickup` (display label "Ready for Collection"); A's `report_delivered` remains the no-reliance escape hatch for "the recipient collected" without requiring B to confirm receipt first. B's `receive_from_account` (Confirm Receipt) is unchanged and remains required for accepted-custody confirmation.

```text
POST /shipments/:id/actions/report-delivered
```

Empty-body request. Server builds the event payload. Records `event_type: 'delivered'`. Backend confirmation derivation returns `'reported'` (existing rule for `delivered`). Projection sets `current_status` to `'delivered'`. **Does NOT mutate `route_chain`. Does NOT stamp `received_at`. Does NOT clear receiver workflow.**

Eligibility:

- `shipment.current_status` is in `{ 'in_transit', 'ready_for_pickup' }`. `in_transit` is the to_address happy path and the pre-auto-transition pickup_location state. `ready_for_pickup` is the pickup_location post-A-reported-handover state — without it in the allow-set, A would lose the no-reliance escape hatch the moment projection auto-advances status. After a successful `report_delivered`, status flips to `'delivered'`, so a second submit is naturally ineligible.
- active account is NOT `current_account_id` (the "after handoff" rule).
- `hasAcceptedCustodyHistory(shipment, accountId)` — origin OR a non-cancelled hop with `received_at`.
- **`getExpectedRouteReceiverAccountId(shipment) === null`** — no pending downstream hop. This is the final-only narrowing; non-final pickup_location multi-hop states route to `report_handover` instead of premature `report_delivered`.
- admin / operations role only.

Response shape:

```json
{
  "next_action": {
    "key": "report_delivered",
    "label": "Report Delivered",
    "endpoint": "/shipments/123/actions/report-delivered",
    "method": "POST",
    "requires": []
  }
}
```

### Path B — regular partner outcome report (Slice 1)

After `transfer_to_partner` has handed physical custody to a regular/off-platform partner, the current Shanoo controlling account reports the partner outcome (delivered to recipient, or collected at the partner's pickup point). The actor is the controlling Shanoo account — the customer is not the actor, and the off-platform partner has no Shanoo account standing.

Same endpoint, same `key`, same empty body:

```text
POST /shipments/:id/actions/report-delivered
```

Records `event_type: 'delivered'` with `from_holder = { holder_type: 'partner', partner_id }` and `to_holder = { holder_type: 'recipient' }`. Backend confirmation derivation returns `'reported'`. Projection sets `current_status = 'delivered'`. **Does NOT mutate `route_chain`. Does NOT move `current_account_id` (recipient `to_holder` is non-account, so `applyAccountResponsibility` is a no-op). Does NOT change `partner_id`.**

Eligibility (`isRegularPartnerOutcomeReportEligible`):

- `shipment.current_status === 'in_transit'`.
- `shipment.partner_id` is present.
- `route_chain.hops` is empty (any non-cancelled OR cancelled hop blocks Path B; linked-partner traceability is not eligible).
- `current_holder.holder_type === 'partner'` AND `current_holder.partner_id` matches `shipment.partner_id`.
- active account IS `current_account_id` (the controlling Shanoo account).
- admin / operations role only. Drivers are intentionally ineligible — once the partner becomes the current holder the Shanoo driver is no longer carrying the parcel.

Label is delivery-type-aware (key/endpoint stay identical):

- `Report Delivered` for `delivery_type === 'to_address'`.
- `Report Collected` for `delivery_type === 'pickup_location'`.

Response shape (label varies by `delivery_type`):

```json
{
  "next_action": {
    "key": "report_delivered",
    "label": "Report Collected",
    "endpoint": "/shipments/123/actions/report-delivered",
    "method": "POST",
    "requires": []
  }
}
```

The action does NOT introduce a new endpoint, event type, or `available_actions` payload, and scanner support is intentionally not widened — the scanner-result envelope continues to return read-only `shipment_view` for partner-handoff and post-handoff states (see "Scanner Boundary" in the regular partner 360 completion plan).

## Action: report_handover (multi-hop escape hatch)

V1 escape hatch for prior accepted custodians when a downstream receiver never confirms a reported transfer **and a pending downstream hop still exists** (e.g., A→B→C, B never confirmed, C still pending). Lets the prior custodian advance the route past the stuck receiver.

```text
POST /shipments/:id/actions/report-handover
```

Empty-body request. Server builds the event payload. Records `event_type: 'transferred'` with `to_holder = { holder_type: 'account', account_id: <next pending hop strictly after the active-unresolved hop, by stable hop.index> }`. The downstream target is derived from the same shared helper (`findReportHandoverDownstreamTarget`) used by the `route_chain` advancement, so the recorded event and the activated hop cannot disagree — even when the chain has stale pending hops at lower indexes than the active-unresolved hop. Backend confirmation derivation returns `'reported'`. Projection moves `current_account_id` to the next hop. Atomically advances `route_chain` via `afterProjectionWrite`:

- the active-unresolved hop transitions `active → completed` with `received_at` intentionally **left null** (audit evidence the account never accepted custody is preserved across the handover); and
- the next pending hop transitions `pending → active`.

Status remains `in_transit` (route is not final).

Eligibility:

- shipment.current_status === 'in_transit'.
- active account is NOT `current_account_id`.
- `hasAcceptedCustodyHistory(shipment, accountId)` — origin OR a non-cancelled hop with `received_at`.
- `findReportHandoverDownstreamTarget(shipment) !== null` — there is BOTH an active-unresolved hop AND a pending hop strictly AFTER it (by stable `hop.index`). Stale pending hops at lower indexes than the active-unresolved hop are NOT candidates and do NOT make the action eligible.
- admin / operations role only.

Response shape:

```json
{
  "next_action": {
    "key": "report_handover",
    "label": "Report Handover",
    "endpoint": "/shipments/123/actions/report-handover",
    "method": "POST",
    "requires": []
  }
}
```

There is intentionally no separate B-side cleanup action after `report_handover`. B's hop stays `{ status: completed, received_at: null }` — data preserved for a future correction slice.

## Receive Eligibility Is State-Based, Not Status-Based

The `receive_from_account` action supports two disjoint paths.

**Path A — accepted-custody confirmation.** Active account is `current_account_id` AND its `route_chain` hop is `active` with `received_at: null`. The status allow-set is `{ in_transit, delivered }`. A prior accepted custodian's `report_delivered` does NOT erase the receiver's outstanding receipt cleanup; `delivered` stays in the allow-set so the receiver can still confirm post-report.

**Path B — pending receiver no-reliance acceptance** (added May 5, 2026). Active account matches the first non-cancelled pending hop AND there is no active hop in the chain (single-active invariant). The status allow-set is `{ created, in_transit }`. `delivered` is intentionally NOT in Path B's allow-set — once a shipment is final-delivered, only Path A confirmation is permitted (it preserves the delivered status); Path B would imply a still-open route, which contradicts terminal state. Path B activates the matching pending hop AND stamps `received_at` in one step.

Statuses outside both allow-sets (`returning`, `ready_for_pickup`, `delivery_failed`, `awaiting_pickup`, etc.) are intentionally excluded until a slice tests and justifies them. The route_chain hop is the source of truth for unresolved receipt; `current_status` is the global reported shipment status.

## V1 Receive-After-Reported-Delivered: Audit-Safe Receipt Confirmation Event

After `report_delivered`, projection's `applyDelivered` overwrites `current_holder` with `{ holder_type: 'recipient', acquired_at: <date> }`. If the receiver then submits `receive_from_account`, the action service must NOT record a "recipient → account" `transferred` event — recipient holders are people, not custody-transferring entities.

The action service overrides `from_holder` to a self-account snapshot of the receiving account when `current_holder.holder_type !== 'account'`. The recorded event becomes a receiver-account → receiver-account `transferred` event with `confirmation_state: 'confirmed'`. This is **an audit-safe receipt confirmation event, not a physical movement event** — it confirms accepted custody and stamps `received_at`. It must preserve `current_status = delivered` (mechanical: projection's `applyTransferred` includes `delivered` in `PRESERVE_ON_TRANSFERRED`).

After the post-report receive completes:

- `current_status` is preserved as `delivered`.
- `current_holder` may become the receiver-account holder (overwriting the recipient holder set by `applyDelivered`). This is accepted V1 cleanup behavior; future `confirm_delivery` / correction work may refine final holder semantics.
- `route_chain.hops[receiver].received_at` is stamped via the existing `afterProjectionWrite` hook.

## V1 Limitation: Receiver Receipt Cleanup Data Is Preserved, Not Surfaced as Warnings

When `report_delivered` runs before the receiver confirms, route_chain data preserves the unresolved receipt (`active` hop with `received_at: null`). The receiver's `receive_from_account` next_action remains surfaced and resolves the receipt cleanly. After the receiver confirms, all V1 next_action predicates correctly return null because the receipt is then resolved.

V1 does NOT expose any global warning, exception-queue surface, or list filter that says "shipments with reported_delivered AND unresolved receiver receipt." That surface is deferred to a later read-model / exception-queue slice. The data needed to drive it is preserved.

## Future-Action Eligibility Rule (and `confirm_delivery` Deferred)

Backend action eligibility must never use `current_status` alone as a terminal blocker. It must combine status with the relevant event confirmation/reporting context and actor-specific route/custody state. In this V1 slice, `receive_from_account` after reported delivery is allowed because unresolved receipt is visible from `route_chain.hops[].status === 'active'` and `received_at === null`. Future `confirm_delivery` must follow the same rule: a prior custodian's reported delivered event must not block the receiver's own cleanup/confirmation flow. `confirm_delivery` itself is deferred to a later slice that can faithfully derive `from_holder` from event history.

## Action Resolver

Add a resolver such as:

```text
resolveShipmentNextAction({
  shipment,
  account,
  user,
  userRoles,
  activeMembership,
  surface
})
```

For V1, this resolver returns at most one backend-derived action using
the implemented cascade: `pickup → receive_from_account → report_handover
→ report_delivered → transfer_to_account → transfer_to_partner`. It
returns `null` when no action is eligible.

It should reuse existing concepts where possible:

- account standing
- `hasActiveDriverRoleInAccount`
- pickup controlling-account logic
- event command validation/recording
- backend confirmation derivation

## Portal Behavior

Shipment Detail renders a right-side card that is a thin renderer of the backend `next_action`:

- if `next_action` exists, render it; the action card branches off `requires` only.
- if `next_action` is null, show a translated no-action state.

After Slice 2 the portal accepts the full backend action-key union — `pickup`, `receive_from_account`, `report_handover`, `report_delivered`, `transfer_to_account`, `transfer_to_partner`, `dispatch_to_driver`, `transfer_to_location`, `confirm_delivery`, `confirm_collection`. The component does NOT switch on `key`; it reads `endpoint`, `method`, `label`, and whatever `requires` descriptors the backend supplied. Same-key/same-endpoint role-aware or delivery-type-aware labels (e.g. `transfer_to_partner` admin "Report Handover" vs. driver "Confirm Handover"; `report_delivered` "Report Delivered" vs. "Report Collected") flow through unchanged.

For no-input actions (`requires: []` — the regular partner outcome report, `transfer_to_partner`, `receive_from_account`, `report_handover`, `transfer_to_account`, `transfer_to_location`, `confirm_delivery`, `confirm_collection`, and the driver pickup branch):

- render a single primary button using `next_action.label`.
- submit to `next_action.endpoint` with body `{}`.
- refetch shipment detail on success.

For driver-select actions (`pickup` admin/operations and `dispatch_to_driver` admin/operations):

- show the driver select labeled from the backend `requires` descriptor.
- require selection before the inline Confirm submits.
- submit `{ driver_user_id }` to `next_action.endpoint`.
- the inline Confirm button copy uses `next_action.label` — it is no longer hard-coded to pickup-specific text, so `dispatch_to_driver` now reads "Dispatch to Driver" instead of "Confirm Pickup".

Portal must not:

- infer next action from status, holder, account type, role, capability, `route_chain`, or `partner_id`.
- decide reported vs confirmed.
- build event holder snapshots.
- expose internal ids in UI.
- show an `available_actions` matrix — the single backend `next_action` remains the surface.

## Future Actions

Routing truth now distinguishes real Shanoo account route-chain hops (`route_chain`) from local/off-platform partners (`partner_id`). See [shipment-routing-plan.md](shipment-routing-plan.md). Remaining items below are still deferred and should be added one at a time.

Future actions should be added one at a time:

1. `transfer_to_account` for the current controlling account reporting handoff to the next account-backed route participant. **(Implemented in V1.)**
2. `receive_from_account` for the expected receiving account confirming receipt. **(Implemented in V1.)**
3. `report_delivered` — V1 final-only escape hatch for a prior accepted custodian when no pending downstream hop remains. **(Implemented in V1.)** Slice 1 of the regular partner 360 added a second branch on the same key + endpoint: the current Shanoo controlling account reports the off-platform partner's outcome after `transfer_to_partner`. See "Action: report_delivered (Path A / Path B)" above.
4. `report_handover` — V1 multi-hop escape hatch for a prior accepted custodian when a pending downstream hop still exists. **(Implemented in V1.)**
5. `transfer_to_partner` — regular/off-platform partner handoff (no account hop downstream). **(Implemented in V1.)**
6. `dispatch_to_driver` — current controlling account dispatches a driver for last-mile delivery (`out_for_delivery` event). **(Implemented in V1 for in-account dispatch.)** The partner-handoff branch is intentionally not coupled with dispatch: once a regular/off-platform partner is the current holder, the next action surface is the outcome report below, not a dispatch back into our network.
7. `confirm_delivery` — receiver-side delivery confirmation that derives a faithful `from_holder` from event history. Deferred.
8. Regular partner outcome reporting via `report_delivered` — **implemented in Slice 1**, same key, same endpoint, delivery-type-aware label. After regular partner handoff, eligible admin/operations on the current controlling Shanoo account see `report_delivered` with label `Report Delivered` for `to_address` and `Report Collected` for `pickup_location`; drivers do NOT receive the outcome report (the partner is the holder once handoff completes). No new endpoint, event type, or `available_actions` payload was introduced. The regular partner flow has no intermediate `out_for_delivery` transition; the parcel goes from `in_transit` (partner holder) directly to `delivered` (recipient holder) when the outcome report fires.
9. `deliver` — deferred (depends on the receiver-side `confirm_delivery` flow and any future correction/dispute primitives).

V1 cascade order: `pickup → receive_from_account → report_handover → report_delivered → transfer_to_account → transfer_to_partner → dispatch_to_driver`. Only one `next_action` is emitted per actor. Receive ranks above the report actions because confirming inbound receipt or accepting a pending hop is always the receiver's preferred path. `report_handover` ranks above Path A `report_delivered` because the two prior-custodian predicates are mutually exclusive on the pending-downstream-hop clause (`report_handover` requires it; Path A `report_delivered` requires its absence). Those prior-custodian report actions rank above transfer because their predicate requires the active account NOT be the `current_account_id`, so they never collide with the normal outbound handoff flow. `transfer_to_partner` ranks above `dispatch_to_driver` because they target the same "in_transit + current controller" slot but for different downstream recipient types (regular partner vs. dispatched driver); the predicates are mutually exclusive (`transfer_to_partner` requires `partner_id`, empty hops, and `current_holder = driver`; `dispatch_to_driver` excludes that exact shape). Within `report_delivered`, the resolver checks the prior-custodian Path A predicate first and the regular-partner outcome Path B second; the two predicates are structurally disjoint on `isCurrentControllingAccount` (Path A requires false; Path B requires true) so they cannot fire together. Path B also cannot collide with `transfer_to_partner`: Path B requires `current_holder = partner` after handoff, while `transfer_to_partner` requires `current_holder = driver` before handoff.

### Action: dispatch_to_driver

V1 last-mile **address-delivery** dispatch action for the current controlling Shanoo account. `dispatch_to_driver` is for `delivery_type = 'to_address'` shipments — `pickup_location` shipments transition to `ready_for_pickup` automatically when the final account hop confirms receipt (see "Pickup-location auto-transition" below) and do NOT surface this action.

```text
POST /shipments/:id/actions/dispatch-to-driver
```

Records `event_type: 'out_for_delivery'` (no new event type introduced) with `to_holder = { holder_type: 'driver', user_id }`. **Does NOT mutate `route_chain`. Does NOT move `current_account_id` (driver to_holder is non-account, so projection's `applyAccountResponsibility` is a no-op).** Status moves to `out_for_delivery`. Eligible only when the shipment is `in_transit`, the active account is the current controller, the current*holder is NOT a partner, no pending downstream account hop exists (any pending hop means transfer_to_account/report*\* owns the next step), AND the shipment is NOT in the pickup-location final-hop received state (a defensive guard so dispatch never surfaces for collection shipments even if a stale `current_status` still reads `in_transit`).

Labels (same key/endpoint, role-aware label):

- admin / operations: `Dispatch to Driver` with `requires: [{ key: 'driver_user_id', type: 'driver_select', label: 'Dispatch to', required: true }]`.
- current driver: `Start Delivery` with `requires: []` (the driver dispatches themselves).

Custody rule (key V1 difference between admin/ops and driver paths — drivers must not depend on admin/operations confirming receipt first):

- admin/operations require accepted custody. If the active account is represented by an active route_chain hop, that hop's `received_at` MUST be set. If `received_at` is null, the cascade surfaces `receive_from_account` instead — admin/operations cannot dispatch on top of an unconfirmed receipt.
- drivers do NOT depend on admin/operations confirming receipt first. A driver who belongs to the current controlling account can `Start Delivery` even when the active route_chain hop's `received_at` is null. The driver's authority is their active driver role, not a stamped receipt.

Driver actor rules:

- driver dispatches themselves only — any client-supplied `driver_user_id` for another user is rejected.
- driver must have an active, non-deleted driver role on the current controlling account.

Confirmation derivation (existing rule, not new):

- admin/ops dispatching a driver derives `'reported'` (actor is not the receiving-side driver).
- driver dispatching themselves derives `'confirmed'` (actor IS the receiving-side driver).

### Pickup-location auto-transition (Ready for Collection)

For shipments with `delivery_type = 'pickup_location'`, **any** transferred event whose `to_holder` is the final non-cancelled Shanoo account hop auto-transitions `current_status` to the existing internal status `ready_for_pickup`. The user-facing display label is **"Ready for Collection"** (NOT "Ready for Pickup", which would conflict with initial pickup-from-sender language); the internal status key is unchanged.

The rule fires for **both reported and confirmed** transferred events:

- A reports a transfer toward the final pickup-location account (`transfer_to_account` or `report_handover`, derived `'reported'`) → status advances to `ready_for_pickup` immediately. The system must NOT show `in_transit` while the parcel is at (or being handed over to) the final pickup-location account.
- B then confirms receipt via `receive_from_account` (derived `'confirmed'`) → status remains `ready_for_pickup` (the rule fires again with the same final-hop predicate, no downgrade). B's confirmed receipt is still required to record accepted custody (received_at stamp on B's hop).

Rule (lives in projection's `applyTransferred`):

- `event_type === 'transferred'`
- `event.to_holder.holder_type === 'account'`
- `shipment.delivery_type === 'pickup_location'`
- the receiving account is the final non-cancelled hop on `route_chain` by stable `hop.index` (no non-cancelled `pending` or `active` hop strictly after it)
- `prev.current_status` is not in `PRESERVE_ON_TRANSFERRED` (so `out_for_delivery` / `delivered` are not downgraded)

Both Path A (active receiver hop pre-receive) and Path B (first-pending receiver hop pre-receive) hit the same final-hop predicate. Multi-hop pickup_location routes with a downstream non-cancelled pending hop keep `current_status = 'in_transit'` (the rule does not fire because the receiving hop is not final).

Receive eligibility under `ready_for_pickup`: Path A's status allow-set is `{ in_transit, delivered, ready_for_pickup }`. The receiving account's `receive_from_account` action remains eligible after A's reported handover so B can record accepted custody. Path B does NOT include `ready_for_pickup` — Path B is for "no prior reported transfer" cases, which contradict an already-advanced status.

Recipient collection confirmation (a future receiver-side action a recipient or operator runs once the shipment is `ready_for_pickup` and B has confirmed receipt) is **deferred**. While the shipment is `ready_for_pickup`, two `next_action` surfaces remain available in V1:

- the receiving account's `receive_from_account` (Confirm Receipt) — gates accepted-custody confirmation; remains required.
- the prior accepted custodian's `report_delivered` — the no-reliance escape hatch (e.g., A reports "the recipient collected" without depending on B confirming receipt first). After a successful `report_delivered`, status flips to `'delivered'` (terminal).

After B records accepted custody and no escape-hatch action is invoked, the cascade returns null and the detail-view label "Ready for Collection" is the user-facing signal.

Each action must define:

- actor eligibility
- required inputs
- current state/holder requirements
- whether the action may delegate to `POST /shipments/:id/events` after stricter action authority passes
- server-side event payload construction
- confirmation derivation behavior
- portal UI requirements

Do not introduce broad `available_actions` until there is a real product need for multiple simultaneous actions.

## Non-Goals

- No `available_actions` in v1.
- No full action matrix.
- No delivery catch-up in v1.
- No scanner action revival in v1.
- No legacy lifecycle endpoint revival.
- No frontend authority engine.
- No raw holder/account/user/location ids in UI.
- No assignment flow.
- No label generation.
- No package table changes.
- No direct portal/mobile use of `POST /shipments/:id/events` as a substitute for action endpoints.
- No route-chain receive implementation based on broad off-route operator/logistics claim behavior.

## Tests

### Backend

Add tests for:

- admin/operations sees `Record Pickup` when pickup is the next valid action
- admin/operations does not see later actions from `created`
- admin/operations pickup requires `driver_user_id`
- selected driver must belong to controlling account
- selected driver must be active and not deleted
- driver sees `Confirm Pickup` when eligible
- driver pickup uses authenticated user
- driver next action does not require admin assignment when the current state expects a driver actor
- driver of a pending route-chain hop does not receive next action from standing alone
- admin/operations of the expected pending hop can receive/accept incoming account custody
- completed route-chain hop retains standing but receives no current-control next action
- non-standing account gets no action and cannot submit pickup
- `current_holder.account_id` alone does not grant action
- pickup endpoint calls existing event recording path
- backend derives confirmation state

### Portal

Add tests for:

- action card renders `next_action`
- no-action state renders when `next_action` is null
- admin/operations pickup renders `Picked up by` selector
- submit disabled until required input is filled
- submit posts to backend endpoint
- detail refetches after success
- error state renders on failure
- driver pickup renders without driver selector
- no reported/confirmed logic exists in frontend
- no raw internal ids render

## Implementation Phases

### Phase 1: Backend Contract

- Add `next_action` to shipment detail response.
- Implement pickup-only action resolver.
- Add `POST /shipments/:id/actions/pickup`.
- Add backend tests.

### Phase 2: Portal UI

- Render right-side action card.
- Support pickup action only.
- Add driver select for admin/operations.
- Submit and refetch.
- Add portal tests.

### Phase 3: Routing-Aware Next Actions

- Resume post-pickup actions only after the routing plan is implemented.
- For shipments routed to a real Shanoo account partner, derive next actions from `route_chain`, `current_account_id`, and any concrete `pickup_location_id`.
- For shipments routed to a local/off-platform partner, derive only actions the current Shanoo account can report, such as reported external transfer/delivery to `partner_id`.
- Do not allow local `partner_id` to grant account standing or confirmation rights.
- Do not require a concrete pickup location when the selected local partner itself is the pickup/delivery party.

These phases may ship in one PR if kept focused, but they should be reviewed independently.
