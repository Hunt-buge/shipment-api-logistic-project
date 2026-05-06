# Shipment Lifecycle Architecture

## Purpose And Scope

This document is the **canonical, self-contained current-truth
architecture** for the shipment lifecycle. It defines the lifecycle
vocabulary, the lifecycle-relevant data shape, and the authority model
that governs who may operate a shipment.

Authority order:

- **Code and tests are authoritative.** Every claim in this document
  must be backed by a current code or test anchor, or be marked
  `unknown / needs follow-up`. When code/tests disagree with this
  document, code/tests win and this document is updated.
- **Existing lifecycle plans, audits, and prompts are source material
  only.** They were used to construct this document and to triangulate
  intent, but they are NOT required reading for understanding current
  shipment lifecycle behavior. A reader of this document plus the code
  has everything they need.
- **Old lifecycle docs remain historical source material.** Existing
  plans, audits, prompts, and v1/v3 transition notes remain in
  `docs/architecture/` until an explicit archival cleanup moves the
  lifecycle-specific ones to `docs/architecture/archived/`. No
  deletions at any point.

Current coverage:

- This version covers the document skeleton, vocabulary, data shape,
  and authority model.
- Lifecycle flows, projection rules, action endpoints, the
  `next_action` cascade, and the portal/mobile contracts are explicit
  pending canonical coverage below. Until a pending section is
  populated, code and tests remain authoritative for that topic.

## How To Update This Document

Rules for any future edit to this file:

- Every current-truth claim must carry a code or test anchor (or be
  flagged `unknown / needs follow-up`). Claims with no anchor must
  not be asserted as truth.
- Prefer **stable identifiers** as anchors: function names, exported
  constants, type names, test `describe`/`it` titles. Line numbers
  drift; a function name survives refactors.
- Use line ranges sparingly — only for small stable constants or
  precise multi-line clauses unique inside a file. Re-check every
  line anchor before relying on it.
- Compound anchors are fine: `function applyTransferred` (in
  `shipment_events.projection.js`) plus an approximate line range as
  a hint.
- Do not introduce new lifecycle behavior in this document without a
  code or test change first.
- Any commit that changes shipment lifecycle behavior, lifecycle data
  shape, lifecycle authority, action eligibility, projection behavior,
  or client lifecycle contracts must update this document in the same
  commit before it lands.
- The canonical action surface is the **single backend-derived
  `next_action`**. Do not introduce a multi-action matrix payload;
  the dedicated cascade section documents the single-emission cascade.
- Do not collapse the **account-backed network partner** route flow
  (`route_chain` hops) and the **regular/off-platform partner** flow
  (`partner_id`). They share lifecycle vocabulary but are governed by
  separate predicates and produce different events; conflating them
  has produced bugs in the past.

## Vocabulary

The canonical lifecycle vocabulary lives in
[`shipment_lifecycle.constants.js`](../../src/modules/shipments/shipment_lifecycle.constants.js).
Per-module duplicates are explicitly forbidden by that file's header
comment. Any change to vocabulary must start there; this document
mirrors it.

### Statuses

`SHIPMENT_STATUSES` (anchor: exported `SHIPMENT_STATUSES` constant in
`shipment_lifecycle.constants.js`):

- `created`
- `awaiting_pickup`
- `in_transit`
- `ready_for_pickup`
- `out_for_delivery`
- `delivery_failed`
- `delivered`
- `returning`
- `returned`
- `cancelled`

Operational meaning:

- `created` and `awaiting_pickup` are pre-pickup states. `awaiting_pickup`
  is a physical-custody status — it means "the shipment record exists
  but no first-custody event has been recorded yet" — and is intentionally
  not bound to any specific intake `handover_method`.
- `in_transit` is the working transit status that most lifecycle flows
  pass through.
- `ready_for_pickup` is the recipient-collection status for
  `delivery_type === 'pickup_location'` shipments. The display label
  used by the detail/scanner views is "Ready for Collection"; the
  internal status key is unchanged.
- `out_for_delivery` covers last-mile to-address dispatch.
- `delivered` is the operational closure status.
- `delivery_failed`, `returning`, `returned`, and `cancelled` exist in
  the enum but are out of scope for the currently populated sections.
  Their current projection treatment and deferred behavior belong in
  § Event Projection Matrix and § Reserved / Deferred.

### Event Types

`SHIPMENT_EVENT_TYPES` (anchor: exported `SHIPMENT_EVENT_TYPES` constant
in `shipment_lifecycle.constants.js`):

- `created`
- `picked_up`
- `transferred`
- `out_for_delivery`
- `delivery_attempted`
- `delivered`
- `delivery_failed`
- `return_started`
- `returned`
- `corrected`
- `disputed`

Operational meaning:

- Status is a **projection** over ordered events; it is intentionally
  not stored on individual rows. The schema header comment in
  [`shipment_events.model.js`](../../src/modules/shipments/shipment_events.model.js)
  is explicit: pre-v3 fields `action`, `status_before`, `status_after`,
  and the legacy confirmation fields are **removed**.
- `transferred` is the **only** generic custody-movement event. There
  is no per-action event type (no `receive_at_location`,
  `dispatch_to_driver`, etc.); business actions all build a
  `transferred` (or `picked_up` / `out_for_delivery` / `delivered`)
  event with the appropriate `to_holder`.
- The non-happy-path event types (`delivery_attempted`,
  `delivery_failed`, `return_started`, `returned`, `corrected`,
  `disputed`) are part of the enum for forward compatibility; their
  projection treatment belongs in § Event Projection Matrix.

### Confirmation States

`CONFIRMATION_STATES` (anchor: exported `CONFIRMATION_STATES` constant
in `shipment_lifecycle.constants.js`):

- `reported`
- `confirmed`
- `rejected`
- `disputed`
- `corrected`

Operational meaning:

- `confirmation_state` belongs to events, not to status or
  `current_holder`. The vocabulary name is `confirmation_state` only —
  `confirmation_method` is forbidden.
- `reported` and `confirmed` are the two operational-truth states. A
  reported event becomes part of the working operational record;
  `confirmed` strengthens the evidentiary basis when the receiving-side
  actor records or accepts the event.
- `rejected`, `disputed`, and `corrected` are deferred-state values —
  they are recorded in event history but do not advance projection.
  Detailed projection rules belong in § Event Projection Matrix.
- The schema treats `confirmation_state` as required on every recorded
  event ([`shipment_events.model.js`](../../src/modules/shipments/shipment_events.model.js)).

### Holder Types

`HOLDER_TYPES` (anchor: exported `HOLDER_TYPES` constant in
`shipment_lifecycle.constants.js`):

- `account`
- `driver`
- `location`
- `partner`
- `sender`
- `recipient`

Operational meaning:

- A holder represents who **physically holds** the shipment. Holder
  type is independent of authority — holding the shipment is not the
  same as having permission to operate the shipment.
- `account`, `driver`, and `location` are operational/logistics
  holders. `account` is the only holder type that can move
  `current_account_id` through projection (see § Authority Model →
  Current Control). `driver` and `location` move physical custody
  only.
- `partner` is a **regular/off-platform partner** custody/traceability
  holder, NOT a Shanoo account-authority holder. A `partner` holder
  references a local partner record through `partner_id`; the
  canonical fact remains that `partner_id` does not grant Shanoo
  account standing or current control.
- `sender` and `recipient` are person-side holders. The schema
  validator in
  [`shipment_events.model.js`](../../src/modules/shipments/shipment_events.model.js)
  forbids `account_id`, `location_id`, and `partner_id` on
  sender/recipient holder snapshots — these holders represent human
  custody only, never operational authority. The shipments model
  enforces the same rule on `current_holder`
  ([`shipments.model.js`](../../src/modules/shipments/shipments.model.js)).
- The generic `contact` is intentionally **not** a v3 holder type.
  Sender/recipient holders may reference a contact through
  `contact_id` on the holder snapshot; they do not become contacts.

### Route-Chain Hop Statuses

`SHIPMENT_ROUTE_CHAIN_HOP_STATUSES` (anchor: exported
`SHIPMENT_ROUTE_CHAIN_HOP_STATUSES` constant in
`shipment_lifecycle.constants.js`):

- `pending`
- `active`
- `completed`
- `cancelled`

Operational meaning:

- `pending` — the next expected Shanoo logistics account in the chain.
- `active` — the logistics account currently active in the route,
  normally aligned with `current_account_id`.
- `completed` — a prior logistics account that handed off onward but
  retains route standing for visibility/history (no current-control
  actions).
- `cancelled` — a route hop cancelled before participation;
  cancelled hops never carry standing or current-control authority.

The set `STANDING_HOP_STATUSES = { pending, active, completed }`
defines which hop statuses contribute to standing
([`shipment_route_chain.helpers.js`](../../src/modules/shipments/shipment_route_chain.helpers.js)).
At most one hop may be `active` at a time (schema-level invariant on
`route_chain.hops`). Hop indexes are stable and contiguous starting
from 0 — `hop.index === array position` (schema-level invariant).
Detailed advancement rules (`applyTransferToAccountAdvance`,
`applyReceiveFromAccountAdvance`, `applyReportHandoverAdvance`) belong
in § Lifecycle Flows and § API Surface.

### Backend Product Constants

- `SHIPMENT_ROUTE_CHAIN_MAX_HOPS = 4` (anchor: exported constant in
  `shipment_lifecycle.constants.js`). This is **backend product
  policy**: the maximum number of account-backed hops in a single
  `route_chain`. It is **not stored** on the shipment, **not exposed**
  in any shipment response, and **not configurable per shipment**. It
  is enforced at validation time (request validator), at the schema
  layer (route-chain hops length), and at the service layer.

## Data Shape

This section documents the lifecycle-relevant fields only. The full
shipment schema includes label/pricing/package fields that are out of
scope here; see [`shipments.model.js`](../../src/modules/shipments/shipments.model.js)
for the complete record.

### Shipment Record

Lifecycle-relevant fields on `shipments` (anchor: `shipmentsSchema` in
`shipments.model.js`):

- `current_status` — current lifecycle status (one of
  `SHIPMENT_STATUSES`). Defaults to `'created'` at create time. It is
  a projection output; the projection rules that move it land in
  § Event Projection Matrix.
- `current_holder` — the latest accepted holder snapshot. Schema is
  the `currentHolderSchema` in `shipments.model.js`. The same
  sender/recipient invariant from § Holder Types applies: person
  holders must not carry `account_id`/`location_id`/`partner_id`.
- `current_account_id` — the Shanoo account currently responsible for
  operating the shipment. Nullable at the schema layer; create-time
  service decides whether to populate it (see § Authority Model →
  Current Control). Projection movement rules belong in
  § Event Projection Matrix.
- `origin_account_id` — the account that created the shipment;
  immutable. Always retains origin standing.
- `partner_id` — top-level reference to a regular/off-platform
  `partners` record. Optional. Indexed for label/view rendering. See
  § Authority Model → Partner References for the standing rule.
- `route_chain` — wrapper around `hops[]`; defaults to
  `{ hops: [] }`. Detailed structure documented under § Route Chain
  below.
- `delivery_type` — `to_address` or `pickup_location`. Pickup-location
  shipments use the auto-transition to `ready_for_pickup` and have a
  different action surface; those behaviors belong in § Event
  Projection Matrix, § Lifecycle Flows, and § API Surface. This section
  records the field only.
- `pickup_location_id` — optional concrete `locations` reference for
  recipient pickup. Used by the pickup-location subsystem.
- `last_event_at` — lifecycle timestamp stored on the shipment
  projection. Event projection updates it from advancing event
  `created_at`; detailed projection rules belong in
  § Event Projection Matrix.

The `shipment_events` rows are **not stored** as an array on the
shipment record; they live in a separate `shipment_events` collection
(see § Shipment Event Record). Projection reads them ordered by
`sequence_no` and writes back the four projection fields above
(`current_status`, `current_holder`, `current_account_id`,
`last_event_at`).

### Shipment Event Record

Schema anchor: `shipmentEventsSchema` in
[`shipment_events.model.js`](../../src/modules/shipments/shipment_events.model.js).
Service entry point: `recordShipmentEvent` in
[`shipments.service.js`](../../src/modules/shipments/shipments.service.js).

Fields:

- `shipment_id` — references `shipments`; required.
- `sequence_no` — required, `min: 1`. Unique per shipment via the
  index `(shipment_id, sequence_no)`. **Sequence_no is the ordering
  authority**, not array position and not document timestamps.
- `event_type` — one of `SHIPMENT_EVENT_TYPES`; required.
- `from_holder` — holder snapshot (see § Holder Types). Defaults to
  `null`. Records who held the shipment before the event.
- `to_holder` — holder snapshot. Defaults to `null`. Records who
  holds the shipment after the event.
- `confirmation_state` — one of `CONFIRMATION_STATES`; required.
  Derived server-side; clients cannot supply deferred values
  (`rejected`/`corrected`/`disputed`) at the validation boundary.
  Derivation rules belong in § Confirmation State Derivation.
- `corrects_event_id` — references another `shipment_events` row.
  Set **only** on `event_type === 'corrected'` rows; the projection
  engine skips the corrected event in favor of the corrector. The
  projection rule belongs in § Event Projection Matrix.
- `initiated_by_user_id` — required. The authenticated user who
  caused the event. The portal/mobile cannot construct holder
  snapshots; the service builds them on the actor's behalf.
- `reported_by_account_id` — optional. Records the account on whose
  behalf the event was reported.

Mongoose timestamps are the row's `created_at` / `updated_at`. The
`(shipment_id, created_at)` index supports time-window queries; the
`(shipment_id, sequence_no)` unique index is the authoritative
ordering index.

### Route Chain

Schema anchors: `routeChainSchema` + `routeChainHopSchema` in
`shipments.model.js`. Helpers: see
[`shipment_route_chain.helpers.js`](../../src/modules/shipments/shipment_route_chain.helpers.js).

Structure:

- `route_chain.hops[]` — bounded ordered array of account-backed hops.
  `route_chain` defaults to `{ hops: [] }`; a shipment with no
  account-backed routing simply has zero hops.
- Each hop carries:
  - `index` — required, stable, contiguous starting from 0
    (`hop.index === array position`).
  - `account_id` — required reference to an `accounts` record.
  - `status` — one of `SHIPMENT_ROUTE_CHAIN_HOP_STATUSES`.
  - `received_at` — server-managed receipt-confirmation marker.
    Defaults to `null`. Stamped when the hop's account confirms
    receipt via the receive-from-account action; clients cannot set
    this field. Distinguishes "transfer reported but not yet
    confirmed" (`null`) from "receipt confirmed" (Date).

Schema-level invariants enforced on `route_chain.hops` (defense in
depth alongside the request validator and service layer; see
`routeChainSchema.path('hops').validate(...)` in `shipments.model.js`):

- `hops` is always an array.
- `hops.length <= SHIPMENT_ROUTE_CHAIN_MAX_HOPS`.
- At most one hop may have `status === 'active'`.
- Hop `index` values must be unique.
- Hop `index` values must be contiguous and equal to array position.

Standing rules:

- `STANDING_HOP_STATUSES = { pending, active, completed }`
  ([`shipment_route_chain.helpers.js`](../../src/modules/shipments/shipment_route_chain.helpers.js)).
  Cancelled hops never grant standing. See § Authority Model →
  Standing for the per-account rule.

Disjointness rule:

- The **regular/off-platform partner** flow is **not** the same as the
  account-backed route-chain flow. A regular partner is referenced via
  the top-level `partner_id` field, never via a hop. Coexistence is
  permitted only as **linked-partner traceability**: when both
  `partner_id` and a non-empty `route_chain` are present, the
  partner record's `linked_account_id` must equal one of the hops'
  `account_id` (anchor:
  [`shipments.service.js`](../../src/modules/shipments/shipments.service.js),
  the create-time partner/route_chain coexistence check around the
  `shipment_partner_route_chain_conflict` error key). Even in that
  case, `partner_id` does not grant standing — the account hop does.
  Detailed flow descriptions belong in § Routing Modes and
  § Lifecycle Flows.

## Authority Model

This section covers **who is allowed to act** on a shipment. Detailed
per-action eligibility predicates live in § API Surface; this section
establishes the foundation predicates and the role concept.

### Standing

Standing is **visibility-grade authority**: it determines whether an
account may see a shipment and whether it has any participation in the
route. Standing alone does **not** grant the right to perform every
action — current control and per-action eligibility live below.

Predicate (anchor: `hasShipmentStanding(shipment, accountId)` in
[`shipment_route_chain.helpers.js`](../../src/modules/shipments/shipment_route_chain.helpers.js)):

`hasShipmentStanding` returns true iff `accountId` matches **any** of:

- `shipment.origin_account_id`, **or**
- `shipment.current_account_id`, **or**
- the `account_id` of a non-cancelled hop in `shipment.route_chain.hops[]`
  (status in `STANDING_HOP_STATUSES = { pending, active, completed }`).

Negative invariants:

- **Cancelled hops do not grant standing.** A cancelled-before-
  participation hop carries no visibility authority.
- **`partner_id` does not grant standing.** A regular/off-platform
  partner reference is a routing/label hint and a custody recipient
  type; it never makes the partner's owner a Shanoo standing account.
- **`current_holder.account_id` is not standing.** A holder snapshot
  is custody, not authority.

Sub-predicates (same file):

- `hasRouteChainStanding(shipment, accountId)` — the route-chain-only
  portion of the rule, used by the broader `hasShipmentStanding`.
- `hasAcceptedCustodyHistory(shipment, accountId)` — distinct from
  standing; documents which standing accounts have **also** accepted
  custody at some point. Used for escape-hatch eligibility documented
  in § API Surface.

### Current Control

Current control is **operational-grade authority**: it determines
which standing account is the one whose turn it is to operate the
shipment **right now**.

Predicate (anchor: `hasShipmentCurrentControl(shipment, accountId)`
and `isCurrentControllingAccount(shipment, accountId)` in
[`shipment_route_chain.helpers.js`](../../src/modules/shipments/shipment_route_chain.helpers.js)):

Current control reduces to `accountId === current_account_id`. The
`current_account_id` field on the shipment is the canonical
controlling-account marker.

Holder-vs-control rule:

- A `to_holder.holder_type === 'account'` event causes projection to
  move `current_account_id` (anchor: `applyAccountResponsibility` in
  [`shipment_events.projection.js`](../../src/modules/shipments/shipment_events.projection.js)).
- `to_holder` types `driver`, `location`, `partner`, `sender`, and
  `recipient` are **non-account** holders. Projection's
  `applyAccountResponsibility` is a no-op for them — they move
  physical custody (`current_holder`) but never move
  `current_account_id`.
- This is what guarantees that handing the shipment to a partner, a
  driver, or a location does NOT move Shanoo control to a non-Shanoo
  actor.

Detailed projection movement rules (which event types and which
holder shapes move the controller, including the
`PRESERVE_ON_TRANSFERRED` set, the pickup-location auto-transition,
and the recipient-holder behavior on `delivered`) are out of scope
for this section and belong in § Event Projection Matrix.

### Partner References

`partner_id` is a top-level reference on the shipment to a record in
the `partners` collection. It exists for **regular/off-platform
partners** — partner organizations that are known to the creating
Shanoo account but are not themselves Shanoo accounts.

Rules:

- **`partner_id` does not grant Shanoo standing.** The partner's
  organization has no `hasShipmentStanding` membership unless it
  separately holds origin / current / non-cancelled-hop authority,
  which by definition a regular/off-platform partner does not.
- **The regular/off-platform partner is not a Shanoo lifecycle
  actor.** It cannot record events through Shanoo's API surface; it
  is a custody recipient (via the `partner` holder type) and a label/
  routing reference. The current Shanoo controlling account remains
  the actor for any reporting that pertains to a partner-held
  shipment, including the regular partner outcome reporting that
  § Lifecycle Flows and § API Surface document.
- **`partner_id` may coexist with `route_chain` only as
  linked-partner traceability.** When both are present at create
  time, the partner record's `linked_account_id` must equal the
  `account_id` of one of the supplied hops (anchor: the partner /
  route_chain coexistence check in
  [`shipments.service.js`](../../src/modules/shipments/shipments.service.js),
  surfaced as `shipment_partner_route_chain_conflict` when the rule
  is violated). Even in that case, the standing comes from the hop,
  not from `partner_id`.
- **`current_account_id` does not move to a regular/off-platform
  partner.** Combined with the projection rule in § Current Control,
  there is no path by which a regular partner becomes the Shanoo
  controlling account.

The detailed regular partner lifecycle (handoff, outcome report,
labels, predicates) belongs in § Lifecycle Flows and § API Surface.

### Role Gates

Three role concepts are recognized at the lifecycle authority layer.
Per-action eligibility (which role may submit which action under
which shipment shape) is out of scope for this section and belongs in
§ API Surface.

- **Admin / operations** — account-level operators. They act for the
  active Shanoo account when that account holds the relevant standing
  and current-control authority. Admin and operations have the same
  account-level lifecycle authority for the actions documented in
  this architecture; differences (where any) are captured per action
  in § API Surface.
- **Driver** — a physical-action actor. A driver may perform a
  specific lifecycle action only when the backend's per-action
  predicate explicitly admits the driver — typically when the driver
  belongs to the controlling account, the action expects a driver as
  the next physical actor, and (for some actions) the authenticated
  driver matches `current_holder.user_id`. Drivers do not have
  account-level authority of their own.
- **Customer** — not a lifecycle action actor for the operational
  lifecycle actions documented in this architecture. Customers may
  hold standing on shipments their account created (via
  `origin_account_id`), but they are not the actor for any of the
  pickup / handoff / outcome / collection actions catalogued in later
  sections. Sender/recipient person identity is separate from any
  customer-account role and never carries lifecycle authority.

Per-action role admission, the rules around driver no-reliance,
admin/operations accepted-custody requirements, and which actions
admit which combinations of role × shipment shape belong in
§ API Surface. The relevant tests under
[`tests/`](../../tests/) (e.g., the dispatch-to-driver, transfer-to-
partner, and report-delivered service tests) are the authoritative
anchors for those rules.

## Event Projection Matrix

### Projection Engine Contract

`projectShipment` (in
[`shipment_events.projection.js`](../../src/modules/shipments/shipment_events.projection.js))
is a **pure, deterministic** function from a shipment baseline plus an
ordered set of `shipment_events` rows to a four-field projection
delta:

```text
projectShipment({ shipment, events }) → {
  current_status,
  current_holder,
  current_account_id,
  last_event_at,
}
```

Mechanics:

- The function performs **no I/O**. It reads only the shipment baseline
  and the supplied events and returns a new projection object. The
  caller is responsible for fetching events and persisting the
  returned projection inside the same transaction as the event append.
- Events are **re-sorted by `sequence_no`** at the top of the function
  (`compareBySequenceNo`). Array order, document timestamps, and
  insertion order are not authoritative. `sequence_no` is the
  per-shipment total ordering authority.
- The exported field allowlist `PHASE_2B_PROJECTION_FIELDS` enumerates
  the only four fields the engine writes:
  `current_status`, `current_holder`, `current_account_id`,
  `last_event_at`. Anything else on the shipment baseline is returned
  unchanged.
- Fields that are **NOT** part of projection: `route_chain`,
  `partner_id`, `origin_account_id`, sender/recipient snapshots,
  `delivery_type`, `pickup_location_id`, pricing/package fields,
  fulfillment fields. The engine does not infer them, rewrite them,
  or update them. Routing decisions are explicit and live elsewhere;
  the file's header comment in
  `shipment_events.projection.js` is explicit about this allowlist
  and the repository persistence layer enforces it.

Ordering and idempotence:

- Re-running `projectShipment` over the same baseline + events array
  produces the same result regardless of input order, because the
  function re-sorts. Round-tripping through the four output fields
  and re-projecting is idempotent.
- The `acquired_at` stamping inside `projectedHolderFromEvent` uses
  a deterministic fallback chain (holder's existing `acquired_at`,
  then `event.created_at`, then prior holder's `acquired_at`,
  otherwise unset). It **never calls `new Date()`** — wall-clock
  fallbacks would break determinism.

### Advancing Confirmation-State Filter

`ADVANCING_CONFIRMATION_STATES = { 'reported', 'confirmed' }` (anchor:
exported in `shipment_events.projection.js`). The filter is applied
inside the projection loop after the event-type handler is selected:

- Events with `confirmation_state ∈ { 'reported', 'confirmed' }`
  advance projection. Both states are operational truth; `confirmed`
  carries stronger evidentiary basis but does not change the
  projection delta.
- Events with `confirmation_state ∈ { 'rejected', 'corrected',
  'disputed' }` are recorded in the event log but are **silently
  skipped** by projection. The skip is intentional and defensive: the
  command path already rejects deferred values when recording, but
  the projection engine independently defends the contract so a
  stored event with a deferred state (e.g., from a future correction
  layer or a direct database write) cannot move the read model.
- Event types not present in `HANDLERS` (see § Event To Projection
  Matrix below) are silently skipped before the confirmation-state
  filter even runs. The order is: select handler → if no handler,
  skip; otherwise apply confirmation-state filter → if not advancing,
  skip; otherwise call handler.
- This is **current behavior** — what the engine does today. It is
  not a forward promise that the deferred confirmation states will
  never affect projection. A future correction/dispute layer will
  introduce its own projection rules; this section is updated when
  that happens.

### Event To Projection Matrix

Single-row-per-event-type contract for `projectShipment`. All rows
require `confirmation_state ∈ { reported, confirmed }`; the gate
column captures any additional shape requirement specific to the
handler.

| `event_type` | confirmation-state gate | `current_status` effect | `current_holder` effect | `current_account_id` effect | `last_event_at` effect | Notes / anchors |
|---|---|---|---|---|---|---|
| `created` | `reported` or `confirmed` | **preserved** from baseline (handler does not invent a status — create flow chose `created` or `awaiting_pickup` at write time) | re-derived from `event.to_holder` via `projectedHolderFromEvent`; falls back to baseline holder when event has no `to_holder` | **preserved** — `applyCreated` does not call `applyAccountResponsibility`; baseline `current_account_id` stays | **preserved** from baseline — intentional, so a deterministic recompute over a created-only history matches the create-time stored projection | `applyCreated` in `shipment_events.projection.js` |
| `picked_up` | `reported` or `confirmed` | → `'in_transit'` | re-derived from `event.to_holder` | moves to `event.to_holder.account_id` only when `to_holder.holder_type === 'account'`; otherwise preserved | → `event.created_at` (via `nextLastEventAt`) | `applyPickedUp` |
| `transferred` | `reported` or `confirmed` | normally → `'in_transit'`, with two exceptions captured by `PRESERVE_ON_TRANSFERRED` and the pickup-location auto-transition rule below | re-derived from `event.to_holder` | moves only when `to_holder.holder_type === 'account'`; otherwise preserved | → `event.created_at` | `applyTransferred` |
| `transferred` — `PRESERVE_ON_TRANSFERRED` exception | `reported` or `confirmed`, AND `prev.current_status ∈ { 'out_for_delivery', 'delivered' }` | **preserved** (no downgrade) | re-derived | account-responsibility rule still applies | → `event.created_at` | `PRESERVE_ON_TRANSFERRED` set in `shipment_events.projection.js` |
| `transferred` — pickup_location final account-hop branch | `reported` or `confirmed`, AND `prev.current_status ∉ PRESERVE_ON_TRANSFERRED`, AND `shipment.delivery_type === 'pickup_location'`, AND `event.to_holder.holder_type === 'account'`, AND `isFinalAccountReceiverByRouteChain(shipment, event.to_holder.account_id)` true | → `'ready_for_pickup'` (display label "Ready for Collection") | re-derived | account-responsibility rule still applies | → `event.created_at` | `applyTransferred`; `isFinalAccountReceiverByRouteChain` in `shipment_route_chain.helpers.js`; pinned by `tests/shipments.projection.test.js` `pickup_location final-hop receive auto-transition (Ready for Collection)` |
| `transferred` — pickup_location location-holder branch | `reported` or `confirmed`, AND `prev.current_status ∉ PRESERVE_ON_TRANSFERRED`, AND `shipment.delivery_type === 'pickup_location'`, AND `event.to_holder.holder_type === 'location'`, AND `String(event.to_holder.location_id) === String(shipment.pickup_location_id)` | → `'ready_for_pickup'` | re-derived (location holder) | location holder is non-account → `current_account_id` preserved | → `event.created_at` | `applyTransferred`; pinned by `tests/shipments.projection.test.js` `pickup_location transfer-to-location close-out (Ready for Collection on location holder)` |
| `out_for_delivery` | `reported` or `confirmed` | → `'out_for_delivery'` | re-derived from `event.to_holder` | moves only when `to_holder.holder_type === 'account'`; otherwise preserved | → `event.created_at` | `applyOutForDelivery` |
| `delivered` | `reported` or `confirmed` | → `'delivered'` | re-derived from `event.to_holder` (typically `recipient`) | **preserved** — `applyDelivered` intentionally does NOT call `applyAccountResponsibility`. Recipient holders never carry account authority. | → `event.created_at` | `applyDelivered` |
| `delivery_attempted` | n/a | unsupported / deferred | unsupported / deferred | unsupported / deferred | unsupported / deferred | Not in `HANDLERS` map → skipped by `projectShipment`; projection unchanged. Anchor: `HANDLERS` in `shipment_events.projection.js` |
| `delivery_failed` | n/a | unsupported / deferred | unsupported / deferred | unsupported / deferred | unsupported / deferred | Not in `HANDLERS` → skipped |
| `return_started` | n/a | unsupported / deferred | unsupported / deferred | unsupported / deferred | unsupported / deferred | Not in `HANDLERS` → skipped |
| `returned` | n/a | unsupported / deferred | unsupported / deferred | unsupported / deferred | unsupported / deferred | Not in `HANDLERS` → skipped |
| `corrected` | n/a | unsupported / deferred | unsupported / deferred | unsupported / deferred | unsupported / deferred | Not in `HANDLERS` → skipped. The `corrects_event_id` field exists on event rows for forward compatibility; current projection does not honor it. |
| `disputed` | n/a | unsupported / deferred | unsupported / deferred | unsupported / deferred | unsupported / deferred | Not in `HANDLERS` → skipped |

Notes that apply across the matrix:

- "Re-derived from `event.to_holder`" means
  `projectedHolderFromEvent(event, prev.current_holder)` — the handler
  copies the event's `to_holder` snapshot, stamps `acquired_at` per
  the deterministic fallback chain, and returns it. When the event
  has no `to_holder` (defensive case for malformed `out_for_delivery`),
  the prior holder is preserved — see
  `tests/shipments.projection.test.js` `out_for_delivery without
  to_holder (defensive)`.
- "Account-responsibility rule still applies" / "moves only when
  `to_holder.holder_type === 'account'`" both refer to the rule in
  § Account Responsibility Rule below. The handler always calls
  `applyAccountResponsibility(next, prev, event)` after building the
  next projection (except `applyCreated` and `applyDelivered`, which
  do not).
- Cross-account aspects of the pickup_location auto-transition (the
  status moves regardless of confirmation strength as long as the
  filter passes): both the reported and confirmed shapes fire the
  rule, so `transfer_to_account`, `report_handover`, and
  `receive_from_account` all reach `'ready_for_pickup'` when the
  receiving account is the final non-cancelled hop.

### Account Responsibility Rule

Anchor: `applyAccountResponsibility` in
[`shipment_events.projection.js`](../../src/modules/shipments/shipment_events.projection.js).

```text
applyAccountResponsibility(next, prev, event):
  if event.to_holder.holder_type === 'account':
    next.current_account_id = event.to_holder.account_id ?? prev.current_account_id
  return next
```

Consequences:

- `current_account_id` moves **only** when an event's `to_holder` is
  an `account` holder. `picked_up`, `transferred`, and
  `out_for_delivery` all delegate to this helper after building
  their next projection; `applyCreated` and `applyDelivered`
  intentionally do not call it.
- Driver, location, partner, sender, and recipient `to_holder`s are
  all **non-account** holders. The helper is a no-op for them, so
  handing the shipment to a driver, location, regular/off-platform
  partner, or person never moves Shanoo control. This is what § Authority
  Model → Current Control summarizes.
- `applyDelivered` skips `applyAccountResponsibility` deliberately
  even though the schema would happily accept an `account` `to_holder`
  on a `delivered` event; the handler comment is explicit ("Recipient
  holders never carry account authority. matrix is explicit: 'No
  automatic change.'"). In practice the action layer always builds
  `delivered` events with `to_holder = { holder_type: 'recipient' }`,
  so this branch is doubly defended.

## Confirmation State Derivation

### Derivation Contract

`confirmation_state` is **server-derived** by `deriveConfirmationState`
(in [`shipments.service.js`](../../src/modules/shipments/shipments.service.js)).
The server is the only authority for the recorded value:

- Clients **cannot** submit `rejected`, `corrected`, or `disputed`.
  The wire-layer validator (`recordShipmentEventValidation` in
  [`shipments.validation.js`](../../src/modules/shipments/shipments.validation.js))
  restricts `body('confirmation_state')` to
  `PHASE_2A_CONFIRMATION_STATES = { 'reported', 'confirmed' }`. Any
  deferred value is rejected at the wire.
- Client-supplied `confirmation_state` is **advisory only** even when
  it is one of the allowed two values. `recordShipmentEvent` normally
  calls `deriveConfirmationState` on the way to appending the event
  row; the server-derived value is what is persisted on
  `shipment_events.confirmation_state`.
- `recordShipmentEvent` also has one trusted service-only action-local
  confirmation path: `confirmationStateOverride`. HTTP clients cannot
  pass this value. It is currently used by `transfer_to_location`,
  whose confirmation rule depends on the active membership's default
  location rather than the generic receiving-side derivation.
- `recordShipmentEvent` also defends the holder snapshot allowlist
  (see § Validation Boundary below) so a client cannot smuggle a
  `to_holder.account_id` on a non-account holder to fake a
  receiving-side match.
- Most lifecycle action endpoints (`pickup`, `transfer-to-account`,
  `receive-from-account`, etc.) flow through generic server-side
  derivation. Actions with an explicit service-only confirmation
  override document their action-local rule here and in the relevant
  action section. Per-action eligibility lives in § Next Action
  Cascade (pending canonical coverage).

### Derivation Matrix

`deriveConfirmationState({ event_type, to_holder, user, account })`
behavior. Receiving-side proof is computed by
`activeActorIsReceivingSide`; `actorMatchesHolder` covers the
in-process matches (account, driver) and `activeActorIsReceivingSide`
adds server-side location resolution.

| `event_type` | Action / source shape | Receiving-side match | Derived `confirmation_state` | Notes / anchors |
|---|---|---|---|---|
| `delivered` | any (action layer always sets `to_holder = { recipient }`) | n/a — the handler short-circuits | **always `'reported'`** | `deriveConfirmationState` first branch in `shipments.service.js`. Recipients have no auth/proof in the current model. |
| `picked_up` | `to_holder.holder_type === 'account'` | active account `_id === to_holder.account_id` | `'confirmed'` if match, else `'reported'` | `actorMatchesHolder` account branch. |
| `picked_up` | `to_holder.holder_type === 'driver'` | authenticated `user.user_id === to_holder.user_id` | `'confirmed'` if match, else `'reported'` | `actorMatchesHolder` driver branch. Admin/operations recording on behalf of a driver does NOT match. |
| `picked_up` | `to_holder.holder_type === 'location'` | server-resolved `location.account_id === active account._id` (client-supplied `to_holder.account_id` ignored) | `'confirmed'` if match, else `'reported'` | `activeActorIsReceivingSide` location branch — uses `locationsRepository.findById` to resolve ownership. |
| `picked_up` | `to_holder.holder_type ∈ { 'partner', 'sender', 'recipient' }` | n/a (no authoritative receiving-side proof in the current model) | `'reported'` | `activeActorIsReceivingSide` final branch. |
| `transferred` | `to_holder.holder_type === 'account'` | active account `_id === to_holder.account_id` | `'confirmed'` if match, else `'reported'` | Same rule as `picked_up`. `receive_from_account` (active account confirms incoming) derives `confirmed`; `transfer_to_account` (sender-side reports outgoing) derives `reported`. |
| `transferred` | `to_holder.holder_type === 'driver'` | authenticated `user.user_id === to_holder.user_id` | `'confirmed'` if match, else `'reported'` | Same rule as `picked_up`. |
| `transferred` | generic event command with `to_holder.holder_type === 'location'` | server-resolved location ownership | `'confirmed'` if match, else `'reported'` | Same generic derivation rule as `picked_up`. `activeActorIsReceivingSide` resolves the location server-side. |
| `transferred` | `transfer_to_location` action | action-local rule: driver actors report; admin/operations confirm only when `activeMembership.default_location_id === shipment.pickup_location_id` | `'confirmed'` for matching admin/operations default location; otherwise `'reported'` | `performTransferToLocationAction` derives the target from `shipment.pickup_location_id` and passes trusted service-only `confirmationStateOverride` to `recordShipmentEvent`. |
| `transferred` | `to_holder.holder_type ∈ { 'partner', 'sender', 'recipient' }` | n/a | `'reported'` | Same rule as `picked_up`. The `transfer_to_partner` action, which writes `to_holder = { partner, partner_id }`, therefore always derives `reported`. |
| `out_for_delivery` | `to_holder.holder_type === 'driver'` | authenticated `user.user_id === to_holder.user_id` | `'confirmed'` if match, else `'reported'` | Driver dispatching themselves derives `confirmed`; admin/operations dispatching another driver derives `reported`. |
| `out_for_delivery` | `to_holder.holder_type ∈ { 'account', 'location', 'partner', 'sender', 'recipient' }` | per holder type | per `actorMatchesHolder` / `activeActorIsReceivingSide` | The action layer typically only emits `out_for_delivery` with a `driver` `to_holder` today (see `dispatch_to_driver`); other shapes fall through the same generic rules. |
| `delivery_attempted` / `delivery_failed` / `return_started` / `returned` / `corrected` / `disputed` | any | n/a | unknown / needs follow-up | The current `deriveConfirmationState` short-circuits to `'reported'` for any `event_type` not in `{ picked_up, transferred, out_for_delivery, delivered }`, but the action layer does not emit these event types today and there is no test pinning the derivation behavior for them. Treat as deferred until code or tests introduce them. |

`actorMatchesHolder` and `activeActorIsReceivingSide` source-of-truth
anchors live in `shipments.service.js`. Tests pinning the derivation
behavior are under
`tests/shipments.event-command.service.test.js` (the
`confirmation_state derivation (Phase 2A1 receiving-side rule)`
describe block).

### Validation Boundary

The derivation rule above runs inside `recordShipmentEvent`. Several
boundaries protect it from client tampering:

- **Wire-layer event-type allowlist.** `recordShipmentEventValidation`
  restricts `event_type` to `PHASE_2A_EVENT_TYPES` (the four
  happy-path types: `picked_up`, `transferred`, `out_for_delivery`,
  `delivered`). Other event types are rejected at the route. The
  action endpoints (`pickup`, `transfer-to-account`, etc.) all
  internally produce one of those four types.
- **Wire-layer confirmation-state allowlist.**
  `body('confirmation_state').isIn(PHASE_2A_CONFIRMATION_STATES)`
  rejects any value outside `{ 'reported', 'confirmed' }`. Combined
  with the advisory-only rule above, this means a client can supply
  no value, `'reported'`, or `'confirmed'`, and the server still
  decides.
- **Wire-layer command-field allowlist.** Top-level body fields are
  restricted to `{ event_type, confirmation_state, from_holder,
  to_holder, corrects_event_id }`; any other field returns
  `validation.shipment_event_field_not_allowed`.
- **Holder-snapshot allowlist (wire + service).** Both
  `validateHolderShape` (validation) and `defensiveValidateHolder`
  (service) enforce the same per-holder-type reference allowlist:
  `account → account_id (+ optional contact_id)`,
  `driver → user_id (+ optional contact_id)`,
  `location → location_id (+ optional contact_id)`,
  `partner → partner_id (+ optional contact_id)`,
  `sender / recipient → contact_id only`. A client cannot smuggle a
  `to_holder.account_id` onto a `location` or `partner` holder to
  fake a receiving-side match. Sender/recipient holders that try to
  carry operational refs surface as
  `shipment_event_*_person_holder_authority_forbidden`.
- **Portal/mobile do not construct holder snapshots.** Per § Data
  Shape → Shipment Event Record, the action layer is responsible
  for building `from_holder` / `to_holder` server-side. The wire
  validator on `POST /shipments/:id/events` is the operator-admin
  recording surface; client-facing flows go through the action
  endpoints and never touch raw holder snapshots.
- **Projection-level defense in depth.** Even if a row with a
  deferred `confirmation_state` were appended out-of-band (direct
  database write or future correction layer), the projection engine
  silently skips it via `ADVANCING_CONFIRMATION_STATES` (see § Event
  Projection Matrix → Advancing Confirmation-State Filter). The read
  model only ever advances on accepted operational truth.

## Routing Modes

_Pending canonical coverage. Until this section is populated, code and
tests remain authoritative._

## Lifecycle Flows

_Pending canonical coverage. Until this section is populated, code and
tests remain authoritative._

## API Surface

_Pending canonical coverage. Until this section is populated, code and
tests remain authoritative._

## Next Action Cascade

_Pending canonical coverage. Until this section is populated, code and
tests remain authoritative._

## Portal Action Card Contract

_Pending canonical coverage. Until this section is populated, code and
tests remain authoritative._

## Scanner Contract

_Pending canonical coverage. Until this section is populated, code and
tests remain authoritative._

## Pickup-Location Subsystem

_Pending canonical coverage. Until this section is populated, code and
tests remain authoritative._

## Reserved / Deferred

_Pending canonical coverage. Until this section is populated, code and
tests remain authoritative._

## Compatibility Boundaries

_Pending canonical coverage. Until this section is populated, code and
tests remain authoritative._

## Historical Notes

_Pending canonical coverage. Until this section is populated, code and
tests remain authoritative._

## Change Log

- 2026-05-06 — Created the document skeleton, vocabulary, data shape,
  and authority model. Lifecycle flows, projection rules, action
  endpoints, and the portal/mobile contracts are explicitly marked as
  pending canonical coverage. No existing docs were edited or archived.
- 2026-05-06 — Added event projection matrix and confirmation-state
  derivation. Documents `projectShipment`'s advancing-state filter,
  the per-event projection contract (including the
  `PRESERVE_ON_TRANSFERRED` set and the two pickup-location
  auto-transition branches), the `applyAccountResponsibility` rule,
  the server-side `deriveConfirmationState` matrix, and the
  validation boundary that protects derivation from client tampering.
