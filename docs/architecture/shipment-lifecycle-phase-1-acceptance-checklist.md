# Shipment Lifecycle Phase 1 Acceptance Checklist

## Phase 1 Intent

Phase 1 is a contract-foundation phase only. It exists to lock the shipment vocabulary, schema surface, validation, messages, transfer-log foundation, and documentation before any deeper lifecycle behavior is implemented.

## Required In Scope

- Shipment schema uses only:
  - `current_status`
  - `fulfillment_account_id`
  - `pickup_location_id`
  - `delivery_type = to_address | pickup_location`
  - `handover_method = request_pickup | drop_off`
- Validation uses only the new contract and rejects retired values.
- Shared message keys and readable messages are aligned with the new contract.
- Transfer log model and repository exist as a foundation only.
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
- `src/modules/shipments/shipment_transfer_logs.model.js`
- `src/modules/shipments/shipment_transfer_logs.repository.js`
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