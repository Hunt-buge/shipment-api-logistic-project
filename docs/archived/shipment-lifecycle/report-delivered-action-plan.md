# report_delivered + report_handover Action Plan

> **Historical note.** This document is source material. For current shipment lifecycle truth, use [`shipment-lifecycle-architecture.md`](../../architecture/shipment-lifecycle-architecture.md); code and tests remain authoritative.

Date: May 4, 2026 (initial plan); revised May 5, 2026 (multi-hop bug
fix and Path B receive).

Scope: V1 of accepted-custody escape-hatch actions for the Shanoo
Account Custody Actions surface. Adds `report_delivered`,
`report_handover`, and Path B (pending receiver acceptance) on the
existing `receive_from_account`.

**Status: implemented.** This document started as the V1
`report_delivered` plan and was revised when implementation revealed
two product bugs (one for `report_delivered`, one for
`receive_from_account`). Source behavior matches the rules in §0 below
and the §3+ bodies as amended; tests pin the contract.

## 0. May 5, 2026 revision — multi-hop bug fix + Path B

### 0.1 Bug A — `report_delivered` was not final-only

The original §3/§4 made `report_delivered` available whenever a prior
accepted custodian (origin or any non-cancelled `route_chain` hop with
`received_at`) had handed off and `current_status === 'in_transit'`.
That predicate matched even when downstream `route_chain.hops`
remained `pending`. In a route A→B→C, if A reported the transfer to B
and B never confirmed, the original predicate let A press
`Report Delivered` and finalize the shipment — but the correct next
operational step is for A (or any prior accepted custodian) to advance
the chain past B to C, not to terminate the shipment as delivered.

**Fix.** `report_delivered` is now **final-only**: an additional
clause `getExpectedRouteReceiverAccountId(shipment) === null` (no
pending downstream hop) is required. When a pending hop still exists,
the cascade surfaces a new `report_handover` action instead.

### 0.2 New action — `report_handover`

A multi-hop escape hatch for prior accepted custodians when the
downstream route is not yet exhausted. It records a `transferred`
event whose `to_holder` is **the next pending hop strictly AFTER the
active-unresolved hop by stable `hop.index`** (not the first pending
hop anywhere in the chain), and atomically advances `route_chain`:

- the active-unresolved hop transitions `active → completed` with
  `received_at` intentionally **left null** (audit evidence the account
  never accepted custody is preserved across the handover); and
- the next pending hop transitions `pending → active`.

Status remains `in_transit` (the route is not final). Confirmation
derivation produces `'reported'` because the active actor is not the
receiving-side party. Atomicity is the same `afterProjectionWrite`
hook used by `transfer_to_account` / `receive_from_account`.

### 0.3 Bug B — pending receiver had no eligible action

When a shipment had A as `current_account_id` and B as the first
pending `route_chain` hop, B's `next_action` returned `null`. The V1
predicate required B to have an active hop (`hasUnconfirmedInboundReceipt`),
which only happens after A reports a transfer. If A never reports, B
has no surface — even though B is structurally the next responsible
account.

**Fix.** `receive_from_account` now supports two disjoint paths:

- **Path A (existing).** Active hop matching the active account with
  `received_at = null` AND active account is `current_account_id`.
  Allowed statuses: `{ in_transit, delivered }` (delivered preserves
  the receive-after-report-delivered cleanup).
- **Path B (new).** First pending non-cancelled hop matches active
  account AND there is no active hop in the chain (single-active
  invariant) AND active account is the expected route receiver.
  Allowed statuses: `{ created, in_transit }`. `delivered` is
  intentionally NOT in Path B's allow-set — once a shipment is
  final-delivered, only Path A confirmation is permitted.

Path B advances `route_chain` by activating the matching pending hop
AND stamping `received_at` in one step. From-holder is built from
`current_holder` when it's an account; otherwise the existing
`§6.1` defensive override fires (collapses to receiver-account
self-snapshot).

### 0.4 Cascade order (revised)

```
pickup
  → receive_from_account   (Path A or Path B)
  → report_handover        (multi-hop escape hatch — pending downstream hop)
  → report_delivered       (final-only escape hatch — no pending downstream hop)
  → transfer_to_account
```

`report_handover` ranks above `report_delivered` because their
predicates are mutually exclusive on the pending-downstream-hop clause
(`report_handover` requires it; `report_delivered` requires its
absence). Both rank above `transfer_to_account` because their
`accountId !== current_account_id` clause keeps them out of the
normal outbound handoff flow.

### 0.5 New helpers

`shipment_route_chain.helpers.js` adds:

- `hasAnyActiveHop(shipment)` — true when any hop is `active`. Used by
  Path B to enforce the single-active-hop invariant.
- `hasActiveUnresolvedHop(shipment)` — true when an `active` hop has
  `received_at = null`. Used by `report_handover` eligibility.
- `findReportHandoverDownstreamTarget(routeChainOrShipment)` — pure
  helper that locates BOTH the active-unresolved hop AND the next
  pending hop strictly AFTER it by stable `hop.index`. Returns null
  when either is missing. Both `isReportHandoverEligible` and
  `applyReportHandoverAdvance` go through this helper so the recorded
  event's `to_holder.account_id` is the same hop the route_chain
  activates — divergence here would let the recorded `transferred`
  event point at one account while route_chain activated another.
- `applyReportHandoverAdvance(routeChain)` — pure helper returning
  `{ hops, advanced }`. Uses `findReportHandoverDownstreamTarget`,
  marks the active-unresolved hop `completed` (received_at stays
  null), and activates the pending hop strictly AFTER it. Idempotent.
- `applyReceiveFromAccountAdvance(routeChain, ...)` — extended for
  Path B. The Path A code path is unchanged; Path B falls through
  when no active hop matches the receiving account, the chain has no
  other active hop, and the first pending non-cancelled hop matches.

### 0.6 New wire keys

`shipmentReportHandoverNotEligible` →
`validation.shipment_report_handover_not_eligible`.

`shipmentReportHandoverRoleInvalid` →
`validation.shipment_report_handover_role_invalid`.

Readable copy lives in `src/utils/responseMessages.js`.

### 0.7 Out of scope (still deferred)

- A separate B-side cleanup action after `report_handover`. Per §0.2,
  B's hop stays `{ status: completed, received_at: null }` after
  handover. There is no V1 surface for B to reconcile that residue;
  data is preserved for a future correction slice.
- Two-active-hop transitional shapes for Path B. V1 only allows Path B
  when the chain has no active hop. A future slice may relax this if
  a real product case demands it.
- All §10 non-goals from the original plan still hold (no new event
  types, no schema changes, no widening of `/events`, no portal/scanner
  changes in this slice).

## 1. Problem Statement

## 1. Problem Statement

The Account Custody Actions V1 surface implements `transfer_to_account`
and `receive_from_account`. A reported `transfer_to_account` records a
`transferred` event with `confirmation_state: 'reported'` and moves
`current_account_id` to the receiver via projection. The receiver's
`route_chain` hop becomes `active` with `received_at: null`. The sender's
hop becomes `completed`.

Two consequences fall out of the current design that conflict with the
accepted-custody rule:

1. The reported transfer puts the receiver into the position of "current
   operational account" before the receiver has accepted custody.
2. The prior accepted custodian (origin or any prior route_chain account
   with `received_at`) loses every V1 next_action because all current
   action predicates require either pickup-state, current-control, or an
   outstanding inbound receipt.

If the receiver never confirms (lost shipment, dispute, unresponsive
operator), there is no V1 user-facing surface for the prior accepted
custodian to record the final outcome. The only fallback is the
operator-admin `POST /shipments/:id/events` route, which is gated to
operator account types only.

## 2. Product Rules

The following three concepts are independent and must not be conflated.

**Standing.** Authority to _see_ the shipment. Granted by
`origin_account_id`, `current_account_id`, or any non-cancelled
`route_chain.hops[].account_id`.

**Accepted-custody history.** Authority to _report final outcomes_ on the
shipment after handoff. Granted by `origin_account_id`, or by a
non-cancelled `route_chain.hops[]` entry whose `received_at != null`.

**Current control.** Authority to perform the _normal next operational
step_. Held by the account that equals `current_account_id`.

The accepted-custody rule the V1 escape hatch enforces:

- A reported handoff does not prove that the receiver accepted custody.
  The receiver must still confirm via `receive_from_account` to record
  accepted custody.
- An account with accepted-custody history may report final delivery
  after handoff (`report_delivered`).
- A pending or active hop without `received_at` does not gain reporting
  authority just because reported transfer moved `current_account_id`.
- A receiver whose hop is `active` with `received_at: null` retains its
  outstanding receipt cleanup regardless of `current_status`. This is a
  state-based rule keyed on the route_chain hop, not on
  `current_status`.

**Wording on `current_status`.** `current_status` is the global reported
shipment status and remains correct as `delivered` after a prior
accepted custodian submits `report_delivered`. It is not the only source
for actor-specific unresolved workflow. Receiver receipt cleanup is
state-based, keyed on `route_chain.hops[receiver].received_at`, and
remains eligible while that hop is `active` with `received_at: null`.

## 3. Proposed Behavior

### `report_delivered`

A new admin/operations action for the prior accepted custodian (origin
or a route_chain account with `received_at`) when:

- the shipment is in active transit (`current_status === 'in_transit'`)
- the active account has accepted-custody history
- the active account is no longer the current_account_id (i.e., they
  have already handed off)

The action records a `delivered` event server-side. Confirmation
derivation returns `'reported'` (existing rule for `delivered`).
Projection sets `current_status` to `'delivered'`. `report_delivered`
does NOT mutate `route_chain.hops`. It does NOT stamp `received_at`. It
does NOT clear or resolve any receiver's outstanding receipt cleanup.

### `receive_from_account` after `report_delivered`

The receiver's `receive_from_account` action remains eligible after a
prior accepted custodian's `report_delivered`. The route_chain hop
(`active`, `received_at: null`) is the source of truth for unresolved
receipt; `current_status` becoming `delivered` does not erase that
state.

When `receive_from_account` runs after `report_delivered`, the recorded
event is an **audit-safe receipt confirmation event, not a physical
movement event**. After `report_delivered`, if the receiver confirms
receipt, the receive event uses a receiver-account → receiver-account
`transferred` event to confirm accepted custody and stamp `received_at`.
**It must preserve `current_status = delivered`.** No physical custody
moves; the event is auditable proof that the receiving account
acknowledges its prior accepted custody for the shipment that has now
been reported delivered upstream.

The status preservation is mechanical and already correct:
projection's `applyTransferred` includes `delivered` in
`PRESERVE_ON_TRANSFERRED`, so a `transferred` event landing on a
`delivered` shipment leaves status untouched. The plan adds an explicit
test pinning this contract.

### Future-action eligibility rule (and `confirm_delivery` deferred)

Backend action eligibility must never use `current_status` alone as a
terminal blocker. It must combine status with the relevant event
confirmation/reporting context and actor-specific route/custody state.
In this V1 slice, `receive_from_account` after reported delivery is
allowed because unresolved receipt is visible from
`route_chain.hops[].status === active` and `received_at === null`.
Future `confirm_delivery` must follow the same rule: a prior
custodian's reported delivered event must not block the receiver's
own cleanup/confirmation flow.

## 4. Eligibility Rules

### `report_delivered`

```text
isReportDeliveredEligible(shipment, accountId):
    role is admin/operations
 && shipment.current_status === 'in_transit'
 && accountId !== shipment.current_account_id
 && hasAcceptedCustodyHistory(shipment, accountId)
```

`hasAcceptedCustodyHistory(shipment, accountId)` returns true iff:

- `accountId === shipment.origin_account_id`, or
- `route_chain.hops` contains a hop matching `accountId` with
  `status !== 'cancelled'` and `received_at != null`.

The status check stays at `'in_transit'` only — the V1 happy-path
status that produces stuck reported transfers. After `report_delivered`
runs, `current_status` becomes `'delivered'`, so a second
`report_delivered` from any actor naturally becomes ineligible (no
double-delivery).

### `receive_from_account` (revised)

```text
isReceiveFromAccountEligible(shipment, accountId):
    accountId === shipment.current_account_id
 && hasUnconfirmedInboundReceipt(shipment, accountId)
 && shipment.current_status IN { 'in_transit', 'delivered' }
```

The status guard is an **explicit allow-set**: `{ in_transit, delivered }`.
This is intentionally narrower than a "not created/returned/cancelled"
disallow-list. Statuses outside the allow-set
(`returning`, `ready_for_pickup`, `delivery_failed`, `awaiting_pickup`,
`out_for_delivery`, etc.) are excluded until a future slice tests and
justifies them. Implementation pins the allow-set as
`RECEIVE_FROM_ACCOUNT_ELIGIBLE_STATUSES = new Set(['in_transit',
'delivered'])` in `shipments.service.js`, and the test suite
parametrizes the excluded statuses to guard against accidental
widening.

The state-based core (`isCurrentControllingAccount` plus
`hasUnconfirmedInboundReceipt`) is unchanged. After `report_delivered`,
both predicates still return true for the receiver because
`current_account_id` was never moved by `applyDelivered` and
`route_chain.hops[receiver]` still carries `status: 'active',
received_at: null`.

## 5. Next-Action Cascade

Order: `pickup → receive_from_account → report_handover →
report_delivered → transfer_to_account`.

| Scenario                                                                               | Active account | pickup   | receive                                                                                  | handover                                           | delivered                 | transfer                       | Returned                 |
| -------------------------------------------------------------------------------------- | -------------- | -------- | ---------------------------------------------------------------------------------------- | -------------------------------------------------- | ------------------------- | ------------------------------ | ------------------------ |
| created shipment                                                                       | controlling    | ✓        | —                                                                                        | —                                                  | —                         | —                              | **pickup**               |
| Reported A→B handoff, B never confirms, C still pending — view as A (origin)           | A              | ✗ status | ✗ not current                                                                            | ✓ accepted custody, B active+unreceived, C pending | ✗ pending downstream hop  | ✗ not current                  | **report_handover**      |
| Reported A→B handoff, B never confirms, no pending downstream hop — view as A (origin) | A              | ✗ status | ✗ not current                                                                            | ✗ no pending downstream hop                        | ✓ final-only escape hatch | ✗ not current                  | **report_delivered**     |
| Same scenario — view as B (active hop, `received_at` null)                             | B              | ✗        | ✓ current+unconfirmed                                                                    | ✗ current account excluded                         | ✗ no accepted custody     | ✗ no `received_at`             | **receive_from_account** |
| Normal A→B confirmed, B handing off to C                                               | B              | ✗        | ✗ has `received_at`                                                                      | ✗ B is current_account_id                          | ✗ B is current_account_id | ✓ has `received_at` + next hop | **transfer_to_account**  |
| **After A submits `report_delivered` — view as B**                                     | B              | ✗        | ✓ status `delivered` allowed; B is current_account_id; B has unconfirmed inbound receipt | ✗ status not `in_transit`                          | ✗ status not `in_transit` | ✗ status not `in_transit`      | **receive_from_account** |
| **After B then confirms — view as B again**                                            | B              | ✗        | ✗ `received_at` now set                                                                  | ✗ status not `in_transit`                          | ✗ status not `in_transit` | ✗ status not `in_transit`      | **null**                 |
| **After B confirms — view as A**                                                       | A              | ✗        | ✗ not current                                                                            | ✗ status not `in_transit`                          | ✗ status not `in_transit` | ✗ not current                  | **null**                 |

Cascade rationale:

- `pickup` first because `created` is the only status it accepts; no
  later predicate can fire from `created`.
- `receive_from_account` ranks above the report actions so a stuck
  receiver still sees their own resolution path (Confirm Receipt) when
  the active actor IS the receiver.
- `report_handover` ranks above `report_delivered` because pending
  downstream route progress must win over final delivery.
- `report_delivered` ranks above `transfer_to_account` so the prior
  accepted custodian's final-only escape hatch wins for them. Because
  both report actions require `accountId !== current_account_id`, they
  never win for the actor who IS current_account_id, so transfer is not
  blocked in normal flow.

## 6. Proposed Behavior — Action Specifics

| Aspect                  | `report_delivered`                                                                                   | `receive_from_account` (revised)                                                                                                                                                          |
| ----------------------- | ---------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Endpoint                | `POST /shipments/:id/actions/report-delivered`                                                       | unchanged                                                                                                                                                                                 |
| Body                    | `{}` (reuses `accountCustodyActionValidation`)                                                       | unchanged                                                                                                                                                                                 |
| Role gate               | admin/operations                                                                                     | unchanged                                                                                                                                                                                 |
| Event type              | `delivered`                                                                                          | `transferred` (unchanged)                                                                                                                                                                 |
| `from_holder`           | snapshot of `shipment.current_holder` via the action-neutral helper described in §6.0                | revised — see §6.1                                                                                                                                                                        |
| `to_holder`             | `{ holder_type: 'recipient' }`                                                                       | `{ holder_type: 'account', account_id: <active> }` (unchanged)                                                                                                                            |
| Confirmation derivation | `'reported'` (unconditional for `delivered`)                                                         | `'confirmed'` (active actor is receiving side)                                                                                                                                            |
| Projection effect       | `current_status → 'delivered'`, `current_holder → recipient holder`. `current_account_id` unchanged. | If `current_status` was `delivered`, preserved by `PRESERVE_ON_TRANSFERRED`; otherwise `'in_transit'`. `current_holder` moves to receiver-account holder. `current_account_id` unchanged. |
| route_chain mutation    | none                                                                                                 | stamps `received_at` via existing `afterProjectionWrite` hook (unchanged)                                                                                                                 |

### 6.0 Neutral holder snapshot — do not leak `shipment_transfer_to_account_not_eligible`

`buildAccountTransferFromHolder(currentHolder)` was introduced for
`transfer_to_account` and throws `shipment_transfer_to_account_not_eligible`
when `currentHolder` is null. That error key is wrong for
`report_delivered` — a missing `current_holder` on the report path is
not a transfer-eligibility failure and should map to the
report's own error vocabulary.

**Decision (chosen).** Add a small, action-neutral snapshot helper
local to the service module:

```js
function buildHolderSnapshotOrThrow(currentHolder, missingHolderError) {
  if (!currentHolder) {
    throw new Error(missingHolderError);
  }
  const snap = { holder_type: currentHolder.holder_type };
  if (currentHolder.account_id) snap.account_id = String(currentHolder.account_id);
  if (currentHolder.location_id) snap.location_id = String(currentHolder.location_id);
  if (currentHolder.partner_id) snap.partner_id = String(currentHolder.partner_id);
  if (currentHolder.contact_id) snap.contact_id = String(currentHolder.contact_id);
  if (currentHolder.user_id) snap.user_id = String(currentHolder.user_id);
  return snap;
}
```

Action-specific call sites pass their own missing-holder error key:

- `performTransferToAccountAction` →
  `buildHolderSnapshotOrThrow(shipment.current_holder, 'shipment_transfer_to_account_not_eligible')`.
- `performReportDeliveredAction` →
  `buildHolderSnapshotOrThrow(shipment.current_holder, 'shipment_report_delivered_not_eligible')`.
- `performReceiveFromAccountAction` continues to use the existing
  account-only `buildAccountTransferFromHolder` because it is gated by
  the §6.1 defensive override; when current_holder is non-account, the
  override avoids the call entirely.

**Equivalent alternative (not chosen):** keep
`buildAccountTransferFromHolder` and have `performReportDeliveredAction`
catch + remap its `shipment_transfer_to_account_not_eligible` error.
Rejected as more fragile: error remapping by message string is
implicit and a future refactor of `buildAccountTransferFromHolder` could
silently widen the leak. The neutral helper makes the contract explicit
at the call site.

The §7 file list reflects this: `shipments.service.js` adds
`buildHolderSnapshotOrThrow` and routes both `performTransferToAccountAction`
and `performReportDeliveredAction` through it.

### 6.1 `from_holder` defensive override in `receive_from_account`

After `report_delivered` runs, projection's `applyDelivered` overwrites
`current_holder` with `{ holder_type: 'recipient', acquired_at: <date> }`.
If `receive_from_account` then fires, the existing
`performReceiveFromAccountAction` would build the new event's
`from_holder` from `current_holder` and produce
`from_holder = { holder_type: 'recipient' }`. The validator and trust
boundary accept this shape (recipient holders have no required ref
field). But the recorded `transferred` event row would read "from
recipient → to account B," misrepresenting what is recorded.

**Defensive override.** When `current_holder.holder_type !== 'account'`,
the action service overrides `from_holder` to a self-account snapshot
of the receiving account:

```js
const fromHolder =
  shipment.current_holder?.holder_type === 'account'
    ? buildAccountTransferFromHolder(shipment.current_holder)
    : { holder_type: 'account', account_id: String(account._id) };
```

The recorded `transferred` event becomes a receiver-account →
receiver-account self-transfer. This matches the existing V1
self-transfer pattern that `receive_from_account` already produces in
the normal flow (where `current_holder` was already the receiving
account before receipt). The event is audit-safe receipt
confirmation evidence, not a physical movement claim.

### 6.2 Post-report `receive_from_account`: status preserved, holder may move

**Explicit V1 contract.** After the receiver submits
`receive_from_account` following a prior accepted custodian's
`report_delivered`:

- `current_status` **remains `delivered`**. Mechanical guarantee:
  projection's `applyTransferred` checks
  `PRESERVE_ON_TRANSFERRED.has(prev.current_status)`, and `delivered`
  is in that set. No projection-module change is required. The plan
  adds an explicit test pinning this contract.
- `current_holder` **may become the receiver account**. Mechanical
  consequence: `applyTransferred` calls
  `projectedHolderFromEvent(event, prev.current_holder)`, and the
  receive event's `to_holder` is the receiver-account snapshot, so
  the projected holder moves from the recipient holder set by
  `applyDelivered` back to the receiver-account holder.

**This is accepted V1 cleanup behavior.** It is a deliberate
consequence of the audit-safe receipt confirmation event recorded by
`receive_from_account` — the receiver's accepted-custody record lives
in two places after the post-report receipt: in
`route_chain.hops[receiver].received_at` AND in `current_holder`. The
shipment is still globally `delivered` (status preserved); the
receiver-account holder on a delivered shipment is a structural
artifact of using `transferred` as the audit-safe receipt event in
Phase 2A.

Future `confirm_delivery` / correction work may refine final holder
semantics — for example, by re-establishing a recipient holder once
receipt is reconciled, or by introducing a dedicated `received` event
type that does not move `current_holder`. V1 deliberately does not
attempt this refinement; the data needed to drive it
(`route_chain.hops[receiver].received_at`, the full event log, both
holder snapshots) is preserved.

## 7. Files to Touch

### Source

| File                                                    | Change                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| ------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `src/modules/shipments/shipment_route_chain.helpers.js` | Add and export pure helper `hasAcceptedCustodyHistory(shipment, accountId)`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `src/modules/shipments/shipments.service.js`            | (a) Import `hasAcceptedCustodyHistory`. (b) Replace `isReceiveFromAccountEligible`'s positive `=== 'in_transit'` status check with the explicit allow-set `{ in_transit, delivered }` (kept narrow on purpose; future statuses must be added by an explicit slice). (c) Add `isReportDeliveredEligible(shipment, accountId)`. (d) Add `resolveReportDeliveredNextAction(...)`. (e) Insert into `resolveShipmentNextAction` cascade between receive and transfer. (f) Add `performReportDeliveredAction(...)` orchestrator; export it. (g) Replace `buildAccountTransferFromHolder` with the action-neutral `buildHolderSnapshotOrThrow(currentHolder, missingHolderError)` helper (§6.0) and route both `performTransferToAccountAction` and `performReportDeliveredAction` through it; this prevents `shipment_transfer_to_account_not_eligible` from leaking into the report path. (h) Add the `from_holder` defensive override inside `performReceiveFromAccountAction`. |
| `src/modules/shipments/shipments.controller.js`         | Add `performReportDeliveredAction(req, res)` handler, error map, status resolver; export it.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `src/modules/shipments/shipments.routes.js`             | Add `POST /shipments/:id/actions/report-delivered`, admin/operations gated, reusing `accountCustodyActionValidation`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `src/modules/shipments/shipments.validation.js`         | No change.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `src/config/messageKeys.shared.json`                    | Add only the wire keys actually thrown by the service: `shipmentReportDeliveredNotEligible` (`validation.shipment_report_delivered_not_eligible`) and `shipmentReportDeliveredRoleInvalid` (`validation.shipment_report_delivered_role_invalid`). The previously-considered `shipmentReportDeliveredNoAcceptedCustody` is removed — accepted-custody failures collapse to `shipment_report_delivered_not_eligible`, matching the existing precedent where `transfer_to_account` rolls multiple internal-state failures into `shipment_transfer_to_account_not_eligible`.                                                                                                                                                                                                                                                                                                                                                                                                    |
| `src/utils/responseMessages.js`                         | Add readable copy for the two new keys.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |

### Docs

`docs/architecture/shipment-actions-button-plan.md`:

- Add subsection `### Reporting Authority vs Current Control`
  documenting the three-tier split (standing → visibility,
  accepted-custody history → reporting authority, current control →
  normal next-step actions).
- Add subsection `### Action: report_delivered` with key, label
  `Report Delivered`, endpoint, `requires: []`, eligibility, and the
  cascade position.
- Add subsection `### Receive eligibility is state-based, not
status-based` documenting the explicit `{ in_transit, delivered }`
  allow-set status guard and the
  rule that route_chain hop is the source of truth for unresolved
  receipt.
- Add subsection `### V1 receive-after-reported-delivered: audit-safe
receipt confirmation event` documenting the receiver-account →
  receiver-account self-transfer pattern, the from_holder defensive
  override, and that `current_status = delivered` must be preserved.
- Add subsection `### V1 limitation: receiver receipt cleanup data is
preserved, not surfaced as warnings` documenting that V1 does not
  expose any global warning, exception-queue surface, or list filter
  for "shipments with reported_delivered AND unresolved receiver
  receipt." Data preserved; surface deferred.
- Add subsection `### Deferred: confirm_delivery action` documenting the
  future single action requiring `driver_user_id`.

### Tests (new files)

| File                                                             | Coverage                                                             |
| ---------------------------------------------------------------- | -------------------------------------------------------------------- |
| `tests/shipments.actions.report-delivered.service.test.js`       | report_delivered service-level eligibility + cascade + orchestrator. |
| `tests/shipments.actions.report-delivered.endpoint-spec.test.js` | report_delivered endpoint wiring + error mapping.                    |

### Tests (updates)

| File                                                      | Update                                                                                                                                                                                                                                                                                                              |
| --------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `tests/shipments.account-custody.route-chain.test.js`     | Add `describe('hasAcceptedCustodyHistory')` (7 cases).                                                                                                                                                                                                                                                              |
| `tests/shipments.actions.account-custody.service.test.js` | (a) Cascade-disambiguation: normal handoff returns `transfer_to_account`. (b) `isReceiveFromAccountEligible` allows `delivered` when state is unresolved. (c) from_holder defensive override fires when current_holder is recipient. (d) Status `delivered` is preserved across post-report `receive_from_account`. |

## 8. Test Plan

### `hasAcceptedCustodyHistory` (7 cases)

1. origin always qualifies regardless of route_chain shape.
2. hop status=`completed` + `received_at` set → true.
3. hop status=`active` + `received_at` set → true.
4. hop status=`active` + `received_at`=null → false.
5. hop status=`pending` + `received_at`=null → false.
6. hop status=`cancelled` + `received_at` set → false.
7. account not in hops and not origin → false.

### `isReceiveFromAccountEligible` revised — new cases

8. delivered + active hop + received_at=null + active === current_account_id → eligible.
9. returned status → not eligible regardless of hop state.
10. cancelled status → not eligible regardless of hop state.
11. created status → not eligible (pre-pickup phase).
12. out_for_delivery status (V1-unreachable but future-proofing) → eligible if state matches.

### `report_delivered` service tests

13. Origin reports delivered after stuck transfer. Assert
    `current_status='delivered'`, `current_account_id` unchanged, hops
    unchanged, `current_holder` becomes recipient holder. Assert
    `updateShipmentRouteChain` not called.
14. Route_chain account with `received_at` reports after handoff.
15. Pending receiver cannot report (`shipment_report_delivered_not_eligible`).
16. Active unreceived receiver cannot report (predicate rejects current
    account).
17. Status not `in_transit` rejected — parametrized over `created`,
    `out_for_delivery`, `delivered`, `returned`, `cancelled`.
18. Driver role does not surface `report_delivered` in cascade.
19. Receiver hop data preserved after origin reports delivered (no
    route_chain mutation).
20. After origin reports delivered, receiver's next_action is
    `receive_from_account`. Setup: post-report-delivered shipment,
    active=B admin. Assert
    `resolveShipmentNextAction(...).key === 'receive_from_account'`.

### `report_delivered` endpoint tests

21. Empty body → 201 with `{ event, shipment_projection }`.
22. Hostile body field → 400 with `validation.shipment_action_field_not_allowed`.
23. Driver role → 403 at the route gate.
24. Service rejection `shipment_report_delivered_not_eligible` → 400.
25. `shipment_event_no_standing` → 403.
26. `shipment_event_sequence_conflict` → 409.
27. Invalid shipment ID → 400 at validator.

### `receive_from_account` from_holder override + status preservation

28. Normal flow: from_holder = receiver-account snapshot derived from
    current_holder (existing V1 self-transfer pattern). Locks existing
    behavior.
29. Post-report-delivered: from_holder is overridden to receiver-account
    self-snapshot, NOT recipient. Assert `recordShipmentEvent` called
    with `from_holder = { holder_type: 'account', account_id: B }`.
30. Post-report-delivered receive does NOT change current_status (it
    stays `'delivered'`).
31. Post-report-delivered receive stamps `received_at` on B's hop via
    the existing `afterProjectionWrite` hook.
    31a. Post-report-delivered receive: projection's `current_holder`
    becomes the receiver-account holder (deliberate V1 cleanup
    behavior per §6.2). Pins the explicit "status preserved as
    `delivered`, holder may move to receiver account" contract so a
    future refactor cannot silently change it.

### Cascade-disambiguation

32. Normal handoff still returns `transfer_to_account`.
    `current_account_id = HOP_A`, hop active+received_at, next hop
    pending. Assert
    `resolveShipmentNextAction(...).key === 'transfer_to_account'`.

## 9. Risks and Deferred Work

### Resolved at the schema/validator level (no blocker)

- `to_holder = { holder_type: 'recipient' }` is structurally valid for
  the `delivered` event payload. Validator + trust boundary +
  projection's holder schema all accept it.
- The from_holder defensive override is localized to the receive
  service; it produces a holder shape that already exists in V1's
  normal flow.

### Deferred (data preserved, surface postponed)

- **Receiver receipt cleanup surfaced post-terminal-delivery.** When a
  prior accepted custodian reports delivered before the receiver
  confirms, no V1 exception-queue surface, list filter, or global
  warning shows "shipments with reported_delivered AND unresolved
  receiver receipt." The route_chain hop preserves the data; the
  surface is deferred.
- **`confirm_delivery` action.** A future single action requiring
  `driver_user_id`. Requires event-history scanning to derive a
  faithful from_holder. Deferred.
- **Final-holder semantics on a delivered shipment that has had the
  post-report receive event.** V1 leaves `current_holder` at the
  receiver-account holder (not the recipient holder) after the
  post-report receive completes. This is accepted V1 cleanup
  behavior, per §6.2. A future `confirm_delivery` or correction slice
  may refine final-holder semantics — for example, by re-establishing
  a recipient holder after receipt is reconciled, or by introducing a
  dedicated `received` event type that does not move
  `current_holder`. Data needed to drive the refinement is preserved.
- **Correction / dispute event types.** `corrects_event_id` is rejected
  by Phase 2A. A future correction/dispute slice may revisit the
  structural state where `current_status = delivered` and
  `current_holder = receiver-account` after the receive-after-report
  flow.

### Informational risks (not blockers)

- The recorded `delivered` event from `report_delivered` carries
  `from_holder = current_holder snapshot` (typically the unconfirmed
  receiver's account holder). Confirmation stays `'reported'`, which
  correctly signals it is a claim by the prior custodian and not
  receiver-side proof.
- Customer/origin-only flows without route_chain hops never trigger
  `report_delivered` because `current_account_id` never moves away from
  origin (no transfer event). They retain the operator-admin `/events`
  escape hatch.

## 10. Non-Goals

- No new schema fields. The existing `received_at` on the route_chain
  hop is reused as the only state marker.
- No new event types. `delivered` and `transferred` cover both actions.
- No widening of `POST /shipments/:id/events` access. The endpoint
  remains operator-admin only.
- No mutation of `route_chain` by `report_delivered`.
- No clearing or auto-resolution of receiver workflow.
- No reverse / cancel transfer action.
- No changes to `transfer_to_account` or `receive_from_account` action
  names or routes.
- No scanner / mobile support in this slice.
- No portal UI work in this slice.
- No `available_actions` matrix.
- No `confirm_delivery` action in this slice.
- No projection module changes. Status preservation across the
  post-report receive is mechanical (`PRESERVE_ON_TRANSFERRED` already
  contains `delivered`).

## 11. Implementation Status

**Implemented.** Initial V1 (May 4, 2026) shipped per §3–§6. The
May 5, 2026 revision in §0 is also implemented:

- `report_handover` action: helpers (`hasAnyActiveHop`,
  `hasActiveUnresolvedHop`, `applyReportHandoverAdvance`),
  `isReportHandoverEligible`, `resolveReportHandoverNextAction`, and
  `performReportHandoverAction` orchestrator live in
  `src/modules/shipments/shipment_route_chain.helpers.js` and
  `src/modules/shipments/shipments.service.js`. Controller +
  `POST /shipments/:id/actions/report-handover` route in
  `src/modules/shipments/shipments.controller.js` /
  `shipments.routes.js`. Wire keys
  `shipmentReportHandoverNotEligible` /
  `shipmentReportHandoverRoleInvalid` and readable copy land in
  `messageKeys.shared.json` / `responseMessages.js`.
- `report_delivered` final-only narrowing: `isReportDeliveredEligible`
  now requires `getExpectedRouteReceiverAccountId(shipment) === null`
  in addition to the prior clauses.
- `receive_from_account` Path B: `applyReceiveFromAccountAdvance`
  was extended to activate-and-stamp the first pending non-cancelled
  hop when no active hop exists. The eligibility predicate now
  branches: Path A statuses `{ in_transit, delivered }`, Path B
  statuses `{ created, in_transit }`.

Tests:
`tests/shipments.actions.report-handover.service.test.js`,
`tests/shipments.actions.report-handover.endpoint-spec.test.js`, the
`applyReportHandoverAdvance` / Path B blocks in
`tests/shipments.account-custody.route-chain.test.js`, the
`isReceiveFromAccountEligible — Path B` / `report_handover cascade` /
`performReceiveFromAccountAction — Path B` blocks in
`tests/shipments.actions.account-custody.service.test.js`, and
final-only narrowing assertions appended to
`tests/shipments.actions.report-delivered.service.test.js`. Atomicity
for `report_handover` is pinned in
`tests/shipments.actions.account-custody.atomicity.test.js`.

The original V1 implementation pointers below remain accurate for the
May 4 surface area:

Concrete pointers:

- Helpers: `hasAcceptedCustodyHistory` and the existing
  `hasUnconfirmedInboundReceipt` / `isCurrentControllingAccount` /
  route_chain advance helpers live in
  `src/modules/shipments/shipment_route_chain.helpers.js`.
- Service: `isReportDeliveredEligible`, `resolveReportDeliveredNextAction`,
  `performReportDeliveredAction`, the action-neutral
  `buildHolderSnapshotOrThrow`, the `from_holder` defensive override
  inside `performReceiveFromAccountAction`, and the explicit
  `RECEIVE_FROM_ACCOUNT_ELIGIBLE_STATUSES = { 'in_transit', 'delivered' }`
  allow-set live in `src/modules/shipments/shipments.service.js`.
- Controller / route: `performReportDeliveredAction` handler +
  `POST /shipments/:id/actions/report-delivered` route (admin/operations
  gated, reuses `accountCustodyActionValidation`).
- Wire keys: `shipmentReportDeliveredNotEligible` and
  `shipmentReportDeliveredRoleInvalid` in `src/config/messageKeys.shared.json`,
  with readable copy in `src/utils/responseMessages.js`.
- Tests: `tests/shipments.actions.report-delivered.service.test.js`,
  `tests/shipments.actions.report-delivered.endpoint-spec.test.js`, and
  the `hasAcceptedCustodyHistory` block in
  `tests/shipments.account-custody.route-chain.test.js`. The receive
  allow-set, cascade disambiguation, and from_holder defensive override
  are pinned in `tests/shipments.actions.account-custody.service.test.js`.

Future work (still deferred): `confirm_delivery` (next-action eligibility
must follow the same state-based rule per §3), receiver-cleanup
exception/work-queue surface, and any further refinement of final-holder
semantics on a delivered shipment whose receiver later confirms.
