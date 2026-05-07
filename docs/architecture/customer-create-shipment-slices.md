# Customer Account Create Shipment Slice Plan

## 1. Goal

Deliver one clean outcome: customer accounts can create shipments from the portal.

This is not a lifecycle project. The finished result is only successful shipment
creation for customer accounts, with backend-derived sender/origin, recipient-owned
destination, correct private/network fulfillment mapping, and no regressions to
logistics create.

Source plan: [customer-create-shipment-plan.md](customer-create-shipment-plan.md).

## 2. Non-Negotiables

- No lifecycle action work.
- No driver assignment work.
- No customer pickup-location UI in this slice set.
- No prefix external-ID backend search.
- No automatic contact address-memory write-back during shipment create.
- No logistics create behavior changes except tests proving it still works.
- No portal-submitted customer `sender`.
- No portal-submitted customer `from_city_id`.
- No error keys or user-facing errors that call the actor a "customer".
- Every slice must leave the repo in a testable state.

## 3. Completion Definition

The work is complete only when:

- a customer account with one usable active origin location can create a
  `to_address` shipment;
- sender snapshot and `from_city_id` are derived by the backend;
- recipient destination is selected from contact memory or user input;
- Private Fleet creates private fulfillment without routing;
- Ship with Carrier creates network fulfillment with selected partner routing;
- missing origin setup fails with neutral, typed errors;
- logistics shipment create still passes existing behavior and tests;
- portal tests cover the customer create path and regression boundaries.

## 4. Slice 1: Backend Origin Readiness Foundation

### Goal

Add the neutral backend vocabulary and origin-location resolution foundation,
without changing portal behavior yet.

### Implementation Scope

- Add neutral message keys and response messages for:
  - `shipment_origin_location_required`
  - `shipment_origin_location_ambiguous`
  - `shipment_origin_location_destination_invalid`
  - `shipment_origin_location_phone_required`
  - `shipment_from_city_id_origin_location_mismatch`
  - `shipment_sender_forbidden_for_account_origin`
- Add or reuse a locations repository/service helper to fetch active locations
  by account id.
- Add a small shipment-service resolver that, for customer-origin create, finds
  exactly one usable active origin location and derives:
  - `from_city_id`
  - `sender.company_name`
  - `sender.phone`
  - `sender.name` as `location.contact_name || account.name`
- Keep this resolver internal to shipment create unless existing project style
  strongly favors exporting for tests.

### Acceptance Criteria

- Error names and user-facing messages use neutral account/origin wording.
- Resolver fails on zero active locations.
- Resolver fails on multiple active locations.
- Resolver fails on missing, inactive, or non-city destination.
- Resolver fails on missing or invalid location phone.
- Resolver derives sender/from-city correctly for one valid active location.
- No logistics behavior changes.

### Tests

Backend unit/service tests should cover all resolver branches. Use current test
style in shipment create service tests; do not add broad abstractions just for
testing.

## 5. Slice 2: Backend Customer Create Contract

### Goal

Make `POST /shipments` accept the customer create contract safely while keeping
logistics create unchanged.

### Implementation Scope

- Update shipment validation so customer create does not require `sender`.
- Reject customer-supplied `sender` with
  `shipment_sender_forbidden_for_account_origin`.
- Replace the current customer `from_city_id` required path with backend origin
  derivation from Slice 1.
- Keep optional direct-API backward compatibility:
  - if customer `from_city_id` is omitted, derive it;
  - if supplied and matches derived city, accept;
  - if supplied and mismatches, reject with
    `shipment_from_city_id_origin_location_mismatch`.
- Keep existing `origin_account_id` mismatch behavior.
- Preserve recipient contact resolution, including external-ID conflict and
  no-silent-backfill behavior.
- Preserve logistics default-location derivation and handover normalization.

### Acceptance Criteria

- Customer create succeeds without `sender` and without `from_city_id`.
- Persisted shipment has backend-derived sender and `from_city_id`.
- Customer create rejects supplied `sender`.
- Customer create accepts matching supplied `from_city_id` only for direct API
  compatibility.
- Customer create rejects mismatched supplied `from_city_id`.
- Customer private fulfillment works without partner/route chain.
- Customer network fulfillment still requires explicit partner or route chain.
- Logistics create tests remain green.

### Tests

Add service and endpoint tests for the new customer contract. Include regression
coverage that logistics still requires sender and still derives/logs handover as
before.

## 6. Slice 3: Portal Customer Create Entry And Form Model

### Goal

Add the customer create surface and pure form/payload model without wiring the
full UX submission path yet.

### Implementation Scope

- Keep existing logistics create dialog intact.
- Update the shipment list Create button gate so customer accounts with
  `shipments.create` can open a customer create dialog.
- Add a customer-specific form model/payload builder separate from the logistics
  payload builder.
- The customer payload builder must never emit:
  - `sender`
  - `from_city_id`
  - `origin_account_id`
  - lifecycle projection fields.
- Model v1 delivery type as `to_address` only.
- Model delivery method mapping:
  - Private Fleet -> `fulfillment_type: "private"`, `handover_method: "drop_off"`
  - Ship with Carrier -> `fulfillment_type: "network"`, `handover_method: "request_pickup"`
- Add setup-state loading for the active account origin location if needed for
  portal blocking/copy, but backend remains authoritative.

### Acceptance Criteria

- Logistics accounts still open the existing logistics dialog.
- Customer accounts open the customer dialog shell.
- Customer payload builder omits forbidden backend-derived fields.
- Customer payload builder emits correct private/network fields.
- Missing origin-location setup is visible as a blocking state or clear CTA
  before final submit.

### Tests

Portal tests should cover gating, dialog selection by account type, and pure
payload-builder output. Do not depend on browser-only behavior for these basics.

## 7. Slice 4: Portal Recipient Lookup And Prefill

### Goal

Implement recipient/contact lookup exactly as specified, with no address-memory
write-back.

### Implementation Scope

- Extend portal contact types to include `city_id`, `area`, and `address` if
  they are not already available in the UI layer.
- Phone lookup fires only when the existing Syrian phone validator says the
  phone is valid.
- External ID lookup fires only after at least 4 trimmed characters.
- Use existing exact `/contacts` lookup behavior for v1.
- On match, prefill:
  - `recipient.contact_id`
  - full name
  - company name
  - destination from `contact.city_id`
  - area
  - address
- Keep prefilled fields editable.
- If phone and external ID resolve to different contacts, block with a clear
  conflict state.
- Do not patch contact address memory during shipment create.

### Acceptance Criteria

- No lookup fires for invalid phone.
- No external-ID lookup fires before 4 trimmed characters.
- Contact prefill fills destination/address memory when present.
- Destination remains required if contact has no `city_id`.
- Edited address values affect only the shipment payload, not contact memory.

### Tests

Portal tests should cover lookup triggers, prefill behavior, conflict behavior,
and no contact patch mutation on submit.

## 8. Slice 5: Portal Shipment Details, Review, Submit, Success

### Goal

Complete the customer create UX end-to-end.

### Implementation Scope

- Implement Step 2 fields:
  - Package Type
  - Quantity
  - Reference Number
  - Delivery Method
  - Delivery Partner when Ship with Carrier is selected
- Reuse existing package type, destination, and partner fetching patterns where
  they fit.
- For Ship with Carrier, map selected partner to payload routing:
  - linked/account-backed partner -> `partner_id` plus one pending route-chain
    hop for `linked_account_id`
  - local/off-platform partner -> `partner_id` only
- Implement Step 3 review:
  - derived sender/account origin display
  - recipient display
  - origin city -> destination city route
  - carrier/private fleet selection
  - delivery address
  - package summary
  - COD when applicable
- Submit through `POST /shipments`.
- Show success state with tracking ID, Print, Create Another, and View Shipment.

### Acceptance Criteria

- Private Fleet customer shipment creates successfully.
- Ship with Carrier customer shipment creates successfully for linked partner.
- Ship with Carrier customer shipment creates successfully for local partner.
- Review matches the submitted payload and backend-derived origin display.
- Success state uses the created shipment tracking ID.
- Create Another resets customer form without leaking prior contact data.
- View Shipment routes to the created shipment detail view.

### Tests

Portal tests should cover validation, payload shape for both delivery methods,
review rendering, submit success, and reset/navigation actions.

## 9. Slice 6: End-To-End Hardening And Regression Sweep

### Goal

Prove the feature is complete, surgical, and did not damage logistics create or
contact architecture.

### Implementation Scope

- Run targeted backend shipment-create tests.
- Run targeted portal shipment-create tests.
- Run existing logistics create tests.
- Review git diff for unrelated changes.
- Update `customer-create-shipment-plan.md` only if implementation intentionally
  changes the plan.
- Do not update `contact_modal_update_plan.md` unless explicitly asked; this
  plan already records that it is historical where it conflicts.

### Acceptance Criteria

- Backend targeted tests pass.
- Portal targeted tests pass.
- Existing logistics create behavior is unchanged.
- No error keys or messages call the actor a "customer".
- No customer create payload sends `sender` or `from_city_id` from the portal.
- No shipment-create path mutates contact address memory.
- Final diff is limited to customer-create backend/portal/docs/test work.

### Suggested Test Commands

Run the exact project-appropriate commands after implementation, but the expected
coverage is:

- backend shipment-create service tests;
- backend shipment-create endpoint tests;
- portal customer create shipment component/model tests;
- portal logistics create shipment regression tests.

## 10. Slice Order Rules

- Do not start portal submit work before Slice 2 backend contract is green.
- Do not wire review/submit before recipient lookup and payload-builder tests are
  green.
- Do not call a slice complete with only happy-path coverage.
- Do not merge if logistics create regresses.
- If implementation discovers a product contradiction, pause and update the plan
  before coding around it.
