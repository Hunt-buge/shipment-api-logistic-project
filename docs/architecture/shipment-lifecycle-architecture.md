# Shipment Lifecycle Architecture

## Purpose And Scope

This document is the **canonical, self-contained current-truth
architecture** for the shipment lifecycle. It defines the lifecycle
vocabulary, the lifecycle-relevant data shape, and the authority model
that governs who may operate a shipment.

Authority order: **code and tests are authoritative** — every claim
here must be backed by a current code or test anchor (or marked
`unknown / needs follow-up`); when code/tests disagree, code/tests
win and this document is updated. Lifecycle plans, audits, and
prompts are source material only — not required reading and not
authoritative (see § Historical Notes).

This document covers the full canonical surface: vocabulary, data
shape, authority model, event projection matrix (including the
`lifecycle_version` compare-and-swap), confirmation-state derivation,
routing modes, lifecycle flows, the collection-location subsystem,
the API surface, the `next_action` cascade, the DisplayValue response
contract, action descriptor normalization, the portal action-card
contract, the scanner contract, the delivery run and mobile action
surfaces, reserved / deferred behavior, compatibility boundaries, and
historical notes. No section is pending.

## How To Update This Document

Rules for any future edit to this file:

- Every current-truth claim must carry a stable code or test anchor
  (function names, exported constants, type names, test
  `describe`/`it` titles — line numbers drift) or be flagged
  `unknown / needs follow-up`. Do not introduce new lifecycle
  behavior here without a code or test change first; any commit that
  changes lifecycle behavior, data shape, authority, eligibility,
  projection, or client contracts must update this document in the
  same commit.
- The canonical action surface is the **single backend-derived
  `next_action`**. Do not introduce a multi-action matrix payload.
- Do not collapse the **account-backed network partner** route flow
  (typed `account` hops on `route_chain.hops[]`) and the
  **regular/off-platform partner** flow (typed `partner` hop, custody
  via `current_holder.partner_id` after handoff). They share
  vocabulary but are governed by separate predicates and produce
  different events; conflating them has produced bugs.

## Vocabulary

The canonical lifecycle vocabulary lives in
[`lifecycle/shipments.lifecycle.constants.js`](../../src/modules/shipments/lifecycle/shipments.lifecycle.constants.js).
Per-module duplicates are explicitly forbidden by that file's header
comment. Any change to vocabulary must start there; this document
mirrors it.

### Statuses

`SHIPMENT_STATUSES` (anchor: exported `SHIPMENT_STATUSES` constant in
`lifecycle/shipments.lifecycle.constants.js`):

- `created`
- `awaiting_pickup`
- `in_transit`
- `ready_for_collection`
- `out_for_delivery`
- `delivery_failed`
- `delivered`
- `returning`
- `returned`
- `cancelled`

The list above mirrors `SHIPMENT_STATUSES` exactly (verified against
`lifecycle/shipments.lifecycle.constants.js` and pinned by
`tests/shipments.lifecycle-constants.test.js`). `ready_for_pickup`
is **not** a status — it never appears in `src/`. The single
persisted collection status is `ready_for_collection`.

Operational meaning:

- `created` and `awaiting_pickup` are pre-pickup states. `awaiting_pickup`
  is the create-time operational status (see § Lifecycle Flows →
  Account Create); `created` is the shipment birth / timeline event,
  never an operational pickup status. `awaiting_pickup` is a
  physical-custody status — "the shipment record exists but no
  first-custody event has been recorded yet" — and is intentionally
  not bound to any specific intake `handover_method`.
- `in_transit` is the working transit status that most lifecycle flows
  pass through.
- `ready_for_collection` is the single persisted recipient-collection
  status for `delivery_type === 'collection_location'` shipments. The
  status, timeline, and queue surfaces resolve it through three
  distinct message keys for the same physical truth; the persisted
  status value is always `ready_for_collection`.
- `out_for_delivery` covers last-mile to-address dispatch.
- `delivered` is the operational closure status.
- `delivery_failed`, `returning`, `returned`, and `cancelled` exist in
  the enum but are out of scope for the currently populated sections.
  Their current projection treatment and deferred behavior belong in
  § Event Projection Matrix and § Reserved / Deferred.

### Event Types

`SHIPMENT_EVENT_TYPES` (anchor: exported `SHIPMENT_EVENT_TYPES` constant
in `lifecycle/shipments.lifecycle.constants.js`):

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
  [`events/shipments.events.model.js`](../../src/modules/shipments/events/shipments.events.model.js)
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
in `lifecycle/shipments.lifecycle.constants.js`):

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
  event ([`events/shipments.events.model.js`](../../src/modules/shipments/events/shipments.events.model.js)).

### Holder Types

`HOLDER_TYPES` (anchor: exported `HOLDER_TYPES` constant in
`lifecycle/shipments.lifecycle.constants.js`):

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
  [`events/shipments.events.model.js`](../../src/modules/shipments/events/shipments.events.model.js)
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
`lifecycle/shipments.lifecycle.constants.js`):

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
([`route_chain/shipments.route_chain.custody.js`](../../src/modules/shipments/route_chain/shipments.route_chain.custody.js)).
At most one hop may be `active` at a time (schema-level invariant on
`route_chain.hops`). Hop indexes are stable and contiguous starting
from 0 — `hop.index === array position` (schema-level invariant).
Detailed advancement rules (`applyTransferToAccountAdvance`,
`applyReceiveFromAccountAdvance`, `applyReportHandoverAdvance`) belong
in § Lifecycle Flows and § API Surface.

### Backend Product Constants

- `SHIPMENT_ROUTE_CHAIN_MAX_HOPS = 4` (anchor: exported constant in
  `lifecycle/shipments.lifecycle.constants.js`). This is **backend product
  policy**: the maximum number of account-backed hops in a single
  `route_chain`. It is **not stored** on the shipment, **not exposed**
  in any shipment response, and **not configurable per shipment**. It
  is enforced at validation time (request validator), at the schema
  layer (route-chain hops length), and at the service layer.

## Service Ownership Model

The shipments module is organised by ownership seam, not by action or
by layer. Every lifecycle concern has exactly one home; the public
facade is a barrel re-exporter that keeps existing
`require('./shipments.service')` callers and
`jest.spyOn(shipmentsService, 'recordShipmentEvent')` test patterns
working.

### File Layout

```text
src/modules/shipments/
  shipments.service.js                  ← public facade (barrel)
  shipments.service.create.js           ← createShipment, customer-origin context
  shipments.service.read.js             ← getShipmentById/ByTrackingId/ViewById, listShipments, loadShipmentRoutingRefs
  shipments.service.labels.js           ← label generation pipeline
  shipments.service.timeline.js         ← buildShipmentTimeline + backend timeline label translation
  shipments.display_values.js           ← lifecycle DisplayValue formatters (status / holder / delivery_type) + HOLDER_TYPES drift guard
  shipments.controller.js               ← Express handlers + DisplayValue / descriptor mapping
  shipments.routes.js                   ← Express route table
  shipments.validation.js               ← express-validator chains
  shipments.model.js                    ← Mongoose shipments schema (incl. lifecycle_version CAS field)
  shipments.repository.js               ← Mongo ops; updateShipmentProjection owns the lifecycle_version CAS
  events/
    shipments.events.model.js           ← Mongoose shipment_events schema
    shipments.events.repository.js      ← shipment_events Mongo ops (DB only)
    shipments.events.projection.js      ← pure projectShipment + per-event handlers
  lifecycle/
    shipments.lifecycle.constants.js    ← canonical vocabulary (statuses, event types, holder types, confirmation states, hop statuses, max hops)
    shipments.service.lifecycle.eligibility.js        ← every is*Eligible* predicate, isAwaitingPickupStatus, driver-self gate, START_DELIVERY_RUN_SKIP_REASONS
    shipments.service.lifecycle.next_action.js        ← detail-view single-emission cascade + per-action resolvers
    shipments.service.lifecycle.scanner.js            ← scanner-result status-disjoint dispatcher + per-action scanner resolvers
    shipments.service.lifecycle.actions.js            ← 12 perform*Action orchestrators + shared submit helpers
    shipments.service.lifecycle.action_descriptor.js  ← normalizeActionDescriptor: shared descriptor shape + availability defaults
    shipments.service.lifecycle.delivery_runs.js      ← isLiveDeliveryRun, run gate, ensureActiveDeliveryRun, performStartDeliveryRunAction
    shipments.service.lifecycle.workspace.js          ← getDriverWorkspace driver read model + driver task descriptor
    shipments.service.lifecycle.events.js             ← recordShipmentEvent, deriveConfirmationState, holder validation, lifecycle_version CAS retry
  route_chain/
    shipments.route_chain.custody.js    ← custody/standing/current-control + route-chain advance helpers
  route_plan/
    shipments.route_plan.rules.js       ← route-position rules + create-time route-plan validation
  workspace/
    shipments.workspace.logistics.js    ← logistics (operator/admin) workspace read model
  label/
    …                                   ← label rendering subsystem (HTML/CSS/fonts/builders/renderers/storage)
```

Driver workspace (the per-driver Track read model) lives in
`lifecycle/shipments.service.lifecycle.workspace.js`; the logistics
(operator/admin) workspace read model is the separate
`workspace/shipments.workspace.logistics.js`. They are distinct
read surfaces and must not be conflated.

`shipments.service.js` is the public compatibility facade. Existing
controllers, tests, and external callers continue to use
`require('./shipments.service')` and pull moved exports through it.

Do not introduce vague generic-framework filenames in the shipments
module — names like `engine`, `context`, `manager`, `processor`,
`flow`, `policy`, `v2`, or `helpers` hide ownership and invite
framework drift. The `route_plan/shipments.route_plan.rules.js` file
is the deliberate exception: `rules` there names a single concrete
domain — the route-plan rule set — and its filename pairs the
ownership prefix `shipments.route_plan` with the role suffix
`rules`. Any future filename that uses one of the otherwise-banned
suffixes must follow the same pattern (concrete owner prefix +
single-purpose role suffix) and be justified in this section.

### Ownership Bullets

- **Public facade.** `shipments.service.js` (~210 lines). Barrel
  re-exporter plus the small set of locally-defined functions that
  did not move: `assignShipment`, `unassignShipment`,
  `requireAssignableShipment`, `requireControllingAccountMatch`,
  `resolveReceiveAtLocationControllingAccount`, and the
  `TERMINAL_ASSIGNMENT_STATUSES` set.
- **HTTP boundary + persistence.** `shipments.controller.js`,
  `shipments.routes.js`, `shipments.validation.js`,
  `shipments.model.js`, `shipments.repository.js`. The controller
  applies DisplayValue mapping and response shaping; the validator
  rejects unknown request fields; the repository is DB-only.
- **Shipment core.** `shipments.service.create.js` owns
  `createShipment` and the customer-origin resolver;
  `shipments.service.read.js` owns the detail/list/by-tracking read
  paths and the routing-refs loader; `shipments.service.labels.js`
  owns the label generation pipeline;
  `shipments.service.timeline.js` owns `buildShipmentTimeline` and
  backend timeline-label translation. Each file is consumed through
  the facade.
- **DisplayValue formatting.** `shipments.display_values.js` owns the
  lifecycle DisplayValue formatters (`formatShipmentStatus`,
  `formatHolderTypeDisplayValue`, `formatListCurrentHolder`,
  `formatDeliveryType`) plus a startup drift guard that asserts
  `HOLDER_TYPE_KEYS` covers exactly the canonical `HOLDER_TYPES`. It
  is the single owner of holder/status/delivery-type formatting, not
  the vocabulary. See § DisplayValue Response Contract.
- **Logistics workspace.** `workspace/shipments.workspace.logistics.js`
  owns the operator/admin logistics workspace read model — distinct
  from the per-driver Track read model in
  `lifecycle/shipments.service.lifecycle.workspace.js`.
- **Events folder.** `events/shipments.events.model.js` is the
  `shipment_events` schema; `events/shipments.events.repository.js`
  is the DB-only ops surface; `events/shipments.events.projection.js`
  is the pure `projectShipment` function plus the per-event handler
  map. Projection has no I/O and no Express coupling.
- **Lifecycle modules.** `lifecycle/shipments.lifecycle.constants.js`
  is the single canonical vocabulary source. Each
  `shipments.service.lifecycle.*` module owns exactly one read or
  write surface: eligibility predicates (incl.
  `isAwaitingPickupStatus`), the detail-view next-action cascade,
  scanner descriptors, action orchestrators, the shared
  `normalizeActionDescriptor` shape
  (`shipments.service.lifecycle.action_descriptor.js`), delivery-run
  runtime, the per-driver workspace read model, and the event append
  boundary (incl. the `lifecycle_version` CAS retry loop).
- **Route-chain custody.** `route_chain/shipments.route_chain.custody.js`
  owns custody / standing / current-control predicates AND the
  route-chain advance helpers (`applyTransferToAccountAdvance`,
  `applyReceiveFromAccountAdvance`, `applyReportHandoverAdvance`,
  `applyOriginReclaimRouteChain`). Custody truth lives here, not in
  the service layer.
- **Route-plan rules.** `route_plan/shipments.route_plan.rules.js`
  owns route-position rules (`hasDownstreamPendingHop`,
  `getExpectedLocationReceiver`, `getExpectedPartnerReceiverId`,
  `isRouteExhausted`), the route-plan advance helpers
  (`advanceTransferToLocation`, `advanceTransferToPartner`), and
  create-time route-plan validation / template-compile entry points.
  Route-position truth lives here, not in the service layer.

### Dependency Direction Rules

- `eligibility` may import from `route_chain/shipments.route_chain.custody.js`
  and `route_plan/shipments.route_plan.rules.js`. It may import the
  canonical constants. It must not import from any other lifecycle
  module.
- `next_action`, `scanner`, `actions`, `delivery_runs`, and `workspace`
  may import from `eligibility`. They must not import from each other
  (with one exception: `workspace` reads `isLiveDeliveryRun` and
  `formatDeliveryRunEnvelope` from `delivery_runs`; `actions` reads
  `isLiveDeliveryRun` from `delivery_runs` for the active-run fanout).
- `actions` writes the per-action event through the public facade
  (`require('../shipments.service').recordShipmentEvent`), never by
  importing the events module directly at top level. The same lazy-
  facade pattern is used by `delivery_runs.performStartDeliveryRunAction`.
- The events module
  (`lifecycle/shipments.service.lifecycle.events.js`) imports
  `events/shipments.events.projection.js`,
  `events/shipments.events.repository.js`,
  `route_chain/shipments.route_chain.custody.js` (for the standing
  predicate), and the locations and shipments repositories. It must
  not import from `eligibility`, `next_action`, `scanner`, `actions`,
  `delivery_runs`, or `workspace` — the event boundary is downstream
  of every action.
- Projection logic must not move into resolvers or eligibility
  predicates.
- Route-position truth must not move into service files.

### `recordShipmentEvent` Spy-Seam Invariant

Every action handler — both the orchestrators in
`lifecycle/shipments.service.lifecycle.actions.js` and the Start
Delivery Run orchestrator in `delivery_runs` — calls
`recordShipmentEvent` through the public facade with a lazy require
inside the function body:

```js
const shipmentsService = require('../shipments.service');
// …
return shipmentsService.recordShipmentEvent(shipmentId, payload, ctx);
```

This indirection is what lets
`jest.spyOn(shipmentsService, 'recordShipmentEvent')` intercept every
production write path during tests. Top-level facade capture is
avoided to prevent stale-reference bugs after the spy replaces the
property. Any new module that writes events must follow the same
pattern.

### What Not To Build

The split is boring on purpose. To preserve that, do **not** build:

- a central resolver that emits one canonical decision shape;
- a facts / context object that snapshots derived booleans;
- a lifecycle state machine with transition tables;
- a rules engine, predicate registry, or DSL;
- per-action service files (one file per business action);
- new wire fields such as `rule_id`;
- a new disabled-reason vocabulary outside `messageKeys.shared.json`;
- frontend or mobile adapters that re-derive backend authority;
- compatibility shims at old file paths.

The current rules mostly work; what was wrong before the split was
that they were buried. The split surfaced them. Anything from this
list re-buries them.

## Data Shape

This section documents the lifecycle-relevant fields only. The full
shipment schema includes label/pricing/package fields that are out of
scope here; see [`shipments.model.js`](../../src/modules/shipments/shipments.model.js)
for the complete record.

### Shipment Record

Lifecycle-relevant fields on `shipments` (anchor: `shipmentsSchema` in
`shipments.model.js`):

- `current_status` — current lifecycle status (one of
  `SHIPMENT_STATUSES`). `createShipment` writes `'awaiting_pickup'`
  at create time (anchor: `createShipment` in
  `shipments.service.create.js`; pinned by
  `tests/shipments.create.routing.service.test.js`
  `persists current_status: awaiting_pickup for a newly created
shipment`). It is a projection output thereafter; the projection
  rules that move it land in § Event Projection Matrix.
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
- `route_chain` — wrapper around `hops[]`; defaults to
  `{ hops: [] }`. Detailed structure documented under § Route Chain
  below. Typed `partner` hops on `route_chain.hops[]` are the routing
  channel for regular/off-platform partners; see § Authority Model →
  Partner References for the standing rule.
- `delivery_type` — `to_address` or `collection_location`. Collection-location
  shipments use the auto-transition to `ready_for_collection` and have a
  different action surface; those behaviors belong in § Event
  Projection Matrix, § Lifecycle Flows, and § API Surface. This section
  records the field only.
- `collection_location_id` — optional concrete `locations` reference for
  recipient pickup. Used by the collection-location subsystem.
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
[`events/shipments.events.model.js`](../../src/modules/shipments/events/shipments.events.model.js).
Service entry point: `recordShipmentEvent` in
[`lifecycle/shipments.service.lifecycle.events.js`](../../src/modules/shipments/lifecycle/shipments.service.lifecycle.events.js)
(re-exported through the facade `shipments.service.js`).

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
[`route_chain/shipments.route_chain.custody.js`](../../src/modules/shipments/route_chain/shipments.route_chain.custody.js).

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
  ([`route_chain/shipments.route_chain.custody.js`](../../src/modules/shipments/route_chain/shipments.route_chain.custody.js)).
  Cancelled hops never grant standing. See § Authority Model →
  Standing for the per-account rule.

Disjointness rule:

- The **regular/off-platform partner** flow and the account-backed
  route-chain flow are mutually exclusive on a single shipment.
  Regular/off-platform partners surface as typed `partner` hops on
  `route_chain.hops[]` (created from a service-route template at
  create time); on-platform/account-backed routing surfaces as typed
  `account` hops. A linked/on-platform carrier selection resolves to
  an account hop using the partner's `linked_account_id` — the
  partner record is the source, but the persisted hop is account-
  shaped. Client-supplied top-level `partner_id` is rejected at the
  create boundary with `shipment_forbidden_field`; the legacy dual-
  shape error key `shipment_partner_route_chain_conflict` is
  preserved at the validator for hostile payloads (anchor:
  [`shipments.service.create.js`](../../src/modules/shipments/shipments.service.create.js),
  the single-mode write rule in `validateCreateRouting`). Cancelled
  hops do not grant active account-backed routing standing. Detailed
  flow descriptions belong in § Routing Modes and § Lifecycle Flows.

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
[`route_chain/shipments.route_chain.custody.js`](../../src/modules/shipments/route_chain/shipments.route_chain.custody.js)):

`hasShipmentStanding` returns true iff `accountId` matches **any** of:

- `shipment.origin_account_id`, **or**
- `shipment.current_account_id`, **or**
- the `account_id` of a non-cancelled hop in `shipment.route_chain.hops[]`
  (status in `STANDING_HOP_STATUSES = { pending, active, completed }`).

Negative invariants:

- **Cancelled hops do not grant standing.** A cancelled-before-
  participation hop carries no visibility authority.
- **A partner reference does not grant standing.** A regular/off-
  platform partner reference (typed `partner` hop on `route_chain.hops[]`
  or `current_holder.partner_id` after handoff) is a routing/label
  hint and a custody recipient type; it never makes the partner's
  owner a Shanoo standing account.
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
[`route_chain/shipments.route_chain.custody.js`](../../src/modules/shipments/route_chain/shipments.route_chain.custody.js)):

Current control reduces to `accountId === current_account_id`. The
`current_account_id` field on the shipment is the canonical
controlling-account marker.

Holder-vs-control rule:

- A `to_holder.holder_type === 'account'` event causes projection to
  move `current_account_id` (anchor: `applyAccountResponsibility` in
  [`events/shipments.events.projection.js`](../../src/modules/shipments/events/shipments.events.projection.js)).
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
`PRESERVE_ON_TRANSFERRED` set, the collection-location auto-transition,
and the recipient-holder behavior on `delivered`) are out of scope
for this section and belong in § Event Projection Matrix.

### Partner References

A regular/off-platform partner — a partner organization that is known
to the creating Shanoo account but is not itself a Shanoo account —
appears on a shipment in two places, both scoped to the holder /
route_chain shape:

- as a typed `partner` hop on `route_chain.hops[]`, carrying the
  partner's `partner_id`, which encodes the routing intent at create
  time (anchor: `routeChainHopSchema` partner-hop branch in
  [`shipments.model.js`](../../src/modules/shipments/shipments.model.js));
- as `current_holder.partner_id` once `transfer_to_partner` has handed
  physical custody to the partner (anchor: `currentHolderSchema` in
  [`shipments.model.js`](../../src/modules/shipments/shipments.model.js)).

Event holder snapshots (`event.from_holder.partner_id` /
`event.to_holder.partner_id`) carry the same id at the event-history
layer.

There is **no top-level persisted `partner_id`** on the shipment
document. The create-time service rejects any payload that supplies a
top-level `partner_id` with `shipment_forbidden_field` (anchor: the
forbidden-field guard in
[`shipments.service.create.js`](../../src/modules/shipments/shipments.service.create.js));
no production read consults a top-level field. The partner identity
is reachable only through the two locations listed above.

Rules:

- **The partner identity does not grant Shanoo standing.** The
  partner's organization has no `hasShipmentStanding` membership
  unless it separately holds origin / current / non-cancelled-hop
  authority, which by definition a regular/off-platform partner does
  not.
- **The regular/off-platform partner is not a Shanoo lifecycle
  actor.** It cannot record events through Shanoo's API surface; it
  is a custody recipient (via the `partner` holder type) and a label /
  routing reference. The current Shanoo controlling account remains
  the actor for any reporting that pertains to a partner-held
  shipment, including the regular partner outcome reporting that
  § Lifecycle Flows and § API Surface document.
- **A top-level `partner_id` payload is rejected at create.** The
  validator and the service both refuse client-supplied top-level
  `partner_id`. Network routing — including any linked/on-platform
  carrier selection — resolves into typed hops on `route_chain.hops[]`
  at create time. A linked partner's `linked_account_id` becomes the
  hop `account_id`. The dual-shape error key
  `shipment_partner_route_chain_conflict` is preserved at the create
  validator for legacy guard purposes (anchor: the single-mode write
  rule in
  [`shipments.service.create.js`](../../src/modules/shipments/shipments.service.create.js));
  cancelled hops grant no active account-backed routing standing of
  their own.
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
- **Sender / recipient people** — not lifecycle action actors for the
  operational actions documented in this architecture. Sender/
  recipient person identity is separate from account authority and
  never carries lifecycle authority.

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
[`events/shipments.events.projection.js`](../../src/modules/shipments/events/shipments.events.projection.js))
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
  `origin_account_id`, sender/recipient snapshots,
  `delivery_type`, `collection_location_id`, pricing/package fields,
  fulfillment fields. The engine does not infer them, rewrite them,
  or update them. Routing decisions are explicit and live elsewhere;
  the file's header comment in
  `events/shipments.events.projection.js` is explicit about this allowlist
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
exported in `events/shipments.events.projection.js`). The filter is applied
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

| `event_type`                                                 | confirmation-state gate                                                                                                                                                                                                                                                         | `current_status` effect                                                                                                                     | `current_holder` effect                                                                                                       | `current_account_id` effect                                                                                                                 | `last_event_at` effect                                                                                                                        | Notes / anchors                                                                                                                                                                                                                           |
| ------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `created`                                                    | `reported` or `confirmed`                                                                                                                                                                                                                                                       | **preserved** from baseline (handler does not invent a status — `createShipment` chose `awaiting_pickup` at write time)                     | re-derived from `event.to_holder` via `projectedHolderFromEvent`; falls back to baseline holder when event has no `to_holder` | **preserved** — `applyCreated` does not call `applyAccountResponsibility`; baseline `current_account_id` stays                              | **preserved** from baseline — intentional, so a deterministic recompute over a created-only history matches the create-time stored projection | `applyCreated` in `events/shipments.events.projection.js`                                                                                                                                                                                 |
| `picked_up`                                                  | `reported` or `confirmed`                                                                                                                                                                                                                                                       | → `'in_transit'`                                                                                                                            | re-derived from `event.to_holder`                                                                                             | moves to `event.to_holder.account_id` only when `to_holder.holder_type === 'account'`; otherwise preserved                                  | → `event.created_at` (via `nextLastEventAt`)                                                                                                  | `applyPickedUp`                                                                                                                                                                                                                           |
| `transferred`                                                | `reported` or `confirmed`                                                                                                                                                                                                                                                       | normally → `'in_transit'`, with two exceptions captured by `PRESERVE_ON_TRANSFERRED` and the collection-location auto-transition rule below | re-derived from `event.to_holder`                                                                                             | moves only when `to_holder.holder_type === 'account'`; otherwise preserved                                                                  | → `event.created_at`                                                                                                                          | `applyTransferred`                                                                                                                                                                                                                        |
| `transferred` — `PRESERVE_ON_TRANSFERRED` exception          | `reported` or `confirmed`, AND `prev.current_status ∈ { 'out_for_delivery', 'delivered' }`                                                                                                                                                                                      | **preserved** (no downgrade)                                                                                                                | re-derived                                                                                                                    | account-responsibility rule still applies                                                                                                   | → `event.created_at`                                                                                                                          | `PRESERVE_ON_TRANSFERRED` set in `events/shipments.events.projection.js`                                                                                                                                                                  |
| `transferred` — collection_location final account-hop branch | `reported` or `confirmed`, AND `prev.current_status ∉ PRESERVE_ON_TRANSFERRED`, AND `shipment.delivery_type === 'collection_location'`, AND `event.to_holder.holder_type === 'account'`, AND `isFinalAccountReceiverByRouteChain(shipment, event.to_holder.account_id)` true    | → `'ready_for_collection'`                                                                                                                  | re-derived                                                                                                                    | account-responsibility rule still applies                                                                                                   | → `event.created_at`                                                                                                                          | `applyTransferred`; `isFinalAccountReceiverByRouteChain` in `route_chain/shipments.route_chain.custody.js`; pinned by `tests/shipments.projection.test.js` `collection_location final-hop receive auto-transition (Ready for Collection)` |
| `transferred` — collection_location location-holder branch   | `reported` or `confirmed`, AND `prev.current_status ∉ PRESERVE_ON_TRANSFERRED`, AND `shipment.delivery_type === 'collection_location'`, AND `event.to_holder.holder_type === 'location'`, AND `String(event.to_holder.location_id) === String(shipment.collection_location_id)` | → `'ready_for_collection'`                                                                                                                  | re-derived (location holder)                                                                                                  | location holder is non-account → `current_account_id` preserved                                                                             | → `event.created_at`                                                                                                                          | `applyTransferred`; pinned by `tests/shipments.projection.test.js` `collection_location transfer-to-location close-out (Ready for Collection on location holder)`                                                                         |
| `out_for_delivery`                                           | `reported` or `confirmed`                                                                                                                                                                                                                                                       | → `'out_for_delivery'`                                                                                                                      | re-derived from `event.to_holder`                                                                                             | moves only when `to_holder.holder_type === 'account'`; otherwise preserved                                                                  | → `event.created_at`                                                                                                                          | `applyOutForDelivery`                                                                                                                                                                                                                     |
| `delivered`                                                  | `reported` or `confirmed`                                                                                                                                                                                                                                                       | → `'delivered'`                                                                                                                             | re-derived from `event.to_holder` (typically `recipient`)                                                                     | **preserved** — `applyDelivered` intentionally does NOT call `applyAccountResponsibility`. Recipient holders never carry account authority. | → `event.created_at`                                                                                                                          | `applyDelivered`                                                                                                                                                                                                                          |
| `delivery_attempted`                                         | n/a                                                                                                                                                                                                                                                                             | unsupported / deferred                                                                                                                      | unsupported / deferred                                                                                                        | unsupported / deferred                                                                                                                      | unsupported / deferred                                                                                                                        | Not in `HANDLERS` map → skipped by `projectShipment`; projection unchanged. Anchor: `HANDLERS` in `events/shipments.events.projection.js`                                                                                                 |
| `delivery_failed`                                            | n/a                                                                                                                                                                                                                                                                             | unsupported / deferred                                                                                                                      | unsupported / deferred                                                                                                        | unsupported / deferred                                                                                                                      | unsupported / deferred                                                                                                                        | Not in `HANDLERS` → skipped                                                                                                                                                                                                               |
| `return_started`                                             | n/a                                                                                                                                                                                                                                                                             | unsupported / deferred                                                                                                                      | unsupported / deferred                                                                                                        | unsupported / deferred                                                                                                                      | unsupported / deferred                                                                                                                        | Not in `HANDLERS` → skipped                                                                                                                                                                                                               |
| `returned`                                                   | n/a                                                                                                                                                                                                                                                                             | unsupported / deferred                                                                                                                      | unsupported / deferred                                                                                                        | unsupported / deferred                                                                                                                      | unsupported / deferred                                                                                                                        | Not in `HANDLERS` → skipped                                                                                                                                                                                                               |
| `corrected`                                                  | n/a                                                                                                                                                                                                                                                                             | unsupported / deferred                                                                                                                      | unsupported / deferred                                                                                                        | unsupported / deferred                                                                                                                      | unsupported / deferred                                                                                                                        | Not in `HANDLERS` → skipped. The `corrects_event_id` field exists on event rows for forward compatibility; current projection does not honor it.                                                                                          |
| `disputed`                                                   | n/a                                                                                                                                                                                                                                                                             | unsupported / deferred                                                                                                                      | unsupported / deferred                                                                                                        | unsupported / deferred                                                                                                                      | unsupported / deferred                                                                                                                        | Not in `HANDLERS` → skipped                                                                                                                                                                                                               |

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
- Cross-account aspects of the collection_location auto-transition (the
  status moves regardless of confirmation strength as long as the
  filter passes): both the reported and confirmed shapes fire the
  rule, so `transfer_to_account`, `report_handover`, and
  `receive_from_account` all reach `'ready_for_collection'` when the
  receiving account is the final non-cancelled hop.

### Account Responsibility Rule

Anchor: `applyAccountResponsibility` in
[`events/shipments.events.projection.js`](../../src/modules/shipments/events/shipments.events.projection.js).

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

### Lifecycle Version Compare-And-Swap

`lifecycle_version` is a **write-conflict token**, not business
state. It is a required `Number` on `shipmentsSchema` with
`default: 0` and `min: 0` (anchor: `lifecycle_version` field in
`shipments.model.js`); generation 0 means "no lifecycle transition
recorded through the CAS yet", and an absent value is treated as
generation 0.

- **One owner.** `updateShipmentProjection` in
  `shipments.repository.js` is the single check-and-bump owner per
  successful `recordShipmentEvent` transaction. Its filter is `_id`
  plus the expected pre-event `lifecycle_version` (captured by
  `recordShipmentEvent` from the in-transaction shipment read), its
  `$set` carries exactly the four projection fields, and its `$inc`
  bumps `lifecycle_version` by **exactly one**. A 0-document match
  (stale expected version → a concurrent transition already
  advanced the shipment) fails closed with
  `shipment_lifecycle_conflict` instead of clobbering.
- **Hook writers never bump it.** The route-chain / current-account
  `afterProjectionWrite` hook writers (`updateShipmentRouteChain`,
  `updateShipmentCurrentAccountId`) must not touch
  `lifecycle_version`; only `updateShipmentProjection` does. Pinned
  by `tests/shipments.lifecycle-version.repository.test.js`
  (`hook writers do not bump lifecycle_version`).
- **Conflict path.** `recordShipmentEvent` maps both the unique
  `(shipment_id, sequence_no)` index conflict and the
  `shipment_lifecycle_conflict` CAS failure onto a bounded retry
  that re-reads the shipment in-transaction and rebuilds projection
  from the advanced state; after the final attempt it surfaces the
  stable `shipment_event_sequence_conflict` (the existing 409 path).
  Anchors: the retry loop and CAS capture in
  `lifecycle/shipments.service.lifecycle.events.js`; pinned by
  `tests/shipments.lifecycle-version.repository.test.js` and
  `tests/shipments.lifecycle-transition-integrity.service.test.js`
  (in-transaction re-read drives projection + CAS).

## Confirmation State Derivation

### Derivation Contract

`confirmation_state` is **server-derived** by `deriveConfirmationState`
(in [`lifecycle/shipments.service.lifecycle.events.js`](../../src/modules/shipments/lifecycle/shipments.service.lifecycle.events.js)).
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
  Cascade.

### Derivation Matrix

`deriveConfirmationState({ event_type, to_holder, user, account })`
behavior. Receiving-side proof is computed by
`activeActorIsReceivingSide`; `actorMatchesHolder` covers the
in-process matches (account, driver) and `activeActorIsReceivingSide`
adds server-side location resolution.

| `event_type`                                                                                        | Action / source shape                                                                 | Receiving-side match                                                                                                                             | Derived `confirmation_state`                                                         | Notes / anchors                                                                                                                                                                                                                                                                                                                             |
| --------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `delivered`                                                                                         | any (action layer always sets `to_holder = { recipient }`)                            | n/a — the handler short-circuits                                                                                                                 | **always `'reported'`**                                                              | `deriveConfirmationState` first branch in `lifecycle/shipments.service.lifecycle.events.js`. Recipients have no auth/proof in the current model.                                                                                                                                                                                            |
| `picked_up`                                                                                         | `to_holder.holder_type === 'account'`                                                 | active account `_id === to_holder.account_id`                                                                                                    | `'confirmed'` if match, else `'reported'`                                            | `actorMatchesHolder` account branch.                                                                                                                                                                                                                                                                                                        |
| `picked_up`                                                                                         | `to_holder.holder_type === 'driver'`                                                  | authenticated `user.user_id === to_holder.user_id`                                                                                               | `'confirmed'` if match, else `'reported'`                                            | `actorMatchesHolder` driver branch. Admin/operations recording on behalf of a driver does NOT match.                                                                                                                                                                                                                                        |
| `picked_up`                                                                                         | `to_holder.holder_type === 'location'`                                                | server-resolved `location.account_id === active account._id` (client-supplied `to_holder.account_id` ignored)                                    | `'confirmed'` if match, else `'reported'`                                            | `activeActorIsReceivingSide` location branch — uses `locationsRepository.findById` to resolve ownership.                                                                                                                                                                                                                                    |
| `picked_up`                                                                                         | `to_holder.holder_type ∈ { 'partner', 'sender', 'recipient' }`                        | n/a (no authoritative receiving-side proof in the current model)                                                                                 | `'reported'`                                                                         | `activeActorIsReceivingSide` final branch.                                                                                                                                                                                                                                                                                                  |
| `transferred`                                                                                       | `to_holder.holder_type === 'account'`                                                 | active account `_id === to_holder.account_id`                                                                                                    | `'confirmed'` if match, else `'reported'`                                            | Same rule as `picked_up`. `receive_from_account` (active account confirms incoming) derives `confirmed`; `transfer_to_account` (sender-side reports outgoing) derives `reported`.                                                                                                                                                           |
| `transferred`                                                                                       | `to_holder.holder_type === 'driver'`                                                  | authenticated `user.user_id === to_holder.user_id`                                                                                               | `'confirmed'` if match, else `'reported'`                                            | Same rule as `picked_up`.                                                                                                                                                                                                                                                                                                                   |
| `transferred`                                                                                       | generic event command with `to_holder.holder_type === 'location'`                     | server-resolved location ownership                                                                                                               | `'confirmed'` if match, else `'reported'`                                            | Same generic derivation rule as `picked_up`. `activeActorIsReceivingSide` resolves the location server-side.                                                                                                                                                                                                                                |
| `transferred`                                                                                       | `transfer_to_location` action                                                         | action-local rule: driver actors report; admin/operations confirm only when `activeMembership.default_location_id === <derived target location>` | `'confirmed'` for matching admin/operations default location; otherwise `'reported'` | `performTransferToLocationAction` derives the target from the next typed `location` route-chain hop (`getExpectedLocationReceiver`) and passes trusted service-only `confirmationStateOverride` to `recordShipmentEvent`.                                                                                                                   |
| `transferred`                                                                                       | `to_holder.holder_type ∈ { 'partner', 'sender', 'recipient' }`                        | n/a                                                                                                                                              | `'reported'`                                                                         | Same rule as `picked_up`. The `transfer_to_partner` action, which writes `to_holder = { partner, partner_id }`, therefore always derives `reported`.                                                                                                                                                                                        |
| `out_for_delivery`                                                                                  | `to_holder.holder_type === 'driver'`                                                  | authenticated `user.user_id === to_holder.user_id`                                                                                               | `'confirmed'` if match, else `'reported'`                                            | Driver dispatching themselves derives `confirmed`; admin/operations dispatching another driver derives `reported`.                                                                                                                                                                                                                          |
| `out_for_delivery`                                                                                  | `to_holder.holder_type ∈ { 'account', 'location', 'partner', 'sender', 'recipient' }` | per holder type                                                                                                                                  | per `actorMatchesHolder` / `activeActorIsReceivingSide`                              | The action layer only emits `out_for_delivery` with a `driver` `to_holder` today (see `start_delivery_run` and the active-run pickup fanout in § Delivery Run Subsystem); other shapes fall through the same generic rules if a future emitter introduces them.                                                                             |
| `delivery_attempted` / `delivery_failed` / `return_started` / `returned` / `corrected` / `disputed` | any                                                                                   | n/a                                                                                                                                              | unknown / needs follow-up                                                            | The current `deriveConfirmationState` short-circuits to `'reported'` for any `event_type` not in `{ picked_up, transferred, out_for_delivery, delivered }`, but the action layer does not emit these event types today and there is no test pinning the derivation behavior for them. Treat as deferred until code or tests introduce them. |

`actorMatchesHolder` and `activeActorIsReceivingSide` source-of-truth
anchors live in `lifecycle/shipments.service.lifecycle.events.js`. Tests pinning the derivation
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

A shipment's routing mode is decided at create time and reflected
entirely in the shape of `route_chain.hops[]` and the
`current_holder` snapshot on the persisted shipment. The detail-view
detail-load reads those fields directly; projection never re-derives
them. The route mode determines which lifecycle flow family the
shipment follows (see § Lifecycle Flows). The action-flow rows below
describe implemented **Shanoo-operated current-control shapes** only.

### Route Mode Matrix

| Route mode                                 | Identifying shape                                                                                                                                                                                                            | `route_chain.hops`                                                                                                                                                                                                                        | Partner-shape indicators                                                                                                                                                               | `current_account_id` owner                                                                                                                                        | Custody holder pattern                                                                                         | Closure path                                                                                                                                                                                                                                                                  | Invariants / anchors                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| ------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Own-network `to_address`                   | `delivery_type === 'to_address'`, no account-backed hops, no typed partner hop, `current_account_id` set to the operating Shanoo account                                                                                     | empty (`hops.length === 0`)                                                                                                                                                                                                               | none                                                                                                                                                                                   | the operating Shanoo account; preserved for the entire flow                                                                                                       | initial account holder → `driver` (pickup) → `driver` (out for delivery) → `recipient` (delivered)             | `confirm_delivery` records `delivered` to recipient                                                                                                                                                                                                                           | `createShipment` writes `current_status: 'awaiting_pickup'`, `current_holder` from `buildInitialCurrentHolder`, `route_chain: { hops: [] }`, and appends the birth `created` event. `applyAccountResponsibility` no-op for driver/recipient holders. Anchors: `createShipment`, `applyPickedUp`, `applyOutForDelivery`, `applyDelivered`                                                                                                                                     |
| Own-network `collection_location`          | `delivery_type === 'collection_location'`, no account-backed hops, no typed partner hop, `current_account_id` set to the operating Shanoo account                                                                            | empty                                                                                                                                                                                                                                     | none                                                                                                                                                                                   | the operating Shanoo account; preserved for the flow                                                                                                              | account → `driver` (pickup) → `location` (transfer to location) → `recipient` (collection)                     | `confirm_collection` records `delivered` to recipient                                                                                                                                                                                                                         | Auto-transition to `ready_for_collection` fires from `applyTransferred` when the `location` `to_holder` matches `shipment.collection_location_id`. `current_account_id` preserved across location and recipient holders. Anchor: `applyTransferred` location-holder branch                                                                                                                                                                                                   |
| Account-backed network partner, single-hop | `route_chain.hops[]` carries one downstream Shanoo logistics account; `delivery_type` may be either `to_address` or `collection_location`                                                                                    | one non-cancelled hop (typically starts `pending`)                                                                                                                                                                                        | none                                                                                                                                                                                   | starts as the creating account; moves to the hop account on `transfer_to_account`; `applyAccountResponsibility` honors `to_holder.holder_type === 'account'` only | account → `driver` → account-hop → … (closure depends on `delivery_type`)                                      | for `to_address`, closure is the receiving account's `confirm_delivery`; for `collection_location`, closure is `confirm_collection` after the final-hop auto-transition to `ready_for_collection`                                                                             | Hop status transitions and `received_at` stamps are applied by the route-chain advance helpers via `recordShipmentEvent`'s `afterProjectionWrite` hook (`applyTransferToAccountAdvance`, `applyReceiveFromAccountAdvance`). Anchors: `performTransferToAccountAction`, `performReceiveFromAccountAction`, `applyTransferToAccountAdvance`, `applyReceiveFromAccountAdvance` in `route_chain/shipments.route_chain.custody.js`                                                |
| Account-backed network partner, multi-hop  | `route_chain.hops[]` carries an ordered chain of Shanoo logistics accounts (max 4 by `SHIPMENT_ROUTE_CHAIN_MAX_HOPS`)                                                                                                        | multiple non-cancelled hops; at most one `active` (schema invariant)                                                                                                                                                                      | none                                                                                                                                                                                   | moves hop-by-hop as `transfer_to_account`/`receive_from_account` advance the chain                                                                                | account → `driver` → next account-hop → next account-hop → … → recipient (or location for collection_location) | per-`delivery_type` closure (`confirm_delivery` for `to_address`, `confirm_collection` for `collection_location`); prior accepted custodians may invoke the report_handover or report_delivered Path A escape hatches when the next receiver is stuck (see § Lifecycle Flows) | Hop indexes are stable, contiguous, and equal to array position (schema invariants on `routeChainSchema`). `getExpectedRouteReceiverAccountId` returns the first non-cancelled `pending` hop. `findReportHandoverDownstreamTarget` is the shared helper backing the report_handover advance. Anchors: `getExpectedRouteReceiverAccountId`, `findReportHandoverDownstreamTarget`, `applyReportHandoverAdvance`, `isFinalAccountReceiverByRouteChain`                          |
| Regular/off-platform partner               | `delivery_type` may be either; the route carries a typed `partner` hop on `route_chain.hops[]` (the partner's `partner_id` lives on the hop); `current_account_id` set to the Shanoo controller for the operable action flow | one or more non-cancelled hops including the typed `partner` hop required by `isTransferToPartnerEligible` (via `getExpectedPartnerReceiverId`) and `isRegularPartnerOutcomeReportEligible` (via `isPartnerHolderBackedByActiveRouteHop`) | typed `partner` hop on `route_chain.hops[]`; after `transfer_to_partner`, `current_holder = { holder_type: 'partner', partner_id }` matched against the now-`active` typed partner hop | the current Shanoo controller; preserved end-to-end                                                                                                               | account → `driver` (pickup) → `partner` (handoff) → `recipient` (outcome report)                               | `report_delivered` Path B records `delivered` from `partner` to `recipient`; `current_account_id` is preserved and the partner-typed hop stays `active` for audit                                                                                                             | `applyAccountResponsibility` is a no-op for the `partner` `to_holder`, so control never moves to the regular partner. The current Shanoo controlling account is the actor for the outcome report; the regular partner does not call Shanoo's API. Anchors: `performTransferToPartnerAction`, `isTransferToPartnerEligible`, `performReportDeliveredAction`, `isRegularPartnerOutcomeReportEligible`, `isPartnerHolderBackedByActiveRouteHop`, `getExpectedPartnerReceiverId` |

### Route Mode Invariants

- `route_chain` is **explicit routing state**. It is decided at create
  time, mutated only by action orchestrators via the
  `afterProjectionWrite` hook on `recordShipmentEvent`, and never
  inferred or rewritten by `projectShipment`.
- The **regular-partner identity** is reachable through the typed
  `partner` hop on `route_chain.hops[]` (route intent) and through
  `current_holder.partner_id` after `transfer_to_partner` (custody
  truth). Neither is ever re-derived by projection; there is no top-
  level persisted `partner_id` on the shipment.
- `current_account_id` moves **only** through the projection's
  `applyAccountResponsibility` rule — i.e., when an event's
  `to_holder.holder_type === 'account'`. No other holder type moves
  control. (See § Authority Model → Current Control and § Event
  Projection Matrix → Account Responsibility Rule.)
- **Cancelled route-chain hops do not grant standing.**
  `STANDING_HOP_STATUSES = { pending, active, completed }` is the
  exact set; `cancelled` is excluded by design.
- The **regular/off-platform partner** flow and the **account-backed
  route partner** flow share lifecycle vocabulary but must never be
  collapsed. They are governed by separate predicates
  (`isTransferToPartnerEligible` /
  `isRegularPartnerOutcomeReportEligible` for the regular partner
  branch; the route-chain advance helpers and `isReportDeliveredEligible`
  for the account-backed branch) and produce different events.
- **`collection_location` is a delivery-mode/subsystem selector**, not an
  authority-granting field. It identifies a planned collection point
  (via `collection_location_id`) and toggles the projection's
  `ready_for_collection` auto-transitions; it does not by itself create
  or move account control.

## Lifecycle Flows

### Flow Subsection Format

Each flow subsection below documents:

- **Actor families** at the lifecycle level — `admin/operations` and
  `driver` paths where current code admits both. Per-action role
  eligibility tables belong to § API Surface and § Next Action
  Cascade and are deliberately not duplicated here.
- **Preconditions** — the shipment shape (route mode, status, holder)
  the flow assumes on entry.
- **Action / event sequence** — which action orchestrators run, what
  `event_type` and `to_holder` they record, and which projection
  handler advances the read model.
- **Holder / control result** — the post-step `current_holder` and
  `current_account_id` on the shipment.
- **Closure state** — the terminal status the flow reaches.

Endpoint paths, request bodies, and `next_action` cascade ordering are
NOT documented in this section; they belong to § API Surface and
§ Next Action Cascade. Cross-references below are used only when a
flow shares a predicate with another flow.

### Account Create

Applies to **logistics / operator** account creators. Customer-account
creators follow § Customer Account Create below.

Anchors: `createShipment` and `buildInitialCurrentHolder` in
[`shipments.service.create.js`](../../src/modules/shipments/shipments.service.create.js).

- The shipment record is written by `createShipment`. The lifecycle
  fields it produces:
  - `current_status: 'awaiting_pickup'` (always — the create-time
    operational status, anchored at the `current_status:
'awaiting_pickup'` write in `shipments.service.create.js` and
    pinned by `tests/shipments.create.routing.service.test.js`).
    `created` is the shipment birth / timeline event appended below,
    kept distinct from the operational pickup status. The pickup-status
    predicate is `isAwaitingPickupStatus` in
    `lifecycle/shipments.service.lifecycle.eligibility.js` — the single
    owner of that status policy across pickup eligibility, the detail
    next-action resolver, the scanner, and the direct pickup submit
    path. `applyCreated` preserves this baseline status on a recompute.
  - `current_holder` is the initial holder built by
    `buildInitialCurrentHolder` from the origin account context.
  - `current_account_id` is the controlling Shanoo account, set per
    create-time routing rules (creating logistics account by default;
    null for some create shapes — anchor: the `current_account_id`
    field of the persisted shipment).
  - `origin_account_id` is the creating account; immutable.
  - `route_chain` is `{ hops: <resolved hops or []> }` (empty for
    own-network direct shapes; carries a typed `partner` hop for
    regular/off-platform partner routing; carries `account` /
    `location` hops for network-account / own-location routing). The
    typed `partner` hop's `partner_id` is the only place a regular-
    partner identity is persisted.
- Inside the same transaction, `createShipment` appends a
  `shipment_events` row with `event_type: 'created'` and
  `confirmation_state: 'confirmed'`. The row's `to_holder` mirrors
  the initial holder.
- `applyCreated` (in
  [`events/shipments.events.projection.js`](../../src/modules/shipments/events/shipments.events.projection.js))
  preserves the baseline `current_status` and baseline
  `current_account_id` on a recompute — the create flow's chosen
  values win. `last_event_at` stays at its baseline (typically
  `null`); post-create lifecycle events stamp it.
- The full create-time payload (sender/recipient snapshots, package
  rows, label settings) is out of scope for this document; only the
  lifecycle fields above are pinned here.

#### Logistics-Origin `from_city_id`

For logistics-origin shipment create, `from_city_id` is owned by the
backend. The request may omit it; `createShipment` derives it from
`activeMembership.default_location_id.destination_id`.

- The active membership must carry `default_location_id`; the location
  must belong to the active account, be active, and have an active city
  destination.
- If the request supplies `from_city_id`, it must equal the derived
  default-location city or the service rejects with
  `shipment_from_city_id_member_default_location_mismatch`.
- `from_city_id: ""` is invalid and surfaces `from_city_id_invalid`;
  it is never treated as omitted.
- Shipment create does **not** persist or authorize through
  `from_location_id`, `origin_location_id`, or any shipment-level
  origin-location authority field. The shipment stores geography as
  `from_city_id`; membership stores location authority as
  `default_location_id`.

### Customer Account Create

Anchors: `createShipment` (customer branch) and
`resolveCustomerOriginLocationContext` in
[`shipments.service.create.js`](../../src/modules/shipments/shipments.service.create.js).

Applies when `account.account_type === 'customer'` at create time.
Lifecycle is seeded so the existing post-create action surfaces
(pickup, account/partner handoff, dispatch, report-delivered) work
on customer-origin shipments without invented customer-only
actions.

- **Origin resolver.** `resolveCustomerOriginLocationContext`
  loads the active customer account's locations and requires
  exactly one usable active location. From it the resolver derives
  `from_city_id` (location's `destination_id` of type `city`),
  `sender.company_name` (account name), `sender.phone` (location
  phone), and `sender.name` (location `contact_name` or account
  `name`). The synthesized sender is passed via
  `_customer_origin_sender` and applied inside `createShipment`.
- **Forbidden client fields.** `createShipment` rejects:
  - client-supplied `sender` →
    `shipment_sender_forbidden_for_account_origin`;
  - client-supplied `current_account_id` →
    `shipment_current_account_id_forbidden_for_account_origin`;
  - client-supplied `from_city_id` that does not equal the derived
    customer-location city →
    `shipment_from_city_id_origin_location_mismatch`.
    Setup errors surface as
    `shipment_origin_location_required` /
    `shipment_origin_location_ambiguous` /
    `shipment_origin_location_destination_invalid` /
    `shipment_origin_location_phone_required` when the customer
    account is not setup-ready.
- **Server-derived lifecycle seed.** Customer-private and
  customer-network creators both persist:
  - `current_status: 'awaiting_pickup'` (always — same single
    `createShipment` write path as logistics-origin create);
  - `current_holder` from `buildInitialCurrentHolder({
origin_account_id: activeAccountId, ... })` — `holder_type:
'account'`, `account_id: activeAccountId`;
  - `origin_account_id: activeAccountId` (immutable);
  - `current_account_id: activeAccountId` — **always** set to the
    active customer account, so post-pickup admin/operations
    actions surface and the cascade does not silently strand the
    shipment with no current controller.
- **Recipient contact refresh.** On every successful customer
  create, the resolved recipient contact is written with the
  submitted `name`, `company_name`, `external_id`, `city_id`
  (from `to_city_id`), `area`, and `address`. Phone remains the
  identity anchor; an `external_id` that resolves to a different
  active contact in the same account is rejected with
  `shipment_recipient_external_id_phone_conflict`. Logistics
  recipient resolution is **not** affected — it stays on the
  strict shipment cross-check rules.
- **Routing modes available to customer-origin shipments**: own-
  network private fleet (`fulfillment_type: 'private'`), account-
  backed network partner (linked/on-platform carrier resolves into a
  single pending typed `account` hop for the partner's
  `linked_account_id`), and regular/off-platform partner (a typed
  `partner` hop on `route_chain.hops[]`). Client-supplied top-level
  `partner_id` is rejected at create with `shipment_forbidden_field`;
  the legacy dual-shape `shipment_partner_route_chain_conflict` key
  remains at the validator for hostile payloads. Customer collection-
  location UI and customer driver per-shipment self-dispatch remain
  deferred — see § Reserved / Deferred → Customer-Account
  Lifecycle.
- **Customer carrier candidates.** Customer-origin carrier selection
  is API-owned through
  `GET /partners/customer-shipment-candidates?from_city_id=<id>&to_city_id=<id>`
  (see [`partners.md`](partners.md)). Linked partners are offered
  only when the linked logistics account can ship from the derived
  customer origin city and deliver to the selected destination city
  according to active `account_coverage` rows. Unlinked/off-platform
  partners remain available because the system cannot verify their
  coverage. `createShipment` re-checks the same linked-account
  coverage pair for customer-network creates before persisting the
  shipment. This gate does not apply to customer-private fulfillment
  or logistics-origin create.
- **Customer v1 delivery type.** Customer-origin create is fixed to
  `delivery_type: 'to_address'` in the current portal flow. The
  portal does not expose a delivery-type picker for customer create;
  carrier handoff still uses `handover_method: 'drop_off'`.

Tests pinning the customer create contract live in
[`tests/shipments.create.customer-origin-resolver.service.test.js`](../../tests/shipments.create.customer-origin-resolver.service.test.js),
[`tests/shipments.create.routing.service.test.js`](../../tests/shipments.create.routing.service.test.js),
[`tests/shipments.create.contacts-integration.service.test.js`](../../tests/shipments.create.contacts-integration.service.test.js),
and
[`tests/shipments.create.endpoint-spec.test.js`](../../tests/shipments.create.endpoint-spec.test.js).

### Own-Network To-Address

Route mode: own-network `to_address` (see § Routing Modes). Two
shipped closure paths — driver delivery run and admin/operations
current-controller closure:

```
# Driver delivery run path
awaiting_pickup → pickup → in_transit (driver custody)
        → [dispatch_to_driver hand-off OR driver-self pickup
           into the same in_transit driver-custody slot]
        → start_delivery_run (route-level batch; no live-run pickup case)
          OR active-run dispatch fanout (driver self-pickup while a live run exists)
        → out_for_delivery (one event per eligible held shipment)
        → confirm_delivery (driver, with live run)
        → delivered

# Admin/operations current-controller closure path (Path C)
awaiting_pickup → pickup → in_transit (any non-partner holder)
        → report_delivered (Path C; admin/operations)
        → delivered
```

- `pickup` (`performPickupAction` in
  [`lifecycle/shipments.service.lifecycle.actions.js`](../../src/modules/shipments/lifecycle/shipments.service.lifecycle.actions.js))
  records `event_type: 'picked_up'` with `to_holder = { holder_type:
'driver', user_id }`. `applyPickedUp` advances `current_status →
'in_transit'` and writes the driver as `current_holder`.
  `applyAccountResponsibility` is a no-op (driver `to_holder`).
  Admin/operations supply `driver_user_id` in the request body; the
  driver branch uses the authenticated user. **Active-run pickup
  fanout:** when the actor is a driver who already has a live
  delivery run for `(active account, authenticated user)` and the
  freshly-picked-up shipment satisfies
  `isStartDeliveryRunShipmentEligible`, the same orchestrator
  records an additional `out_for_delivery` event immediately after
  the `picked_up` event. The fanout uses the same predicate, the
  same payload shape, and the same `current_account_id`
  preservation as `start_delivery_run`. Admin/ops pickups never
  trigger the fanout. See § Delivery Run Subsystem.
- `dispatch_to_driver` (`performDispatchToDriverAction`) records
  `event_type: 'transferred'` with `to_holder = { holder_type:
'driver', user_id }`. By default, `applyTransferred` keeps
  `current_status: 'in_transit'` (driver custody, not OFD) and
  preserves `current_account_id` (driver `to_holder`). The action's
  primary meaning is physical custody transfer, not recipient-facing
  delivery start. Exception: when the **driver self-pickup** branch
  runs while the authenticated driver already has a live delivery
  run and the resulting shipment passes
  `isStartDeliveryRunShipmentEligible`, the orchestrator immediately
  records the standard `out_for_delivery` fanout event after the
  `transferred` event. Admin/operations dispatch never triggers
  that fanout. Re-dispatch is rejected when the shipment is already
  driver-held; driver-to-driver custody movement is
  `take_custody` (scanner-only).
- `start_delivery_run` (`performStartDeliveryRunAction`) is a
  **route-level driver action** that creates / reuses one active
  delivery run for the authenticated driver in the active account
  and records one `out_for_delivery` event per eligible held
  shipment. Eligibility (`isStartDeliveryRunShipmentEligible`):
  `current_status === 'in_transit'`, `delivery_type ===
'to_address'`, current holder is the authenticated driver, no
  pending downstream account hop, no partner-handoff shape, no
  collection-location collection state. Ineligible held shipments stay
  `in_transit` and surface in the per-shipment result list as
  `skipped`. See § Delivery Run Subsystem.
- `confirm_delivery` (`performConfirmDeliveryAction`) records
  `event_type: 'delivered'` with `to_holder = { holder_type:
'recipient' }`. `applyDelivered` advances `current_status →
'delivered'`. `applyDelivered` deliberately skips
  `applyAccountResponsibility`, so `current_account_id` is
  preserved. Confirmation derivation always returns `'reported'`
  for `delivered` events (see § Confirmation State Derivation). The
  driver branch additionally requires a **live, non-expired**
  delivery run for `(active account, authenticated user)` — the
  orchestrator surfaces `shipment_confirm_delivery_run_required`
  (no row) or `shipment_confirm_delivery_run_expired`
  (`expires_at <= now`) when that gate fails. See § Delivery Run
  Subsystem.
- `report_delivered` Path C
  (`isCurrentControllerReportDeliveredEligible`) lets admin/
  operations close a to-address shipment they currently control
  from `in_transit` or `out_for_delivery`, without forcing a fake
  driver delivery step. See § Lifecycle Flows → Current-Controller
  report_delivered (Path C).
- Non-mutation invariants for the entire Shanoo-operated flow:
  `route_chain` stays empty and `current_account_id` remains the
  operating Shanoo account.

### Own-Network Collection-Location

Route mode: own-network `collection_location` (see § Routing Modes).
Path:

```
awaiting_pickup → pickup → in_transit → transfer_to_location
        → ready_for_collection → confirm_collection → delivered
```

- `delivery_type === 'collection_location'` and `collection_location_id` is
  set at create time.
- `pickup` records `event_type: 'picked_up'` to a driver
  `to_holder`; `applyPickedUp` advances to `in_transit`.
- `transfer_to_location` (`performTransferToLocationAction`) submits
  an empty body. The orchestrator derives the target from
  `shipment.collection_location_id` and records `event_type:
'transferred'` with `to_holder = { holder_type: 'location',
location_id: <derived> }`. `applyTransferred`'s collection_location
  location-holder branch (see § Event Projection Matrix) advances
  `current_status → 'ready_for_collection'` because the `to_holder`'s
  location id matches `shipment.collection_location_id`. The location
  holder is non-account, so `current_account_id` is preserved.
- `transfer_to_location` carries an action-local
  `confirmationStateOverride`: `driver` actors record `'reported'`;
  `admin/operations` actors record `'confirmed'` only when the
  active member's `default_location_id` matches the derived target.
  This override is the only reason `transfer_to_location` does not
  rely on the generic `deriveConfirmationState` path; the wider
  derivation rule is unchanged.
- `confirm_collection` (`performConfirmCollectionAction`) records
  `event_type: 'delivered'` with `to_holder = { holder_type:
'recipient' }`. `applyDelivered` advances `current_status →
'delivered'`. Confirmation derivation returns `'reported'`.
  `current_account_id` is preserved.
- `ready_for_collection` is the single persisted collection status;
  its user-facing label is backend-resolved through `messageKeys`
  (see § DisplayValue Response Contract and § Vocabulary → Statuses).
- Non-mutation invariants: `route_chain` stays empty and
  `current_account_id` is preserved through the location and
  recipient holders.

### Account-Backed Single-Hop Handoff

Route mode: account-backed network partner, single-hop. Path:

```
awaiting_pickup → pickup → in_transit → transfer_to_account → in_transit
        → receive_from_account (confirms accepted custody)
        → … (per delivery_type closure: confirm_delivery
              for to_address; confirm_collection for collection_location
              after final-hop auto-transition to ready_for_collection)
```

- `transfer_to_account` (`performTransferToAccountAction`) records
  `event_type: 'transferred'` with `to_holder = { holder_type:
'account', account_id: <expected receiver> }` where the receiver
  is the first non-cancelled `pending` hop returned by
  `getExpectedRouteReceiverAccountId`. `applyAccountResponsibility`
  moves `current_account_id` to the receiving hop's account because
  the `to_holder` is an `account` holder. The orchestrator passes an
  `afterProjectionWrite` hook that calls `applyTransferToAccountAdvance`
  on the route-chain inside the same transaction: receiver hop
  `pending → active`, prior `active` hop (if any) `→ completed`.
  Confirmation derivation returns `'reported'` because the actor
  (the sending controller) is not the receiving-side party.
- `receive_from_account` (`performReceiveFromAccountAction`) records
  `event_type: 'transferred'` with `to_holder = { holder_type:
'account', account_id: <active account> }`. The orchestrator's
  `afterProjectionWrite` hook calls `applyReceiveFromAccountAdvance`,
  which stamps `received_at` on the matching `active` hop.
  Confirmation derivation returns `'confirmed'` because the active
  account matches `to_holder.account_id`.
- For `delivery_type === 'collection_location'` with a single hop, the
  `transferred` event into the final non-cancelled hop fires the
  collection_location final-account-hop auto-transition in
  `applyTransferred` (see § Event Projection Matrix), advancing
  status to `'ready_for_collection'`. Both reported (`transfer_to_account`)
  and confirmed (`receive_from_account`) shapes fire this rule.
- Closure uses the receiving account's `confirm_delivery`
  (`to_address`) or `confirm_collection` (`collection_location`) — the
  same own-network terminal actions documented above. Their
  preconditions require the active account to be the current
  controller, which the receiving account becomes after
  `transfer_to_account` lands.
- Standing vs. current-control distinction: every non-cancelled hop's
  account has `hasShipmentStanding` (visibility), but only
  `current_account_id` has current-control authority. Completed hops
  retain visibility but cannot perform current-control actions.

### Account-Backed Multi-Hop Handoff

Route mode: account-backed network partner, multi-hop. Generalizes
the single-hop flow to a chain of up to `SHIPMENT_ROUTE_CHAIN_MAX_HOPS = 4`
hops.

- The chain progresses **one hop at a time** through paired
  `transfer_to_account` / `receive_from_account` actions. The
  `pending` hop nearest to the front of the chain (smallest stable
  `index` among non-cancelled `pending` hops) is the expected
  receiver returned by `getExpectedRouteReceiverAccountId`.
- After each pair: the prior `active` hop becomes `completed`, the
  next hop becomes `active`, `current_account_id` moves through
  projection's `applyAccountResponsibility`, and `received_at` is
  stamped on the now-`active` hop by the `afterProjectionWrite` hook
  on `receive_from_account`.
- **Completed hops keep standing** but no current-control authority
  (see § Authority Model). They retain visibility through
  `hasShipmentStanding` because their status is in
  `STANDING_HOP_STATUSES`.
- **Cancelled hops grant no standing.** They are skipped by every
  standing/control predicate.
- Final-hop closure for `to_address` is the receiving account's
  `confirm_delivery`. Final-hop closure for `collection_location` is
  `confirm_collection` after the projection auto-transitions to
  `ready_for_collection`.
- Prior accepted custodians retain limited reporting authority via
  the **report_handover** and **report_delivered Path A** escape
  hatches documented below. The detailed eligibility predicates
  (`isReportDeliveredEligible`, `findReportHandoverDownstreamTarget`)
  belong to § Next Action Cascade; this section pins only the
  flow-level role.
- `route_chain` is mutated by the action orchestrators via the
  `afterProjectionWrite` hook, never by `projectShipment` itself.

### Linked / On-Platform Carrier Selection

Linked / on-platform carrier selection is not a separate route mode.
A customer picks a carrier whose `partner` record has
`linked_account_id` set; the create boundary resolves the selection
into the account-backed route-chain flow:

- `partner.linked_account_id` becomes `route_chain.hops[0].account_id`
  with `status: 'pending'`. The persisted hop is account-shaped; the
  selected partner record is the source, not the persisted reference.
- From that point on, the shipment behaves as the account-backed
  network partner route mode (single-hop or multi-hop as applicable).
  Authority, standing, holder transitions, route-chain advance, and
  closure path are all the account-backed contract.
- Any client-supplied top-level `partner_id` payload is rejected at
  create with `shipment_forbidden_field`. The legacy dual-shape
  error key `shipment_partner_route_chain_conflict` remains at the
  validator for hostile payloads.
- If product wants to render the local-partner alias the customer
  originally selected, that lives in non-lifecycle metadata; it is
  not a top-level shipment field and is not part of the lifecycle
  contract.

### Prior-Custodian report_handover

Anchors: `performReportHandoverAction` and
`applyReportHandoverAdvance`; eligibility predicate
`isReportHandoverEligible`; downstream target
`findReportHandoverDownstreamTarget`.

- This flow exists **inside the account-backed route-chain family**.
  It does not apply to own-network or regular/off-platform partner
  shipments and must not be confused with the regular partner flow.
- Trigger condition (flow level): a prior accepted custodian (the
  origin account, or any non-cancelled hop with `received_at` set)
  observes that a downstream receiver has not confirmed and a
  pending hop strictly after the active-unresolved hop still
  exists. The prior custodian advances the chain past the stuck
  receiver.
- Recorded event: `event_type: 'transferred'` with `to_holder =
{ holder_type: 'account', account_id: <next pending hop strictly
after the active-unresolved hop, by stable hop.index> }`. The
  downstream target is computed by the shared
  `findReportHandoverDownstreamTarget` helper so the recorded event
  and the activated hop cannot disagree.
- `afterProjectionWrite` hook applies `applyReportHandoverAdvance`:
  the active-unresolved hop transitions `active → completed` with
  `received_at` **intentionally left null** (audit evidence that the
  account never accepted custody is preserved); the next pending hop
  transitions `pending → active`. Status remains `'in_transit'`.
- Confirmation derivation returns `'reported'` because the active
  actor (the prior custodian) is not the receiving-side party of the
  recorded transfer.
- The detailed eligibility predicate, the precise role gates, and
  the action endpoint belong to § Next Action Cascade and § API
  Surface.

### Prior-Custodian report_delivered Path A

Anchors: `performReportDeliveredAction` and `isReportDeliveredEligible`.

- This flow also exists **inside the account-backed route-chain
  family**. It is a final-only escape hatch and does not apply to
  the regular/off-platform partner branch.
- Trigger condition (flow level): a prior accepted custodian observes
  that the route is exhausted (no pending downstream hop remains)
  and that the active receiver never confirmed. The prior custodian
  closes the shipment by reporting delivery.
- Recorded event: `event_type: 'delivered'` with `to_holder =
{ holder_type: 'recipient' }`. `applyDelivered` advances
  `current_status → 'delivered'` and writes the recipient holder.
  `applyAccountResponsibility` is intentionally not called (recipient
  is non-account); `current_account_id` is preserved. The
  orchestrator does **not** mutate `route_chain` and does **not**
  stamp `received_at` — the receiver's outstanding receipt cleanup
  data (`active` hop with `received_at: null`) is preserved.
- Confirmation derivation returns `'reported'` (delivered always
  derives reported).
- Path A predicate (`isReportDeliveredEligible`) requires the active
  account to be a prior accepted custodian and the route to be
  exhausted. The precise predicate, including the
  `!isCurrentControllingAccount` clause that keeps Path A disjoint
  from the regular-partner Path B, belongs to § Next Action Cascade.
- This is **not** the regular partner outcome report. The two
  branches share the action key and endpoint but are governed by
  structurally disjoint predicates and apply to different route
  modes.

### Regular Partner Handoff

Route mode: regular/off-platform partner. Path (handoff portion):

```
awaiting_pickup → pickup → in_transit → transfer_to_partner
        → in_transit (current_holder = partner)
```

- The shipment carries a typed `partner` hop on
  `route_chain.hops[]` (created from a service-route template at
  create time). `isTransferToPartnerEligible` requires the next
  pending non-cancelled hop overall to be a typed `partner` hop —
  `getExpectedPartnerReceiverId` returns the partner id only in that
  shape; an earlier pending account or location hop suppresses the
  partner handoff until the chain reaches the partner hop.
- The operable action flow also requires `current_account_id` to be
  set to the current Shanoo controller; the partner reference never
  creates that controller on its own.
- `transfer_to_partner` (`performTransferToPartnerAction`) records
  `event_type: 'transferred'` with `to_holder = { holder_type:
'partner', partner_id }`. `applyTransferred` keeps
  `current_status: 'in_transit'` (the collection_location auto-transition
  branches require an `account` or `location` `to_holder` — see
  § Event Projection Matrix). `current_holder` becomes the partner.
  `applyAccountResponsibility` is a no-op for the `partner` `to_holder`,
  so `current_account_id` is preserved.
- The regular partner does not become a Shanoo actor. The partner
  organization has no `hasShipmentStanding` membership (see § Authority
  Model → Partner References) and cannot call Shanoo's API.
- After the handoff, the Shanoo driver who carried the parcel is no
  longer the current holder; the partner is. Per-action driver
  eligibility for any subsequent step belongs to § Next Action
  Cascade.

### Regular Partner Outcome Report

Continues the regular partner flow. Path (closure portion):

```
in_transit (current_holder = partner) → report_delivered Path B
        → delivered (current_holder = recipient)
```

- The actor is the **current Shanoo controlling admin/operations**
  account. The regular partner does not call Shanoo's API.
- `report_delivered` (`performReportDeliveredAction`) accepts either
  the prior-custodian Path A predicate or the regular-partner Path B
  predicate (`isRegularPartnerOutcomeReportEligible`). For this
  flow the Path B predicate fires: it requires
  `current_holder.holder_type === 'partner'`,
  `current_holder.partner_id` matched against an `active` typed
  `partner` hop on `route_chain.hops[]` (`isPartnerHolderBackedByActiveRouteHop`),
  `current_status === 'in_transit'`, and the active account is the
  current controller. The full predicate body and the rule that the
  two paths share the not-eligible error key belong to § Next Action
  Cascade.
- Recorded event: `event_type: 'delivered'` with `from_holder =
{ holder_type: 'partner', partner_id }` and `to_holder =
{ holder_type: 'recipient' }`. `applyDelivered` advances
  `current_status → 'delivered'` and writes the recipient holder.
  `applyAccountResponsibility` is not called; `current_account_id`
  is preserved.
- Non-mutation invariants: the off-platform partner shape is
  preserved (the typed `partner` hop stays `active` for audit;
  `current_holder.partner_id` is unchanged); `current_account_id`
  stays unchanged.
- Confirmation derivation returns `'reported'` (delivered always
  derives reported).
- This action is the **regular partner outcome report** in the
  canonical vocabulary. The contract intentionally avoids
  "terminal"/"final" language for this branch because the action is
  scope-limited to the regular partner outcome — it is not a generic
  closure surface and reusing closure-style wording would blur its
  scope against the prior-custodian Path A escape hatch documented
  above.

### dispatch_to_driver

Anchor: `performDispatchToDriverAction`.

- Flow-level meaning: the current controlling account hands physical
  custody to a driver. By default, this is custody-only and the
  shipment stays `in_transit`; recipient-facing
  `out_for_delivery` is owned by `start_delivery_run`. Exception:
  driver self-pickup while the authenticated driver already has a
  live delivery run immediately triggers the same `out_for_delivery`
  fanout used by active-run pickup (see § Delivery Run Subsystem).
- Recorded event: `event_type: 'transferred'` with `to_holder =
{ holder_type: 'driver', user_id }`. `applyTransferred` keeps
  `current_status: 'in_transit'` (driver custody is non-account, so
  the collection-location auto-transition does not fire and the
  `PRESERVE_ON_TRANSFERRED` set does not apply because the prior
  status was already `in_transit`). `current_holder` becomes the
  dispatched driver. `applyAccountResponsibility` is a no-op for
  the driver `to_holder`, so `current_account_id` is preserved.
- `route_chain` is not mutated by this action (no
  `afterProjectionWrite` hook).
- Confirmation derivation: a driver picking up custody for
  themselves derives `'confirmed'` (the authenticated user matches
  `to_holder.user_id`); admin/operations dispatching another driver
  derive `'reported'`. See § Confirmation State Derivation.
- Re-dispatch is rejected when `current_holder.holder_type ===
'driver'`. Driver-to-driver custody movement is `take_custody`,
  not `dispatch_to_driver`.
- Driver branch is the **no-reliance** path: a driver who belongs
  to the current controlling account can pick up custody even when
  the active route-chain hop's `received_at` is null. The driver's
  authority is their active driver role, not a stamped receipt.
  Admin/operations dispatch requires accepted custody on the active
  hop (when one exists).
- Role-aware label (emitted by the cascade resolver, never by the
  client): admin/ops resolves `messageKeys.shipmentAction.dispatchToDriver`;
  driver self-pickup resolves through the shared dictionary —
  `messageKeys.shipmentAction.driverPickupForDelivery` for
  `to_address` shipments without a `collection_location_id`,
  otherwise `messageKeys.shipmentAction.driverPickupForDropoff`. Both
  detail `next_action` and the scanner `dispatch_to_driver` envelope
  share one helper (`resolveDriverPickupLabelKey`) and call
  `mapReadableMessage(key, locale)` so the wire label is localized in
  the same dictionary that backs every other backend-owned action
  label (Translation Ownership Law §2).
- **Active-run dispatch fanout** (driver self-pickup branch only):
  after recording `transferred`, if the authenticated driver has a
  live `(active account, driver_user_id)` delivery run AND the
  resulting shipment shape satisfies
  `isStartDeliveryRunShipmentEligible`, the orchestrator records
  `out_for_delivery` immediately. This closes the gap where a
  driver who already had a live run could self-claim a `to_address`
  final-mile shipment but find no `confirm_delivery` exposed (status
  was still `in_transit`) and a hidden Start Delivery Run card. The
  fanout mirrors `performPickupAction`'s active-run pickup fanout
  exactly: same predicate, same event payload, same
  `current_account_id` preservation. Admin/operations dispatch never
  enters this branch because admin/ops do not carry their own
  delivery runs.

### start_delivery_run

Anchors: `performStartDeliveryRunAction`, `ensureActiveDeliveryRun`,
`isLiveDeliveryRun` in
[`lifecycle/shipments.service.lifecycle.delivery_runs.js`](../../src/modules/shipments/lifecycle/shipments.service.lifecycle.delivery_runs.js);
`isStartDeliveryRunShipmentEligible` in
[`lifecycle/shipments.service.lifecycle.eligibility.js`](../../src/modules/shipments/lifecycle/shipments.service.lifecycle.eligibility.js);
`delivery_runs` model in
[`src/modules/delivery_runs/`](../../src/modules/delivery_runs/).

- Flow-level meaning: the **route-level** driver action that
  transitions every eligible held delivery shipment from
  `in_transit` (driver custody) to `out_for_delivery`
  (recipient-facing delivery) as a single batch, and ensures one
  active `delivery_runs` row exists for the authenticated driver
  in the active account.
- This is **not** a per-shipment detail action and the action
  endpoint accepts no shipment id. The action is invoked from the
  driver workspace / route bag, not from `ShipmentDetailView`.
- Recorded events: one `event_type: 'out_for_delivery'` per
  eligible shipment, `to_holder = { holder_type: 'driver', user_id:
<authenticated driver> }`. `applyOutForDelivery` advances each
  eligible shipment's `current_status → 'out_for_delivery'`.
  Driver `to_holder` is non-account, so `current_account_id` is
  preserved per shipment.
- Eligibility per held shipment
  (`isStartDeliveryRunShipmentEligible`): authenticated user has
  an active driver role on the active account, shipment is
  `in_transit`, `delivery_type === 'to_address'`, current holder
  is the authenticated driver, no pending downstream account hop,
  no partner-handoff shape, no collection-location collection state.
  Ineligible held shipments stay `in_transit` and surface in the
  per-shipment result list as `skipped` with a typed reason.
- Run management: `ensureActiveDeliveryRun` returns or creates one
  active run for `(active account, authenticated user)`. A shipment
  must not be confirmable solely because its status is
  `'out_for_delivery'`; the authenticated driver must also have a
  live, non-expired run in the active account and hold the
  shipment. See § Delivery Run Subsystem.
- `route_chain` is not mutated.
- Confirmation derivation: driver-as-self → `'confirmed'` per the
  generic rule.

### take_custody

Anchor: `performTakeCustodyAction` and
`resolveScannerTakeCustodyAction`.

- Flow-level meaning: a different active driver in the same
  controlling account takes physical custody of a shipment from the
  prior holder driver. Scanner-only — the cascade does not surface
  this action on shipment detail or in workspace tasks.
- Eligibility is proven in two parts:
  - `isTakeCustodyEligible` accepts the structural shape: status is
    `in_transit` or `out_for_delivery`; active account is the
    current controlling account; current holder is another driver
    (not self); scanning user has an active driver role on the
    controlling account.
  - A **post-custody eligibility check** in the scanner re-runs the
    direct cascade against an **in-memory post-custody shipment
    copy** whose `current_holder` is the scanning driver. The action
    only surfaces when the **post-custody direct scanner action** is
    one of the four approved follow-ups (`confirm_delivery`,
    `transfer_to_location`, `transfer_to_account`,
    `transfer_to_partner`). Anything else fails closed.
- Dynamic label is selected by the post-custody direct scanner
  action and resolved through the shared dictionary:
  - `confirm_delivery` → `messageKeys.shipmentAction.takeCustodyDelivery`
    (English: _Take Over Delivery_).
  - `transfer_to_location` → `messageKeys.shipmentAction.takeCustodyDropoff`
    (English: _Take Over Drop-off_).
  - `transfer_to_account` and `transfer_to_partner` →
    `messageKeys.shipmentAction.takeCustodyHandover`
    (English: _Take Over Handover_).
    The wire action `key` is always `take_custody` — the label change
    is for the user, not for clients to branch on.
- Recorded event: `event_type: 'transferred'` with `to_holder =
{ holder_type: 'driver', user_id: <new driver> }`. `applyTransferred`
  preserves `current_status` (`out_for_delivery` via
  `PRESERVE_ON_TRANSFERRED`; `in_transit` via the base case).
  `current_holder` becomes the new driver; `current_account_id`
  is preserved (driver `to_holder` is non-account).
- The submit records **only** the `transferred` event. It does not
  execute the post-custody follow-up action; the scanner rescans to
  resolve the next step.
- `route_chain` is not mutated; no `afterProjectionWrite` hook.
- `take_custody` does not require an active delivery run. The
  confirm-delivery run gate stays on `performConfirmDeliveryAction`'s
  driver branch; the new holder still needs a live, non-expired
  delivery run before confirming delivery.
- Confirmation derivation: driver-as-self → `'confirmed'`.

### origin_last_mile_handoff

Anchor: `performOriginLastMileHandoffAction` and
`resolveScannerOriginLastMileHandoffAction`; route-chain helper in
[`route_chain/shipments.route_chain.custody.js`](../../src/modules/shipments/route_chain/shipments.route_chain.custody.js).

- Flow-level meaning: the shipment's origin account reclaims
  final-mile custody through a scanner-only driver action. Used
  when a customer or downstream partner returns the parcel to the
  origin for last-mile delivery. Scanner-only — not a portal admin
  override.
- Recorded event: `event_type: 'transferred'` with `to_holder =
{ holder_type: 'driver', user_id: <origin-account driver> }`.
  `applyTransferred` keeps `current_status` unchanged when the
  prior status is in `PRESERVE_ON_TRANSFERRED` (so an OFD shipment
  stays OFD; an in-transit shipment stays in-transit).
- **Account control snaps to origin.** Unlike the other
  driver-`to_holder` actions, the orchestrator's action-local rule
  moves `current_account_id` to `origin_account_id`. The pure
  helper in `route_chain/shipments.route_chain.custody.js` enumerates the safe
  v1 reclaim rule and is the single authority on which route-chain
  shapes are admitted; route-chain responsibility is handled
  explicitly, not silently.
- Route-chain reclaim is intentionally narrow. The v1 safe shapes
  are: empty `route_chain.hops`, completed/cancelled-only hops, or
  a previous controller `active` hop whose `received_at` is set and
  that has no pending downstream hop. In the third shape,
  `applyOriginReclaimRouteChain` completes that active hop while
  preserving `received_at` for audit.
- Deferred / rejected route-chain shapes include pending downstream
  hops and any `active` hop whose `received_at` is null, including
  malformed active-unresolved hops on another account. Cancel-with-
  reason, supersede, and revoke-standing semantics are not designed
  in v1, so the action fails closed instead of silently rewriting
  route responsibility.
- Eligibility: shipment is `to_address` and status is
  `'in_transit'` or `'out_for_delivery'`; authenticated user has
  an active driver role on `origin_account_id`; active account is
  the origin account; current holder is not already the same
  driver.
- The action is mutually exclusive with same-account driver
  substitution. When `current_account_id === origin_account_id`,
  normal current-controller surfaces apply; driver-to-driver
  custody inside that account is `take_custody`.
- Origin reclaim itself does not require a live delivery run. Once
  custody returns to the origin driver, that driver still needs the
  normal live run gate before `confirm_delivery` can submit.
- Confirmation derivation: driver-as-self → `'confirmed'`.

### Current-Controller report_delivered (Path C)

Anchor: `isCurrentControllerReportDeliveredEligible` and
`performReportDeliveredAction` (Path C branch).

- Flow-level meaning: admin/operations on the current controlling
  account close a `to_address` shipment they currently control
  without forcing a fake driver `out_for_delivery` step. Useful
  when admin/operations see operational truth that delivery
  happened but the driver delivery-run flow did not produce the
  closing event.
- Recorded event: `event_type: 'delivered'` with `to_holder =
{ holder_type: 'recipient' }`. `applyDelivered` advances
  `current_status → 'delivered'`. `applyAccountResponsibility` is
  not called (recipient is non-account); `current_account_id` is
  preserved.
- Confirmation derivation always returns `'reported'` for
  `delivered` events.
- Eligibility (`isCurrentControllerReportDeliveredEligible`):
  status ∈ `{ in_transit, out_for_delivery }`; active account IS
  current controller; `delivery_type === 'to_address'`;
  `current_holder.holder_type !== 'partner'`; route-chain
  responsibility is compatible with current-controller closure.
  Disjoint from Path A (opposite `isCurrentControllingAccount`)
  and Path B (opposite `current_holder` partner shape) — see
  § Next Action Cascade → `report_delivered` Path A vs Path B
  vs Path C.
- `route_chain` is not mutated.

### transfer_to_location

Anchor: `performTransferToLocationAction`. Used inside the
own-network `collection_location` flow.

- Body must be empty; the orchestrator derives the receiving location
  from the next typed `location` route-chain hop via
  `getExpectedLocationReceiver` (`shipment.collection_location_id` is
  the recipient-collection field, not a routing source).
  Defense-in-depth verifies the derived location exists, is active, and
  its `account_id` equals the route hop's `account_id`.
- Recorded event: `event_type: 'transferred'` with `to_holder =
{ holder_type: 'location', location_id: <derived> }`.
  `applyTransferred`'s collection_location location-holder branch
  advances `current_status → 'ready_for_collection'` when the `to_holder`'s
  location id matches `shipment.collection_location_id`. Location is a
  non-account holder; `current_account_id` is preserved.
- Confirmation derivation override: driver actors record
  `'reported'`; admin/operations actors record `'confirmed'` only
  when their active membership's `default_location_id` matches the
  derived target location. This is the only action that overrides
  the generic `deriveConfirmationState` path; the wider derivation
  rule (§ Confirmation State Derivation) is unchanged for every other
  action.
- `route_chain` is not mutated.

### confirm_delivery

Anchor: `performConfirmDeliveryAction`.

- Closes the own-network `to_address` flow.
- Recorded event: `event_type: 'delivered'` with `to_holder =
{ holder_type: 'recipient' }`. `applyDelivered` advances
  `current_status → 'delivered'`. `current_account_id` is preserved
  (recipient is non-account).
- Confirmation derivation returns `'reported'` (delivered always
  derives reported).
- `route_chain` is not mutated.

### confirm_collection

Anchor: `performConfirmCollectionAction`.

- Closes the own-network `collection_location` flow once the shipment
  has reached `'ready_for_collection'`.
- Recorded event: `event_type: 'delivered'` with `to_holder =
{ holder_type: 'recipient' }`. `applyDelivered` advances
  `current_status → 'delivered'`. `current_account_id` is preserved.
- Confirmation derivation returns `'reported'` (delivered always
  derives reported).
- `route_chain` is not mutated.

## API Surface

The shipment lifecycle exposes two HTTP surfaces:

- **The action endpoints** (`POST /shipments/:id/actions/*`) — the
  client-facing, business-action-named surface that
  `ShipmentDetailView` and the scanner submit to. Each action
  endpoint enforces an action-specific eligibility predicate and
  builds the event payload server-side.
- **The raw event command** (`POST /shipments/:id/events`) — an
  operator-admin recording surface for inserting individual events
  by hand. Not the client lifecycle path.

This section pins the contract for each. Per-action role/state
eligibility narrative lives below in § Next Action Cascade; this
section documents what the wire layer accepts and what each handler
records.

### Raw Event Command — `POST /shipments/:id/events`

Anchor: route in
[`shipments.routes.js`](../../src/modules/shipments/shipments.routes.js)
gated by `requireAccountTypes(['operator'])` +
`requireAccountRoles(['admin'])`; validator
`recordShipmentEventValidation` in
[`shipments.validation.js`](../../src/modules/shipments/shipments.validation.js);
service entry `recordShipmentEvent` in
[`lifecycle/shipments.service.lifecycle.events.js`](../../src/modules/shipments/lifecycle/shipments.service.lifecycle.events.js)
(re-exported through the facade `shipments.service.js`).

- **Surface scope.** Operator-account admins only at the route gate.
  Client-facing flows do **not** use this endpoint — they go
  through the action endpoints below, which enforce action-specific
  current-control / expected-receiver / driver-actor predicates
  before delegating to `recordShipmentEvent`.
- **Accepted event types.** The validator restricts `event_type` to
  the four happy-path types via `PHASE_2A_EVENT_TYPES` (the constant
  is the runtime allowlist; see `needs_cleanup.md` for the rename
  intent): `picked_up`, `transferred`, `out_for_delivery`,
  `delivered`. Other types in the wider `SHIPMENT_EVENT_TYPES` enum
  are rejected at the wire.
- **Accepted confirmation states.** Client-supplied
  `confirmation_state` is restricted to `PHASE_2A_CONFIRMATION_STATES =
{ 'reported', 'confirmed' }` and is **advisory only** —
  raw event command callers cannot force the persisted value. Without
  a trusted service-only override, `recordShipmentEvent` calls
  `deriveConfirmationState` and persists the derived value. Deferred
  values (`rejected`, `corrected`, `disputed`) are rejected by the
  validator.
- **Holder snapshot allowlists.** Both the wire validator
  (`validateHolderShape`) and the service-level
  (`defensiveValidateHolder`) enforce the per-holder-type reference
  allowlist documented in § Confirmation State Derivation →
  Validation Boundary. A client cannot smuggle a
  `to_holder.account_id` onto a non-account holder; sender/recipient
  holders cannot carry operational refs.
- **Top-level command-field allowlist.** Body fields are restricted
  to `{ event_type, confirmation_state, from_holder, to_holder,
corrects_event_id }`. Any other field returns
  `validation.shipment_event_field_not_allowed`.
- **Projection effect.** On accepted append, `recordShipmentEvent`
  immediately re-projects the shipment by calling `projectShipment`
  over the full event history and persists the four projection
  fields (`current_status`, `current_holder`, `current_account_id`,
  `last_event_at`) inside the same transaction as the event row.
- **Why client-facing flows must not use this endpoint.** Raw event
  recording skips the action-layer eligibility predicates (current
  control, expected receiver, driver actor, accepted custody, etc.)
  that protect the lifecycle from impossible transitions. The
  `next_action` cascade and the action endpoints are the contract
  the rest of the system relies on. Construction of `from_holder` /
  `to_holder` snapshots is the action layer's responsibility;
  portal/mobile clients never build holder snapshots.

### Action Endpoints

All action endpoints share these wire-layer rules unless an action's
row says otherwise:

- HTTP method: `POST`.
- Path prefix: `/shipments/:id/actions/<business-action-name>`.
- Authentication: `authMiddleware` + `requireAccountContext`.
- Role gate: enforced by `requireAccountRoles(...)` at the route
  layer; the orchestrator re-checks role and predicate.
- Most empty-body actions use the `accountCustodyActionValidation`
  validator, which rejects any body field with
  `validation.shipment_action_field_not_allowed`. Driver-select
  actions use `pickupActionValidation` /
  `dispatchToDriverActionValidation`, which validate an optional
  `driver_user_id` (Mongo ObjectId). Their controllers pass only that
  field into the service; unrelated fields are not part of the action
  contract and are ignored rather than explicitly rejected today.
  `transferToLocationActionValidation` rejects any field including
  `location_id`.
- All action orchestrators delegate to `recordShipmentEvent` — they
  build `from_holder` / `to_holder` server-side and rely on the
  central derivation/projection path for the recorded event.

#### Action Endpoint Matrix

| Action key                                                   | Endpoint                                                                                    | Roles allowed (route layer) | Request body                                                                                                                                         | `event_type` recorded                                                                            | `to_holder` shape                                                                                                                                                                                         | Confirmation derivation                                                                                                                                                                                                     | `route_chain` mutation                                                                                                                                                                                             | `current_account_id` mutation                                                                                                                                                                                       | Eligibility predicate / orchestrator                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         | Test pin                                                                                                                                                                                |
| ------------------------------------------------------------ | ------------------------------------------------------------------------------------------- | --------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `pickup`                                                     | `POST /shipments/:id/actions/pickup`                                                        | admin, operations, driver   | admin/ops: `{ driver_user_id }` (required Mongo id); driver: omit `driver_user_id` or, if supplied, it is ignored and the authenticated user is used | `picked_up`                                                                                      | `{ holder_type: 'driver', user_id }`                                                                                                                                                                      | per generic rule: driver-as-self → `confirmed`; admin/ops recording pickup for another driver → `reported`                                                                                                                  | none                                                                                                                                                                                                               | none (driver `to_holder` is non-account)                                                                                                                                                                            | `resolvePickupFromSenderControllingAccount` (precondition); orchestrator `performPickupAction`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               | `tests/shipments.actions.pickup.endpoint-spec.test.js`, `tests/shipments.actions.pickup.service.test.js`, `tests/shipments.actions.pickup.route-integration.test.js`                    |
| `transfer_to_account`                                        | `POST /shipments/:id/actions/transfer-to-account`                                           | admin, operations, driver   | `{}` (any field rejected)                                                                                                                            | `transferred`                                                                                    | `{ holder_type: 'account', account_id: <expected receiver> }` (server-derived from `getExpectedRouteReceiverAccountId`)                                                                                   | per generic rule: actor (sending controller) is not receiver → `reported`                                                                                                                                                   | **mutates** — `applyTransferToAccountAdvance` via `afterProjectionWrite`: receiver hop `pending → active`, prior `active` → `completed`                                                                            | **moves** to receiver hop's account (account `to_holder`)                                                                                                                                                           | `isTransferToAccountEligible`; orchestrator `performTransferToAccountAction` (driver branch additionally requires `current_holder.user_id` matches authenticated user AND active driver role on the controlling account; resolver-side parity via `resolveScannerTransferToAccountAction`)                                                                                                                                                                                                                                                                                                                   | `tests/shipments.actions.account-custody.service.test.js`, `tests/shipments.actions.account-custody.endpoint-spec.test.js`, `tests/shipments.scan-track-action-parity.contract.test.js` |
| `receive_from_account`                                       | `POST /shipments/:id/actions/receive-from-account`                                          | admin, operations           | `{}`                                                                                                                                                 | `transferred`                                                                                    | `{ holder_type: 'account', account_id: <active account> }` (action service overrides `from_holder` to a self-account snapshot when `current_holder` is non-account, e.g., post-Path-A `recipient`)        | per generic rule: active account matches receiving `account_id` → `confirmed`                                                                                                                                               | **mutates** — `applyReceiveFromAccountAdvance` stamps `received_at` on matching `active` hop (Path A) or activates first pending and stamps `received_at` (Path B)                                                 | **may move** to active account when Path B activates a pending hop; preserved otherwise (active hop already aligned)                                                                                                | `isReceiveFromAccountEligible` (Path A and Path B inside the predicate); orchestrator `performReceiveFromAccountAction`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      | `tests/shipments.actions.account-custody.service.test.js`, `tests/shipments.actions.account-custody.endpoint-spec.test.js`                                                              |
| `report_handover`                                            | `POST /shipments/:id/actions/report-handover`                                               | admin, operations           | `{}`                                                                                                                                                 | `transferred`                                                                                    | `{ holder_type: 'account', account_id: <next pending hop strictly after active-unresolved hop> }` (server-derived from `findReportHandoverDownstreamTarget`)                                              | per generic rule: actor (prior custodian) is not receiver → `reported`                                                                                                                                                      | **mutates** — `applyReportHandoverAdvance` via `afterProjectionWrite`: active-unresolved hop `active → completed` with `received_at` left **null** (audit evidence preserved); next pending hop `pending → active` | **moves** to next pending hop's account                                                                                                                                                                             | `isReportHandoverEligible`; orchestrator `performReportHandoverAction`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       | `tests/shipments.actions.report-handover.service.test.js`, `tests/shipments.actions.report-handover.endpoint-spec.test.js`                                                              |
| `report_delivered` (Path A — escape hatch)                   | `POST /shipments/:id/actions/report-delivered`                                              | admin, operations           | `{}`                                                                                                                                                 | `delivered`                                                                                      | `{ holder_type: 'recipient' }`                                                                                                                                                                            | always `reported` (delivered rule)                                                                                                                                                                                          | **none** — receiver's `active` hop with `received_at: null` is intentionally preserved                                                                                                                             | none (`applyDelivered` skips `applyAccountResponsibility`; recipient is non-account)                                                                                                                                | `isReportDeliveredEligible` (Path A); orchestrator `performReportDeliveredAction` accepts Path A, Path B, or Path C                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          | `tests/shipments.actions.report-delivered.service.test.js`, `tests/shipments.actions.report-delivered.endpoint-spec.test.js`                                                            |
| `report_delivered` (Path B — regular partner outcome report) | `POST /shipments/:id/actions/report-delivered` (same endpoint as Path A)                    | admin, operations           | `{}`                                                                                                                                                 | `delivered`                                                                                      | `{ holder_type: 'recipient' }`; recorded `from_holder` is `{ holder_type: 'partner', partner_id }` from `current_holder`                                                                                  | always `reported` (delivered rule)                                                                                                                                                                                          | **none**                                                                                                                                                                                                           | **none** (`current_account_id` preserved by design)                                                                                                                                                                 | `isRegularPartnerOutcomeReportEligible`; same orchestrator `performReportDeliveredAction`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    | `tests/shipments.actions.report-delivered.service.test.js` (regular-partner-held cases), `tests/shipments.detail-view.next-action.integration.test.js`                                  |
| `report_delivered` (Path C — current-controller closure)     | `POST /shipments/:id/actions/report-delivered` (same endpoint as Path A and Path B)         | admin, operations           | `{}`                                                                                                                                                 | `delivered`                                                                                      | `{ holder_type: 'recipient' }`                                                                                                                                                                            | always `reported` (delivered rule)                                                                                                                                                                                          | **none**                                                                                                                                                                                                           | **none** (`current_account_id` preserved by design; recipient holder is non-account)                                                                                                                                | `isCurrentControllerReportDeliveredEligible` (`delivery_type === 'to_address'`, status ∈ `{ in_transit, out_for_delivery }`, active account is current controller, route-chain compatible with current-controller closure); same orchestrator `performReportDeliveredAction`. Three predicates are structurally disjoint on `isCurrentControllingAccount` and `current_holder.holder_type` so they cannot fire together.                                                                                                                                                                                     | `tests/shipments.actions.report-delivered.service.test.js`                                                                                                                              |
| `transfer_to_partner`                                        | `POST /shipments/:id/actions/transfer-to-partner`                                           | admin, operations, driver   | `{}`                                                                                                                                                 | `transferred`                                                                                    | `{ holder_type: 'partner', partner_id }` (server-derived from the next pending typed `partner` hop via `getExpectedPartnerReceiverId`)                                                                    | per generic rule: `partner` `to_holder` is never a receiving-side anchor → `reported`                                                                                                                                       | **mutates** — `advanceTransferToPartner` via `afterProjectionWrite`: matching `partner` hop `pending → active`, any active sender hop `active → completed`                                                         | **none** (`partner` `to_holder` is non-account; `applyAccountResponsibility` no-op)                                                                                                                                 | `isTransferToPartnerEligible`; orchestrator `performTransferToPartnerAction` (driver branch additionally requires both `current_holder.user_id` matches the authenticated user AND the authenticated user has an active driver role on the controlling account; the scanner / detail driver resolvers enforce the same gate)                                                                                                                                                                                                                                                                                 | `tests/shipments.actions.transfer-to-partner.service.test.js`, `tests/shipments.actions.transfer-to-partner.endpoint-spec.test.js`                                                      |
| `transfer_to_location`                                       | `POST /shipments/:id/actions/transfer-to-location`                                          | admin, operations, driver   | `{}` (any field including `location_id` rejected)                                                                                                    | `transferred`                                                                                    | `{ holder_type: 'location', location_id: <derived from the next typed location route-chain hop via getExpectedLocationReceiver> }` (server-resolved; ownership + active + hop `account_id` match checked) | **action-local override** — driver always `reported`; admin/operations `confirmed` only when `activeMembership.default_location_id === <derived target location>`, else `reported` (passed via `confirmationStateOverride`) | **none**                                                                                                                                                                                                           | **none** (location `to_holder` is non-account)                                                                                                                                                                      | `isTransferToLocationEligible`; orchestrator `performTransferToLocationAction`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               | `tests/shipments.actions.transfer-to-location.endpoint-spec.test.js`, `tests/shipments.actions.transfer-to-location.service.test.js`                                                    |
| `dispatch_to_driver`                                         | `POST /shipments/:id/actions/dispatch-to-driver`                                            | admin, operations, driver   | admin/ops: `{ driver_user_id }` (required Mongo id); driver: omit `driver_user_id` or supply the authenticated user's id only                        | **`transferred`**; driver self-pickup with a live run may additionally record `out_for_delivery` | `{ holder_type: 'driver', user_id }`                                                                                                                                                                      | per generic rule: driver-as-self → `confirmed`; admin/ops dispatching another driver → `reported`; fanout `out_for_delivery` is driver-as-self → `confirmed`                                                                | **none**                                                                                                                                                                                                           | **none** (driver `to_holder` is non-account; `current_account_id` preserved). Status stays `in_transit` unless the driver self-pickup active-run fanout records `out_for_delivery` immediately after `transferred`. | `isDispatchToDriverEligibleCommon` + `isDispatchToDriverEligibleAdmin` / `isDispatchToDriverEligibleDriver` (driver branch is the no-reliance path; admin/ops branch requires accepted custody on the active hop); re-dispatch is rejected when `current_holder` is already a driver; orchestrator `performDispatchToDriverAction` owns the driver-self active-run fanout and reuses `isStartDeliveryRunShipmentEligible`                                                                                                                                                                                    | `tests/shipments.actions.dispatch-to-driver.service.test.js`, `tests/shipments.actions.dispatch-to-driver.endpoint-spec.test.js`                                                        |
| `start_delivery_run`                                         | `POST /shipments/actions/start-delivery-run` (route-level — no per-shipment id in the path) | driver                      | `{}` (route-level batch — no per-shipment id in body either)                                                                                         | `out_for_delivery` (one event per eligible held shipment)                                        | `{ holder_type: 'driver', user_id }` (authenticated driver)                                                                                                                                               | per generic rule: driver-as-self → `confirmed`                                                                                                                                                                              | **none**                                                                                                                                                                                                           | **none** (driver `to_holder` is non-account; `current_account_id` preserved per shipment)                                                                                                                           | `isStartDeliveryRunShipmentEligible` per held shipment (active driver role on controlling account, shipment is `in_transit`, `delivery_type === 'to_address'`, current holder is the authenticated driver, no pending downstream account hop, no partner-handoff shape, no collection-location collection state); orchestrator `performStartDeliveryRunAction` creates / reuses one active run per `(account, driver)` via `ensureActiveDeliveryRun`, fans `out_for_delivery` per eligible shipment, and returns a per-shipment result list (`started` / `skipped` / `error`). See § Delivery Run Subsystem. | `tests/shipments.actions.start-delivery-run.service.test.js`, `tests/shipments.actions.start-delivery-run.endpoint-spec.test.js`                                                        |
| `take_custody`                                               | `POST /shipments/:id/actions/take-custody`                                                  | driver                      | `{}`                                                                                                                                                 | `transferred`                                                                                    | `{ holder_type: 'driver', user_id }` (authenticated driver)                                                                                                                                               | per generic rule: driver-as-self → `confirmed`                                                                                                                                                                              | **none**                                                                                                                                                                                                           | **none** (driver `to_holder` is non-account; status preserved: `out_for_delivery` via `PRESERVE_ON_TRANSFERRED`, `in_transit` via the base case)                                                                    | scanner-only resolver `resolveScannerTakeCustodyAction` (runs a post-custody eligibility check against an in-memory post-custody shipment copy and emits the dynamic Take Over Delivery / Drop-off / Handover label by post-custody direct scanner action); orchestrator `performTakeCustodyAction` requires status is `in_transit` or `out_for_delivery`, active account is current controller, current holder is a different driver in the same account, and authenticated user has an active driver role on the controlling account                                                                       | `tests/shipments.actions.take-custody.service.test.js`, `tests/shipments.actions.take-custody.endpoint-spec.test.js`                                                                    |
| `origin_last_mile_handoff`                                   | `POST /shipments/:id/actions/origin-last-mile-handoff`                                      | driver                      | `{}`                                                                                                                                                 | `transferred`                                                                                    | `{ holder_type: 'driver', user_id }` (authenticated origin-account driver)                                                                                                                                | per generic rule: driver-as-self → `confirmed`                                                                                                                                                                              | route-chain rule applied via `route_chain/shipments.route_chain.custody.js` (origin reclaim helper) — explicit handling, not silent                                                                                | **moves to `origin_account_id`** (active account becomes origin); status preserved (in_transit / out_for_delivery via `PRESERVE_ON_TRANSFERRED`)                                                                    | scanner-only resolver `resolveScannerOriginLastMileHandoffAction`; orchestrator `performOriginLastMileHandoffAction` requires `delivery_type === 'to_address'`, status ∈ `{ in_transit, out_for_delivery }`, active account is `origin_account_id`, authenticated user has an active driver role on `origin_account_id`, current holder is not already the same driver                                                                                                                                                                                                                                       | `tests/shipments.actions.origin-last-mile-handoff.service.test.js`, `tests/shipments.actions.origin-last-mile-handoff.endpoint-spec.test.js`                                            |
| `confirm_delivery`                                           | `POST /shipments/:id/actions/confirm-delivery`                                              | admin, operations, driver   | `{}`                                                                                                                                                 | `delivered`                                                                                      | `{ holder_type: 'recipient' }`                                                                                                                                                                            | always `reported` (delivered rule)                                                                                                                                                                                          | **none**                                                                                                                                                                                                           | **none** (recipient `to_holder` is non-account)                                                                                                                                                                     | `isConfirmDeliveryEligible`; orchestrator `performConfirmDeliveryAction` (driver branch additionally requires authenticated user to match `current_holder.user_id` AND a live, non-expired delivery run for `(active account, authenticated user)` — see § Delivery Run Subsystem)                                                                                                                                                                                                                                                                                                                           | `tests/shipments.actions.confirm-delivery.service.test.js`, `tests/shipments.actions.confirm-delivery.endpoint-spec.test.js`                                                            |
| `confirm_collection`                                         | `POST /shipments/:id/actions/confirm-collection`                                            | admin, operations           | `{}`                                                                                                                                                 | `delivered`                                                                                      | `{ holder_type: 'recipient' }`                                                                                                                                                                            | always `reported` (delivered rule)                                                                                                                                                                                          | **none**                                                                                                                                                                                                           | **none**                                                                                                                                                                                                            | `isConfirmCollectionEligible`; orchestrator `performConfirmCollectionAction` (additionally checks location ownership/active state when `collection_location_id` is set or the current holder is a location)                                                                                                                                                                                                                                                                                                                                                                                                  | `tests/shipments.actions.confirm-collection.service.test.js`, `tests/shipments.actions.confirm-collection.endpoint-spec.test.js`                                                        |

Notes that apply across the matrix:

- The **route-layer role gate** is the first authority check; the
  orchestrator re-checks role and predicate. A driver-only branch
  inside an orchestrator (e.g., `transfer_to_partner`,
  `transfer_to_location`, `confirm_delivery`) additionally requires
  the authenticated user to match `current_holder.user_id` — that
  rule lives in the orchestrator, not at the route, because the
  match is shipment-state-specific.
- **The `report_delivered` endpoint is intentionally shared** by
  Path A and Path B. Both share the same not-eligible error key
  (`shipment_report_delivered_not_eligible`); their predicates are
  structurally disjoint on `isCurrentControllingAccount` (Path A
  requires false; Path B requires true) so they cannot fire
  together. See § Next Action Cascade for the resolver-side label
  rule.
- **Read-only detail surfaces** (`GET /shipments/:id/view`,
  `GET /shipments/by-tracking/:tracking_id`,
  `GET /shipments/by-tracking/:tracking_id/scanner-result`) are
  documented under their consumer contracts — § Portal Action Card
  Contract and § Scanner Contract — not here. The detail-view
  endpoint emits the `next_action` documented in the next section.

## Next Action Cascade

`resolveShipmentNextAction` (in
[`lifecycle/shipments.service.lifecycle.next_action.js`](../../src/modules/shipments/lifecycle/shipments.service.lifecycle.next_action.js))
emits **at most one** action descriptor per detail-view fetch. The
detail-view controller reads it and serializes it onto the response
as `next_action`. The cascade is the single authority for which
action a viewer is offered; the portal renders whatever it receives
and never decides eligibility itself.

### Cascade Contract

- **Single emission.** The first per-step resolver that returns a
  descriptor wins; later steps are not evaluated. The function
  returns `null` when no step matches.
- **Standing precondition.** `resolveShipmentNextAction` short-
  circuits to `null` when `hasAccountStanding(shipment, account._id)`
  is false. Without standing, no step is evaluated.
- **No multi-action payload.** The detail response carries one
  `next_action` (or `null`); a multi-action matrix is explicitly
  not part of the contract.
- **Role gating happens per resolver.** The cascade does not maintain
  a global role table; each per-step resolver checks
  `activeMembership.role` against the action's allowed roles, and
  some resolvers additionally check `current_holder.user_id`
  against the authenticated user.
- **Labels are backend-owned.** Every descriptor `label` (and any
  `requires[].label` and `disabled_reason`) is resolved server-side
  through `mapReadableMessage(messageKeys.shipmentAction.*, locale)`
  against `src/config/messageKeys.shared.json` /
  `src/utils/responseMessages.js`. No hardcoded English string lives
  in the resolver, and clients must not derive labels from `key`
  (Translation Ownership Laws §2–§5). The table below names the
  message key each step emits, not a literal English label.

### Cascade Order And Per-Step Predicates

The implemented order in `resolveShipmentNextAction` is exactly:

1. `pickup`
2. `receive_from_account`
3. `report_handover`
4. `report_delivered` (Path A → Path B → Path C; structurally disjoint)
5. `transfer_to_account`
6. `transfer_to_partner`
7. `transfer_to_location`
8. `dispatch_to_driver`
9. `confirm_delivery`
10. `confirm_collection`

The cascade does **not** include `start_delivery_run`,
`take_custody`, or `origin_last_mile_handoff`:

- `start_delivery_run` is a **route-level** driver action invoked
  from the driver workspace / route bag, not a per-shipment
  detail-view next action. It surfaces no `next_action` descriptor.
- `take_custody` and `origin_last_mile_handoff` are
  **scanner-only** driver actions. They do not appear in detail
  `next_action`; they are emitted only by their respective scanner
  resolvers. See § Scanner Contract → Supported Scanner Actions.

| #   | Step                                                     | Resolver                                           | Predicate(s)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               | Eligible status / shape                                                                                                                                    | Role gating                                                                                                                                                                                                                                                                                                    | Emitted message key / `requires`                                                                                                                                                                                                                                                                                                                                                          | Why this rank                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| --- | -------------------------------------------------------- | -------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 1   | `pickup`                                                 | `resolvePickupNextAction`                          | precondition: `isAwaitingPickupStatus(shipment)` (`current_status === 'awaiting_pickup'`) AND `resolvePickupFromSenderControllingAccount(shipment, account)` resolves a controlling account; driver branch additionally requires `hasActiveDriverRoleInAccount` for that controlling account                                                                                                                                                                                                                                                                                                                                               | shipment created and not yet picked up                                                                                                                     | admin/operations always; driver only when the authenticated user has an active driver role on the controlling account                                                                                                                                                                                          | admin/ops: `messageKeys.shipmentAction.recordPickup`, `requires: [{ key: 'driver_user_id', type: 'driver_select', label: <messageKeys.shipmentAction.pickedUpBy>, required: true }]`. Driver: `messageKeys.shipmentAction.confirmPickup`, `requires: []`                                                                                                                                  | First step because `awaiting_pickup` is the canonical starting state; no other action is meaningful before pickup.                                                                                                                                                                                                                                                                                                                                                                                                                               |
| 2   | `receive_from_account`                                   | `resolveReceiveFromAccountNextAction`              | `isReceiveFromAccountEligible` — Path A: active hop with `received_at: null` and active account is current controller, status ∈ `RECEIVE_PATH_A_STATUSES = { in_transit, delivered, ready_for_collection }`. Path B: active account is the first non-cancelled `pending` hop AND no other `active` hop exists, status ∈ `RECEIVE_PATH_B_STATUSES = { in_transit }`                                                                                                                                                                                                                                                                         | account-route shipment whose receiving account has not yet stamped `received_at`                                                                           | admin/operations only                                                                                                                                                                                                                                                                                          | `messageKeys.shipmentAction.confirmReceipt`, `requires: []`                                                                                                                                                                                                                                                                                                                               | Ranked above the report actions because confirming inbound receipt or accepting a pending hop is always the receiver's preferred path; if the receiver can confirm, the prior-custodian escape hatches never need to surface.                                                                                                                                                                                                                                                                                                                    |
| 3   | `report_handover`                                        | `resolveReportHandoverNextAction`                  | `isReportHandoverEligible` — `current_status === 'in_transit'` AND active account is NOT current controller AND `hasAcceptedCustodyHistory(shipment, accountId)` AND `findReportHandoverDownstreamTarget` returns a target (active-unresolved hop with a strictly-later pending hop)                                                                                                                                                                                                                                                                                                                                                       | account-route shipment with a stuck active receiver and a pending hop to advance to                                                                        | admin/operations only                                                                                                                                                                                                                                                                                          | `messageKeys.shipmentAction.reportHandover`, `requires: []`                                                                                                                                                                                                                                                                                                                               | Ranked above `report_delivered` because the two predicates are mutually exclusive on the pending-downstream-hop clause: `report_handover` requires one to exist, `report_delivered` Path A requires none. Ranking handover first means a multi-hop stuck receiver advances the chain rather than prematurely closing as delivered.                                                                                                                                                                                                               |
| 4   | `report_delivered` (Path A)                              | `resolveReportDeliveredNextAction` (first branch)  | `isReportDeliveredEligible` — `current_status ∈ REPORT_DELIVERED_ELIGIBLE_STATUSES = { in_transit, ready_for_collection }` AND active account is NOT current controller AND `hasAcceptedCustodyHistory(shipment, accountId)` AND `getExpectedRouteReceiverAccountId === null` (no pending downstream hop)                                                                                                                                                                                                                                                                                                                                  | account-route shipment whose route is exhausted but whose active receiver never confirmed                                                                  | admin/operations only                                                                                                                                                                                                                                                                                          | `messageKeys.shipmentAction.reportDelivered`, `requires: []`                                                                                                                                                                                                                                                                                                                              | Final-only escape hatch for prior accepted custodians. Ranked above the normal `transfer_to_account` because the Path A predicate requires the actor NOT to be the current controller, so it never collides with the normal outbound handoff flow.                                                                                                                                                                                                                                                                                               |
| 4   | `report_delivered` (Path B)                              | `resolveReportDeliveredNextAction` (second branch) | `isRegularPartnerOutcomeReportEligible` — `current_status === 'in_transit'` AND active account IS current controller AND `current_holder.holder_type === 'partner'` AND `current_holder.partner_id` matched against an `active` typed `partner` hop on `route_chain.hops[]` via `isPartnerHolderBackedByActiveRouteHop`                                                                                                                                                                                                                                                                                                                    | regular/off-platform partner shipment after `transfer_to_partner` has handed custody to the partner                                                        | admin/operations only                                                                                                                                                                                                                                                                                          | `messageKeys.shipmentAction.reportDelivered` for `delivery_type === 'to_address'`; `messageKeys.shipmentAction.reportCollected` for `delivery_type === 'collection_location'`; `requires: []`                                                                                                                                                                                             | Same key/endpoint as Path A but disjoint predicate. Path B requires `isCurrentControllingAccount === true` AND `current_holder.holder_type === 'partner'`; Path A requires `isCurrentControllingAccount === false`; Path C requires `isCurrentControllingAccount === true` AND `current_holder.holder_type !== 'partner'` AND `delivery_type === 'to_address'`. The three cannot fire together. The action endpoint accepts any of the three via `performReportDeliveredAction`.                                                                 |
| 4   | `report_delivered` (Path C — current-controller closure) | `resolveReportDeliveredNextAction` (third branch)  | `isCurrentControllerReportDeliveredEligible` — `current_status ∈ { in_transit, out_for_delivery }` AND active account IS current controller AND `delivery_type === 'to_address'` AND `current_holder.holder_type !== 'partner'` AND route-chain compatible with current-controller closure                                                                                                                                                                                                                                                                                                                                                 | own-network or account-backed shipment whose current controller has custody and is closing the to-address shipment without a separate driver delivery step | admin/operations only                                                                                                                                                                                                                                                                                          | `messageKeys.shipmentAction.reportDelivered`, `requires: []`                                                                                                                                                                                                                                                                                                                              | Allows admin/operations to close a to-address shipment they currently control without forcing a fake driver `out_for_delivery` step. Disjoint from Path A on `isCurrentControllingAccount` and from Path B on `current_holder.holder_type !== 'partner'`.                                                                                                                                                                                                                                                                                        |
| 5   | `transfer_to_account`                                    | `resolveTransferToAccountNextAction`               | `isTransferToAccountEligible` — `current_status === 'in_transit'` AND active account IS current controller AND `current_holder.holder_type === 'driver'` (driver-held outbound physical custody) AND `getExpectedRouteReceiverAccountId !== null`; if the active account also appears as a hop, that hop must be `active` with `received_at` set (admin/ops; the driver no-reliance path skips the receipt stamp)                                                                                                                                                                                                                          | account-route shipment in driver-held outbound custody whose current controller has a downstream pending account hop to hand to                            | admin/operations only                                                                                                                                                                                                                                                                                          | `messageKeys.shipmentAction.reportHandover`, `requires: []`                                                                                                                                                                                                                                                                                                                               | Ranked below the report actions because their predicates require non-current-control prior accepted custodians, so they never collide with this outbound handoff branch. Ranked above the partner-handoff and own-network actions because a pending downstream account hop must be honored before the regular-partner or own-network branches can fire. The driver-held requirement keeps an account/location-held parcel (the pickup-origin state) from teleporting to the next account hop — that shape falls through to `dispatch_to_driver`. |
| 6   | `transfer_to_partner`                                    | `resolveTransferToPartnerNextAction`               | `isTransferToPartnerEligible` — `current_status === 'in_transit'` AND the next pending non-cancelled hop overall is a typed `partner` hop (`getExpectedPartnerReceiverId` non-null) AND active account IS current controller AND `current_holder.holder_type === 'driver'`                                                                                                                                                                                                                                                                                                                                                                 | regular/off-platform partner shipment in the post-pickup state, ready to hand the parcel to the partner                                                    | admin/operations always; driver only when `current_holder.user_id` matches authenticated `user.user_id` AND the authenticated user has an active driver role on the controlling account (same gate enforced by `resolveScannerTransferToPartnerAction` and the `performTransferToPartnerAction` driver branch) | admin/ops: `messageKeys.shipmentAction.reportHandover`, `requires: []`. Driver: `messageKeys.shipmentAction.confirmHandover`, `requires: []` (same key/endpoint, role-aware message key)                                                                                                                                                                                                  | Ranked above `transfer_to_location` and `dispatch_to_driver` because all three target the same "in_transit + current controller" slot and the typed partner hop is the most specific shape. When the partner hop is the next pending hop, the partner handoff is the correct next step; the location/dispatch resolvers explicitly defer via `isTransferToPartnerEligible(...) === true ? false : ...` checks.                                                                                                                                   |
| 7   | `transfer_to_location`                                   | `resolveTransferToLocationNextAction`              | `isTransferToLocationEligible` — `current_status === 'in_transit'` AND active account IS current controller AND `current_holder.holder_type ∉ { partner, location }` AND `getExpectedLocationReceiver(shipment)` is non-null (the first pending non-cancelled hop is a typed `location` hop) AND `transfer_to_partner` is not eligible AND not in the collection-location collection state                                                                                                                                                                                                                                                 | own-network in-transit shipment whose next route step is a typed `location` hop                                                                            | admin/operations always; driver only when the authenticated user matches `current_holder.user_id` AND has an active driver role on the active account                                                                                                                                                          | admin/ops: `messageKeys.shipmentAction.transferToLocation`, `requires: []`. Driver: `messageKeys.shipmentAction.dropAtLocation`, `requires: []`                                                                                                                                                                                                                                           | Ranked above `dispatch_to_driver` because own-location custody should be available before last-mile dispatch. The target location is the next typed `location` route hop, not `shipment.collection_location_id` (which is the recipient-collection field, not a routing source).                                                                                                                                                                                                                                                                 |
| 8   | `dispatch_to_driver`                                     | `resolveDispatchToDriverNextAction`                | `isDispatchToDriverEligibleCommon` (`current_status === 'in_transit'`, current control, pickup-origin holder shape — `current_holder.holder_type ∈ { account, location }` via `isDispatchPickupHolderState`, not in the collection-location final-hop received state) plus role-specific `isDispatchToDriverEligibleAdmin` (active hop's `received_at` set) or `isDispatchToDriverEligibleDriver` (active driver role on controlling account; driver no-reliance path). Route position is intentionally NOT consulted: a downstream pending hop changes the driver's pickup label and post-dispatch fanout, not whether dispatch can fire. | account- or location-held shipment (the pickup-origin state) ready to be handed to a driver, including when a downstream pending hop still exists          | admin/operations: requires accepted custody (`received_at` set on active own-hop; `receive_from_account` ranks ahead in the cascade for the missing-receipt case). Driver: no-reliance — driver bypasses the `received_at` check. Re-dispatch is rejected when `current_holder.holder_type === 'driver'`.      | admin/ops: `messageKeys.shipmentAction.dispatchToDriver`, `requires: [{ key: 'driver_user_id', type: 'driver_select', label: <messageKeys.shipmentAction.dispatchTo>, required: true }]`. Driver: `messageKeys.shipmentAction.driverPickupForDelivery` (`to_address` without `collection_location_id`) or `messageKeys.shipmentAction.driverPickupForDropoff` (otherwise), `requires: []` | Ranked below `transfer_to_location` per the rule "own-location custody is available before last-mile dispatch". The defensive `isPickupLocationCollectionState` guard prevents dispatch from surfacing on a `collection_location` shipment that has reached the final-hop received state. Dispatch always records `transferred`; by default the shipment remains `in_transit`, but driver self-pickup while a live run exists may immediately record the same `out_for_delivery` fanout as Start Delivery Run. See § Delivery Run Subsystem.     |
| 9   | `confirm_delivery`                                       | `resolveConfirmDeliveryNextAction`                 | Enabled submit shape: `isConfirmDeliveryEligible` — `current_status === 'out_for_delivery'` AND `delivery_type === 'to_address'` AND active account IS current controller AND no pending downstream hop. Driver visibility also covers the driver-held `in_transit` pre-run delivery shape when the shipment would be start-run eligible except for the missing or expired delivery run.                                                                                                                                                                                                                                                   | own-network last-mile to-address shipment ready to be closed, or driver-held `in_transit` delivery shape blocked only by the delivery-run gate             | admin/operations always for the enabled OFD branch (no run gate); driver only when authenticated user matches `current_holder.user_id` AND has an active driver role in the controlling account. Driver descriptor is enabled only when the gate is live; missing or expired gate emits a disabled descriptor. | `messageKeys.shipmentAction.confirmDelivery`, `requires: []` (descriptor may be `enabled: false` with a backend `disabled_reason` resolved via `mapReadableMessage` when the only blocker is the run gate)                                                                                                                                                                                | Enabled submit remains `out_for_delivery` only. The disabled driver-held `in_transit` descriptor is visibility-only: it tells the driver the next delivery action is blocked until Start Delivery Run, while `performConfirmDeliveryAction` still rejects direct POST until OFD eligibility holds.                                                                                                                                                                                                                                               |
| 10  | `confirm_collection`                                     | `resolveConfirmCollectionNextAction`               | `isConfirmCollectionEligible` — `current_status === 'ready_for_collection'` AND `delivery_type === 'collection_location'` AND active account IS current controller AND no pending downstream hop                                                                                                                                                                                                                                                                                                                                                                                                                                           | own-network or account-backed collection-location shipment that has reached the collection point                                                           | admin/operations only (driver collection confirmation is not implemented; route gate enforces, orchestrator re-checks)                                                                                                                                                                                         | `messageKeys.shipmentAction.confirmCollection`, `requires: []`                                                                                                                                                                                                                                                                                                                            | Status-disjoint AND `delivery_type`-disjoint with `confirm_delivery` (`out_for_delivery` + `to_address` vs `ready_for_collection` + `collection_location`), so the cascade never has to choose between them. Ranked last because `ready_for_collection` is reached only after one of the upper actions (`transfer_to_account`, `report_handover`, `transfer_to_location`) lands the parcel at the collection point.                                                                                                                              |

### Cascade Disjointness Rules

The cascade order is not arbitrary — these structural disjointness
rules guarantee that at most one step matches:

- **Receive before report.** `receive_from_account` ranks above the
  report actions because confirming inbound receipt or accepting a
  pending hop is always the receiver's preferred path. The receiver
  shape and the prior-custodian shape do not overlap, but ranking
  receive first prevents a Path A `report_delivered` from being
  emitted to a viewer who is themselves the missing receiver.
- **`report_handover` before `report_delivered` Path A.** The two
  predicates are mutually exclusive on the pending-downstream-hop
  clause: `report_handover` requires one to exist;
  `isReportDeliveredEligible` requires
  `getExpectedRouteReceiverAccountId === null`. Ranking handover
  first lets multi-hop chains advance instead of closing
  prematurely.
- **Report actions before normal transfer.** Both Path A
  `report_delivered` and `report_handover` require the active
  account to NOT be the current controller (they are
  prior-custodian escape hatches). The normal `transfer_to_account`
  requires the active account to BE the current controller. The
  branches never collide.
- **`transfer_to_account` before `transfer_to_partner` /
  `transfer_to_location`.** These are disjoint on which type the
  next pending hop is: `transfer_to_account` requires a pending
  account receiver (`getExpectedRouteReceiverAccountId !== null`)
  while the partner/location predicates require the next pending hop
  to be a typed `partner`/`location` hop respectively. Ranking
  `transfer_to_account` first formalizes the rule: when the next hop
  is an account hop and the parcel is in driver-held outbound
  custody, account-handoff owns the move. `dispatch_to_driver` is
  disjoint by holder shape, not by route position:
  `transfer_to_account` requires a `driver` holder, dispatch fires
  only from the account/location-held pickup-origin shape, so an
  un-dispatched account/location-held parcel falls through to
  dispatch even when a downstream account hop is pending.
- **`transfer_to_partner` before `transfer_to_location` and
  `dispatch_to_driver`.** All three target the in-transit
  current-controller slot; the partner shape (typed `partner` hop is
  the next pending hop on `route_chain`, driver holder) is the most
  specific. The two later predicates explicitly exclude that exact
  shape by calling `isTransferToPartnerEligible` and returning false
  when it matches, so when it applies, partner handoff wins.
- **`transfer_to_location` before `dispatch_to_driver`.**
  Own-location custody is available before last-mile dispatch; the
  location predicate requires the next pending hop to be a typed
  `location` hop (`getExpectedLocationReceiver` non-null) and
  `current_holder.holder_type ∉ { partner, location }`, so when the
  next route step is not a location hop the cascade falls through to
  dispatch.
- **`confirm_delivery` and `confirm_collection` are status- and
  delivery-type-disjoint.** `confirm_delivery` requires
  `out_for_delivery + to_address`; `confirm_collection` requires
  `ready_for_collection + collection_location`. The cascade never has to
  choose between them.

### `report_delivered` Path A vs Path B vs Path C

Same `key`, same endpoint, same not-eligible error key
(`shipment_report_delivered_not_eligible`); three structurally
disjoint predicates that cannot fire together:

| Branch                                               | Predicate function                           | `isCurrentControllingAccount` | `current_holder.holder_type` | `delivery_type`    | Shape                                                                                                              |
| ---------------------------------------------------- | -------------------------------------------- | ----------------------------- | ---------------------------- | ------------------ | ------------------------------------------------------------------------------------------------------------------ |
| Path A — account-backed prior-custodian escape hatch | `isReportDeliveredEligible`                  | **false**                     | any                          | any                | account-route shipment with the route exhausted; active account is a prior accepted custodian                      |
| Path B — regular partner outcome report              | `isRegularPartnerOutcomeReportEligible`      | **true**                      | `'partner'`                  | any (label varies) | regular/off-platform partner shipment whose `current_holder` is the matching partner                               |
| Path C — current-controller closure                  | `isCurrentControllerReportDeliveredEligible` | **true**                      | not `'partner'`              | `'to_address'`     | own-network or account-backed shipment whose current controller has custody and is closing the to-address shipment |

Disjointness:

- Path A vs Path B/C: opposite `isCurrentControllingAccount`.
- Path B vs Path C: opposite `current_holder.holder_type === 'partner'`.

The resolver checks Path A first, then Path B, then Path C. Path A
and Path C emit `messageKeys.shipmentAction.reportDelivered`. Path B
emits `messageKeys.shipmentAction.reportDelivered` for `to_address`
and `messageKeys.shipmentAction.reportCollected` for
`collection_location` (resolved via `mapReadableMessage(..., locale)`).
The action endpoint accepts any of the three via
`performReportDeliveredAction`. Test pins live in
`tests/shipments.actions.report-delivered.service.test.js`;
end-to-end detail-view coverage is
`tests/shipments.detail-view.next-action.integration.test.js`.

### `dispatch_to_driver` Driver No-Reliance Vs Admin/Operations Accepted Custody

Anchor: the two `isDispatchToDriverEligibleAdmin` and
`isDispatchToDriverEligibleDriver` helpers in
[`lifecycle/shipments.service.lifecycle.eligibility.js`](../../src/modules/shipments/lifecycle/shipments.service.lifecycle.eligibility.js),
both layered on top of `isDispatchToDriverEligibleCommon`.

- **Admin/operations** require the active account's own active
  route_chain hop (when present) to have `received_at` set —
  admin/operations cannot dispatch on top of an unconfirmed
  receipt. When `received_at` is null, the cascade surfaces
  `receive_from_account` ahead of dispatch instead.
- **Driver** is the **no-reliance** path: a driver who belongs to
  the current controlling account can submit the action even when
  the active hop's `received_at` is null. The driver's authority
  is their active driver role, not a stamped receipt.

This split is what allows a driver to start delivery without
waiting for admin/operations to confirm receipt first.

### `transfer_to_location` Label / Body / Current-Holder Role

Anchor: `resolveTransferToLocationNextAction` in
[`lifecycle/shipments.service.lifecycle.next_action.js`](../../src/modules/shipments/lifecycle/shipments.service.lifecycle.next_action.js)
and `performTransferToLocationAction` in
[`lifecycle/shipments.service.lifecycle.actions.js`](../../src/modules/shipments/lifecycle/shipments.service.lifecycle.actions.js).

- **Body is empty.** The receiving location is server-derived from
  the next typed `location` route-chain hop via
  `getExpectedLocationReceiver`; clients cannot select a location
  at action time. Any field returns
  `validation.shipment_action_field_not_allowed`.
- **Driver gate at the resolver.** The driver branch surfaces only
  when `current_holder.user_id` matches the authenticated user
  AND the user has an active driver role on the controlling
  account. Same-account non-holder drivers do not see the action.
- **Role-aware label (backend-owned, message-key resolved via
  `mapReadableMessage(..., locale)`).**
  - admin/operations: `messageKeys.shipmentAction.transferToLocation`.
  - driver: `messageKeys.shipmentAction.dropAtLocation`.
  - Same key, same endpoint. The portal/mobile must not derive the
    label from the action key (Translation Ownership Laws §2–§5).
- **Confirmation override** (action-local) — see § Confirmation
  State Derivation. Driver always records `reported`;
  admin/operations records `confirmed` only when their
  `activeMembership.default_location_id` matches the derived target
  location, otherwise `reported`. This is the single action that
  overrides the generic `deriveConfirmationState` path.

## DisplayValue Response Contract

The backend owns every user-facing lifecycle label. Lifecycle
enum-bound values are emitted as DisplayValue `{ key, label }` pairs
resolved through `mapReadableMessage(..., locale)` against
`src/config/messageKeys.shared.json`. Clients use `key` only for
icons / branching / analytics / tests and never derive the label
from the key (Translation Ownership Laws §2–§4). This section
summarizes the **lifecycle-specific** contract only; the general
language-ownership rules live in `implementation-laws.md` §2–§5 and
are not duplicated here.

Anchor: `shipments.display_values.js` (owns the lifecycle DisplayValue
formatters and a startup drift guard that asserts `HOLDER_TYPE_KEYS`
covers exactly the canonical `HOLDER_TYPES`); consumed by
`shipments.controller.js`,
`lifecycle/shipments.service.lifecycle.workspace.js`, and
`shipments.service.timeline.js`.

- **List endpoint** (`GET /shipments`, controller list shaping):
  each row's `current_status` is `formatShipmentStatus(...)` →
  `{ key, label }`; `current_holder` is `formatListCurrentHolder(...)`
  → `{ type: { key, label }, id, display_name }` where `type` is the
  holder-type DisplayValue, `id` the resolved holder reference id, and
  `display_name` the backend-resolved dynamic name (account / location
  / partner / driver / sender / recipient data name) falling back to
  the holder-type label. Unknown holder types return `null` (the row
  omits the holder rather than falling back to `account`). Pinned by
  `tests/shipments.list.endpoint-spec.test.js`.
- **Detail / scanner view** (`buildBaseShipmentView`):
  `current_status` is `formatShipmentStatus(...)`; `delivery_type`
  (when present) is `formatDeliveryType(...)` → `{ key, label }`;
  the `current_holder` block uses `formatHolderTypeDisplayValue(...)`.
  Pinned by `tests/shipments.detail.endpoint-spec.test.js`.
- **Driver workspace** (`formatDriverWorkspaceShipment`): each row's
  `current_status`, `current_holder`, and `delivery_type` are the
  same DisplayValue formatters (`delivery_type` defaults to `null`
  when unresolved). The active-row `task` is the canonical action
  descriptor (see § Action Descriptor Normalization); completed rows
  are read-only history and carry no `task`. Pinned by
  `tests/shipments.driver-workspace.service.test.js`.
- **Timeline** (`shipments.service.timeline.js`): timeline step and
  receipt-context labels are backend-translated via
  `mapReadableMessage(messageKeys.shipmentView.*, locale)`; the
  client renders them verbatim and never re-derives them from status
  keys. The `ready_for_collection` status, its timeline step, and its
  queue surface are three distinct message keys for one persisted
  physical truth.

## Action Descriptor Normalization

`normalizeActionDescriptor` in
[`lifecycle/shipments.service.lifecycle.action_descriptor.js`](../../src/modules/shipments/lifecycle/shipments.service.lifecycle.action_descriptor.js)
owns the **shared action descriptor shape and availability defaults
only**. It does not own cascade order, eligibility, or labels — the
calling resolver decides which action applies and supplies the
localized label through the message-key path.

- **Canonical shape:** `{ key, label, endpoint, method, requires,
enabled, disabled_reason }`. `requires` defaults to `[]`, `enabled`
  to `true`, `disabled_reason` to `null`. `label` is passed through
  exactly as the resolver produced it — a missing label stays missing
  rather than becoming an empty string (the normalizer never invents
  or falls back a user-facing label).
- **Detail `next_action` and scanner** both route through this one
  normalizer so the wire shape cannot drift. Scanner envelopes ask
  for the scanner-only `screen` field via
  `normalizeActionDescriptor(descriptor, { includeScannerScreen: true })`;
  `screen` is scanner-routing metadata only and is never action
  authority. Detail descriptors omit `screen`.
- **Driver workspace `task`** uses the same canonical action
  descriptor produced by `resolveShipmentNextAction` for the driver
  actor context — there is no `task.type` on the action descriptor
  (a separate display-only shape hint drives card rendering, never
  action authority).
- **Scanner-only actions remain scanner-only.** `take_custody`
  and `origin_last_mile_handoff` are emitted only by their scanner
  resolvers and never appear in detail `next_action`.
- Pinned by `tests/shipments.lifecycle-action-descriptor.test.js`
  and `tests/shipments.scan-track-action-parity.contract.test.js`.

## Portal Action Card Contract

The portal action card is the rendering surface for the shipment
detail page's `next_action`. It is a **thin renderer** of whatever
descriptor the backend emits — no eligibility logic, no role gates,
and no key-based switching live in the portal.

Anchors:
[`shanoo-portal/src/features/shipments/components/ShipmentDetailView.tsx`](../../../shanoo-portal/src/features/shipments/components/ShipmentDetailView.tsx)
(`NextActionFieldDescriptor`, `NextActionKey`, `NextAction`,
`ShipmentDetail`, `ShipmentActionCard`);
[`shanoo-portal/src/features/shipments/components/ShipmentDetailView.test.tsx`](../../../shanoo-portal/src/features/shipments/components/ShipmentDetailView.test.tsx)
`ShipmentDetailView — next_action card (Phase 2)`. The detail-view
controller wiring is in
[`shipments.controller.js`](../../src/modules/shipments/shipments.controller.js)
inside `getShipmentDetailView`.

### Detail Response Shape

`GET /shipments/:id/view` returns a strict-standing detail envelope.
The controller constructs the envelope with the shipment's
context/routing data and then assigns `next_action` as a **top-level
field on `data`**, not inside `data.context`:

```json
{
  "data": {
    "tracking_id": "...",
    "current_status": { "key": "...", "label": "..." },
    "from_city": "...",
    "to_city": "...",
    "package_count": 1,
    "timeline": [
      /* ... */
    ],
    "context": {
      /* recipient, sender, current_holder, delivery_type, … */
    },
    "next_action": null
  }
}
```

When emitted, `next_action` is the descriptor returned by
`resolveShipmentNextAction`. The detail wiring is anchored at the
`response.next_action = shipmentsService.resolveShipmentNextAction(...)`
assignment inside `getShipmentDetailView`. Endpoint-spec coverage:
[`tests/shipments.detail-view.endpoint-spec.test.js`](../../tests/shipments.detail-view.endpoint-spec.test.js).
Top-level placement regression:
[`tests/shipments.detail-view.routing-refs.test.js`](../../tests/shipments.detail-view.routing-refs.test.js).
End-to-end real-resolver integration:
[`tests/shipments.detail-view.next-action.integration.test.js`](../../tests/shipments.detail-view.next-action.integration.test.js).

`next_action` shape (when not `null`):

| Field             | Source / shape                                                                                                                                                                                                                                                                                                                                                          |
| ----------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `key`             | one of the action keys documented in § Next Action Cascade                                                                                                                                                                                                                                                                                                              |
| `label`           | backend-supplied human label; may differ by role or `delivery_type` for the same key/endpoint                                                                                                                                                                                                                                                                           |
| `endpoint`        | the action endpoint path (e.g., `/shipments/:id/actions/pickup`)                                                                                                                                                                                                                                                                                                        |
| `method`          | always `'POST'`                                                                                                                                                                                                                                                                                                                                                         |
| `requires`        | array of `NextActionFieldDescriptor`; empty for no-input actions                                                                                                                                                                                                                                                                                                        |
| `enabled`         | boolean — `true` when the action is actionable now; `false` when the descriptor is emitted as a backend-owned **disabled** descriptor (today only the driver `confirm_delivery` descriptor when delivery is blocked by a missing or expired delivery run; see § Delivery Run Subsystem)                                                                                 |
| `disabled_reason` | localized backend-owned string when `enabled === false`; `null` otherwise. Resolved server-side via `mapReadableMessage` against the same dictionary keys the orchestrator uses on submit (e.g., `messageKeys.validation.shipmentConfirmDeliveryRunRequired` / `…RunExpired`), so the disabled-descriptor copy and the POST-rejection copy stay aligned by construction |

Defaults are set at resolver exit: `withAvailabilityDefaults` on
`resolveShipmentNextAction` and the same defaults inside
`buildScannerActionEnvelope` ensure every emitted descriptor on the
wire carries `enabled` (default `true`) and `disabled_reason`
(default `null`). Per-action resolvers may opt in to the disabled
variant; today only the driver branch of
`resolveConfirmDeliveryNextAction` and
`resolveScannerConfirmDeliveryAction` does so. See § Delivery Run
Subsystem and § Next Action Cascade.

`NextActionFieldDescriptor` shape (current truth):

```ts
{ key: string; type: 'driver_select'; label?: string; required?: boolean }
```

Only the `driver_select` descriptor is currently emitted.

### Thin Renderer Rule

The portal does **not** infer eligibility from any of:

- `current_status`
- `current_holder`
- `delivery_type`
- `route_chain.hops` shape (including typed `partner` hops)
- account standing or current control
- role (`admin` / `operations` / `driver`)
- account type
- capability flags

It reads `nextAction.endpoint`, `nextAction.method`, `nextAction.label`,
and the `nextAction.requires` array, and branches on whether `requires`
contains a required `driver_user_id` / `driver_select` descriptor. The
action key itself is part of the type union for compile-time
completeness, but the renderer **does not switch on `key`**. Same
key/endpoint may carry role-aware or `delivery_type`-aware labels; the
portal uses backend `label` verbatim. (See § Next Action Cascade for
the role-aware `transfer_to_partner` and `transfer_to_location` labels
and the `delivery_type`-aware `report_delivered` Path B labels.)

The component never constructs `from_holder` / `to_holder` snapshots
or shipment-event payloads. Those are the action layer's
responsibility (see § API Surface).

### No-Action State

When `next_action === null`, the action card renders a small muted
no-action note and **does not** issue any submit. The note's text
comes from the i18n key `shipments_detail.action_no_action`. No
fetch is fired by the action card in this state — neither the
`/accounts/users` call (driver list) nor any submit-side request.
See `tests/ShipmentDetailView.test.tsx`
"renders the no-action panel when next_action is null and never
POSTs anything".

### No-Input Action Branch

When no required `driver_user_id` / `driver_select` descriptor is
present (current backend no-input descriptors use `requires: []`),
the card renders a single primary button:

- Button text is `nextAction.label`. The portal does not maintain a
  per-action label table; the backend label wins.
- On click, the mutation submits via
  `apiClient.request({ method: nextAction.method, url: nextAction.endpoint, data: {} })`.
  The body is always `{}`; no field is added per action key.
- No driver dropdown is rendered, no chevron, no location picker,
  and no driver list is fetched. The `/accounts/users` query is
  guarded by the `requiresDriverSelect` flag so it stays disabled.

This branch covers every action whose backend descriptor has
`requires: []`, including (current truth)
`receive_from_account`, `report_handover`, `report_delivered` (both
Path A and Path B), `transfer_to_account`, `transfer_to_partner`,
`transfer_to_location`, `dispatch_to_driver` (driver branch),
`confirm_delivery`, `confirm_collection`, and the driver branch of
`pickup`.

### Driver-Select Action Branch

When `nextAction.requires` contains a descriptor with
`{ key: 'driver_user_id', type: 'driver_select', required: true }`,
the card renders a split-control trigger that opens an inline
dropdown. The renderer recognises the descriptor by both its
`key` and its `type`; an empty `requires` array does not satisfy
the predicate.

- **Driver list source.** While the dropdown is enabled
  (`requiresDriverSelect && Boolean(accountId)`), the card fires
  `apiClient.get('/accounts/users')`. The response is filtered to
  members with `role === 'driver'`, `is_active === true`, and a
  resolvable `user.id`. Inactive members and non-driver members are
  excluded; raw user/role identifiers are not rendered to users.
  Member sort is by display name.
- **Selection alone does not submit.** Clicking a row toggles the
  selected driver and enables the inline Confirm button; it does
  not fire the mutation.
- **Confirm submits `{ driver_user_id }`.** The mutation body is
  `{ driver_user_id: selectedDriver.user.id }`. Method, URL, and
  body are forwarded to `apiClient.request` exactly as
  `nextAction.method` and `nextAction.endpoint` say; no other
  fields are added.
- **Trigger and inner-Confirm copy come from the backend label.**
  The inner Confirm button reuses `nextAction.label` (with
  `t('shipments_detail.action_submit')` as a generic fallback when
  the backend label is empty). There is no per-key hard-coded
  copy — the card displays whatever label the backend supplied.

This branch covers the admin/operations branches of `pickup`
(backend label `messageKeys.shipmentAction.recordPickup`) and
`dispatch_to_driver` (`messageKeys.shipmentAction.dispatchToDriver`).
Both share the same `driver_user_id` descriptor shape; the portal
renders the backend-supplied label verbatim and never maps the key
to copy itself.

### Submit / Refresh / Error Behavior

- **Mutation surface.** All submits go through `useMutation` calling
  `apiClient.request({ method, url, data })` with exactly the
  fields described above.
- **Success refresh.** On success the mutation calls
  `queryClient.invalidateQueries({ queryKey: detailQueryKey })`.
  The detail view re-fetches, and the next render reflects the
  updated `current_status` / `current_holder` / `next_action`.
- **Selected-driver reset.** On success the selected-driver state
  is cleared so the next dropdown open starts fresh.
- **Error rendering.** On failure the mutation reads
  `error.response?.data?.message_key` and `…?.message`, passes them
  through `useApiMessageResolver`'s `resolveApiMessage`, and
  surfaces the result inside the action card. When the backend did
  not provide a key/message, the i18n key
  `shipments_detail.action_error` is the generic fallback. Errors
  do not refetch.

### Portal Boundaries

- The portal **never** constructs `from_holder` / `to_holder` event
  snapshots, never assembles `shipment_events` rows, never decides
  reported vs. confirmed, and never calls
  `POST /shipments/:id/events`. Those are the action layer's
  responsibility.
- The portal **never** emits a multi-action payload. The detail
  surface is a single backend-derived `next_action`; rendering
  multiple simultaneous actions for one viewer is not part of the
  contract.
- The portal **never** maps action keys to localized copy itself.
  All action labels come from the backend descriptor; only the
  no-action and the generic submit/error fallbacks live in portal
  i18n.
- The portal **never** filters `next_action` by holder, status, or
  any other shipment field — it renders whatever the backend
  emitted, including `null`.
- Compile-time type completeness lives in `NextActionKey`, but the
  renderer is data-driven on `requires`. Backend additions of
  same-shape descriptors do not require renderer changes.

## Scanner Contract

The scanner contract is the mobile pre-flight surface that drivers
use after scanning a shipment's tracking ID. It is **driver-only**,
**informational** (the action endpoints revalidate every check on
submit), and exposes a strict subset of the wider lifecycle action
catalogue.

Anchors:
[`shipments.routes.js`](../../src/modules/shipments/shipments.routes.js)
(routes `GET /shipments/by-tracking/:tracking_id/scanner-result`
and `GET /shipments/by-tracking/:tracking_id`);
[`shipments.controller.js`](../../src/modules/shipments/shipments.controller.js)
(`getShipmentScannerResultByTrackingId`, `buildScannerActionEnvelope`,
`buildScannerActionShipment`);
[`lifecycle/shipments.service.lifecycle.scanner.js`](../../src/modules/shipments/lifecycle/shipments.service.lifecycle.scanner.js)
(`resolveScannerAction`, `resolveScannerPickupAction`,
`resolveScannerTransferToLocationAction`,
`resolveScannerConfirmDeliveryAction`);
[`shanoo-mobile/src/features/scanner/lib/scannerResult.types.ts`](../../../shanoo-mobile/src/features/scanner/lib/scannerResult.types.ts)
(`ScannerAction`, `ScannerActionResult`, `ScannerShipmentViewResult`,
`ALLOWED_SCANNER_ACTION_KEYS`, `isValidScannerAction`,
`isScannerActionResult`, `isScannerResultResponse`);
[`shanoo-mobile/src/features/scanner/lib/getScannerResult.api.ts`](../../../shanoo-mobile/src/features/scanner/lib/getScannerResult.api.ts);
[`shanoo-mobile/src/features/scanner/lib/confirmScannerAction.api.ts`](../../../shanoo-mobile/src/features/scanner/lib/confirmScannerAction.api.ts);
[`shanoo-mobile/src/features/scanner/screens/ScannerScreen.tsx`](../../../shanoo-mobile/src/features/scanner/screens/ScannerScreen.tsx);
[`shanoo-mobile/src/features/scanner/components/ScannerActionConfirmScreen.tsx`](../../../shanoo-mobile/src/features/scanner/components/ScannerActionConfirmScreen.tsx);
[`tests/shipments.scanner-result.pickup.test.js`](../../tests/shipments.scanner-result.pickup.test.js);
[`tests/shipments.scanner-result.slice-4.test.js`](../../tests/shipments.scanner-result.slice-4.test.js).

### Scanner Result Endpoint

```text
GET /shipments/by-tracking/:tracking_id/scanner-result
```

Route-layer authentication: `authMiddleware` + `requireAccountContext`

- `requireAccountRoles(['admin', 'operations', 'driver'])`. The
  controller resolves the shipment by tracking id, asks
  `resolveScannerAction(result, context)` whether the active actor
  can act on it, and returns one of two envelopes (see § Result
  Envelope below).

The companion endpoint
`GET /shipments/by-tracking/:tracking_id` (without the
`/scanner-result` suffix) returns the same read-only shipment view
the scanner falls back to and is used by mobile flows that need
the view directly. Both endpoints share the same role gate.

### Result Envelope

The scanner-result endpoint returns one of:

```jsonc
// action envelope
{
  "data": {
    "result_type": "action",
    "action": { "key": "...", "label": "...", "screen": "confirm",
                "method": "POST", "endpoint": "/shipments/.../actions/...",
                "requires": [] },
    "shipment": { /* scanner shipment summary */ }
  }
}

// shipment_view envelope (read-only fallback)
{
  "data": {
    "result_type": "shipment_view",
    "shipment_view": { /* the same read-only shipment view */ }
  }
}
```

The action envelope's `shipment` is a slim summary built by
`buildScannerActionShipment` (tracking id, from/to city, package
count, optional `delivery_type`, `handover_method`, `current_holder`,
`recipient`, `delivery_address`, `is_cod`, `cod_amount`, optional
package list). The `shipment_view` envelope is the same payload
emitted by `GET /shipments/by-tracking/:tracking_id`.

The mobile parser
[`isScannerResultResponse`](../../../shanoo-mobile/src/features/scanner/lib/scannerResult.types.ts)
returns true only for one of these two shapes; anything else
becomes `InvalidScannerResultResponseError` inside
`getScannerResultByTrackingId`.

**Pre-flight semantics.** The action envelope is informational — it
tells the driver the action is currently available so the mobile
client can offer a confirm screen. The action endpoints
(`POST /shipments/:id/actions/<name>`) revalidate every eligibility
predicate on submit. A stale or tampered scanner envelope cannot let
an ineligible actor through.

### Scanner Action Descriptor

`resolveScannerAction` is a status-aware dispatcher. It exposes
driver actions only when the same backend predicates used by the
detail/action surface say the authenticated driver may submit the
action. Scanner-result is the pre-flight surface for driver physical
work; it is not allowed to invent mobile-only eligibility.

The scanner-supported actions return descriptors with the same fields:

```ts
{
  key: string;
  label: string;
  screen: 'confirm';
  method: 'POST';
  endpoint: `/shipments/${id}/actions/${name}`;
}
```

`buildScannerActionEnvelope` in the controller forwards those
fields onto the envelope and adds `requires`, `enabled`, and
`disabled_reason` so the scanner envelope and the detail-view
`next_action` share one descriptor shape. The wire shape is:

```ts
{
  key: string;
  label: string;
  screen: 'confirm';            // scanner routing metadata; not action authority
  method: 'POST';
  endpoint: string;
  requires: NextActionFieldDescriptor[];   // [] when no required input
  enabled: boolean;             // false only on backend-owned disabled descriptors
  disabled_reason: string | null;
}
```

`requires` / `enabled` / `disabled_reason` mirror the detail-view
`next_action` shape (see § Portal Action Card Contract → Detail
Response Shape). Defaults at `buildScannerActionEnvelope` are
`requires: []`, `enabled: true`, `disabled_reason: null`; per-action
resolvers may opt in to the disabled variant. Today the only
scanner descriptor that can be emitted disabled is the driver
`confirm_delivery` descriptor when delivery is blocked by a
missing or expired delivery run — see § Delivery Run Subsystem.

`screen` remains scanner-only metadata and is not part of action
authority — it tells the mobile scanner which sub-screen to mount,
not which action to allow.

### Supported Scanner Actions

| Action key                                | Status precondition                                                                                                                             | Predicate / resolver                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            | Driver gate                                                                                                                                                                                              | Mobile body                                                                       | Endpoint emitted                                  |
| ----------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------- | ------------------------------------------------- |
| `pickup`                                  | `isAwaitingPickupStatus(shipment)` (`current_status === 'awaiting_pickup'`)                                                                     | `resolvePickupFromSenderControllingAccount` resolves a controlling account; in `resolveScannerPickupAction`                                                                                                                                                                                                                                                                                                                                                                                                                                                     | active driver role on the controlling account                                                                                                                                                            | empty `{}`                                                                        | `/shipments/:id/actions/pickup`                   |
| `dispatch_to_driver` (driver self-pickup) | `current_status === 'in_transit'`                                                                                                               | Same driver branch used by detail `next_action`: `isDispatchToDriverEligibleCommon` plus `isDispatchToDriverEligibleDriver`. This is the scan-to-claim path for account-held current-controller shipments, including customer-origin shipments handed over to a logistics account. It does **not** require the active hop's `received_at` to be set.                                                                                                                                                                                                            | `activeMembership.role === 'driver'` AND active driver role on the controlling account. No `current_holder.user_id` self-match is required because the pre-pickup holder is the account, not the driver. | empty `{}` (server derives authenticated driver as `to_holder`)                   | `/shipments/:id/actions/dispatch-to-driver`       |
| `transfer_to_partner` (driver)            | `current_status === 'in_transit'`                                                                                                               | `isTransferToPartnerEligible` (next pending non-cancelled hop is a typed `partner` hop, current holder is the authenticated driver); in `resolveScannerTransferToPartnerAction`                                                                                                                                                                                                                                                                                                                                                                                 | `activeMembership.role === 'driver'` AND active driver role on the controlling account AND `current_holder.user_id` matches authenticated user                                                           | empty `{}`                                                                        | `/shipments/:id/actions/transfer-to-partner`      |
| `transfer_to_account` (driver)            | `current_status === 'in_transit'`                                                                                                               | `isTransferToAccountEligible` plus driver self-match (current holder is the authenticated driver, active driver role on the controlling account); in `resolveScannerTransferToAccountAction`                                                                                                                                                                                                                                                                                                                                                                    | `activeMembership.role === 'driver'` AND active driver role on the controlling account AND `current_holder.user_id` matches authenticated user                                                           | empty `{}` (server derives the receiver from `route_chain`)                       | `/shipments/:id/actions/transfer-to-account`      |
| `transfer_to_location`                    | `current_status === 'in_transit'`                                                                                                               | `isTransferToLocationEligible` (next pending non-cancelled hop is a typed `location` hop via `getExpectedLocationReceiver`, partner/location holder excluded, `transfer_to_partner` not eligible, not in collection-location collection state)                                                                                                                                                                                                                                                                                                                  | `activeMembership.role === 'driver'` AND active driver role on active account AND `current_holder.user_id` matches authenticated user                                                                    | empty `{}` (server derives target from the next typed `location` route-chain hop) | `/shipments/:id/actions/transfer-to-location`     |
| `confirm_delivery`                        | enabled submit shape: `current_status === 'out_for_delivery'`; disabled pre-run visibility shape: driver-held `current_status === 'in_transit'` | Enabled shape uses `isConfirmDeliveryEligible` (`delivery_type === 'to_address'`, active account is current controller, no pending downstream hop). Driver-held `in_transit` visibility applies only to the start-run-eligible delivery shape: to-address, no pickup location, no partner, no pending downstream account hop, current holder is the authenticated driver. Both shapes consult `loadDriverConfirmDeliveryRunGate`; missing or expired run emits a disabled descriptor.                                                                           | `activeMembership.role === 'driver'` AND active driver role on active account AND `current_holder.user_id` matches authenticated user                                                                    | empty `{}`                                                                        | `/shipments/:id/actions/confirm-delivery`         |
| `take_custody`                            | `current_status === 'in_transit'` or `'out_for_delivery'`                                                                                       | scanner-only same-account driver-to-driver substitution: `isTakeCustodyEligible` (status admitted, active account is current controller, current holder is another driver, scanning user has an active driver role on the controlling account) AND the **post-custody eligibility check** in the scanner — `resolveScannerActionDirect` against an in-memory post-custody shipment copy returns one of the approved follow-ups (`confirm_delivery`, `transfer_to_location`, `transfer_to_account`, `transfer_to_partner`); in `resolveScannerTakeCustodyAction` | `activeMembership.role === 'driver'` AND active driver role on the controlling account AND `current_holder.user_id !== authenticated user`                                                               | empty `{}`                                                                        | `/shipments/:id/actions/take-custody`             |
| `origin_last_mile_handoff`                | `current_status === 'in_transit'` or `'out_for_delivery'`                                                                                       | scanner-only driver action: shipment is `to_address`, authenticated user has an active driver role on `origin_account_id`, active account is the origin account, current holder is not already the same driver, route-chain responsibility is compatible with origin reclaim (`route_chain/shipments.route_chain.custody.js`); in `resolveScannerOriginLastMileHandoffAction`                                                                                                                                                                                   | `activeMembership.role === 'driver'` AND active driver role on `origin_account_id` AND active account is `origin_account_id`                                                                             | empty `{}`                                                                        | `/shipments/:id/actions/origin-last-mile-handoff` |

**Pinned by tests.** Coverage spans
[`tests/shipments.scanner-result.pickup.test.js`](../../tests/shipments.scanner-result.pickup.test.js),
[`tests/shipments.scanner-result.slice-4.test.js`](../../tests/shipments.scanner-result.slice-4.test.js),
[`tests/shipments.scanner-result.dispatch.test.js`](../../tests/shipments.scanner-result.dispatch.test.js)
(driver `dispatch_to_driver` self-pickup envelope),
[`tests/shipments.scan-track-action-parity.contract.test.js`](../../tests/shipments.scan-track-action-parity.contract.test.js),
[`tests/shipments.actions.take-custody.service.test.js`](../../tests/shipments.actions.take-custody.service.test.js),
and
[`tests/shipments.actions.origin-last-mile-handoff.service.test.js`](../../tests/shipments.actions.origin-last-mile-handoff.service.test.js).

### Fallback / Non-Action Shapes

`resolveScannerAction` returns `null` for every non-supported shape;
the controller responds with the `shipment_view` envelope. Current
fallthroughs documented and pinned by tests:

- **Admin / operations actors.** `resolveScannerAction` short-
  circuits to `null` when `activeMembership.role !== 'driver'`. Admin
  and operations always receive `shipment_view`. (Anchor:
  `resolveScannerAction` role check at the top of the function.)
- **Non-current / non-standing drivers.** Per-action resolvers all
  require `hasAccountStanding(shipment, account._id)`. Driver-held
  handoff / closure actions additionally require a match between
  `current_holder.user_id` and the authenticated user. The
  `dispatch_to_driver` scanner branch is the deliberate exception:
  it applies before driver custody exists, so it requires active
  driver role on the controlling account rather than holder self-
  match. Drivers who fail the relevant per-action gate fall through
  to `shipment_view`.
- **Partner-handed-off shapes.** Once a regular partner becomes the
  current holder (`current_holder.holder_type === 'partner'`),
  `isTransferToLocationEligible` returns `false` (partner holder is
  excluded), and `confirm_delivery` visibility excludes partner
  shapes. Neither the regular partner outcome report nor any
  `report_*` action is exposed to the scanner; the envelope is
  `shipment_view`.
- **Pending downstream account hop.** `isConfirmDeliveryEligible`
  and `isTransferToLocationEligible` both require
  `getExpectedRouteReceiverAccountId(shipment) === null`. When a
  pending hop exists, the cascade falls through to
  `shipment_view`.
- **Pickup-location collection state.** Once the parcel is in the
  collection state (`current_status === 'ready_for_collection'` for the
  collection-location flow), `confirm_collection` is intentionally **not**
  exposed via scanner; the envelope is `shipment_view`. Admin /
  operations close the collection through the detail-view action
  card (§ Portal Action Card Contract → No-Input Action Branch).
- **Out-of-scope statuses.** Any `current_status` outside the three
  supported (`created`, `in_transit`, `out_for_delivery`) — for
  example `delivered`, `cancelled`, `returning` — returns `null`
  from `resolveScannerAction` and falls through to `shipment_view`.

### Mobile Validation Boundary

The mobile client validates the scanner-result envelope before
acting on it. The contract is enforced by
`isValidScannerAction` in
[`scannerResult.types.ts`](../../../shanoo-mobile/src/features/scanner/lib/scannerResult.types.ts):

- **`ScannerAction.key` is an arbitrary backend-supplied string.**
  The mobile type intentionally uses `string`, not a closed action-
  key union; the parser does not enforce a fixed set of keys.
- **Exact-key allowlist on the action object.** The action object
  emitted by the backend contains
  `{ endpoint, key, label, method, screen, requires, enabled, disabled_reason }`.
  The mobile parser's `ALLOWED_SCANNER_ACTION_KEYS` constant is
  the authoritative client-side allowlist; legacy fields
  (`type`, `confirmation`, `confirmation_type`) and any other
  extra field invalidate the envelope.
- **Required field types.** `key`, `label`, `screen`, and `endpoint`
  are non-empty strings; `method` is the literal string `"POST"`;
  `requires` is an array of `NextActionFieldDescriptor` (same
  shape documented in § Portal Action Card Contract); `enabled`
  is a boolean; `disabled_reason` is a string when
  `enabled === false`, `null` when `enabled === true`.
- **`screen` permits known screens plus arbitrary strings at the
  type layer**, but the mobile renderer
  ([`ScannerScreen.tsx`](../../../shanoo-mobile/src/features/scanner/screens/ScannerScreen.tsx))
  treats any value other than `'confirm'` as an explicit
  unsupported state — it renders the
  `scanner.action.unsupportedTitle` / `scanner.action.unsupportedBody`
  panel and offers a "scan another" action. There is **no silent
  fallback or implicit submit** for unknown screens.
- **Envelope failure mode.** When the response does not satisfy
  `isScannerResultResponse`, the mobile API helper throws
  `InvalidScannerResultResponseError`, which the lookup error
  surface presents to the user. The client never partially renders
  an action.

### Scanner Submit Boundary

Scanner submission goes through `confirmScannerAction` in
[`confirmScannerAction.api.ts`](../../../shanoo-mobile/src/features/scanner/lib/confirmScannerAction.api.ts).
The helper forwards the descriptor's `method` and `endpoint`
verbatim — mobile must not synthesize methods or URLs.

For scanner confirm actions whose descriptor requires no input, the
mobile body is the empty object `{}`. The action endpoints construct
`from_holder` / `to_holder` snapshots server-side from the
shipment's current state and the authenticated user; mobile **never
constructs holder snapshots** or shipment-event payloads.

(See `needs_cleanup.md` for a flagged dead-code branch in
`ScannerActionConfirmScreen.tsx` that builds a holder-shaped body
for an unused legacy action key — current backend never emits
that key, so the live submit body for every supported scanner
action is `{}`.)

## Collection-Location Subsystem

### Collection-Location Lifecycle Role

`collection_location` is a **delivery mode**, not an authority field. It
selects the recipient-collection path through the lifecycle and toggles
two projection rules; it does not by itself create or move account
control.

- **`delivery_type === 'collection_location'`** — selects this subsystem
  on the shipment record.
- **`collection_location_id`** — the optional concrete `locations`
  reference for the planned collection point. Used by the
  `transfer_to_location` action (server-derives its target from this
  field) and by the projection's location-holder auto-transition
  branch.
- **`'ready_for_collection'`** — the single persisted status the
  projection reaches when the parcel has arrived at (or been handed
  over to) the collection point. Its user-facing label is
  backend-resolved through `messageKeys` (see § DisplayValue Response
  Contract); the status, timeline, and queue surfaces resolve three
  distinct message keys for this one physical truth.
- **Two projection routes to `'ready_for_collection'`** (anchor:
  `applyTransferred` in
  [`events/shipments.events.projection.js`](../../src/modules/shipments/events/shipments.events.projection.js);
  see § Event Projection Matrix):
  1. **Final account-hop branch** — when a `transferred` event lands
     on the final non-cancelled hop of a `collection_location` shipment
     and the prior status is not in `PRESERVE_ON_TRANSFERRED`.
  2. **Location-holder branch** — when a `transferred` event has a
     `location` `to_holder` whose `location_id` matches
     `shipment.collection_location_id` and the prior status is not in
     `PRESERVE_ON_TRANSFERRED`.
- **Closure** — once the shipment is `'ready_for_collection'`, closure
  is `confirm_collection` (own-network and account-backed network
  partner flows). For the regular/off-platform partner flow, the
  parcel's `collection_location` status reflects the partner's collection
  point and closure is the regular partner outcome report; the
  detail-view message-key override (`messageKeys.shipmentAction.reportCollected`
  for `collection_location` vs. `messageKeys.shipmentAction.reportDelivered`
  for `to_address`) belongs to § Next Action Cascade.

Deeper flow detail lives in § Lifecycle Flows; the per-action
endpoint surface and the role-aware label rules belong to § API
Surface and § Next Action Cascade.

## Delivery Run Subsystem

The delivery-run subsystem governs the **driver `confirm_delivery`
gate** and is the source of the `out_for_delivery` events the
lifecycle currently produces (`start_delivery_run` plus the active-
run pickup / driver-self-dispatch fanouts). It is intentionally
minimal: one backend-managed run per `(account, driver)`, no
shipment-level run membership, no manifest semantics.

Anchors:
[`src/modules/delivery_runs/`](../../src/modules/delivery_runs/);
`isLiveDeliveryRun`, `loadDriverConfirmDeliveryRunGate`,
`ensureActiveDeliveryRun`, `performStartDeliveryRunAction`, and the
`formatDeliveryRunEnvelope` helper in
[`lifecycle/shipments.service.lifecycle.delivery_runs.js`](../../src/modules/shipments/lifecycle/shipments.service.lifecycle.delivery_runs.js);
`isStartDeliveryRunShipmentEligible` in
[`lifecycle/shipments.service.lifecycle.eligibility.js`](../../src/modules/shipments/lifecycle/shipments.service.lifecycle.eligibility.js);
the active-run pickup fanout inside `performPickupAction` and the
active-run driver self-dispatch fanout inside
`performDispatchToDriverAction` in
[`lifecycle/shipments.service.lifecycle.actions.js`](../../src/modules/shipments/lifecycle/shipments.service.lifecycle.actions.js).

### Run Model

- One active `delivery_runs` row per `(account_id, driver_user_id)`
  is the v1 invariant. `ensureActiveDeliveryRun` returns the
  existing live run when one exists, otherwise creates one.
- A run carries `started_at` (required) and `expires_at` (or a
  deterministic expiry rule derived from `started_at`); end audit
  is captured when the run is ended manually or expires.
- **No shipment-level `delivery_run_id`.** Run membership is
  inferred from `(active account, current_holder.user_id)` plus the
  shipment's lifecycle state. Adding shipment-level run membership
  is reserved for a future product need (e.g., manifest
  reconciliation).
- The model lives outside the `shipments` module precisely so the
  shipment record is not coupled to run rows.

### Live Run Predicate

`isLiveDeliveryRun(run, now)` returns true iff the row exists, has
a `started_at`, has not been ended, and `expires_at > now`. It is
a **pure** helper with no I/O. The same helper backs:

- `getDriverWorkspace` (`active_run` envelope on the driver Track
  screen);
- `ensureActiveDeliveryRun` (Start Delivery Run reuse logic);
- `loadDriverConfirmDeliveryRunGate` (visibility resolver gate
  used by scanner-result and detail-view).

This shared predicate is what guarantees that workspace, scanner,
detail, and orchestrator all answer the "is the run live?" question
the same way.

### Confirm-Delivery Visibility Gate

`loadDriverConfirmDeliveryRunGate` is the **read-only** visibility
gate. The controller pre-fetches it for scanner-result and
detail-view requests and threads it into
`resolveShipmentNextAction` and `resolveScannerAction`. Behavior:

- Cheap-checks first — actor not a driver, shipment missing, not a
  recognized driver delivery visibility shape, holder mismatch, no
  active driver role on the active account → returns `null`
  **without** reading the delivery-run repository. This keeps
  unrelated flows independent of the run repo.
- Recognized driver delivery visibility shapes are:
  - enabled submit shape: `out_for_delivery` to-address shipment that
    satisfies `isConfirmDeliveryEligible`;
  - disabled pre-run visibility shape: driver-held `in_transit`
    to-address shipment with no pickup location, no partner, no pending
    downstream account hop, current controlling account still active,
    and current holder equal to the authenticated driver.
- Once cheap checks pass, exactly one repository read
  (`deliveryRunsRepository.findCurrentRunByDriverAccount`) returns
  one of:
  - `{ live: true, missing: false, expired: false, run_id }`;
  - `{ live: false, missing: true, expired: false, disabled_reason }`
    (no row);
  - `{ live: false, missing: false, expired: true, disabled_reason }`
    (`expires_at <= now`).
- `disabled_reason` for the non-live cases is resolved via
  `mapReadableMessage` against the existing dictionary keys
  `messageKeys.validation.shipmentConfirmDeliveryRunRequired` and
  `…RunExpired` — the same keys the orchestrator's
  `shipment_confirm_delivery_run_required` /
  `_run_expired` errors map to. Locale is threaded from the
  controller via `resolveLocale(req)`.

The gate is **read-only by contract**. Resolvers must not call
`endRunIfNotEnded` or otherwise mutate run state; lazy-ending an
expired row is owned exclusively by `ensureActiveDeliveryRun`
inside `performStartDeliveryRunAction`.

### Visibility → Descriptor Mapping

When the gate is `null` (cannot prove the run is the only
blocker), the resolver emits **no descriptor** for
`confirm_delivery`.

For the **OFD shape**, gate state drives `enabled`:

- `live: true` → descriptor is `enabled: true, disabled_reason: null`;
- `live: false` → descriptor is `enabled: false` with the
  gate-supplied `disabled_reason` (missing vs expired wording).

For the **driver-held `in_transit` pre-run shape** the descriptor is
**always** `enabled: false`. The `disabled_reason` is resolved at
the resolver via `mapReadableMessage` against
`messageKeys.validation.shipmentConfirmDeliveryRunRequired` —
Start Delivery Run is the user-recoverable next step regardless of
whether the gate observed a missing, expired, or (anomalously)
live run, because the shipment itself has not yet been fanned out
to `out_for_delivery`.

The same descriptor shape flows on both scanner-result and
detail-view; mobile renders it verbatim and never re-derives
availability from status / holder / run / account. The
visibility-only disabled descriptor never widens submit
authority — `performConfirmDeliveryAction` still rejects direct
POST with `shipment_confirm_delivery_not_eligible` while the
shipment remains `in_transit`.

### POST Defense-in-Depth

`performConfirmDeliveryAction` re-checks the run on every direct
POST. The orchestrator surfaces the existing distinct errors
`shipment_confirm_delivery_run_required` (no row) and
`shipment_confirm_delivery_run_expired` (`expires_at <= now`). A
stale or tampered descriptor cannot let a driver through.

### Active-Run Pickup / Self-Dispatch Fanout

When the actor is a driver who already has a live run for
`(active account, authenticated user)` and the freshly-picked-up
shipment satisfies `isStartDeliveryRunShipmentEligible`,
`performPickupAction` records the standard `picked_up` event then
records an additional `out_for_delivery` event in the same code
path. The fanout uses the same predicate, the same payload shape
(driver `to_holder`, `current_account_id` preserved), and the same
no-route-chain-mutation rule as `start_delivery_run`. Admin/ops
pickups never trigger the fanout (admin/ops do not carry their
own runs); missing or expired runs preserve the single-event
behavior; ineligible shapes (typed `partner` hop on `route_chain.hops[]`,
`collection_location_id` present, pending downstream hop, collection-
location delivery type) stay `in_transit`. No lazy run end is ever
triggered from the pickup path.

The same fanout rule applies to the **driver self-pickup branch** of
`performDispatchToDriverAction`: after the `transferred` event moves
custody from the account/location holder to the authenticated driver,
the orchestrator evaluates the resulting shipment shape and, when
the run is live and `isStartDeliveryRunShipmentEligible` returns
eligible, immediately records the standard `out_for_delivery` event.
Admin/operations dispatch never runs this branch. Without a live run,
driver self-pickup intentionally stops at driver-held `in_transit`,
but Scan and Track/detail still emit a disabled `confirm_delivery`
descriptor when that pre-run delivery shape is otherwise eligible.
The route-level Start Delivery Run surface owns the later transition
to `out_for_delivery`; direct `confirm_delivery` POST remains blocked
until that transition occurs.

## Mobile Action Surface (Scan and Track Boundaries)

The mobile shipment action surface is the rendering layer for
backend-emitted action descriptors. It is intentionally thin: it
renders the descriptor the backend returns and never re-derives
eligibility.

### Source Authority

- **Track-tap detail** uses `shipment.next_action` from
  `GET /shipments/:id/view`. The mobile `ShipmentViewScreen` does
  not consume `workspace.task` for shipment detail action
  authority.
- **Scan** uses `action` from
  `GET /shipments/by-tracking/:tracking_id/scanner-result`.
- **Workspace card / Track list row** uses `workspace.task`. This
  is the only consumer of `workspace.task`; it is **not** a
  shipment-detail action source.
- Both source surfaces (`next_action` and scanner `action`) emit
  the same descriptor shape — see § Portal Action Card Contract →
  Detail Response Shape and § Scanner Contract → Scanner Action
  Descriptor.
- **Pre-pickup logistics-driver self-claim is scan/detail action
  authority, not workspace discovery.** An account-held shipment
  that the logistics driver has not yet claimed must not appear in
  the driver's active workspace buckets merely because it is
  dispatchable. The driver scans the package (or opens the detail
  view through an authorized path), receives the backend
  `dispatch_to_driver` driver descriptor (localized from
  `messageKeys.shipmentAction.driverPickupForDelivery` /
  `messageKeys.shipmentAction.driverPickupForDropoff`), and
  confirms it. Only after that action moves `current_holder` to the
  driver does the shipment become active driver workspace work.

### Backend-Owned Availability

The backend owns action availability, descriptor copy, and
disabled state. Mobile must not infer eligibility from status,
holder, route shape, account, role, capability, or run state.
Disabled descriptors render the backend `disabled_reason` verbatim
and do not submit. Same actor + same shipment + same lifecycle
state must produce the same actionable outcome from Scan and
Track.

### Shared Confirmation Surface

Scan and Track use one shared confirmation surface (mobile
`ShipmentActionConfirmSurface`). The driver Confirm Delivery
descriptor — including its disabled variant — flows through that
single component on both entry paths.

### Driver Workspace Buckets

Driver workspace is an operational queue for work the authenticated
driver has already taken responsibility for, plus read-only recent
completion proof. It is not a broad discovery list for every shipment
the active account controls.

- **Active buckets (`in_custody` / `on_route`) are post-pickup
  driver work.** A shipment enters those buckets only after custody
  has moved to the authenticated driver. Account-held pre-pickup
  shipments are intentionally excluded, even when the scanner/detail
  action resolver would allow the driver to self-pickup through
  `dispatch_to_driver`.
- **Pickup-for-delivery starts from Scan or detail.** For a
  logistics account that currently controls an account-held shipment,
  the driver-facing `dispatch_to_driver` branch is the allowed
  claim path. Its label is backend-owned and key-backed
  (`messageKeys.shipmentAction.driverPickupForDelivery` for
  to-address final-mile,
  `messageKeys.shipmentAction.driverPickupForDropoff` otherwise);
  its submit body is empty for the driver branch.
- **Completed bucket is read-only history/proof.** `completed` is a
  workspace bucket, not a shipment lifecycle status. It means this
  driver's custody/work on the shipment recently ended, proven by a
  shipment event where the driver was the `from_holder`; mobile must
  not infer completion from local status strings or card state.
  Completed entries are bounded recent history so the driver can see
  that work did not disappear after a successful final action.
  - **Source.** Backed by `findRecentDriverCompletedShipmentIds` in [`events/shipments.events.repository.js`](../../src/modules/shipments/events/shipments.events.repository.js):
    rows of `event_type ∈ {delivered, transferred}` where
    `from_holder.holder_type === 'driver'`,
    `from_holder.user_id === authenticated driver`, and
    `reported_by_account_id === active account`. Rows are then
    reconciled against the shipment's current holder so a shipment
    the driver still actively holds cannot also land here.
    Pickup/self-claim transfers do **not** count as completed:
    `dispatch_to_driver` moves custody account/location → driver, so
    the driver is `to_holder`, not `from_holder`, and the repository
    filter excludes the row.
  - **Retention.** Bounded by a 7-day window (current default) and a
    50-row cap. The window is service-layer policy
    (`DRIVER_WORKSPACE_COMPLETED_WINDOW_MS`) and may be tuned
    without a schema change. No persistent completion flag exists on
    the shipment.
  - **Shape.** Completed entries omit the `task` descriptor and
    expose a `completed_at` timestamp (the event's `created_at`)
    plus the same display fields the active buckets carry. Most-
    recent completion is returned first.
  - **Pinned by tests.** Coverage:
    [`tests/shipments.driver-workspace.service.test.js`](../../tests/shipments.driver-workspace.service.test.js)
    (`getDriverWorkspace — completed bucket`).

### Completion / Fallback CTAs

After a successful submit (or when the descriptor is null and the
view is read-only), both Scan and Track surface the same shared
two-action completion / fallback area:

- **Back** — return to the previous screen (Scan: scanner home;
  Track: workspace list).
- **Scan** — enter the scanner flow.

The shared component does not hardcode Scan or Track context; the
two callers supply their own handlers. Both callers expose the
same labels. Workspace-card blocked-guidance UX/UI is undecided;
detailed skipped / blocked explanations belong in the Start
Delivery Run result summary unless product chooses otherwise (see
§ Reserved / Deferred → Open Lifecycle Decisions).

## Reserved / Deferred

This section enumerates lifecycle vocabulary, behaviors, and surfaces
that exist in the codebase or the schema but are **not** part of
current operational behavior. It is not a roadmap; it is the line
between "implemented and pinned by tests" and "out of scope for
current truth."

### Deferred Event Types

The `SHIPMENT_EVENT_TYPES` enum (in
[`lifecycle/shipments.lifecycle.constants.js`](../../src/modules/shipments/lifecycle/shipments.lifecycle.constants.js))
includes six event types that are **not** part of the current
operational lifecycle: `delivery_attempted`, `delivery_failed`,
`return_started`, `returned`, `corrected`, `disputed`. The action
layer does not emit them, and projection has no handler for them
(see § Event Projection Matrix → Event To Projection Matrix). The
enum entries exist for forward compatibility; this document treats
them as deferred until code or tests introduce them.

Projection behavior for unsupported / deferred event types: the
`HANDLERS` map in `events/shipments.events.projection.js` exposes only the
five happy-path handlers (`created`, `picked_up`, `transferred`,
`out_for_delivery`, `delivered`). `projectShipment` silently skips
any other `event_type` — projection is unchanged. Stored deferred
rows do not move the read model.

Confirmation derivation behavior for non-emitted deferred events:
`deriveConfirmationState` short-circuits to `'reported'` for any
`event_type` not in `{ picked_up, transferred, out_for_delivery,
delivered }`. The action layer does not produce these event types
today, and there is no test pinning the derivation result for
them. Treat the derivation behavior for deferred event types as
**unknown / needs follow-up** until code or tests introduce them.

### Deferred Correction / Dispute Layer

The schema admits a correction layer that the projection engine
does not yet honor:

- `shipment_events.corrects_event_id` (in
  [`events/shipments.events.model.js`](../../src/modules/shipments/events/shipments.events.model.js))
  exists and is documented to be set on `event_type === 'corrected'`
  rows; the projection skips the corrected event in favor of the
  corrector. The current implementation does not honor that semantic
  because `corrected` is not in `HANDLERS`.
- `CONFIRMATION_STATES` includes `'rejected'`, `'disputed'`, and
  `'corrected'`. The projection's `ADVANCING_CONFIRMATION_STATES`
  filter excludes these values (see § Event Projection Matrix →
  Advancing Confirmation-State Filter). Rows with these
  `confirmation_state` values do not advance the read model today.
- The wire-layer event-command validator restricts client-supplied
  `confirmation_state` to `{ 'reported', 'confirmed' }`. Deferred
  values cannot enter the system through the validator-protected
  path.

A future correction/dispute layer will introduce its own projection
rules; this document is updated when that happens.

### Deferred Return / Failure Lifecycle

The status enum includes `delivery_failed`, `returning`, and
`returned`; the event-type enum includes `delivery_attempted`,
`delivery_failed`, `return_started`, and `returned`. There is no
populated operational action flow in this document for these
states. They are documented as deferred until code and tests
introduce a return / failure path.

### Deferred `confirm_collection` Driver Branch

`confirm_collection` is admin/operations only at the route gate and
inside `performConfirmCollectionAction`. A driver branch for
recipient-collection confirmation is not implemented; surface and
predicate would have to be added before such a branch could exist.
The scanner contract (see § Scanner Contract → Fallback / Non-Action
Shapes) explicitly does not expose `confirm_collection`.

### Scanner Surface Boundaries

The current scanner surface emits a driver-only subset of the action
catalogue (see § Scanner Contract → Supported Scanner Actions). The
following actions are deliberately **not** exposed via the
scanner-result endpoint and are not part of current scanner truth:

- `receive_from_account`
- `report_handover`
- `report_delivered` (Path A escape hatch, Path B regular partner
  outcome report, and Path C current-controller closure)
- `confirm_collection`
- `start_delivery_run` (driver action, but route-level — not a
  per-shipment scanner descriptor; surfaced on the driver
  workspace / route bag, not the scanner-result envelope)

Those actions remain outside the scanner-result envelope. Admin/
operations close them through the detail-view action card; drivers
use scanner/detail for per-shipment self-pickup, the route-level
Start Delivery Run surface for route fanout, or the workspace list
after they already hold custody. Mobile clients calling
`GET /shipments/by-tracking/:tracking_id/scanner-result` for those
shapes receive a `shipment_view` envelope (with the same
`next_action` the detail view would emit, when applicable).

### Customer-Account Lifecycle

Customer-origin **create** is current truth — see § Lifecycle Flows
→ Customer Account Create. The customer-create resolver
(`resolveCustomerOriginLocationContext` in `shipments.service.create.js`)
derives sender / origin city from the active customer account and
its single active customer location, forbids client-supplied
`sender` / `current_account_id` / mismatched `from_city_id`, and
seeds `current_account_id` to the active customer account so the
existing post-create action surfaces operate.

The deferred portion is the **customer-driven downstream action
surface**: customer-account drivers as per-shipment actors,
customer collection-location UI, and any customer-origin lifecycle
behavior beyond what falls out of the existing role/holder model.
The current operational action layer (admin/operations, drivers
under a logistics or customer account, location holders, regular/
off-platform partner holders) carries customer-origin shipments
through the same flows as logistics-origin shipments after pickup.

### Other Reserved Items

- `ASSIGNMENT_TYPES` and `active_assignment` exist on the shipment
  schema; they are not part of the lifecycle's current `next_action`
  / event surface and are out of scope here.
- `status_reason_code` exists on the shipment schema with a `null`
  default; no code path writes it in the happy-path lifecycle today.
  It is reserved for future status-reason annotation.
- The deferred-state derivation for non-emitted event types
  (`delivery_attempted`, `delivery_failed`, `return_started`,
  `returned`, `corrected`, `disputed`) is **unknown / needs
  follow-up** as documented above.

### Open Lifecycle Decisions

These are unresolved product or architecture decisions that affect
the lifecycle but are not yet implemented. They are listed so the
canonical doc names them explicitly rather than letting them drift
into invisible TODOs.

- **Portal alignment for the corrected `dispatch_to_driver`
  semantics and admin/operations `Report Delivered` (Path C).**
  Backend is current truth; the portal admin/operations rendering
  must reflect that `dispatch_to_driver` is custody-only and that
  `Report Delivered` is available without forcing a fake driver
  OFD step. Until that alignment lands, portal labels and tests
  may still imply the old semantics.
- **Per-shipment Start Delivery Run result summary UX.** The
  backend returns a per-shipment result list (`started` / `skipped`
  / `error` with typed reasons). The mobile UX for showing those
  results to the driver after a batch run is unresolved.
- **Workspace task copy ownership cleanup.** Labels and
  disabled-reasons must be backend-owned and localizable; the
  workspace-card blocked-guidance UX/UI is undecided. This is
  **not** a requirement to add per-card helper messages; detailed
  skipped / blocked explanations belong in the Start Delivery Run
  result summary unless product explicitly chooses otherwise.
- **Three-path `report_delivered` cascade ranking.** Path A → B →
  C is structurally disjoint (see § Next Action Cascade). If a
  future product change makes any two paths overlap, the cascade
  ordering rule must be re-derived from code; do not collapse the
  predicates.
- **Customer collection-location semantics.** Customer-origin create
  blocks collection-location at the portal in v1; backend retains
  collection-location support for non-customer creators. Whether
  customer collection-location is exposed (and what UX it gets) is a
  future product decision.
- **Driver `confirm_collection`.** Reserved (see Deferred
  `confirm_collection` Driver Branch); not implemented today.

## Compatibility Boundaries

This section pins what integrations can rely on today and what they
cannot. It is the contract that older docs and any future
integrators should treat as authoritative for the current
implementation.

### Event Log Compatibility

- v3 `shipment_events` rows do **not** carry pre-v3 fields. The
  schema in
  [`events/shipments.events.model.js`](../../src/modules/shipments/events/shipments.events.model.js)
  removes `action`, `status_before`, `status_after`,
  `confirmation_method`, `proof_ref`, `reason_code`,
  `override_reason`, `confirmed_by_user_id`, and `confirmed_at`.
  Integrations must read the current schema directly; legacy field
  names are not retained for compatibility.
- Status, current holder, current account, and last-event timestamp
  are **projection outputs on the shipment record**, not event-row
  status fields. Integrations must read them from the shipment, not
  from individual event rows. See § Data Shape → Shipment Event
  Record.
- Per-shipment ordering authority is `sequence_no`, not array
  position and not document timestamps. The unique
  `(shipment_id, sequence_no)` index is the contract.

### Projection Compatibility

- `projectShipment` writes only the four projection fields
  (`PHASE_2B_PROJECTION_FIELDS`):
  `current_status`, `current_holder`, `current_account_id`,
  `last_event_at`. Anything else returned in the projection delta
  is preserved unchanged from the baseline.
- `route_chain`, `origin_account_id`, sender/recipient
  snapshots, `delivery_type`, `collection_location_id`, pricing fields,
  package-row counts, and fulfillment fields are **not projection
  outputs**. Integrations must not expect projection to derive,
  rewrite, or otherwise touch these fields.
- Only events with `confirmation_state ∈ { 'reported', 'confirmed' }`
  advance projection. See § Event Projection Matrix → Advancing
  Confirmation-State Filter. Integrations that expect deferred
  states to move the read model are operating outside the contract.

### Action Surface Compatibility

- Client-facing lifecycle mutations go through
  `POST /shipments/:id/actions/<business-action-name>`. Each action
  endpoint enforces its own eligibility predicate and constructs
  `from_holder` / `to_holder` server-side.
- `POST /shipments/:id/events` is the **operator-admin recording
  surface**. It is NOT the portal/mobile lifecycle path. Integrations
  must not bypass the action endpoints to record lifecycle events
  through `/events` — they would skip every action-layer eligibility
  predicate (current control, expected receiver, driver actor,
  accepted custody, partner-shape gating, etc.).
- The action layer is the only authority that builds holder
  snapshots. Clients (portal, mobile, third-party integrations
  calling action endpoints) must not construct `from_holder` /
  `to_holder` payloads. The action endpoints' empty-body and
  driver-select validators reject any field they did not expect.
- `confirmation_state` is server-derived. Client-supplied advisory
  values are accepted only when in `{ 'reported', 'confirmed' }`,
  and the persisted value is whatever
  `deriveConfirmationState` decides.

### `next_action` Compatibility

- The detail view emits **one `next_action`** (or `null`). The
  cascade is `resolveShipmentNextAction`. Integrations that read
  detail responses must not expect more than one action descriptor.
- There is **no** `available_actions` payload. The action surface
  is intentionally a single-emission cascade; this document does
  not promise a multi-action matrix and one is not planned in
  current truth.
- Detail-view clients must remain thin renderers of whatever
  `next_action` carries. Scanner clients must follow the scanner-result
  contract in § Scanner Compatibility. Integrations that decide
  eligibility client-side will diverge from the cascade and from
  per-action predicates the moment the cascade evolves; clients must
  rely on the backend's emitted descriptor.

### Portal Compatibility

- The portal action card (see § Portal Action Card Contract)
  branches only on the `requires` array. Same-key/same-endpoint
  descriptors with role-aware or `delivery_type`-aware labels are
  rendered identically because the renderer does not switch on
  `key`.
- Backend label, method, and endpoint are the source of truth.
  Portal i18n holds only the no-action and submit/error fallback
  strings; per-action labels come from the backend.
- Backend additions of new descriptor shapes that share the
  existing `requires` patterns require **no portal change**. Adding
  a new descriptor type (a `requires` field type other than
  `driver_select`) is a breaking change for the renderer.

### Scanner Compatibility

- The scanner-result envelope shape is one of two:
  `result_type: 'action'` or `result_type: 'shipment_view'`. No
  third envelope type. Mobile parses these via
  `isScannerResultResponse`; any other shape is
  `InvalidScannerResultResponseError`.
- The action object emitted by the scanner-result endpoint has
  **eight fields**: `key`, `label`, `screen`, `method`, `endpoint`,
  `requires`, `enabled`, `disabled_reason`. The shared
  action-authority fields are `key`, `label`, `method`, `endpoint`,
  `requires`, `enabled`, and `disabled_reason`; `screen` is
  scanner-routing metadata only. The same descriptor shape is
  emitted by the detail-view `next_action` (without `screen`) —
  see § Portal Action Card Contract → Detail Response Shape. The
  mobile parser's `ALLOWED_SCANNER_ACTION_KEYS` enforces a
  client-side allowlist; legacy fields (`type`, `confirmation`,
  `confirmation_type`) and any other extra field invalidate the
  envelope.
- `ScannerAction.key` is an arbitrary string at the type layer and
  the parser does not enforce a closed action-key set. New scanner
  action keys can be added by backend without mobile-side type
  changes.
- Unknown `screen` values are **explicit unsupported state**, not
  implicit submit. Mobile shows the unsupported panel and offers
  "scan another"; integrations must not assume mobile will silently
  fall back to a submit.

### Routing Compatibility

- The **account-backed network partner** flow (typed `account` hops
  on `route_chain.hops[]`) and the **regular/off-platform partner**
  flow (typed `partner` hop on `route_chain.hops[]`, custody held via
  `current_holder.partner_id` after handoff) are distinct route modes
  (see § Routing Modes). They share lifecycle vocabulary but are
  governed by separate predicates and produce different events.
  Integrations must not collapse them.
- A partner reference grants no Shanoo standing of its own (see
  § Authority Model → Partner References). A regular/off-platform
  partner is not a Shanoo lifecycle actor.
- `current_account_id` moves only through `applyAccountResponsibility`
  on `account` `to_holder` events. Integrations that rely on
  driver/location/partner/recipient/sender to_holders to move
  account control are operating outside the contract.

### Collection-Location Compatibility

- `collection_location` is a **delivery mode/subsystem selector**, not
  authority. It selects the recipient-collection branch through
  the lifecycle and toggles two projection auto-transition rules
  (see § Collection-Location Subsystem). It does not by itself create
  or move account control.
- The two projection routes to `'ready_for_collection'` (final
  account-hop branch and location-holder branch) are stable. Both
  fire on reported and confirmed shapes. Integrations that read
  `current_status` to drive recipient collection can rely on the
  persisted status value `ready_for_collection`; the user-facing
  label is backend-resolved and must not be derived client-side
  from the status key.

### Explicit Non-Promises

The following are **not** part of the current contract:

- No multi-action / `available_actions` payload.
- No customer-account lifecycle behavior.
- No requirement to archive, move, or delete older lifecycle docs
  for the canonical doc to be authoritative. Historical material
  remains in place; see § Historical Notes.

## Historical Notes

This canonical document is the **current-truth entry point** for
shipment lifecycle behavior; a reader plus the code and tests has
everything they need. Superseded lifecycle plans, audits, prompts,
phase notes, and v1/v3 transition documents are historical / source
material under `docs/archived/shipment-lifecycle/` — useful only when
reading old PRs, commits, or incident notes. They are **not**
required reading and **not** authoritative; when an archived doc
conflicts with this document or the code, this document and the code
win. Common stale markers in older docs include phase-era constant
names, the legacy `available_actions` planning vocabulary, the
retired `planned_account_id` field name, and the pre-v3 holder type
set — historical context, not current contract. A per-document
disposition table is deliberately not maintained here: it drifts
into a stale inventory the moment archived files move or are pruned.

Adjacent foundation docs (`auth.md`, `capability-model.md`,
`contacts.md`, `conventions.md`, `identity.md`, `partners.md`,
`portal.md`) are active references this document links to where
appropriate; they are **not** lifecycle-history material.

Smart timeline docs (`smart-timeline-architecture.md` and
`smart-timeline-implementation-plan.md`) are active read-side shipment-story
references. They do not define lifecycle mutation, route-chain custody,
projection, scanner, or next-action policy.

## Change Log

Milestones are summarized; per-slice process narrative is not
retained here. Code and tests are authoritative for current behavior.

- 2026-05-06 — Initial canonical document: vocabulary, data shape,
  authority model, event projection matrix, confirmation-state
  derivation, routing modes, lifecycle flows, API surface, next-action
  cascade, portal action-card and scanner contracts, reserved /
  deferred behavior, and compatibility boundaries.
- 2026-05-09 — Folded the landed Delivery Run lifecycle correction
  (corrected `dispatch_to_driver` to record `transferred`;
  `start_delivery_run`, the scanner-only same-account driver
  substitution action now named `take_custody`,
  `origin_last_mile_handoff`; `report_delivered` Path C), Scan / Track
  Action Parity (shared scanner/detail descriptor shape with
  `requires` / `enabled` / `disabled_reason`; active-run pickup
  fanout), and customer-origin create as current truth. Added
  § Delivery Run Subsystem and § Mobile Action Surface.
- 2026-05-14 — Folded the shipments-service ownership split. Added
  § Service Ownership Model and refreshed every file anchor to the
  post-split `events/`, `lifecycle/`, `route_chain/`, `route_plan/`
  paths.
- 2026-05-17 — Updated the lifecycle architecture to reflect current
  `main`: the single persisted collection status is
  `ready_for_collection` and the create-time status is
  `awaiting_pickup` (`created` is the birth/timeline event only);
  action labels are backend-owned via `messageKeys.shipmentAction.*` +
  `mapReadableMessage(..., locale)`; `lifecycle_version` is a
  write-conflict concurrency token; the DisplayValue response contract
  and `normalizeActionDescriptor` shared shape are documented; and
  § Service Ownership Model → File Layout reflects current shipment
  module ownership.
- 2026-05-20 — Unified scanner-only same-account driver-to-driver
  custody substitution under one canonical action `take_custody`
  (endpoint `POST /shipments/:id/actions/take-custody`). Admits
  `in_transit` and `out_for_delivery` shapes. Eligibility is proven by
  a post-custody eligibility check that re-runs the direct scanner
  resolver against an in-memory post-custody shipment copy; only the
  four approved follow-ups (`confirm_delivery`,
  `transfer_to_location`, `transfer_to_account`,
  `transfer_to_partner`) surface the action. Dynamic descriptor label
  is selected by the post-custody direct scanner action — Take Over
  Delivery, Take Over Drop-off, or Take Over Handover — through the
  shared message-key dictionary. Submit records exactly one
  `transferred` event, preserves `current_status` /
  `current_account_id` / `route_chain`, and does not execute the
  follow-up action; the scanner rescans to resolve the next step.
