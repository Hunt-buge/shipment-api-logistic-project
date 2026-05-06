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

_Pending canonical coverage. Until this section is populated, code and
tests remain authoritative._

## Confirmation State Derivation

_Pending canonical coverage. Until this section is populated, code and
tests remain authoritative._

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
