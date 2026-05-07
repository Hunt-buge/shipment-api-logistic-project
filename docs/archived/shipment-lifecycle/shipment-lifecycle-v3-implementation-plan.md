# Shipment Lifecycle v3 Implementation Plan

> **Historical note.** This document is source material. For current shipment lifecycle truth, use [`shipment-lifecycle-architecture.md`](../../architecture/shipment-lifecycle-architecture.md); code and tests remain authoritative.

Date: May 1, 2026

Scope: planning only. This document is the full backend implementation plan for `shanoo-api` shipment lifecycle v3. It does not implement code.

Plan rule: no legacy compatibility layer, no dual request fields, no silent fallback mapping, and no old lifecycle usability patching.

## Executive Decision

Use `shipment_events` as the v3 event-history foundation. The collection (formerly named `shipment_transfer_logs`, renamed in `chore/shipment-events-naming` before Phase 1) is the single physical event store.

Do not introduce a parallel event collection. Evolve the existing `shipment_events` schema into the v3 lifecycle event store, and make shipment status/current-holder projection derive from that event history.

The previous audit was correct that the pre-v3 schema is not v3-ready. The correction is that this does not imply a new collection. The existing `shipment_events` collection already has the key event-history foundation: `shipment_id`, `sequence_no`, action/event-like rows, holder snapshots, actor fields, proof metadata, and timestamps.

The implementation plan below treats `shipment_events` as the physical collection and evolves its schema, repository, service role, and tests into v3 event-store behavior.

## 1. Current State Audit

### Canonical Architecture

- `docs/architecture/shipment-lifecycle-v3.md` defines shipments as event-backed operational records.
- Events represent what happened.
- `current_status` and `current_holder` are projections from event history.
- A later valid event overrides earlier events unless corrected or disputed.
- `confirmation_state` belongs to events, not shipment status or holder records.
- Corrections and disputes append history and affect projection interpretation without deleting history.
- Locations and partners are separate holder concepts.

### Current Shipment Model

- `src/modules/shipments/shipments.model.js` stores mutable projection fields directly: `current_status`, `current_holder`, `active_assignment`, `status_reason_code`, and `last_transfer_at`.
- The status enum is missing `awaiting_pickup`.
- The holder enum only supports `account`, `location`, `driver`, and `recipient`.
- The holder shape is missing partner, sender/recipient person-holder references, and unresolved/unknown references.
- The sender/recipient shipment snapshots currently need to be treated as person snapshots only, not account/location references.

### Current Shipment Events Model

- `src/modules/shipments/shipment_events.model.js` is the current history table (renamed from `shipment_transfer_logs.model.js`).
- It already has ordered rows through `sequence_no`.
- It stores `action`, `from_holder`, `to_holder`, `status_before`, `status_after`, `initiated_by_user_id`, proof fields, and timestamps.
- It lacks v3 `event_type`, `confirmation_state`, correction/dispute relationships, partner/sender/recipient/unresolved holders, and a projection role.
- `status_before`, `status_after`, and `occurred_at` should not be carried into the v3 event contract. Lifecycle state must be derived from event history, not stored per event.

### Current Service Behavior

- `src/modules/shipments/shipments.service.js` directly mutates shipment projection through `updateShipmentCustodyTransfer`.
- It writes shipment events after or alongside projection mutation for create, pickup, receive-at-location, handover, dispatch, and delivery.
- The current order of truth is backwards for v3: projection is changed by service logic, then a log is written. V3 requires event append first, then projection from event history.

### Current API Surface

- `src/modules/shipments/shipments.routes.js` exposes old action endpoints: `/pickup-from-sender`, `/receive-at-location`, `/handover-to-account`, `/dispatch-to-driver`, and `/deliver-to-recipient`.
- `src/modules/shipments/shipments.validation.js` validates endpoint-specific payloads and `confirmation_method`.
- `src/modules/shipments/shipments.controller.js` formats reads from mutable shipment projection fields.

### Partner And Location Boundary

- `partners` are account-scoped organization/actor references.
- `locations` are account-owned physical facilities/places.
- Lifecycle v3 must support both as holder references without merging them.

## 2. V3 Conflicts And Locked Decisions

### Conflict: Pre-V3 Events Are Not Yet V3 Events

The `shipment_events` collection has the right historical position but not the right schema or behavior. (Pre-cleanup, this collection was named `shipment_transfer_logs` and treated as a secondary transfer audit.)

Decision: evolve `shipment_events` into the v3 event store. Keep the physical collection. Change its lifecycle meaning from secondary transfer audit to authoritative event history.

### Conflict: Projection Is Mutated Directly

The current repository method `updateShipmentCustodyTransfer` lets services directly set `current_status` and `current_holder`.

Decision: lifecycle services must append a shipment-event row, recompute projection from ordered rows, and persist the resulting shipment projection inside the same transaction.

### Conflict: Confirmation Is Modeled As Method

The current model uses `confirmation_method` values like `scan`, `otp`, `signature`, and `manual_override`. V3 requires `confirmation_state` on events.

Decision: add `confirmation_state` as the canonical event state with `reported`, `confirmed`, `rejected`, `disputed`, and `corrected`. Keep proof/method fields only as evidence metadata, not lifecycle state.

### Conflict: Corrections And Disputes Do Not Exist

Current rows cannot mark an earlier event corrected or disputed, and projection cannot skip/fall back based on those states.

Decision: model correction as a `corrected` event type with `corrects_event_id`. Model dispute as a `disputed` event type with `confirmation_state = disputed` where applicable. Projection must honor both behaviors.

### Conflict: Holder Shape Is Too Narrow

V3 holder types are `account`, `driver`, `location`, `partner`, `sender`, and `recipient`. `unknown` / `unresolved` may be added only if required by the lifecycle document. `contact` is not a v3 lifecycle holder type for Phase 1.

Decision: expand holder snapshots on both shipment projection and shipment-event rows for operational/logistics holders and person-backed sender/recipient holders. Do not use location as partner, and do not require partner plus location for the same holder. Keep sender and recipient as person snapshots on the shipment, and allow holder snapshots to point at that person identity without carrying account/location authority.

### Decision: Customer Account Sender Defaults (Phase 2A)

For Phase 2A, the system will use the customer account's primary location contact as the default sender when a shipment is created by a customer account.

Rules:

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

Do not add:

- `sender.customer_account_id`
- `sender.location_id`
- `account.primary_contact`

Do not create or resolve a contact from the location contact for Phase 2A.

Out of scope and deferred:

- multiple locations per account for sender selection
- separate account-level primary contact
- `sender.customer_account_id`

Rationale: this simplifies Phase 2A implementation and covers the majority of real-world cases without introducing unnecessary flexibility or additional modeling complexity.

### Conflict: Old Action Endpoints Encode Old Lifecycle

The current action endpoints bake old state transitions into route names and validation.

Decision: replace old lifecycle mutation endpoints with v3 event commands. Do not support both old and new lifecycle command shapes.

## 3. Implementation Phases

### Phase 1: Lock V3 Event Contract And Evolved Shipment-Events Schema

#### Goal

Lock the v3 event contract inside `shipment_events` before implementing workflow behavior.

Phase 1 is schema/contract foundation only. It must not introduce endpoint-specific event types, old action compatibility, or projection behavior beyond the fields required for Phase 2.

#### Files to modify

- `src/modules/shipments/shipment_events.model.js`
- `src/modules/shipments/shipment_events.repository.js`
- `src/modules/shipments/shipments.model.js`
- `src/modules/shipments/shipments.validation.js`
- `src/modules/shipments/shipments.controller.js`
- `src/config/messageKeys.shared.json`
- `src/utils/responseMessages.js`

#### Files to add

- `src/modules/shipments/shipment_lifecycle.constants.js`

#### Canonical event types

Use exactly this canonical set:

```text
created
picked_up
transferred
out_for_delivery
delivery_attempted
delivered
delivery_failed
return_started
returned
corrected
disputed
```

Rules:

- Do not introduce endpoint-specific event types such as `receive_at_location`, `handover_to_account`, or `dispatch_to_driver`.
- Custody movement must be represented through `from_holder` and `to_holder`.
- `transferred` is the only generic custody movement event.
- If an old endpoint name appears in service/controller code later, it must map to a v3 command decision before persistence, not become an event type.

#### Confirmation states

Use exactly:

```text
reported
confirmed
rejected
disputed
corrected
```

Rules:

- Do not use `unconfirmed`.
- `corrected` may be used as `confirmation_state` on the event being superseded; correction rows still use `event_type = corrected` plus `corrects_event_id`.
- `rejected` is a canonical event confirmation state and is distinct from `disputed`.

#### Holder types

Keep:

```text
account
driver
location
partner
sender
recipient
```

Optional only if required by the lifecycle document:

```text
unknown
unresolved
```

Remove from v3 holder constants:

```text
contact
```

Rules:

- A location is an account-owned physical facility/place.
- A partner is an account-scoped organization/actor reference.
- Sender and recipient are person-backed physical custody holder types.
- Sender/recipient snapshots may contain only `name`, `phone`, optional `contact_id`, optional `company_name`, and optional `external_id`.
- Sender/recipient snapshots must not contain `account_id`, `location_id`, `partner_id`, or branch/location/account role fields.
- Even for business deliveries, the shipment is addressed to a person with a phone number. Company information is metadata only.
- Do not use generic `contact` with a role flag as a lifecycle holder type.
- Model sender or recipient custody as `holder_type = sender` or `holder_type = recipient`, optionally linked through the corresponding shipment person snapshot `contact_id`.
- Do not model sender or recipient custody as `holder_type = contact` plus role metadata.
- Sender/recipient custody does not grant account authority. Lifecycle permissions must come from account responsibility fields and event/reporting rules.
- Sender/recipient = human identity layer and possible physical custody holder. Accounts/locations/partners/drivers = operational/logistics layer. Account fields = authority/responsibility layer. These must never be mixed.

#### Event fields

Keep in the v3 shipment-event contract:

```text
shipment_id
sequence_no
event_type
from_holder
to_holder
confirmation_state
corrects_event_id
initiated_by_user_id
reported_by_account_id
created_at
```

Remove from the v3 event contract:

```text
status_before
status_after
occurred_at
```

Rules:

- Do not introduce `occurred_at` in Phase 1.
- Use the document timestamp `created_at` as the event ordering timestamp for now, with `sequence_no` as the authoritative per-shipment order.
- All lifecycle state must be derived from event history, not stored per event.
- `status_before` and `status_after` must not remain part of the v3 event contract because they encode projected state onto individual events.

#### Deliverables

- Add a shared lifecycle constants module with canonical statuses, event types, holder types, and confirmation states.
- Evolve `shipment_events.model.js` around the canonical v3 event contract.
- Keep the physical collection name `shipment_events`.
- Replace action-style `action` semantics with `event_type` semantics.
- Expand holder snapshots for account, driver, location, partner, sender, recipient, and optional unknown/unresolved.
- Normalize sender/recipient shipment snapshots to person-only shape: `name`, `phone`, optional `contact_id`, optional `company_name`, and optional `external_id`.
- Remove v3 dependency on per-event `status_before`, `status_after`, and `occurred_at`.
- Keep `corrects_event_id` as the correction link required for projection logic.

#### Acceptance criteria

- Shipment-event rows can represent the canonical v3 event type set and no endpoint-specific event types.
- Movement events can represent custody movement using only `from_holder` and `to_holder`.
- `transferred` is the only generic custody movement event type.
- `confirmation_state` allows only `reported`, `confirmed`, `rejected`, `disputed`, and `corrected`.
- `contact` is not present in v3 holder constants.
- `sender` and `recipient` are present as person-backed physical custody holder types.
- Sender and recipient shipment snapshots are backed by optional `contact_id` where a contact record exists.
- `status_before`, `status_after`, and `occurred_at` are not part of the v3 event contract.
- Partner and location holder references are structurally distinct.

#### Not allowed

- No parallel event collection alongside `shipment_events` in this phase.
- No old holder aliases such as `branch` or `operations` in v3 constants.
- No endpoint-specific event types.
- No `unconfirmed` confirmation state.
- No generic `contact` holder type.
- No sender/recipient holder represented as `contact` plus role metadata.
- No sender/recipient holder carrying `account_id`, `location_id`, `partner_id`, or operational authority.
- No fallback from missing v3 fields to old shipment-event semantics.

### Phase 2: Build Projection Engine Over Shipment Events

#### Scope

- Add a pure projection module that accepts ordered shipment-event rows.
- Return projected `current_status`, `current_holder`, `last_event_at`, latest dispute summary, and latest correction summary.
- Implement the engine rule from the architecture document: latest valid event wins unless corrected or disputed.
- Skip events corrected by a later `corrected` event whose `corrects_event_id` targets them.
- Prevent disputed events from overriding the last accepted projection, while exposing disputed/unverified state.
- Derive status from event type sequence and holder movement, not from per-event `status_before` or `status_after` fields.

#### Acceptance criteria

- Projection can be unit-tested without Express or Mongo.
- Projection is deterministic from event rows sorted by `sequence_no`.
- Projection does not require `status_before`, `status_after`, or `occurred_at`.
- Correction and dispute behavior is covered before wiring endpoints.

#### Not allowed

- No service-specific projection decisions outside the projection module.
- No direct lifecycle mutation of `current_status` or `current_holder` except by persisting projection output.
- No fallback to old service rules when projection cannot decide.

### Phase 3: Convert Shipment Creation To Event-Backed Projection

#### Scope

- Keep existing shipment creation validation for accounts, cities, contacts, package types, and packages unless directly conflicting with v3.
- In the create transaction, create shipment, packages, and one initial shipment-event row.
- Derive initial shipment projection from the initial event row.
- Implement the creation rule: if the creating account physically holds or already received the shipment, creation starts as `confirmed` with holder set to that account/location.
- If the creator does not physically hold the shipment, creation must explicitly define initial holder and confirmation meaning. No ambiguous holder.

#### Acceptance criteria

- Creation writes exactly one initial lifecycle event row with `event_type = created`.
- Shipment `current_status` and `current_holder` equal projection output from the event row.
- Client-supplied projection fields remain forbidden.

#### Not allowed

- No `create_shipment` event type.
- No direct hand-built projection in service after event append.
- No ambiguous initial holder.

### Phase 4: Replace Lifecycle Action Commands With V3 Event Commands

#### Scope

- Introduce a v3 lifecycle command endpoint, preferably `POST /shipments/:id/events` or an equivalent explicit event-command route.
- Support the canonical event type set only.
- Validate event payloads through event-type-specific rules.
- Append event row, recompute projection, persist projection, and return shipment in one transaction.
- Remove old action-route behavior from lifecycle mutation paths.

#### Acceptance criteria

- Every lifecycle change creates a shipment-event row first.
- Projection after the command is computed from event history.
- Partner, location, account, driver, sender, recipient, and optional unresolved holder validation is explicit by holder type.
- Sender/recipient holder validation must treat them as person custody holders, not account/location/partner holders.
- Old action concepts like receive-at-location and dispatch-to-driver are represented through `event_type = transferred` with appropriate `from_holder` and `to_holder`.

#### Not allowed

- No dual old/new request body fields.
- No silent mapping from old action payloads to v3 events.
- No old action endpoint kept alive as a compatibility path.
- No endpoint-specific event types.

### Phase 5: Implement Corrections And Disputes

#### Scope

- Add correction behavior through `event_type = corrected` and `corrects_event_id`.
- Add dispute behavior through `event_type = disputed` and `confirmation_state = disputed` where applicable.
- Enforce account standing: accounts can correct their own events; accounts can dispute relevant events from another participating account; single-account mistakes use correction, not dispute.
- Implement dispute resolution through later correction or a later confirmed event that settles the disputed projection path.

#### Acceptance criteria

- Corrected events do not determine projection.
- Disputed events do not override the last accepted holder.
- Both involved accounts can see unresolved disputes.
- Original history remains append-only.

#### Not allowed

- No deletion of incorrect event rows.
- No default operator/Shanoo intervention path.
- No dispute for a single-account-only mistake.

### Phase 6: Update Reads, Lists, Scanner, And Formatting

#### Scope

- Keep shipment reads/lists powered by stored projection fields, but guarantee those fields are produced only by the event projection engine.
- Add event history read support if needed, likely `GET /shipments/:id/events`.
- Update scanner-result behavior so it returns v3 event command actions, not old `/pickup-from-sender` actions.
- Update status and holder formatting for `awaiting_pickup`, partner, sender, recipient, and optional unresolved holders.
- Update sender/recipient response formatting as person snapshots only.
- Expose dispute/unverified projection state where the architecture requires it.

#### Acceptance criteria

- Read/list views display v3 projection accurately.
- Unknown holder types are not collapsed to `account`.
- Scanner actions point to v3 event commands only.

#### Not allowed

- No formatter fallback that hides invalid holder types as account.
- No hiding disputed/unverified holder state.
- No old scanner endpoint in v3 action response.

### Phase 7: Retire Old Lifecycle Semantics

#### Scope

- Remove direct lifecycle use of `updateShipmentCustodyTransfer`.
- Remove old lifecycle action validators/controllers/routes, or make them explicitly unsupported if routes must remain temporarily visible.
- Rename code-level helpers toward event language where useful while keeping the physical collection as `shipment_events`.
- Remove old message keys only after route/controller references are gone.

#### Acceptance criteria

- No lifecycle service directly sets `current_status` or `current_holder`.
- No active old action endpoint performs lifecycle mutation.
- Search for old action names returns only removed tests, migration notes, or explicit unsupported-route handling.

#### Not allowed

- No compatibility wrapper.
- No dual shipment-event plus event collection write path.
- No preserving old action behavior for portal/mobile convenience.

## 4. Files To Change

### Primary Shipment Files

- `src/modules/shipments/shipments.model.js` - expand projection status and holder schema.
- `src/modules/shipments/shipments.repository.js` - remove direct lifecycle mutation as public lifecycle API; add projection persistence method.
- `src/modules/shipments/shipments.service.js` - replace direct action mutation with event append plus projection recompute.
- `src/modules/shipments/shipments.controller.js` - replace old action handlers with v3 event command handlers and read formatting updates.
- `src/modules/shipments/shipments.validation.js` - replace action validators with v3 event validators.
- `src/modules/shipments/shipments.routes.js` - remove old mutation routes and add v3 event command/history routes.

### Event Store Files

- `src/modules/shipments/shipment_events.model.js` - evolve schema into v3 event store.
- `src/modules/shipments/shipment_events.repository.js` - evolve repository into append/read ordered event-store operations.
- `src/modules/shipments/shipment_events.projection.js` - new pure projection engine over ordered shipment-event rows.
- `src/modules/shipments/shipment_lifecycle.constants.js` - new shared constants module.

### Supporting Files

- `src/config/messageKeys.shared.json` - add v3 status, holder, event, correction, dispute, and validation keys.
- `src/utils/responseMessages.js` - add readable messages for v3 keys.
- `src/modules/partners/partners.service.js` - use only for partner lookup/validation.
- `src/modules/locations/locations.service.js` - use only for location lookup/validation.
- `src/modules/shipment_packages/*` - change only if package-level event/projection behavior is required.

## 5. Tests To Add Or Update

### Add New Focused Tests

- `tests/shipments.shipment-events.model.test.js`
- `tests/shipments.shipment-events.repository.test.js`
- `tests/shipments.shipment-events.projection.test.js`
- `tests/shipments.v3.create.service.test.js`
- `tests/shipments.v3.events.service.test.js`
- `tests/shipments.v3.corrections.service.test.js`
- `tests/shipments.v3.disputes.service.test.js`
- `tests/shipments.v3.events.endpoint-spec.test.js`
- `tests/shipments.v3.scanner-action.service.test.js`
- `tests/shipments.v3.read.service.test.js`

### Rewrite Old Lifecycle Tests

- `tests/shipments.pickup-from-sender.*.test.js`
- `tests/shipments.receive-at-location.*.test.js`
- `tests/shipments.handover-to-account.*.test.js`
- `tests/shipments.dispatch-to-driver.*.test.js`
- `tests/shipments.deliver-to-recipient.*.test.js`

These should not be patched to preserve old behavior. They should be replaced with v3 event command expectations.

### Keep And Update Carefully

- `tests/shipments.create.service.test.js`
- `tests/shipments.create.endpoint-spec.test.js`
- `tests/shipments.read.service.test.js`
- `tests/shipments.detail.endpoint-spec.test.js`
- `tests/shipments.list.endpoint-spec.test.js`
- Label generation tests, unless label behavior starts depending on lifecycle event history.

### Critical Test Cases

- Creation by holder account creates a confirmed initial event row in `shipment_events`.
- Creation without physical holder creates explicit `awaiting_pickup` or another explicitly defined initial projection. No ambiguity.
- `awaiting_pickup` is tested as a first-confirmed-physical-custody boundary, not as a `handover_method = request_pickup` branch; customer drop-off, logistics pickup, internal fleet pickup, and other first-custody paths can all start from it.
- Later valid event overrides earlier event.
- Event type `transferred` changes custody only through `from_holder` and `to_holder`.
- Corrected event is skipped by projection.
- Disputed event does not override last accepted holder.
- Partner holder does not require location.
- Location holder does not require partner.
- Sender and recipient remain person snapshots, may be physical custody holders, and do not collapse to account, location, partner, or operational authority records.
- Optional unresolved holders do not collapse to account.
- Old lifecycle endpoints do not mutate lifecycle.
- No service lifecycle path calls `updateShipmentCustodyTransfer` directly.

## 6. Explicit Non-Goals

- No parallel event collection alongside `shipment_events`; the renamed collection is the single event store unless a later technical spike proves it cannot safely evolve.
- No shipment-event-as-audit plus event-store dual history.
- No support for both old and new lifecycle APIs.
- No dual request fields.
- No silent fallback mapping.
- No compatibility bridge from old action payloads to v3 event commands.
- No endpoint-specific event types such as `receive_at_location` or `dispatch_to_driver`.
- No per-event `status_before` or `status_after` in the v3 event contract.
- No generic `contact` holder type in the v3 holder contract.
- No sender/recipient holder modeled as generic contact plus role metadata.
- No sender/recipient holder carrying account/location/partner references or operational authority.
- No merging partners and locations.
- No making partner linkage imply participation, confirmation, dispute rights, or visibility.
- No portal/mobile implementation in this backend plan.
- No production data migration script in this plan unless requested as a separate implementation task.

## 7. Acceptance Checklist

- `shipment_events` is the authoritative v3 lifecycle event history.
- Shipment projection is always derived from ordered shipment-event rows.
- V3 event types are exactly: `created`, `picked_up`, `transferred`, `out_for_delivery`, `delivery_attempted`, `delivered`, `delivery_failed`, `return_started`, `returned`, `corrected`, `disputed`.
- Movement is represented through `from_holder` and `to_holder`; `transferred` is the only generic custody movement event.
- `confirmation_state` exists on event rows and only allows `reported`, `confirmed`, `rejected`, `disputed`, and `corrected`.
- `confirmation_state` does not live on shipment status/current holder.
- `awaiting_pickup` is supported in model, validation, projection, messages, and formatting.
- Holder snapshots support account, driver, location, partner, sender, recipient, and optional unknown/unresolved holders.
- `contact` is not a v3 holder type.
- `sender` and `recipient` are v3 person-backed custody holder types.
- Sender and recipient shipment snapshots reference contacts through optional `contact_id` where a contact record exists.
- Sender and recipient shipment snapshots contain only `name`, `phone`, optional `contact_id`, optional `company_name`, and optional `external_id`.
- Locations and partners remain separate concepts in schema, validation, projection, and response formatting.
- Corrections append rows and preserve original history through `event_type = corrected` and `corrects_event_id`.
- Disputes append rows and prevent disputed events from overriding accepted projection.
- Old action endpoints no longer perform lifecycle mutation.
- No lifecycle path directly mutates `current_status` or `current_holder` except by persisting projection output.
- Tests prove old direct-transfer behavior is not still active.
- There is no second lifecycle-history collection competing with `shipment_events`.

## Phase 1 Conflict Review

The Phase 1 simplification does not break the v3 model, but it creates three explicit constraints for later phases:

1. Removing `status_before` and `status_after` means Phase 2 must define status projection fully from event type order and holder movement.
2. Removing `occurred_at` means Phase 2 must use `sequence_no` as authoritative ordering and `created_at` only as the document timestamp until a later decision introduces operational occurrence time.
3. Removing generic `contact` as a holder means sender/recipient custody must use explicit `sender` or `recipient` holder types backed by shipment person snapshots with optional `contact_id`; custody projection must not treat them as accounts, locations, partners, or operational authority.

These are acceptable constraints, not blockers.

## Phase 2 Assumption Check

Phase 2 remains valid after the Phase 1 adjustment.

The projection engine can still be built over ordered `shipment_events` rows because it requires only:

- `shipment_id`
- `sequence_no`
- `event_type`
- `from_holder`
- `to_holder`
- `confirmation_state`
- `corrects_event_id`
- `reported_by_account_id`
- `created_at`

The Phase 2 implementation must not assume per-event `status_before`, `status_after`, or `occurred_at`. Status and physical holder must be derived from event history. Sender and recipient identity must come from shipment person snapshots; holder events may reference those people through `holder_type = sender` or `holder_type = recipient` but must not derive account authority from them.

## Final Locked Plan Statement

Shipment Lifecycle v3 should be implemented by evolving `shipment_events` into the event store. The physical collection remains. The meaning changes: shipment-event rows become authoritative lifecycle event rows, and shipment projection is recomputed from them.

The next builder should not introduce a parallel event collection, should not keep shipment events as a separate audit history alongside the v3 event store, should not preserve old action endpoints as compatibility paths, and should not introduce endpoint-specific event types.
