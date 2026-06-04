# Shipment Lifecycle Phase 1 Acceptance Checklist

> **Historical note.** This document is source material. For current shipment lifecycle truth, use [`shipment-lifecycle-architecture.md`](../../architecture/shipment-lifecycle-architecture.md); code and tests remain authoritative.

> **V3 supplement (May 2026).** The original Phase 1 checklist below was authored
> for the V1 lifecycle ("V1 Phase 1 — locked V1 vocabulary"). The v3 plan
> (`shipment-lifecycle-v3-implementation-plan.md`) introduces a new Phase 1
> with a separate acceptance surface focused on the v3 event contract.
> See "## V3 Phase 1 Acceptance" below for the canonical v3 list. The V1 list
> is preserved as historical reference for the V1 contract foundation phase
> that already shipped.

## V3 Phase 1 Acceptance

V3 Phase 1 is contract-foundation only; it must not implement projection
behavior, event-command endpoints, corrections/disputes, or compatibility
bridges. Acceptance requires all of the following:

- `src/modules/shipments/shipment_lifecycle.constants.js` exists and is the
  single source of truth for shipment statuses, event types, confirmation
  states, and holder types.
- Shipment statuses include `awaiting_pickup`.
- V3 holder types are exactly `account`, `driver`, `location`, `partner`,
  `sender`, `recipient` (optional `unknown` / `unresolved`); generic
  `contact` is NOT a v3 holder type.
- Sender/recipient are person snapshots only: `name`, `phone`, optional
  `contact_id`, optional `company_name`, and optional `external_id`.
- Sender/recipient snapshots do not contain `account_id`, `location_id`,
  `partner_id`, or branch/location/account role fields.
- Sender/recipient may be used as current-holder/event-holder types only to
  represent physical custody by the shipment person; this never grants account
  authority or operational responsibility.
- Partner holders use `partner_id`.
- The `shipment_events` model contract is exactly: `shipment_id`,
  `sequence_no`, `event_type`, `from_holder`, `to_holder`,
  `confirmation_state`, `corrects_event_id`, `initiated_by_user_id`,
  `reported_by_account_id`, `created_at`, `updated_at`.
- The `shipment_events` model does NOT include `action`, `status_before`,
  `status_after`, `occurred_at`, `confirmation_method`,
  `confirmed_by_user_id`, `confirmed_at`, `proof_ref`, `reason_code`, or
  `override_reason`.
- `event_type` is locked to the canonical v3 event-type set; no
  endpoint-specific event types like `receive_at_location`,
  `handover_to_account`, or `dispatch_to_driver`.
- `confirmation_state` is locked to `reported`, `confirmed`, `rejected`,
  `disputed`, `corrected`; `unconfirmed` is not allowed.
- The `shipment_events` collection name is `shipment_events`; no parallel
  event collection is introduced.
- The unique `(shipment_id, sequence_no)` index is preserved; the
  `occurred_at` index is removed.
- Existing service writers append v3-shaped event rows (no `action`,
  `status_before`, `status_after`, or `occurred_at`).
- No projection engine, no `shipment_events.projection.js`, no v3 event
  command endpoints, no scanner/correction/dispute behavior.

## V1 Phase 1 Intent (historical)

V1 Phase 1 was a contract-foundation phase only. It existed to lock the shipment vocabulary, schema surface, validation, messages, `shipment_events` foundation (then named `shipment_transfer_logs`), and documentation before any deeper lifecycle behavior was implemented.

## Required In Scope

- Shipment schema uses only:
  - `current_status`
  - `fulfillment_account_id`
  - `pickup_location_id`
  - `delivery_type = to_address | pickup_location`
  - `handover_method = request_pickup | drop_off` when present
- Validation uses only the new contract and rejects retired values.
- Shared message keys and readable messages are aligned with the new contract.
- `shipment_events` model and repository exist as a foundation only.
- Architecture and contract documents are updated to the new vocabulary.
- Narrow tests cover the Phase 1 contract surface.

## Explicitly Out Of Scope

- lifecycle action endpoints
- transfer business logic
- assignment business logic
- custody business logic
- deep shipment create-flow refactors beyond what is required to keep the contract clean
- label behavior changes beyond necessary field naming
- compatibility support for old shipment records

## Legacy Removal Checks

Acceptance requires all of the following to be true in the touched shipment surface:

- No fallback mapping from `status`
- No fallback mapping from `branch_location_id`
- No fallback mapping from `logistics_account_id`
- No fallback mapping from `branch_pickup`
- No fallback mapping from old handover values
- No dual-field request handling
- No dual-field response serialization
- No compatibility query branches in repositories

## File Bundle To Keep In Phase 1

- `src/modules/shipments/shipments.model.js`
- `src/modules/shipments/shipments.validation.js`
- `src/modules/shipments/shipment_events.model.js`
- `src/modules/shipments/shipment_events.repository.js`
- `src/modules/shipments/shipments.controller.js`
- `src/config/messageKeys.shared.json`
- `src/utils/responseMessages.js`
- `docs/architecture/shipment-v1.md`
- `docs/architecture/Shipment Lifecycle & Custody Architecture (v1).md`
- `docs/architecture/shipment-lifecycle-implementation-plan.md`
- `docs/architecture/shipment-lifecycle-phase-1-acceptance-checklist.md`
- `tests/shipments.create.service.test.js`
- `tests/shipments.label-builder.test.js`
- `tests/TEST_MAP.md`

## Review Questions

1. Does every touched request and response use only the new shipment contract?
2. Did any service or repository introduce compatibility logic or dual-field support?
3. Did any test keep asserting old schema names or old enum values?
4. Did any change drift into lifecycle actions or label behavior beyond Phase 1 scope?
5. Are planning, architecture, and checklist docs preserved?

## Acceptance Evidence

Phase 1 should not be accepted without:

1. A concrete list of files changed.
2. A concrete list of files where legacy logic was removed.
3. Confirmation that no fallback mapping remains in the shipment path.
4. Focused test execution and reported results.
5. Confirmation that no Phase 2+ endpoints or actions were added.
