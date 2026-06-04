# Shipment Lifecycle v3 Phase 1 Builder Prompt

> **Historical note.** This document is source material. For current shipment lifecycle truth, use [`shipment-lifecycle-architecture.md`](../../architecture/shipment-lifecycle-architecture.md); code and tests remain authoritative.

Use this prompt to implement only Phase 1 of Shipment Lifecycle v3 in `shanoo-api`.

Do not implement Phase 2 or later. Do not add projection behavior, event-command endpoints, correction/dispute workflows, scanner behavior, portal behavior, mobile behavior, or compatibility bridges.

## Strict v3 Enforcement Rule

This phase intentionally breaks legacy lifecycle behavior.

Do not:

- preserve old payload shapes
- translate `action` to `event_type`
- support both old and new holder types
- use generic `contact` as a lifecycle holder type
- model sender/recipient as account/location/partner holders or as `contact` plus role metadata
- keep `status_before`, `status_after`, or `occurred_at`
- add compatibility flags or fallback paths

If existing services, tests, or flows break due to these changes:

- update them only to align with the v3 Phase 1 contract, or
- allow them to fail for later phases

Do not introduce temporary compatibility logic.

Phase 1 defines the new lifecycle truth. All existing code must conform to it. The implementation is expected to proceed from the v3 perspective through the remaining lifecycle phases; legacy behavior is not a constraint.

## Builder Role

You are implementing a narrow backend contract-foundation change.

Your job is to lock the v3 shipment lifecycle vocabulary, shipment projection schema surface, and `shipment_events` event-store schema foundation so later phases can build projection and workflow behavior on top.

Treat these documents as authoritative, in this order:

1. `docs/architecture/shipment-lifecycle-v3-implementation-plan.md`
2. `docs/architecture/shipment-lifecycle-v3.md`
3. This builder prompt

If an older lifecycle document or checklist conflicts with the v3 implementation plan, update or ignore the older wording. Do not let older Phase 1 terminology override the v3 plan.

## Current Repo State To Assume

- The naming cleanup has already happened: code uses `shipment_events.model.js` and `shipment_events.repository.js`.
- The physical Mongoose collection name must remain `shipment_events`.
- Current `shipment_events` rows still use pre-v3 fields such as `action`, `status_before`, `status_after`, `confirmation_method`, and `occurred_at`.
- Current shipment holder constants still lack partner holder support and may incorrectly mix sender/recipient identity with account/location authority.
- Current sender/recipient shipment data must be clarified as person snapshots only.
- Current shipment status constants do not yet include `awaiting_pickup`.

Verify these assumptions before editing. If the repo has already moved past any assumption, adapt narrowly to the live code without broadening Phase 1.

## Phase 1 Scope

Implement only this foundation:

- Add shared shipment lifecycle constants.
- Evolve `shipment_events` model to the v3 event contract.
- Evolve `shipment_events` repository names/operations only as needed for the v3 event contract foundation.
- Expand shipment projection enums/schema to accept v3 status and holder vocabulary.
- Align validation and response/message keys for the Phase 1 contract surface.
- Add focused tests proving the Phase 1 contract.
- Update docs only where required to keep Phase 1 acceptance language aligned with the v3 plan.

## Files In Scope

Primary implementation files:

- `src/modules/shipments/shipment_lifecycle.constants.js`
- `src/modules/shipments/shipment_events.model.js`
- `src/modules/shipments/shipment_events.repository.js`
- `src/modules/shipments/shipments.model.js`
- `src/modules/shipments/shipments.validation.js`
- `src/modules/shipments/shipments.controller.js`
- `src/config/messageKeys.shared.json`
- `src/utils/responseMessages.js`

Focused tests:

- Add or update only narrow tests needed for Phase 1 contract coverage.
- Prefer focused model/validation/repository tests over endpoint workflow tests.
- Candidate new tests:
  - `tests/shipments.shipment-events.model.test.js`
  - `tests/shipments.shipment-events.repository.test.js`
  - focused updates to existing create/read/list tests only if Phase 1 schema or validation changes require them.

Docs, only if needed:

- `docs/architecture/shipment-lifecycle-v3-implementation-plan.md`
- `docs/architecture/shipment-lifecycle-v3.md`
- `docs/architecture/shipment-lifecycle-phase-1-acceptance-checklist.md`

## Files Out Of Scope

Do not modify these unless they still emit or depend on old lifecycle fields and must be updated to conform to the v3 Phase 1 contract:

- `src/modules/shipments/shipments.routes.js`
- lifecycle action endpoint handlers beyond message/formatting alignment
- assignment service behavior
- scanner service behavior
- label generation behavior
- portal/mobile repositories
- migration scripts
- seed scripts

## Canonical Constants To Implement

Create `src/modules/shipments/shipment_lifecycle.constants.js` and export canonical arrays/objects for the shipment lifecycle vocabulary.

### Shipment statuses

Use:

```text
created
awaiting_pickup
in_transit
ready_for_pickup
out_for_delivery
delivery_failed
delivered
returning
returned
cancelled
```

Rules:

- `awaiting_pickup` is a physical custody status, not a pickup-request status.
- Do not tie `awaiting_pickup` to `handover_method = request_pickup`.
- It can precede customer drop-off, logistics pickup, internal fleet pickup, or another first-custody path.

### Event types

Use exactly:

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

- Do not add endpoint-specific event types.
- Do not add `receive_at_location`, `handover_to_account`, `dispatch_to_driver`, or `create_shipment`.
- `transferred` is the only generic custody movement event type.

### Confirmation states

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
- Do not keep old confirmation/proof/method payload fields in the v3 lifecycle event contract to preserve existing flows. If old services still write those fields, update the writes to the v3 event contract or let the old workflow tests fail for later phases.

### Holder types

Use:

```text
account
driver
location
partner
sender
recipient
```

Optional only if required by the live architecture doc or tests:

```text
unknown
unresolved
```

Rules:

- Remove generic `contact` from v3 holder constants.
- Do not use `contact` as a lifecycle holder type.
- Use `sender` and `recipient` as person-backed physical custody holder types only.
- Do not model sender or recipient as account, location, partner, or authority holders.
- Do not model sender or recipient as `holder_type = contact` plus role metadata.
- Contacts remain the underlying data source and are referenced by optional `contact_id` on sender/recipient shipment snapshots.
- Keep partner and location structurally distinct.
- A location is an account-owned physical facility/place.
- A partner is an account-scoped organization/actor reference.
- Sender and recipient are physical custody holder types, not operational account types.
- Sender/recipient shipment snapshots may contain only `name`, `phone`, optional `contact_id`, optional `company_name`, and optional `external_id`.
- Sender/recipient shipment snapshots must not contain `account_id`, `location_id`, `partner_id`, or branch/location/account role fields.
- Even for business deliveries, the shipment is addressed to a person with a phone number. Company information is metadata only.
- Sender/recipient custody does not grant account authority. Lifecycle permissions must come from account responsibility fields and event/reporting rules.
- Sender/recipient = human identity layer and possible physical custody holder. Accounts/locations/partners/drivers = operational/logistics layer. Account fields = authority/responsibility layer. These must never be mixed.

## Shipment Event Contract

The v3 shipment-event contract must include:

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
action
status_before
status_after
occurred_at
```

Rules:

- Keep Mongo timestamps with `created_at` and `updated_at`.
- Keep `sequence_no` as the authoritative per-shipment order.
- Keep the unique index on `{ shipment_id: 1, sequence_no: 1 }`.
- Replace any `occurred_at` index with a `created_at` or `sequence_no` oriented index if needed.
- Do not store projected status on individual event rows.
- Do not create a parallel event collection.
- Do not rename the physical collection away from `shipment_events`.

## Holder Snapshot Shape

Update holder snapshots for both shipment projection and shipment-event rows to support the v3 operational holder vocabulary.

Keep existing fields where still valid:

- `holder_type`
- `account_id`
- `location_id`
- `user_id`
- `acquired_at` on shipment `current_holder` only if already used by current projection code

Add fields needed to keep holder types structurally distinct:

- `partner_id` for `partner`
- `contact_id` for `sender` and `recipient` when a contact record exists

Use `user_id` for `driver` unless the repo already has a clearer driver reference pattern.

Do not require both `partner_id` and `location_id` for the same holder.

Do not collapse unknown partner/sender/recipient/location holders to `account`.

Sender/recipient holder snapshots must not include `account_id`, `location_id`, or `partner_id`; they represent physical custody by the shipment person only.

Update shipment sender and recipient snapshots separately from holder snapshots. They must be person-only snapshots with `name`, `phone`, optional `contact_id`, optional `company_name`, and optional `external_id`.

## Repository Requirements

Keep repository behavior foundational only.

Required operations:

- create/append one shipment event row
- find events by shipment id sorted by `sequence_no`
- compute next `sequence_no`

Allowed rename if useful:

- `createShipmentEvent`
- `findByShipmentId`
- `getNextSequenceNo`

Do not add projection, correction resolution, dispute resolution, or lifecycle command orchestration in the repository.

## Validation And Messages

Align validation constants to use shared lifecycle constants instead of duplicated arrays where practical.

Minimum alignment:

- `current_status` list/query validation accepts `awaiting_pickup`.
- `current_holder_type` validation accepts v3 holder types including `sender` and `recipient`, and rejects generic `contact`.
- sender/recipient holder validation rejects account/location/partner holder fields.
- sender/recipient validation treats them as person snapshots only and rejects account/location/partner holder fields.
- shipment event validation/tests accept only v3 event types and confirmation states where applicable.
- message keys/readable messages exist for new v3 status/holder/event validation failures.
- readable status/holder formatting includes `awaiting_pickup`, `partner`, `sender`, `recipient`, and any optional `unknown`/`unresolved` values if included.
- sender/recipient response formatting uses the person snapshot only.

Do not add old-to-new request mapping.

Do not accept both old and new field names.

Do not silently translate legacy lifecycle values.

Do not keep old payload fields, old holder types, or generic contact-as-holder modeling to preserve old service/test compatibility.

## Explicit Non-Goals

Do not implement:

- projection engine
- `shipment_events.projection.js`
- `POST /shipments/:id/events`
- event history read endpoint
- shipment creation event-backed projection behavior
- corrections workflow
- disputes workflow
- scanner action changes
- lifecycle action endpoint replacement
- old action endpoint removal
- portal/mobile changes
- production data migration
- compatibility layer for old events
- fallback mapping from `action` to `event_type`
- fallback mapping from old holder/status fields

If existing tests fail because they assert old lifecycle behavior, do not patch old behavior back in. Update those tests only to assert the v3 Phase 1 contract, or let broader workflow tests fail for later phases.

## Implementation Order

1. Inspect current git status and current shipment files.
2. Add `shipment_lifecycle.constants.js`.
3. Replace local duplicated lifecycle arrays in touched shipment files with shared constants where practical.
4. Update `shipment_events.model.js` to the v3 event contract.
5. Update `shipment_events.repository.js` only for contract-compatible event creation/read ordering.
6. Update `shipments.model.js` holder/status schema surface.
7. Update validation/message/formatting surface for new constants.
8. Add focused Phase 1 tests.
9. Update docs/checklist only if needed to remove v3 conflicts.
10. Run focused tests.
11. Run targeted grep checks for forbidden Phase 1 drift.
12. Report changed files, removed legacy fields, test results, and remaining risks.

## Required Verification Commands

Run focused tests first. Adjust file names to match actual tests created/updated:

```bash
npm test -- --runInBand tests/shipments.shipment-events.model.test.js tests/shipments.shipment-events.repository.test.js
```

Then run any existing focused shipment tests touched by the change, for example:

```bash
npm test -- --runInBand tests/shipments.create.service.test.js tests/shipments.read.service.test.js
```

Run forbidden-drift checks:

```bash
rg "status_before|status_after|occurred_at|action:" src/modules/shipments/shipment_events.model.js src/modules/shipments/shipment_events.repository.js
rg "receive_at_location|handover_to_account|dispatch_to_driver|create_shipment" src/modules/shipments/shipment_events.model.js src/modules/shipments/shipment_lifecycle.constants.js tests
rg "['\"]contact['\"]|holderContact|shipment\.holder\.contact|contact_role|holder_role" src/modules/shipments/shipment_lifecycle.constants.js src/modules/shipments/shipment_events.model.js src/modules/shipments/shipments.model.js src/modules/shipments/shipments.validation.js src/modules/shipments/shipments.controller.js tests
```

Expected result:

- No v3 event model/repository contract references to removed event fields.
- No endpoint-specific event types in v3 constants/model/tests.
- No generic `contact` holder type in v3 holder constants/model/validation surface.
- No generic contact-as-holder role modeling in lifecycle event payloads, lifecycle current-holder projection logic, or lifecycle tests.
- `sender` and `recipient` exist as person-backed physical custody holder types.
- `contact` does not exist as a holder type.
- sender/recipient shipment snapshots reference contacts through optional `contact_id` where a contact record exists.
- sender/recipient shipment snapshots and holder snapshots do not include account/location/partner references.

## Acceptance Evidence To Return

Return a concise implementation summary with:

- files changed
- tests run and results
- confirmation that no Phase 2+ behavior was added
- confirmation that no parallel event collection was added
- confirmation that `shipment_events` remains the physical collection
- confirmation that `action`, `status_before`, `status_after`, and `occurred_at` are not in the v3 event contract
- confirmation that `sender` and `recipient` are v3 person-backed custody holder types
- confirmation that generic `contact` is not a v3 holder type
- confirmation that sender/recipient contacts are referenced through optional `contact_id` on person snapshots
- confirmation that no temporary compatibility logic was introduced
- any known old workflow tests or flows left failing because they require later v3 phases, not compatibility restoration

## Stop Conditions

Stop and ask for direction only if:

- the live repo contradicts the v3 implementation plan in a way that would require changing Phase 2+ behavior to make Phase 1 pass
- tests require implementing projection/commands/corrections/disputes to pass
- the branch contains unrelated dirty changes that would be mixed into the Phase 1 implementation

Otherwise keep the change narrow and finish Phase 1 cleanly.
