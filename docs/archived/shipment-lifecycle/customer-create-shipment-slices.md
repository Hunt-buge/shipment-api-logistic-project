# Customer Account Create Shipment Slice Plan

> **Historical note — superseded.** The customer-origin create backend slices (Slice 1 — backend origin readiness foundation; Slice 2 — backend customer create contract; Slice 6 — customer post-create readiness) have shipped. Current truth lives in [`shipment-lifecycle-architecture.md`](../../architecture/shipment-lifecycle-architecture.md) § Lifecycle Flows → Customer Account Create. The portal slices (3, 4, 5, 7) and the customer pickup-location decision are tracked in the canonical doc § Reserved / Deferred. This document is preserved as historical planning evidence. Code and tests remain authoritative.

## 1. Goal

Deliver one clean outcome: customer accounts can create shipments from the portal.

This is not a lifecycle project. The finished result is only successful shipment
creation for customer accounts, with backend-derived sender/origin, recipient-owned
destination, correct private/network fulfillment mapping, enough post-create
lifecycle ownership for existing actions to surface, and no regressions to
logistics create.

Source plan: [customer-create-shipment-plan.md](customer-create-shipment-plan.md).

## 2. Non-Negotiables

- No new lifecycle action work. Customer create may seed lifecycle ownership so
  existing pickup, handoff, and dispatch actions can operate.
- No driver assignment work.
- No customer pickup-location UI in this slice set.
- No prefix external-ID backend search.
- Customer-origin shipment create refreshes the recipient contact
  record's `name`, `company_name`, `external_id`, `city_id` (from
  `to_city_id`), `area`, and `address` from the submitted values so the
  next customer create form can prefill. Logistics shipment create does
  NOT refresh recipient saved contact fields. Sender contact resolution is
  not run for customer-origin (sender is account/location-derived).
- No logistics create behavior changes except tests proving it still works.
- No portal-submitted customer `sender`.
- No portal-submitted customer `from_city_id`.
- No portal-submitted customer lifecycle projection fields, including
  `current_account_id`.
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
- customer-created shipments have origin current-control after create so
  existing post-pickup actions surface correctly;
- successful customer create refreshes the shipments list state;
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
- Customer-origin sender does NOT create / restore / update a contact
  row (sender is account/location-derived; persisted with
  `contact_id: null`, `external_id: null`).
- Customer-origin recipient resolution refreshes the recipient contact's
  saved fields on every successful create — `name`,
  `company_name`, `external_id`, `city_id` (from `to_city_id`), `area`,
  `address`. External id is mutable account-local metadata; per-account
  uniqueness still enforced. See
  `customer-create-shipment-plan.md` §5.6.
- Logistics recipient resolution stays on the strict shipment-side
  resolver — no saved-field refresh; existing external-ID conflict and
  no-silent-backfill behavior preserved.
- Preserve logistics default-location derivation and handover normalization.

### Acceptance Criteria

- Customer create succeeds without `sender` and without `from_city_id`.
- Persisted shipment has backend-derived sender and `from_city_id`.
- Customer create rejects supplied `sender` (including `sender: null`).
- Customer create accepts matching supplied `from_city_id` only for direct API
  compatibility.
- Customer create rejects mismatched supplied `from_city_id`.
- Customer private fulfillment works without partner/route chain.
- Customer network fulfillment still requires explicit partner or route chain.
- Customer create persists the recipient contact's `name`,
  `company_name`, `external_id`, `city_id`, `area`, and `address` from
  the submitted values (omitted optional fields preserved on existing recipient
  contacts).
- Customer create with a recipient `external_id` already owned by a
  different active contact rejects with
  `shipment_recipient_external_id_phone_conflict`.
- Logistics create tests remain green; logistics never refreshes
  recipient saved contact fields.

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
  - `current_account_id`
  - lifecycle projection fields.
- Model v1 delivery type as `to_address` only.
- Model delivery method mapping:
  - Private Fleet -> `fulfillment_type: "private"`, no `handover_method`
  - Ship with Carrier -> `fulfillment_type: "network"`, `handover_method: "drop_off"`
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

Implement recipient/contact lookup and prefill so the portal reads the
contact's saved fields; the backend already refreshes those fields on every
customer create (Slice 2).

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
- Backend customer create refreshes the recipient contact record on submit
  (Slice 2 contract). The portal does NOT call a
  separate contact-update endpoint during shipment create.

### Acceptance Criteria

- No lookup fires for invalid phone.
- No external-ID lookup fires before 4 trimmed characters.
- Contact prefill fills destination/address memory when present.
- Destination remains required if contact has no `city_id`.
- Edited recipient values are persisted onto the recipient contact by
  the backend customer-create flow; the next form load reflects them.

### Tests

Portal tests should cover lookup triggers, prefill behavior, conflict behavior,
and no separate contact PATCH call on submit.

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

## 9. Slice 6: Customer Post-Create Readiness And List Refresh

### Goal

Fix customer-origin post-create readiness and prove the portal refreshes the
shipment list after customer create.

### Implementation Scope

- Backend create must derive `current_account_id` as the customer origin account
  for customer private and customer network shipments.
- Portal must continue omitting all lifecycle projection fields, including
  `current_account_id`.
- Existing handoff action keys/endpoints stay unchanged.
- For account-backed customer network handoff, use the user-facing label
  `Report Handover` for admin/operations while keeping the existing backend
  action key.
- Local/off-platform partner handoff continues through the existing partner
  handoff action, already labeled `Report Handover` for admin/operations.
- After customer create success, the portal must invalidate/refetch the
  shipment-list query family so the newly created shipment appears without a
  manual browser refresh.
- Do not add driver account-route handoff behavior; defer driver semantics to
  mobile lifecycle work.
- Do not move final customer lifecycle truth into
  `shipment-lifecycle-architecture.md` in this slice. That doc is updated after
  customer create is complete and temporary planning docs are ready to archive.

### Acceptance Criteria

- Customer private create persists `current_account_id` as the origin customer
  account.
- Customer linked/account-backed network create persists `current_account_id`
  as the origin customer account.
- Customer local/off-platform partner network create persists
  `current_account_id` as the origin customer account.
- After pickup, origin admin/operations see `Report Handover` for linked
  account-backed customer network handoff.
- After pickup, origin admin/operations see `Report Handover` for local partner
  customer network handoff.
- After pickup, origin admin/operations can dispatch private-fleet customer
  shipments through the existing dispatch flow.
- Customer create success refreshes the shipments list query state.
- Logistics create and logistics lifecycle action tests remain green.

### Tests

- Add backend create tests for customer private, linked network, and local
  partner network `current_account_id` persistence.
- Add backend next-action tests for the customer-origin post-pickup admin/ops
  action surfaces above.
- Add portal tests proving customer create success invalidates/refetches the
  shipment list query family.
- Keep existing logistics create and action regression tests green.

## 10. Slice 7: Final Hardening And Regression Sweep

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
- Customer create refreshes the recipient contact record on every successful
  create (per Slice 2). Logistics create does NOT refresh recipient saved
  contact fields.
- Final diff is limited to customer-create backend/portal/docs/test work.

### Suggested Test Commands

Run the exact project-appropriate commands after implementation, but the expected
coverage is:

- backend shipment-create service tests;
- backend shipment-create endpoint tests;
- portal customer create shipment component/model tests;
- portal logistics create shipment regression tests.

## 11. Slice Order Rules

- Do not start portal submit work before Slice 2 backend contract is green.
- Do not wire review/submit before recipient lookup and payload-builder tests are
  green.
- Do not call a slice complete with only happy-path coverage.
- Do not merge if logistics create regresses.
- If implementation discovers a product contradiction, pause and update the plan
  before coding around it.
