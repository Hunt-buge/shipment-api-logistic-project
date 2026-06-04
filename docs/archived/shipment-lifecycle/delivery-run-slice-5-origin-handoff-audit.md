> **Historical note — superseded.** This pre-implementation audit captured the
> design for `origin_last_mile_handoff`. Current truth lives in
> [`shipment-lifecycle-architecture.md`](../../architecture/shipment-lifecycle-architecture.md)
> (§ Lifecycle Flows → `origin_last_mile_handoff`, § API Surface, § Scanner
> Contract). Code and tests remain authoritative.

# Delivery Run Slice 5 — `origin_last_mile_handoff` Audit

## 1. Branch / repo state

- Working directory: `/Users/Faris/shanoo/shanoo-api`.
- Branch: `feature/delivery-run-slice-5-origin-handoff-audit`, created from
  up-to-date `origin/main` (`git pull --ff-only` returned `Already up to date.`).
- `main` includes Slice 4 (`1594ab6 feat: add driver takeover delivery action`)
  on top of Slice 3 (`5d2d46a`), Slice 2 (`23c7600`), Slice 1 (`19d4717`).
- `grep` confirms `origin_last_mile_handoff`, `Accept Last-Mile Handoff`, and
  `originLastMile` have **zero** existing references in `src/` or `tests/` —
  this is a clean slate.
- No commits, no pushes, only this audit document.

## 2. Current route-chain mechanics

### 2.1 Hop status enum and standing rules

`HOP_STATUSES = { PENDING, ACTIVE, COMPLETED, CANCELLED }`
([shipment_route_chain.helpers.js:37-43](../../src/modules/shipments/shipment_route_chain.helpers.js#L37-L43)).

`STANDING_HOP_STATUSES = { pending, active, completed }` —
cancelled hops never grant standing
([shipment_route_chain.helpers.js:46-50](../../src/modules/shipments/shipment_route_chain.helpers.js#L46-L50)).

`received_at` semantics: a stamped `Date` on a hop means "this account
confirmed receipt of the shipment at that moment". `received_at: null`
on an `active` hop means "the route's outbound transfer was reported
toward this account but receipt has not yet been confirmed" — the
**post-reported-transfer / pre-receive** audit shape.

### 2.2 Hop transitions — what each existing action does

Per code-truth inspection of the four existing route-chain actions:

| Action                        | Hop change                                                                                                                                                 | Helper used                                                                                                                                                | Mutation seam                                                                                                                                                   |
| ----------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `transfer_to_account`         | next pending receiver hop → `active`; previous active sender hop → `completed` (paired)                                                                    | `applyTransferToAccountAdvance` ([shipment_route_chain.helpers.js:222-308](../../src/modules/shipments/shipment_route_chain.helpers.js#L222-L308))         | `afterProjectionWrite` → `updateShipmentRouteChain` ([shipments.service.js:3796-3802](../../src/modules/shipments/shipments.service.js#L3796-L3802))            |
| `receive_from_account` Path A | active hop's `received_at` ← stamp (idempotent)                                                                                                            | `applyReceiveFromAccountAdvance` Path A ([shipment_route_chain.helpers.js:328-374](../../src/modules/shipments/shipment_route_chain.helpers.js#L328-L374)) | `afterProjectionWrite` → `updateShipmentRouteChain` ([shipments.service.js:3906-3912](../../src/modules/shipments/shipments.service.js#L3906-L3912))            |
| `receive_from_account` Path B | first pending hop → `active` AND `received_at` ← stamp (no-reliance acceptance when no other active hop exists)                                            | `applyReceiveFromAccountAdvance` Path B (same helper)                                                                                                      | same `afterProjectionWrite`                                                                                                                                     |
| `report_handover`             | active-unresolved hop → `completed` (received_at left null — audit trail of "never accepted custody"); next strictly-after-by-index pending hop → `active` | `applyReportHandoverAdvance` ([shipment_route_chain.helpers.js:464-475](../../src/modules/shipments/shipment_route_chain.helpers.js#L464-L475))            | `afterProjectionWrite` (only when `advanced.advanced` is true) ([shipments.service.js:4126-4133](../../src/modules/shipments/shipments.service.js#L4126-L4133)) |
| `report_delivered`            | NONE — receiver hop data is preserved for audit; route_chain is not touched                                                                                | n/a                                                                                                                                                        | no `afterProjectionWrite`                                                                                                                                       |

### 2.3 Helpers that identify route-chain state

Anchor file: [src/modules/shipments/shipment_route_chain.helpers.js](../../src/modules/shipments/shipment_route_chain.helpers.js).

| Concern                           | Helper                                                                          | What it returns                                                                              |
| --------------------------------- | ------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------- |
| Expected receiver                 | `getExpectedRouteReceiverAccountId(shipment)` (L158-172)                        | the lowest-index pending hop's `account_id`, or `null`                                       |
| Active hop for an account         | `findActiveHopForAccount(shipment, accountId)` (L102-112)                       | the first `active` hop matching `accountId`, or `null`                                       |
| Accepted custody history          | `hasAcceptedCustodyHistory(shipment, accountId)` (L548-562)                     | `true` if `accountId` is origin OR has a non-cancelled hop with `received_at` set            |
| Final receiver                    | `isFinalAccountReceiverByRouteChain(shipment, accountId)` (L581-621)            | `true` if `accountId`'s hop is the LAST non-cancelled `active`/`pending` hop by stable index |
| Active-unresolved hop             | `hasActiveUnresolvedHop(shipment)` (L492-500)                                   | `true` if any hop is `active` AND `received_at: null`                                        |
| Pending downstream responsibility | `findReportHandoverDownstreamTarget(routeChain)` (L405-447)                     | the active-unresolved hop + the next strictly-after-it pending hop (or `null`)               |
| Any active hop                    | `hasAnyActiveHop(shipment)` (L480-486)                                          | `true` if any hop is `active`                                                                |
| Current controlling account       | `isCurrentControllingAccount(shipment, accountId)` (L505-507)                   | `accountId === shipment.current_account_id`                                                  |
| Unconfirmed inbound receipt       | `hasUnconfirmedInboundReceipt(shipment, accountId)` (L513-524)                  | `true` if `accountId`'s active hop has `received_at: null`                                   |
| Generic standing                  | `hasShipmentStanding(shipment, accountId)` / `hasRouteChainStanding` (L114-132) | origin OR current_account_id OR any non-cancelled hop matches                                |
| Pickup-location collection state  | `isPickupLocationCollectionState(shipment, accountId)` (L637-654)               | `true` for `pickup_location` shipments at the final account-hop received shape               |

### 2.4 Helpers that **mutate** `route_chain`

There are exactly three pure mutation helpers. None of them is a generic
"close all pending hops" or "cancel-by-supersede" helper:

- `applyTransferToAccountAdvance` — paired sender→completed / receiver→active.
- `applyReceiveFromAccountAdvance` — Path A stamp / Path B activate-and-stamp.
- `applyReportHandoverAdvance` — completes the stuck active-unresolved hop and activates the next pending hop.

There is **no** existing helper that:

- cancels a pending hop;
- supersedes a completed-with-no-receipt hop;
- closes the entire route_chain in one shot.

### 2.5 Persistence seams

Two repository writers handle route_chain and projection updates:

- `updateShipmentRouteChain(id, hops, { session })` ([shipments.repository.js:265-279](../../src/modules/shipments/shipments.repository.js#L265-L279)) — sets `route_chain.hops` only.
- `updateShipmentProjection(id, { current_status, current_holder, current_account_id, last_event_at }, { session })` ([shipments.repository.js:238-259](../../src/modules/shipments/shipments.repository.js#L238-L259)) — sets the four projection fields. Called by `recordShipmentEvent` immediately after appending the event row, inside the same MongoDB session.

There is **no** existing helper for writing only `current_account_id`.
Slice 5 will need either a new focused helper or an `afterProjectionWrite`
hook that uses `updateShipmentProjection` (which would set all four
projection fields again — wasteful but safe).

### 2.6 Actions that explicitly do NOT mutate `route_chain`

- `pickup`
- `dispatch_to_driver` (Slice 1)
- `start_delivery_run` (Slice 2)
- `take_over_delivery` (Slice 4)
- `confirm_delivery`
- `confirm_collection`
- `transfer_to_partner`
- `transfer_to_location`
- `report_delivered` (all three branches: Path A escape hatch, Path B partner outcome, Slice 3 current-controller)

Slice 5 will be the **first** action whose route_chain mutation is
neither "advance" nor "stamp received_at" — it has to **end** route
responsibility for the original chain so the origin can take over.

## 3. Projection: `current_account_id` rules and the `afterProjectionWrite` seam

### 3.1 `applyAccountResponsibility` rule

[shipment_events.projection.js:126-131](../../src/modules/shipments/shipment_events.projection.js#L126-L131):

```js
function applyAccountResponsibility(next, prev, event) {
  if (isAccountHolder(event?.to_holder)) {
    next.current_account_id = event.to_holder.account_id ?? prev.current_account_id;
  }
  return next;
}
```

**Critical rule for Slice 5**: projection only changes
`current_account_id` when `event.to_holder.holder_type === 'account'`.
For `holder_type === 'driver'`, `current_account_id` is **preserved**.

This is the same rule that lets `dispatch_to_driver`, `take_over_delivery`,
and `start_delivery_run` move the driver holder without snapping account
responsibility to the driver's user account.

### 3.2 Implication for Slice 5

The plan and slices doc require:

> `current_account_id` becomes `origin_account_id`

But the `to_holder` for Slice 5's `transferred` event will be
`{ holder_type: 'driver', user_id: <origin driver> }` (driver, not
account). Projection's `applyTransferred` → `applyAccountResponsibility`
will therefore **NOT** snap `current_account_id` automatically.

Slice 5 must perform the snap explicitly. Two viable seams:

1. **`afterProjectionWrite` hook** — mirrors `transfer_to_account` /
   `receive_from_account` / `report_handover`. The hook receives
   `{ session, shipment, projection }` and runs inside the same
   transaction as the event append + projection write. Inside the
   hook, call a new repository helper such as
   `updateShipmentCurrentAccountId(id, originAccountId, { session })`,
   AND optionally `updateShipmentRouteChain(id, hops, { session })` if
   the cleanup rule (§5) demands it. Both writes are atomic with the
   event.
2. **Extend `applyAccountResponsibility`** to recognise a new event-
   level signal (e.g. `event.account_responsibility = 'origin_reclaim'`).
   Adding event-level metadata is invasive and conflicts with the
   "no new event type / status" hard rule. Reject this option.

**Recommended seam: option 1** (afterProjectionWrite + new focused
repository helper).

### 3.3 `current_account_id` mutation precedent

Existing actions that mutate `current_account_id` do so via
`event.to_holder.account_id` (account holder transitions), not via
direct repository writes. Slice 5 will be the first action that needs
to write `current_account_id` to a value that is **not** the
to_holder's account (because to_holder is driver). This is novel and
must be designed deliberately.

### 3.4 Tests that prove account-responsibility movement

- `tests/shipments.projection.test.js` (extensive — `applyAccountResponsibility`
  rules for each event type, including the explicit `dispatch_to_driver
end-state: transferred event keeps status=in_transit, current_holder=driver,
current_account_id=receiving account` test that pins driver-holder
  transferred events do **not** move account).
- `tests/shipments.actions.dispatch-to-driver.service.test.js` — pins
  `current_account_id` preservation on dispatch.
- `tests/shipments.actions.take-over-delivery.service.test.js` — pins
  `current_account_id` preservation on takeover.

Slice 5 will need a new test asserting the **opposite** for the origin
reclaim shape: even though `to_holder` is driver, `current_account_id`
DOES move to `origin_account_id` because of the explicit
`afterProjectionWrite` write.

## 4. Origin reclaim candidate-shape matrix

For each shape the slice plan / slices doc names, the matrix records:

- **Allow / Reject / Defer** — the recommended Slice 5 outcome;
- **Predicate** — the existing helper that decides;
- **route_chain mutation needed** — yes / no, and what kind;
- **`current_account_id` mutation needed** — yes / no;
- **Status preservation** — what should happen to `current_status`;
- **Next action after handoff** — what the origin driver/admin sees.

Note on "Customer + linked/account-backed carrier": the route_chain
column applies symmetrically to logistics-origin equivalents — the
predicate is shape-based, not fulfillment_type-based.

| #   | Shape                                                                                                                            | Outcome                                                                  | Predicate                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                | route_chain mutation                                                                                                                                                                                                                                                                                         | account snap            | Status                         | Post-handoff next_action                                                                                                                                                |
| --- | -------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------- | ------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --- | ---------- | --- | --- | --- | ---- |
| 1   | Customer private fleet, in_transit, current holder is **not** origin driver (account/location/another origin driver)             | **Allow**                                                                | `route_chain.hops.length === 0` AND `partner_id` is null AND `current_account_id !== origin_account_id` is FALSE here (origin IS current controller for private fleet). When `current_account_id === origin_account_id`, the "reclaim" is a no-op for account-responsibility — it's already origin. The action becomes a pure custody re-assignment to the origin driver.                                                                                                                                                                | None                                                                                                                                                                                                                                                                                                         | None (already origin)   | preserved                      | Driver: `Pick Up For Delivery` (already at origin); admin: `Report Delivered` (Slice 3)                                                                                 |
| 2   | Customer private fleet, out_for_delivery, held by another driver                                                                 | **Reject** with `shipment_origin_last_mile_handoff_not_eligible`         | This is **same-account** driver-to-driver → owned by Slice 4 `take_over_delivery`. Mutually exclusive on `current_account_id === origin_account_id` (when actor's active account = origin = current controller, takeover wins; origin reclaim is for cross-account reclaim).                                                                                                                                                                                                                                                             | n/a                                                                                                                                                                                                                                                                                                          | n/a                     | n/a                            | n/a (takeover already covers this)                                                                                                                                      |
| 3   | Customer + local/off-platform partner, current holder is partner                                                                 | **Allow**                                                                | `current_holder.holder_type === 'partner'` AND `partner_id` is set AND `route_chain.hops.length === 0` (the regular off-platform partner shape — same predicate `isRegularPartnerOutcomeReportEligible` checks). `current_account_id !== origin_account_id` is FALSE (origin is current controller in this shape too — see test fixture in `report-delivered.service.test.js:534-553`).                                                                                                                                                  | None — empty hops mean no responsibility to clean up                                                                                                                                                                                                                                                         | None (already origin)   | preserved (`in_transit`)       | Driver: `Pick Up For Delivery`; admin: `Report Delivered` (Slice 3 + partner shape — but holder is now driver, not partner, so Slice 3 current-controller path applies) |
| 4   | Customer + local/off-platform partner, current holder is **account/location/driver** (post-partner-handoff but not partner-held) | **Defer** to allow rule                                                  | Mixed case. If `current_account_id === origin_account_id` and route_chain is empty, it's already an origin shape — Slice 5 not needed. If `current_account_id !== origin_account_id` for this shape, the data is inconsistent (regular partner flow has empty route_chain). Treat as the regular shape (#3).                                                                                                                                                                                                                             | None                                                                                                                                                                                                                                                                                                         | None                    | preserved                      | same as #3                                                                                                                                                              |
| 5   | Customer + linked/account-backed carrier, route_chain pending hop                                                                | **Defer (reject)** with `shipment_origin_last_mile_handoff_not_eligible` | `getExpectedRouteReceiverAccountId !== null` AND `current_account_id !== origin_account_id`. The downstream account is the planned next owner per the route plan. Reclaiming silently would strand that account's planned obligation. Cleanup helper required (cancel pending hop with reason); design and approval deferred to a follow-up.                                                                                                                                                                                             | Would need a new "cancel pending hop" helper if we ever allow it. **Slice 5 v1 rejects this shape.**                                                                                                                                                                                                         | n/a                     | n/a                            | n/a                                                                                                                                                                     |
| 6   | Customer + linked/account-backed carrier, route_chain active hop with `received_at: null`                                        | **Defer (reject)** with `shipment_origin_last_mile_handoff_not_eligible` | `findActiveHopForAccount(shipment, current_account_id)?.received_at` is null. The current controller is post-reported-transfer / pre-receive. The cleanup rule for "the receiving account never confirmed and origin is reclaiming" needs an explicit decision: cancel the active+null hop? Mark it superseded? `report_handover` already exists for "advance past stuck receiver to next pending hop" — origin reclaim is fundamentally different (we're saying the route plan is OFF, origin is taking back). Cleanup design deferred. | Would need a new "supersede active-unresolved hop" helper. **Slice 5 v1 rejects this shape.**                                                                                                                                                                                                                | n/a                     | n/a                            | n/a                                                                                                                                                                     |
| 7   | Customer + linked/account-backed carrier, route_chain active hop with `received_at` SET, NO downstream pending hops              | **Allow**                                                                | Active+received_at on the current account, no downstream pending. `getExpectedRouteReceiverAccountId === null` AND `findActiveHopForAccount(shipment, current_account_id)?.received_at` is set. Origin reclaim leaves the receiving account's accepted custody history intact (audit truth) and does not strand any planned downstream owner. The current account's hop becomes a completed history entry.                                                                                                                               | **YES** — must mark the active hop as `completed` (preserve `received_at` for audit). This is a one-line variant of `applyTransferToAccountAdvance`'s sender-completion logic but with no receiver to activate. New tiny helper `applyOriginReclaimRouteChain(routeChain, { previousControllerAccountId })`. | YES — origin_account_id | preserved                      | Driver: `Pick Up For Delivery` for `to_address`; admin (origin): `Report Delivered` (Slice 3 current-controller path)                                                   |
| 8   | Customer + linked/account-backed carrier, route_chain completed/cancelled-only                                                   | **Allow**                                                                | `getExpectedRouteReceiverAccountId === null` AND `hasAnyActiveHop === false` AND any prior hop is completed/cancelled. The route is exhausted; origin reclaim is a clean custody return.                                                                                                                                                                                                                                                                                                                                                 | **YES** if `current_account_id !== origin_account_id` — but in this shape the previous current controller's hop is already `completed`, so no hop status mutation is required. Just account snap.                                                                                                            | YES                     | preserved                      | Same as #7                                                                                                                                                              |
| 9   | Logistics-origin equivalents of shapes 5/6/7/8                                                                                   | Same as customer counterparts                                            | Same predicate clauses; the action is fulfillment_type-agnostic.                                                                                                                                                                                                                                                                                                                                                                                                                                                                         | Same                                                                                                                                                                                                                                                                                                         | Same                    | Same                           | Same                                                                                                                                                                    |
| 10  | Pickup-location delivery type                                                                                                    | **Reject** with `shipment_origin_last_mile_handoff_not_eligible`         | `delivery_type === 'pickup_location'`. Pickup-location collection is `confirm_collection`'s territory. Origin reclaim only covers final-mile to-address shipments.                                                                                                                                                                                                                                                                                                                                                                       | n/a                                                                                                                                                                                                                                                                                                          | n/a                     | n/a                            | `confirm_collection` (existing)                                                                                                                                         |
| 11  | Delivered / terminal shipment                                                                                                    | **Reject**                                                               | `current_status === 'delivered'                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |                                                                                                                                                                                                                                                                                                              | 'returned'              |                                | 'cancelled'                                                                                                                                                             |     | 'created'` | n/a | n/a | n/a | none |
| 12  | Shipment already held by the same origin driver                                                                                  | **Reject** (no-op)                                                       | `current_holder.holder_type === 'driver'` AND `String(current_holder.user_id) === String(user.user_id)`                                                                                                                                                                                                                                                                                                                                                                                                                                  | n/a                                                                                                                                                                                                                                                                                                          | n/a                     | n/a                            | the existing scanner action for the current shape                                                                                                                       |
| 13  | Shipment held by a different driver in the **current controlling account** (when current controller IS origin)                   | **Reject** in favour of Slice 4 takeover                                 | `isCurrentControllingAccount(shipment, origin_account_id) === true` AND `current_holder.holder_type === 'driver'`. Slice 4 `take_over_delivery` already covers this; Slice 5 must defer to it (mutual exclusion: if takeover applies, origin reclaim must not).                                                                                                                                                                                                                                                                          | n/a                                                                                                                                                                                                                                                                                                          | n/a                     | n/a                            | Slice 4 `Take Over Delivery` via scanner                                                                                                                                |
| 14  | Shipment already `out_for_delivery` (cross-account)                                                                              | **Allow if predicate matches #7**                                        | The status-disjoint behavior: status is preserved as `out_for_delivery`, not downgraded. `applyTransferred`'s `PRESERVE_ON_TRANSFERRED` set already includes `out_for_delivery`, so a `transferred` event leaves it alone. Same predicate clauses as #7.                                                                                                                                                                                                                                                                                 | Same as #7                                                                                                                                                                                                                                                                                                   | Same as #7              | preserved (`out_for_delivery`) | Driver: `Confirm Delivery` (subject to Slice 2 active-run gate); admin (origin): `Report Delivered` (Slice 3 current-controller `out_for_delivery` branch)              |

### 4.1 Allowed-shape summary

The Slice 5 v1 "allow" predicate consolidates as:

```text
delivery_type === 'to_address'
current_status ∈ {'in_transit', 'out_for_delivery'}
current_account_id !== origin_account_id   (cross-account reclaim is the value-add)
current_holder is NOT the same origin driver (no-op guard)
NOT a Slice 4 takeover shape (current controller IS origin AND holder is driver)
getExpectedRouteReceiverAccountId === null  (no pending downstream hop)
no active+received_at=null hop on the current controlling account
   (defer the supersede-active-unresolved-hop design)
```

The "active hop with received_at SET" case (#7) and the "completed/cancelled-only" case (#8) are the two route-chain shapes Slice 5 v1 admits. Both leave the receiving-account audit trail intact.

### 4.2 Rejected-shape summary

Slice 5 v1 explicitly rejects (with the existing `shipment_origin_last_mile_handoff_not_eligible` key, deferring future product decisions):

- pending downstream hop (#5) — supersede-pending design deferred;
- active-unresolved hop (#6) — supersede-active-unresolved design deferred;
- pickup-location delivery type (#10);
- terminal status (#11);
- same-origin-driver no-op (#12);
- same-account driver-to-driver shape (#13) — Slice 4 owns;
- already-origin same-account shapes (#1, #3 when current = origin) — no reclaim semantics needed.

## 5. Route-chain responsibility design — the central question

### 5.1 The core invariants

1. **No silent stranding.** Setting `current_account_id = origin_account_id` while leaving an `active` or `pending` hop on a different account would make the downstream account's `next_action` cascade still surface receive/handover/report-delivered actions for a shipment that is now back with origin. That's the regression the slice plan §4.5 explicitly forbids.
2. **No silent route-chain mutation.** A `transferred` event whose to_holder is a driver must not implicitly cancel hops via projection — projection is shared across all transferred actions and adding origin-reclaim semantics there would cross-contaminate `dispatch_to_driver`, `take_over_delivery`, etc.
3. **Audit trail preservation.** `received_at` stamps must survive — if the receiving account confirmed receipt before the origin reclaim, that history is operationally true and must remain readable.

### 5.2 Cleanup helper inventory vs. need

There is no existing pure helper that "ends" route responsibility for the
originally planned chain. New helper(s) needed:

- **`applyOriginReclaimRouteChain(routeChain, { previousControllerAccountId })`** — focused, pure helper. For shape #7 only: marks the previous-controller's `active+received_at` hop as `completed` (received_at preserved). For shape #8 (no active hop): no-op pass-through. Produces `{ hops, mutated }` so `afterProjectionWrite` can decide whether to write.
- **`updateShipmentCurrentAccountId(id, accountId, { session })`** — focused repository helper that sets only `current_account_id`. Mirrors `updateShipmentRouteChain`'s shape. Avoids the wasteful "rewrite all four projection fields" path.

### 5.3 Recommendation: defer cleanup of pending/active-unresolved hops

For shapes #5 and #6, the cleanup rule (cancel pending hop with reason; supersede active-unresolved hop) is a **product decision**:

- Should a cancelled-by-origin-reclaim hop be visually distinct from a normal `cancelled` hop?
- Should the cancelled hop's `cancel_reason` be persisted for audit?
- Should the receiving-account's standing be preserved or revoked?

These questions deserve a separate design slice. Slice 5 v1 reject these shapes with the existing not-eligible key and document the gap.

### 5.4 Setting `current_account_id` without route_chain cleanup — when is it safe?

Without route_chain cleanup, setting `current_account_id = origin_account_id` is safe **only** when:

- the previous controller's hop is `completed` (with `received_at` set); the cascade will still allow `report_delivered` Path A for that prior custodian (as a final-only escape hatch) but will not surface `transfer_to_account` or `receive_from_account` because no hop is `active`/`pending` for the previous controller anymore. Audit trail is intact.
- OR the route_chain is empty (no hops at all) — no responsibility to clean up.

Slice 5's allow set (shapes #7, #8) covers exactly these cases.

## 6. Scanner behavior

### 6.1 Current `out_for_delivery` cascade

[shipments.service.js:2313-2323](../../src/modules/shipments/shipments.service.js#L2313-L2323):

```js
if (status === 'out_for_delivery') {
  const confirm = resolveScannerConfirmDeliveryAction(result, context);
  if (confirm) return confirm;
  return resolveScannerTakeOverDeliveryAction(result, context);
}
```

### 6.2 Recommended Slice 5 cascade rank within `out_for_delivery`

```text
1. confirm_delivery   (current-holder driver only)
2. take_over_delivery (different active driver in the SAME current controller account)
3. origin_last_mile_handoff (active driver in origin_account_id, when current controller is NOT origin)
```

Mutual exclusion:

- `confirm_delivery` requires `current_holder.user_id === user.user_id`.
- `take_over_delivery` requires `current_holder.user_id !== user.user_id` AND `isCurrentControllingAccount(active_account)` AND active driver role on current controller.
- `origin_last_mile_handoff` requires `current_account_id !== origin_account_id` AND active driver role on `origin_account_id` AND active account context = `origin_account_id`.

Cases #2 and #3 are mutually exclusive on `current_account_id`:

- Takeover: active account = current controller (regardless of whether that controller is origin).
- Origin reclaim: active account = origin AND origin ≠ current controller.

If origin is also the current controller, takeover is the right action (case #13).

### 6.3 Recommended `in_transit` cascade rank

For `in_transit` shipments, scanner currently surfaces only
`transfer_to_location` (driver-only, current-holder). Slice 5 must add
origin reclaim alongside, with the same preceding mutual-exclusion
clauses. Recommended order:

```text
1. transfer_to_location (driver is current_holder + own location dropoff plan)
2. origin_last_mile_handoff (active driver in origin_account_id, current controller is NOT origin)
```

### 6.4 `Accept Last-Mile Handoff` label and shape

```js
{
  key: 'origin_last_mile_handoff',
  label: 'Accept Last-Mile Handoff',
  screen: 'confirm',
  method: 'POST',
  endpoint: `/shipments/${shipmentId}/actions/origin-last-mile-handoff`,
}
```

### 6.5 Falling back to `shipment_view`

Scanner returns the shipment_view fallback when:

- actor is not driver (admin/ops never see scanner actions);
- actor is not an active driver in `origin_account_id`;
- active account context is not `origin_account_id`;
- shipment is in pickup-location collection state;
- shipment is in a rejected shape (#5, #6, #10, #11).

### 6.6 Detail-view `next_action` exclusion

`origin_last_mile_handoff` must **not** surface from
`resolveShipmentNextAction`. Mirror Slice 4's pattern: scanner
resolver only; broad detail-view cascade unaware. Add a service-level
test asserting that admin/ops viewing detail and even the origin
driver viewing detail (without scanning) do not see this action key.

## 7. Actor and role rules

### 7.1 Active driver role

Use existing helper:

```js
hasActiveDriverRoleInAccount(userRoles, userId, originAccountId);
```

([shipments.service.js:2205-2232](../../src/modules/shipments/shipments.service.js#L2205-L2232)). The actor must have an `is_active: true && is_deleted !== true && role: 'driver'` membership on `origin_account_id` specifically.

### 7.2 Active account context must equal `origin_account_id`

The slice plan is explicit:

> active account context is the shipment origin account.

Reasoning: the membership-context layer (`requireAccountContext`) sets `req.account` from the user's currently-selected account. A driver who has multiple memberships (e.g., origin + a logistics carrier) must have their **active** membership pointed at origin to invoke this action. This prevents accidental cross-account use and makes audit clear about which membership was operating.

The orchestrator's standing check is therefore:

```js
if (String(account._id) !== String(shipment.origin_account_id)) {
  throw new Error('shipment_origin_last_mile_handoff_not_eligible');
}
```

### 7.3 Driver-in-multiple-accounts case

If a user is a driver in origin AND in the current controller account, the **active membership's account** decides which action surfaces:

- active account = current controller → scanner returns Slice 4 takeover.
- active account = origin → scanner returns Slice 5 origin reclaim.

This is the same "active account scoping" rule already enforced by Slice 2's `start_delivery_run`.

### 7.4 Admin / operations rejection

The orchestrator rejects non-driver roles with `shipment_origin_last_mile_handoff_role_invalid` (mirrors Slice 4's role-invalid pattern). Route gate uses `requireAccountRoles(['driver'])`.

### 7.5 Active account has standing but is not origin

Reject with `shipment_origin_last_mile_handoff_not_eligible`. Standing is necessary but not sufficient; **only origin** can perform this action.

## 8. Interaction with existing slices

### 8.1 Slice 1 (`dispatch_to_driver`)

Preserved unchanged. `dispatch_to_driver`'s predicate excludes
already-driver-held shapes (re-dispatch block); origin reclaim does
NOT change that. The two actions sit at different cascade ranks and
operate on different actor/role combinations.

### 8.2 Slice 2 (`start_delivery_run` + confirm-delivery run gate)

Preserved unchanged. After origin reclaim, the new (origin) holder
still needs an active delivery run to confirm delivery — Slice 2's
gate is on `performConfirmDeliveryAction`'s driver branch only and
fires regardless of who took custody. Origin reclaim does NOT consult
delivery-run state and must NOT touch `deliveryRunsRepository`.

A defensive regression test should pin: "post-origin-reclaim driver
without an active delivery run cannot confirm delivery; with an
active run, can confirm".

### 8.3 Slice 3 (admin/ops `report_delivered` current-controller refinement)

Preserved unchanged. After origin reclaim, `current_account_id =
origin_account_id`. Origin admin/ops detail-view will surface the
Slice 3 current-controller `Report Delivered` for `to_address`
in_transit/out_for_delivery — exactly the right post-handoff next
action for admin.

### 8.4 Slice 4 (`take_over_delivery`)

Preserved unchanged. Mutual exclusion is enforced at the predicate
level: takeover requires `isCurrentControllingAccount(active_account)`;
origin reclaim requires `current_account_id !== origin_account_id`.
The two predicates can never both be true for a single (shipment,
active account) pair when active account = current controller.

### 8.5 Cascade ordering safety

The two new predicates' clauses (active account = origin AND origin ≠
current controller) are status-orthogonal to all higher-priority
cascade actions:

- pickup (rank 1) — status `created` only.
- receive_from_account (rank 2) — requires inbound active hop on the
  active account. The active account here is origin, but origin's
  hop on a customer-network shipment is `completed` after pickup —
  receive does not fire.
- report_handover (rank 3) — requires active-unresolved hop. Slice 5
  v1 rejects that shape.
- report_delivered (rank 4) — three branches; none surfaces for the
  origin driver scanning a non-origin-controlled shipment unless they
  also have admin role (driver rejection is at the resolver gate).
- transfer_to_account / transfer_to_partner / transfer_to_location
  (5–7) — require current controller; origin reclaim's actor is NOT
  current controller.
- dispatch_to_driver (8) — requires current controller; same.
- confirm_delivery / confirm_collection (9–10) — require current
  controller; same.

Origin reclaim is therefore safe to surface only via scanner (mobile
preflight). The detail-view cascade does not need a new branch.

## 9. Test coverage map

### 9.1 Existing tests that pin behavior Slice 5 must NOT break

| Concern                                                      | File / test                                                                                                            |
| ------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------- |
| Route-chain transitions                                      | `tests/shipments.account-custody.route-chain.test.js`, `tests/shipments.actions.account-custody.service.test.js`       |
| Atomicity (afterProjectionWrite + recordShipmentEvent)       | `tests/shipments.actions.account-custody.atomicity.test.js`                                                            |
| Scanner action ordering                                      | `tests/shipments.scanner-result.slice-4.test.js` (Slice 1/4 surfaces), `tests/shipments.scanner-result.pickup.test.js` |
| `applyAccountResponsibility` rules                           | `tests/shipments.projection.test.js` (multiple, including the `dispatch_to_driver end-state` driver-holder fixture)    |
| Slice 4 takeover predicate's mutual exclusion                | `tests/shipments.actions.take-over-delivery.service.test.js`                                                           |
| Slice 3 admin/ops `Report Delivered` post-handoff visibility | `tests/shipments.actions.report-delivered.service.test.js` (current-controller branch)                                 |
| Slice 2 confirm-delivery run gate                            | `tests/shipments.actions.confirm-delivery.service.test.js` (driver-only run gate)                                      |

All four targeted suites pass on the audit branch with no edits (132 tests across `take-over-delivery`, `scanner-result.slice-4`, `account-custody.service`, `transfer-to-partner.service`).

### 9.2 New tests required by Slice 5

Service tests (in a new `tests/shipments.actions.origin-last-mile-handoff.service.test.js`):

- `eligibility predicate`:
  - allow when active account = origin, current_account_id ≠ origin, status = in_transit, holder = partner/account/location/different driver, route_chain = empty;
  - allow when active account = origin, current_account_id ≠ origin, status = in_transit, route_chain has prior controller's `active+received_at` hop and no pending downstream;
  - allow when status = out_for_delivery (status-preservation case);
  - reject when active account ≠ origin;
  - reject when actor is not a driver;
  - reject when actor is not an active driver in origin;
  - reject when current_holder is the same origin driver (no-op);
  - reject when shape matches Slice 4 takeover (current controller = origin, driver-held);
  - reject when delivery_type = pickup_location;
  - reject pending downstream hop shape (Slice 5 v1 deferral);
  - reject active+received_at-null hop shape (Slice 5 v1 deferral);
  - reject terminal status.
- `orchestrator`:
  - records `transferred` event with `to_holder = { holder_type: 'driver', user_id: actor }`;
  - `from_holder` is the prior holder snapshot;
  - status is preserved (in_transit → in_transit, out_for_delivery → out_for_delivery);
  - `current_account_id` snaps to `origin_account_id` via afterProjectionWrite;
  - route_chain `applyOriginReclaimRouteChain` runs only for the active+received_at allowed shape (case #7);
  - empty-hops shape does NOT call `updateShipmentRouteChain`;
  - admin/operations rejected with role-invalid;
  - hostile body field rejected;
  - shipment-not-found / no-standing / sequence-conflict mappings;
  - does NOT consult `deliveryRunsRepository`.
- `cascade isolation`:
  - `resolveShipmentNextAction` does NOT expose `origin_last_mile_handoff` for any actor.

Endpoint tests (in `tests/shipments.actions.origin-last-mile-handoff.endpoint-spec.test.js`):

- 201 happy path with the success message key;
- 403 admin/ops at route gate;
- 400 hostile body field (validator);
- 403 not-eligible role; 400 not-eligible shape; 403 no-standing; 404 not-found; 409 sequence-conflict; 400 invalid id.

Scanner tests (extend `tests/shipments.scanner-result.slice-4.test.js`):

- in_transit + actor is origin driver (active in origin, active account = origin) + current controller ≠ origin → returns `Accept Last-Mile Handoff`;
- in_transit + actor is origin driver but active account ≠ origin → falls back to shipment_view;
- in_transit + actor is admin (in origin) → falls back to shipment_view (scanner is driver-only);
- out_for_delivery + same shape → returns `Accept Last-Mile Handoff`;
- out_for_delivery + actor is origin driver AND current holder → `confirm_delivery` wins (Slice 5 ranks below);
- out_for_delivery + actor is current controller's driver (different from origin) → `take_over_delivery` wins (mutual exclusion via active-account check);
- pickup-location shape → falls back to shipment_view.

Detail-view integration tests (extend `tests/shipments.detail-view.next-action.integration.test.js`):

- origin admin viewing detail does NOT see `origin_last_mile_handoff` in `next_action`;
- post-handoff: origin admin sees Slice 3 `Report Delivered` (current-controller current_account_id matches);
- post-handoff: origin driver sees `Confirm Delivery` (subject to Slice 2 active-run gate).

Projection tests (extend `tests/shipments.projection.test.js`):

- new `transferred` event with `to_holder = driver` does **not** snap account by projection alone (regression of existing behavior);
- the `afterProjectionWrite` → `updateShipmentCurrentAccountId` write is what snaps `current_account_id`. This is best tested at the orchestrator level rather than projection level.

Atomicity tests (extend `tests/shipments.actions.account-custody.atomicity.test.js` or new file):

- on `afterProjectionWrite` failure, the event is rolled back (no orphan event row, no orphan partial mutation).

### 9.3 Risky mocks

- The take-over-delivery service test mocks `deliveryRunsRepository` to throw on call. Slice 5's service test should mirror this pattern to prove no run-state coupling.
- The scanner-result test fixtures mock `shipmentsRepository.findByTrackingId` (or similar). Slice 5 test fixtures must include `origin_account_id` and `current_account_id` distinctly so the predicate's cross-account check is exercised.
- Any test that asserts "all 4 projection fields written" via `updateShipmentProjection` will not see a `current_account_id`-only repository call. Slice 5's new helper `updateShipmentCurrentAccountId` must be mocked / spied independently.

## 10. Recommended Slice 5 design

### 10.1 Endpoint

```text
POST /shipments/:id/actions/origin-last-mile-handoff
  middleware:
    authMiddleware
    requireAccountContext
    requireAccountRoles(['driver'])
    originLastMileHandoffActionValidation  (empty body)
    validateRequest
  handler: shipmentsController.performOriginLastMileHandoffAction
```

### 10.2 New artefacts

Backend code:

- predicate `isOriginLastMileHandoffEligible(shipment, accountId, userId)` — composes the §4.1 allow-set;
- scanner resolver `resolveScannerOriginLastMileHandoffAction(result, context)` — returns descriptor or `null`;
- orchestrator `performOriginLastMileHandoffAction(shipmentId, payload, context)` — admits-or-throws, records `transferred` event with afterProjectionWrite hook;
- new pure helper `applyOriginReclaimRouteChain(routeChain, { previousControllerAccountId })` in `shipment_route_chain.helpers.js` — completes the active+received_at hop; idempotent; no-op when no such hop exists;
- new repository helper `updateShipmentCurrentAccountId(id, accountId, { session })` in `shipments.repository.js`;
- validator `originLastMileHandoffActionValidation` (empty body, mirrors take-over-delivery);
- controller handler with error map (`shipment_origin_last_mile_handoff_role_invalid` → 403, `shipment_origin_last_mile_handoff_not_eligible` → 400, shared `shipment_event_no_standing` → 403, etc.);
- Swagger doc;
- two new validation message keys, one new success key, English copy in `responseMessages.js`.

Scanner wiring — extend `resolveScannerAction`:

```js
if (status === 'in_transit') {
  const transfer = resolveScannerTransferToLocationAction(result, context);
  if (transfer) return transfer;
  return resolveScannerOriginLastMileHandoffAction(result, context);
}
if (status === 'out_for_delivery') {
  const confirm = resolveScannerConfirmDeliveryAction(result, context);
  if (confirm) return confirm;
  const takeover = resolveScannerTakeOverDeliveryAction(result, context);
  if (takeover) return takeover;
  return resolveScannerOriginLastMileHandoffAction(result, context);
}
```

`resolveShipmentNextAction` is **not** modified. Origin reclaim is scanner-only.

### 10.3 Event payload

```js
{
  event_type: 'transferred',
  from_holder: <previous holder snapshot>,
  to_holder: { holder_type: 'driver', user_id: <auth user (origin driver)> }
}
```

`recordShipmentEvent` derives `confirmation_state: 'confirmed'` (actor IS the to_holder driver). Projection's `applyTransferred` (`PRESERVE_ON_TRANSFERRED`) keeps status; `applyAccountResponsibility` is a no-op for the driver to_holder.

### 10.4 afterProjectionWrite hook

```js
afterProjectionWrite: async ({ session }) => {
  // 1. Optional route_chain cleanup for the active+received_at shape
  if (mutated) {
    await shipmentsRepository.updateShipmentRouteChain(shipmentId, cleanedHops, { session });
  }
  // 2. Account-responsibility snap-back to origin
  await shipmentsRepository.updateShipmentCurrentAccountId(
    shipmentId,
    String(shipment.origin_account_id),
    { session },
  );
};
```

Both writes happen inside the same Mongo session as the event append and the projection write — atomic with the event. If either fails, the event row is rolled back.

### 10.5 Hard rules for Slice 5 implementation

- No new event type (uses existing `transferred`).
- No new shipment status.
- No new hop status (`cancelled` / `superseded` design deferred).
- No projection logic change beyond using existing `applyTransferred`.
- No portal / mobile / docs edits in the implementation slice.
- Scanner-only surface; no detail-view exposure.
- Pickup-location and pending-hop shapes rejected with the existing not-eligible key.
- `deliveryRunsRepository` not consulted.

## 11. Open decisions / risks

### 11.1 Open decisions

- **D1 (recommend defer)**: pending-downstream-hop cleanup (cancel pending hop with reason). Out of Slice 5 v1 scope; needs product decision on whether cancelled-by-origin-reclaim hops should be visually distinct from normal cancelled hops. Current recommendation: reject the shape with `shipment_origin_last_mile_handoff_not_eligible` and revisit in a follow-up slice.
- **D2 (recommend defer)**: active-unresolved hop supersede (current controller's active+received_at-null hop). Out of Slice 5 v1 scope; same rationale.
- **D3 (recommend allow)**: active+received_at-set hop completion (case #7). The proposed `applyOriginReclaimRouteChain` helper makes this safe and audit-preserving. Worth allowing in v1 because it's the most common cross-account reclaim shape (linked carrier received the parcel but origin needs to pull it back).
- **D4 (recommend yes)**: scanner cascade rank — `origin_last_mile_handoff` after `confirm_delivery` and `take_over_delivery` for `out_for_delivery`, after `transfer_to_location` for `in_transit`. Mutual exclusion at the predicate level prevents collisions.
- **D5 (recommend yes)**: detail-view `next_action` exclusion — origin reclaim is scanner-only; no broad portal cascade exposure. Mirrors Slice 4 takeover.

### 11.2 Risks

1. **Account-snap atomicity**: if `updateShipmentCurrentAccountId` is implemented but `afterProjectionWrite` is not properly bound to the transaction, a partial state could leak (event written, account not snapped). Mitigation: copy the existing pattern from `transfer_to_account` (proven by `tests/shipments.actions.account-custody.atomicity.test.js`).
2. **Standing visibility leak**: setting `current_account_id = origin_account_id` while leaving the previous controller's hop intact would let that previous account see the shipment in their list view (because `hasShipmentStanding` includes route_chain hops). This is **expected** for audit purposes — the previous controller had standing, they should retain visibility. The `next_action` cascade for them would surface only `report_delivered` Path A (final-only escape hatch), not active operational actions. Confirm this is the desired product behavior before merging.
3. **Slice 4 mutual exclusion**: if a driver has memberships in BOTH origin and the current controller, they could (in theory) scan the shipment under either active membership. Both Slice 4 and Slice 5 scanner branches must reject the wrong active-account context with `null` (fall back to shipment_view) so the user sees a clean state and switches accounts deliberately.
4. **`out_for_delivery` status preservation**: Slice 5 leaning on `PRESERVE_ON_TRANSFERRED` means we inherit existing projection invariants. If a future change ever removes `out_for_delivery` from that set, Slice 5 silently breaks status preservation. Mitigation: pin a projection regression test asserting `out_for_delivery` stays in the set.
5. **Scope creep into route-chain cleanup**: tempting to "just add a cancel-pending helper" inside Slice 5. **Resist**. Defer that to a follow-up slice with explicit product approval; the audit's allow-set covers the 80% case without it.

### 11.3 Out of scope for Slice 5

- pending-hop cleanup helper and product UX for cancelled-by-reclaim hops;
- supersede-active-unresolved-hop helper;
- portal "Origin Reclaim" admin button;
- mobile UI confirm screen for `Accept Last-Mile Handoff` (Slice 6 owns mobile scanner UX);
- multi-driver origin reclaim (e.g. driver A reclaims, driver B picks up next mile);
- delivery-run model changes;
- new event types or shipment statuses;
- customer-create flow changes;
- unrelated refactors.

## Appendix A — Commands Run

```bash
git status --short --branch
git fetch origin
git pull --ff-only origin main      # Already up to date
git log --oneline -7                 # 1594ab6 Slice 4 confirmed on main
git checkout -b feature/delivery-run-slice-5-origin-handoff-audit

# Code anchors
grep -n "origin_last_mile_handoff\|Accept Last-Mile Handoff\|originLastMile" docs/architecture/*.md src/ tests/   # zero hits in src/tests
grep -nE "^function |^module.exports" src/modules/shipments/shipment_route_chain.helpers.js
grep -n "afterProjectionWrite" src/modules/shipments/shipments.service.js
grep -n "function resolveScannerAction\|function resolveScanner\|function resolveShipmentNextAction" src/modules/shipments/shipments.service.js
grep -n "function hasActiveDriverRoleInAccount\|function hasAccountStanding" src/modules/shipments/shipments.service.js
grep -n "applyAccountResponsibility\|PRESERVE_ON_TRANSFERRED" src/modules/shipments/shipment_events.projection.js

# Repository update helpers
grep -n "function update\|module.exports" src/modules/shipments/shipments.repository.js

# Existing test surfaces
ls tests/ | grep -E "scanner|account-custody|transfer-to-account|transfer-to-partner|report-handover|take-over|origin"
grep -nE "describe\(|^    it\(" tests/shipments.actions.account-custody.service.test.js   # cascade ordering pinned

# Targeted test pre-flight (PASS, baseline; nothing to change)
npm test -- --runTestsByPath \
    tests/shipments.actions.take-over-delivery.service.test.js \
    tests/shipments.scanner-result.slice-4.test.js \
    tests/shipments.actions.account-custody.service.test.js \
    tests/shipments.actions.transfer-to-partner.service.test.js
# 132 tests passed across 4 suites

# Audit doc whitespace check
git diff --check -- docs/architecture/delivery-run-slice-5-origin-handoff-audit.md
git status --short --branch
git diff --name-only
git ls-files --others --exclude-standard
```

## Appendix B — Code anchors quick index

| Concern                                                         | File:Line                                                                                               |
| --------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------- |
| Route-chain helpers (all)                                       | [shipment_route_chain.helpers.js](../../src/modules/shipments/shipment_route_chain.helpers.js)          |
| `getExpectedRouteReceiverAccountId`                             | [shipment_route_chain.helpers.js:158](../../src/modules/shipments/shipment_route_chain.helpers.js#L158) |
| `findActiveHopForAccount`                                       | [shipment_route_chain.helpers.js:102](../../src/modules/shipments/shipment_route_chain.helpers.js#L102) |
| `hasAcceptedCustodyHistory`                                     | [shipment_route_chain.helpers.js:548](../../src/modules/shipments/shipment_route_chain.helpers.js#L548) |
| `isFinalAccountReceiverByRouteChain`                            | [shipment_route_chain.helpers.js:581](../../src/modules/shipments/shipment_route_chain.helpers.js#L581) |
| `applyTransferToAccountAdvance`                                 | [shipment_route_chain.helpers.js:222](../../src/modules/shipments/shipment_route_chain.helpers.js#L222) |
| `applyReceiveFromAccountAdvance`                                | [shipment_route_chain.helpers.js:328](../../src/modules/shipments/shipment_route_chain.helpers.js#L328) |
| `applyReportHandoverAdvance`                                    | [shipment_route_chain.helpers.js:464](../../src/modules/shipments/shipment_route_chain.helpers.js#L464) |
| `applyAccountResponsibility` (driver-holder no-op rule)         | [shipment_events.projection.js:126](../../src/modules/shipments/shipment_events.projection.js#L126)     |
| `PRESERVE_ON_TRANSFERRED`                                       | [shipment_events.projection.js:47](../../src/modules/shipments/shipment_events.projection.js#L47)       |
| `applyTransferred`                                              | [shipment_events.projection.js:219](../../src/modules/shipments/shipment_events.projection.js#L219)     |
| `updateShipmentRouteChain`                                      | [shipments.repository.js:265](../../src/modules/shipments/shipments.repository.js#L265)                 |
| `updateShipmentProjection`                                      | [shipments.repository.js:238](../../src/modules/shipments/shipments.repository.js#L238)                 |
| `recordShipmentEvent` (afterProjectionWrite seam)               | [shipments.service.js:5457](../../src/modules/shipments/shipments.service.js#L5457)                     |
| `transfer_to_account` afterProjectionWrite                      | [shipments.service.js:3796](../../src/modules/shipments/shipments.service.js#L3796)                     |
| `receive_from_account` afterProjectionWrite                     | [shipments.service.js:3906](../../src/modules/shipments/shipments.service.js#L3906)                     |
| `report_handover` afterProjectionWrite                          | [shipments.service.js:4126](../../src/modules/shipments/shipments.service.js#L4126)                     |
| `resolveScannerAction` cascade                                  | [shipments.service.js:2284](../../src/modules/shipments/shipments.service.js#L2284)                     |
| `resolveScannerTakeOverDeliveryAction` (Slice 4 mirror pattern) | [shipments.service.js:4417](../../src/modules/shipments/shipments.service.js#L4417)                     |
| `isTakeOverDeliveryEligible` (Slice 4 mirror pattern)           | [shipments.service.js:4393](../../src/modules/shipments/shipments.service.js#L4393)                     |
| `performTakeOverDeliveryAction` (Slice 4 mirror pattern)        | [shipments.service.js:4443](../../src/modules/shipments/shipments.service.js#L4443)                     |
| `hasActiveDriverRoleInAccount`                                  | [shipments.service.js:2205](../../src/modules/shipments/shipments.service.js#L2205)                     |
| `hasAccountStanding`                                            | [shipments.service.js:5335](../../src/modules/shipments/shipments.service.js#L5335)                     |
| `isCurrentControllingAccount`                                   | [shipment_route_chain.helpers.js:505](../../src/modules/shipments/shipment_route_chain.helpers.js#L505) |
