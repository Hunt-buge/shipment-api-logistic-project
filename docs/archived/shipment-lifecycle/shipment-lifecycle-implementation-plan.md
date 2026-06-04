# Shipment Lifecycle & Custody V1 Implementation Plan

> **Historical note.** This document is source material. For current shipment lifecycle truth, use [`shipment-lifecycle-architecture.md`](../../architecture/shipment-lifecycle-architecture.md); code and tests remain authoritative.

> **Historical naming notice (May 2026).** This V1 plan was authored when the
> event-store collection was named `shipment_transfer_logs` and was framed as a
> transfer-log audit table. It has since been renamed to `shipment_events`
> (see `chore/shipment-events-naming`). References in this V1 plan to
> `shipment_transfer_logs`, `ShipmentTransferLog`, "transfer log", and
> "transfer-log foundation" describe the V1 contract under its former naming
> and are preserved for historical accuracy. The active naming is
> `shipment_events`; for v3 guidance see
> `docs/architecture/shipment-lifecycle-v3-implementation-plan.md`.

## Purpose

Implement the new shipment lifecycle and custody model in reviewable phases, using a clean contract break for new shipments only.

This plan is execution-oriented. It is separate from the lifecycle architecture document so implementation can be reviewed phase by phase against exact file bundles.

## Locked Decisions

1. Use `current_status`, not `status`.
2. Use `pickup_location`, not `branch_pickup`.
3. Use `pickup_location_id`, replacing `branch_location_id` for new-lifecycle shipments.
4. Use `fulfillment_account_id`, not `logistics_account_id`.
5. Keep authorization account-scoped in v1.
6. Do not add location-scoped or branch-scoped staff membership in v1.
7. Use a new-shipment-only rollout for the custody lifecycle.
8. Legacy shipments remain read-only compatibility. No backfill in v1.
9. Remove `membership_id` from `current_holder`.
10. Keep `handover_method` separate from `confirmation_method`.
11. `handover_method` values are `request_pickup` and `drop_off`.
12. `confirmation_method` values are `scan`, `otp`, `signature`, `manual_override`.

## Transfer Rules

1. Sender-only handover does not change custody.
2. Receiver confirmation or scan changes custody.
3. The shipment's live `current_holder` must match the expected `from_holder` before a transfer can complete.
4. For v1, receiver action alone may complete a transfer if it confirms receipt from the live current holder.
5. Assignment is planning only. It never changes custody.

## New-Lifecycle Target Contract

### Shipment fields retained

- `tracking_id`
- `sender`
- `recipient`
- `from_city_id`
- `to_city_id`
- `delivery_type`
- `handover_method`
- `area`
- `address`
- `package_type_id`
- `package_count`
- `is_cod`
- `cod_amount`
- `unit_price`
- `total_amount`
- `reference_number`
- `created_by`
- `created_at`
- `updated_at`

### Shipment fields renamed or added

- `current_status`
- `fulfillment_type`
- `owner_account_id`
- `operator_account_id`
- `fulfillment_account_id`
- `pickup_location_id`
- `current_holder`
- `active_assignment`
- `status_reason_code`
- `last_transfer_at`

### Delivery and handover enums

- `delivery_type`: `pickup_location | to_address`
- `handover_method`: `request_pickup | drop_off` for customer-created shipment intake; null/omitted for logistics-created shipments.
- `current_status`: `created | in_transit | ready_for_pickup | out_for_delivery | delivery_failed | delivered | returning | returned | cancelled`
- `fulfillment_type`: `network | private`
- `assignment_type`: `pickup | linehaul | delivery | return`
- `confirmation_method`: `scan | otp | signature | manual_override`

### Current holder shape

```ts
type CurrentHolder = {
  holder_type: 'account' | 'location' | 'driver' | 'recipient';
  account_id: string | null;
  location_id: string | null;
  user_id: string | null;
  acquired_at: string;
};
```

### Active assignment shape

```ts
type ActiveAssignment = {
  driver_user_id: string;
  account_id: string;
  assignment_type: 'pickup' | 'linehaul' | 'delivery' | 'return';
  assigned_by: string;
  assigned_at: string;
};
```

### Transfer log shape

```ts
type ShipmentTransferLog = {
  shipment_id: string;
  sequence_no: number;
  action: string;
  from_holder: CurrentHolder | null;
  to_holder: CurrentHolder | null;
  status_before: string | null;
  status_after: string;
  initiated_by_user_id: string;
  confirmed_by_user_id: string | null;
  confirmation_method: 'scan' | 'otp' | 'signature' | 'manual_override';
  reason_code: string | null;
  proof_ref: string | null;
  override_reason: string | null;
  occurred_at: string;
  confirmed_at: string | null;
};
```

## Rollout Boundary

### New shipments

- Created under the new contract only.
- Must carry `current_status` and `current_holder`.
- May use lifecycle action routes.

### Legacy shipments

- Identified by missing new-lifecycle fields, especially `current_status`.
- Stay readable through detail/list endpoints.
- Stay compatible for temporary label operations if needed.
- Must not use the new lifecycle action routes.
- Must not be backfilled in v1.

## Phase Structure

Each phase is intentionally bounded to a specific file bundle so implementation can be reviewed before moving to the next phase.

---

## Phase 1: Contract And Schema Foundation

### Goal

Prepare the codebase for the new shipment lifecycle contract without implementing workflow behavior yet.

### Files to modify

- `src/modules/shipments/shipments.model.js`
- `src/modules/shipments/shipments.validation.js`
- `src/modules/shipments/shipments.controller.js`
- `src/config/messageKeys.js`
- `src/config/messageKeys.shared.json`
- `src/utils/responseMessages.js`
- `docs/architecture/shipment-v1.md`
- `docs/architecture/Shipment Lifecycle & Custody Architecture (v1).md`
- `tests/shipments.create.service.test.js`
- `tests/shipments.label-builder.test.js`
- `tests/TEST_MAP.md`

### Files to add

- `src/modules/shipments/shipment_transfer_logs.model.js`
- `src/modules/shipments/shipment_transfer_logs.repository.js`

### Deliverables

- Replace legacy field names in the shipment schema and response serializer.
- Add `current_status`, `fulfillment_type`, `owner_account_id`, `operator_account_id`, `fulfillment_account_id`, `pickup_location_id`, `current_holder`, `active_assignment`, `status_reason_code`, and `last_transfer_at`.
- Remove `membership_id` from holder definitions.
- Rename `delivery_type` values to use `pickup_location`.
- Rename non-null `handover_method` values to `request_pickup | drop_off`.
- Add transfer log persistence model and repository only.
- Add contract-level validation constants and message keys.
- Align docs to the final approved vocabulary.

### Out of scope

- Shipment creation behavior refactor
- Assignment routes
- Custody routes
- Delivery, failure, return, or cancel actions
- Label eligibility changes

### Review checkpoint

- All schema, docs, and message keys use the same final vocabulary.
- No route behavior beyond contract alignment is introduced.
- Tests only cover Phase 1 contract changes.

---

## Phase 2: Create Shipment Refactor

### Goal

Refactor shipment creation so all new shipments are born under the new lifecycle contract.

### Files to modify

- `src/modules/shipments/shipments.routes.js`
- `src/modules/shipments/shipments.validation.js`
- `src/modules/shipments/shipments.service.js`
- `src/modules/shipments/shipments.repository.js`
- `src/modules/shipments/shipments.controller.js`

### Supporting files to verify

- `src/modules/accounts/accounts.model.js`
- `src/modules/user_roles/user_roles.model.js`
- `src/modules/locations/locations.model.js`
- `src/modules/account_coverage/account_coverage.model.js`

### Deliverables

- Change POST `/shipments` to accept `fulfillment_type`, `fulfillment_account_id`, `owner_account_id`, `operator_account_id`, `pickup_location_id`.
- Make `current_status`, `current_holder`, and `active_assignment` server-controlled only.
- Initialize new shipments with `current_status = created`.
- Initialize `current_holder` from sender-side known custody.
- Keep package creation unchanged.
- Write the first transfer log entry for new shipments only.

### Rules to enforce

- For `private`, `owner_account_id` must equal `fulfillment_account_id`.
- For `pickup_location`, `pickup_location_id` is required.
- Non-null `handover_method` uses `request_pickup | drop_off` only.
- No legacy shipment backfill.

### Review checkpoint

- New shipments are created only under the new contract.
- Sender-side holder initialization is explicit and deterministic.
- Legacy shipment behavior is unchanged.

### Tests to update or add

- `tests/shipments.create.service.test.js`
- New create endpoint-spec coverage if needed

---

## Phase 3: Read, List, And Legacy Boundary

### Goal

Expose the new lifecycle fields safely in read/list APIs while keeping legacy shipments readable.

### Files to modify

- `src/modules/shipments/shipments.repository.js`
- `src/modules/shipments/shipments.validation.js`
- `src/modules/shipments/shipments.controller.js`
- `src/modules/shipments/shipments.routes.js`

### Deliverables

- Expose `current_status`, `current_holder`, `active_assignment`, `pickup_location_id`, `fulfillment_type`, `owner_account_id`, `operator_account_id`, `fulfillment_account_id` in read/list responses.
- Add filters for lifecycle-aware querying.
- Distinguish legacy shipments in responses.
- Reject lifecycle actions for legacy shipments.

### Review checkpoint

- Admin tooling can inspect both legacy and new shipments.
- The system clearly distinguishes action-capable shipments from read-only legacy shipments.

### Tests to update or add

- Shipment detail/list coverage
- Legacy read and legacy action rejection cases

---

## Phase 4: Assignment Actions

### Goal

Add planning-only assignment without affecting custody.

### Files to modify

- `src/modules/shipments/shipments.routes.js`
- `src/modules/shipments/shipments.validation.js`
- `src/modules/shipments/shipments.service.js`
- `src/modules/shipments/shipments.controller.js`
- `src/middleware/requireAccountRoles.js`

### Deliverables

- Add POST `/shipments/:id/assignments`.
- Add DELETE `/shipments/:id/assignments/current`.
- Validate assigned driver membership in the active account.
- Keep assignment planning-only.

### Review checkpoint

- `active_assignment` changes without changing `current_status` or `current_holder`.
- Reassignment rules are explicit before custody movement exists.

### Tests to update or add

- Assignment service tests
- Assignment endpoint-spec tests

---

## Phase 5: Custody Intake And Location Movement

### Goal

Add the first custody-changing actions for network entry and facility movement.

### Files to modify

- `src/modules/shipments/shipments.routes.js`
- `src/modules/shipments/shipments.validation.js`
- `src/modules/shipments/shipments.service.js`
- `src/modules/shipments/shipments.controller.js`
- `src/modules/shipments/shipments.repository.js`
- `src/modules/shipments/shipment_transfer_logs.repository.js`

### Deliverables

- Add POST `/shipments/:id/pickup-from-sender`.
- Add POST `/shipments/:id/receive-at-location`.
- Add POST `/shipments/:id/handover-to-account`.
- Add POST `/shipments/:id/dispatch-to-driver`.
- Require `confirmation_method` for custody completion.
- Allow receiver-driven confirmation to complete transfer if the live holder matches expected `from_holder`.
- Write one transfer log per custody change.

### Rules to enforce

- Sender-side handover alone does not change custody.
- Receiver confirmation changes custody.
- Current holder must match expected `from_holder`.
- Location receive and dispatch actions are account-scoped, not location-scoped.

### Review checkpoint

- Customer to operator, operator to logistics, and location to driver movement are all supported without a generic PATCH route.
- Status and holder stay valid together.

### Tests to update or add

- Custody transfer service tests
- Custody transfer endpoint-spec tests
- Current-holder mismatch cases

---

## Phase 6: Delivery, Failure, Return, And Cancel

### Goal

Add final-mile and exception actions.

### Files to modify

- `src/modules/shipments/shipments.routes.js`
- `src/modules/shipments/shipments.validation.js`
- `src/modules/shipments/shipments.service.js`
- `src/modules/shipments/shipments.controller.js`
- `src/modules/shipments/shipments.repository.js`

### Deliverables

- Add POST `/shipments/:id/mark-ready-for-pickup`.
- Add POST `/shipments/:id/deliver`.
- Add POST `/shipments/:id/fail-delivery`.
- Add POST `/shipments/:id/start-return`.
- Add POST `/shipments/:id/cancel`.

### Rules to enforce

- `mark-ready-for-pickup` only when `delivery_type = pickup_location`.
- `deliver` only from `out_for_delivery` or `ready_for_pickup`.
- `fail-delivery` keeps custody with the driver until a later confirmed receive.
- `cancel` only while shipment is still in `created` and before leaving sender-side custody.
- Returning shipments close as `returned` when a later confirmed receive moves them back to origin-side custody.

### Review checkpoint

- Pickup-location delivery and address delivery both work under the same shipment model.
- Failure and return paths remain small and explicit.

### Tests to update or add

- Delivery and exception service tests
- Delivery and exception endpoint-spec tests

---

## Phase 7: Label Generation Alignment

### Goal

Keep the current label pipeline, but align lifecycle gating and vocabulary.

### Files to modify

- `src/modules/shipments/shipments.service.js`
- `src/modules/shipments/shipments.validation.js`
- `src/modules/shipments/shipments.controller.js`
- `src/modules/shipments/label/helpers/labelTemplateData.js`
- `src/modules/shipments/label/builders/buildShipmentLabelHtml.js`
- `docs/architecture/shipment-label-generation.md`

### Files to verify but likely keep unchanged

- `src/modules/shipment_labels/shipment_labels.model.js`
- `src/modules/shipment_labels/shipment_labels.repository.js`
- `src/modules/shipment_labels/shipment_label_versions.model.js`
- `src/modules/shipment_packages/shipment_packages.model.js`
- `src/modules/shipment_packages/shipment_packages.repository.js`

### Deliverables

- Replace legacy status/account field assumptions with the new lifecycle fields.
- Preserve existing lock, versioning, rendering, and storage behavior.
- Keep temporary compatibility for legacy shipment label operations if needed.

### Review checkpoint

- Label behavior stays operationally the same.
- Only lifecycle gating and contract vocabulary change.

### Tests to update or add

- `tests/shipments.generate-labels.service.test.js`
- `tests/shipments.generate-labels.endpoint-spec.test.js`
- `tests/shipments.label-builder.test.js`

---

## Phase 8: Docs, Test Map, And Cleanup Path

### Goal

Finish documentation and define the temporary compatibility boundary clearly.

### Files to modify

- `docs/architecture/shipment-v1.md`
- `docs/architecture/Shipment Lifecycle & Custody Architecture (v1).md`
- `docs/architecture/shipment-label-generation.md`
- `tests/TEST_MAP.md`
- `src/modules/shipments/label/README.md`

### Deliverables

- Align docs to the shipped implementation.
- Expand test map coverage for schema, lifecycle actions, and label gating.
- Document the new-shipment-only rollout and the removal path for legacy compatibility.

### Review checkpoint

- Docs describe the system actually implemented.
- Compatibility fallbacks are explicit and temporary.

---

## Recommended Execution Order

1. Phase 1 review
2. Phase 2 review
3. Phase 3 review
4. Phase 4 review
5. Phase 5 review
6. Phase 6 review
7. Phase 7 review
8. Phase 8 review

Do not merge all phases into one builder pass.

## Highest-Risk Areas

### Phase 2

This is where shipment creation stops being logistics-only and becomes fulfillment-aware.

### Phase 5

This is where holder confirmation and status-holder consistency become hard invariants.

## Acceptance Rules For Every Phase

1. Keep scope bounded to the listed files.
2. Do not silently implement later phases early.
3. Add or update only the tests relevant to that phase.
4. Preserve legacy shipment readability until cleanup is explicitly approved.
5. Keep package-level custody out of scope for v1.
