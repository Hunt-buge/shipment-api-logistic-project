# Customer Account Create Shipment Plan

> **Historical note — superseded.** The customer-origin create backend contract has shipped: server-derived sender / origin city via `resolveCustomerOriginLocationContext`, the three forbidden client fields (`sender`, `current_account_id`, mismatched `from_city_id`), the lifecycle seed (`current_account_id` = active customer account), and the recipient contact refresh on customer-origin create. Current truth lives in [`shipment-lifecycle-architecture.md`](../../architecture/shipment-lifecycle-architecture.md) § Lifecycle Flows → Customer Account Create. The portal multi-step UX work and customer pickup-location semantics remain product decisions tracked in the canonical doc § Reserved / Deferred. This document is preserved as historical planning evidence. Code and tests remain authoritative.

## 1. Purpose And Scope

This document defines the target implementation plan for customer-account
shipment creation. It is intentionally limited to creating the shipment record.
It does not cover the full shipment lifecycle, driver actions, custody actions,
or post-create operational flows.

Primary source material:

- [contacts.md](contacts.md)
- [shipment-lifecycle-architecture.md](shipment-lifecycle-architecture.md)
- [contact_modal_update_plan.md](contact_modal_update_plan.md), as historical
  source material only where it conflicts with this plan.

Current code and tests remain authoritative for existing behavior. This document
names the required behavior changes explicitly so builders do not mistake target
behavior for already-shipped behavior.

## 2. Current-Code Mismatches This Plan Intentionally Changes

Current shipment create behavior is not customer-create ready:

- Customer-origin create currently requires client-supplied `from_city_id` and
  throws `shipment_from_city_id_required` when it is omitted. This plan changes
  that contract: customer `from_city_id` must be resolved by the backend from
  the active customer account location.
- Shipment validation currently requires `sender`, `sender.name`, and
  `sender.phone` unconditionally. This plan changes that contract for customer
  accounts only: customer callers must not submit sender; the backend derives
  the sender snapshot.
- Customer account creation currently accepts only `name` and `account_type`;
  it does not prove that a customer location exists. This plan does not require
  a migration of existing customers. Instead, shipment create becomes the hard
  enforcement boundary for customer location readiness, and the portal blocks or
  nudges before submission when setup is incomplete.
- Location `phone_number` is currently optional in the schema. This plan does
  not require a model-level migration. Instead, customer shipment create fails
  with a typed setup error when the derived customer location has no valid phone.

Logistics create remains unchanged. In particular, logistics handover remains
normalized away by the existing validation/service split. `handover_method` is
required only for customer network shipments; customer private shipments omit it
and persist `null`, and logistics persistence also stores it as `null`.

## 3. Core Rules

- Customer create is a separate create surface from logistics create.
- Logistics create behavior must remain unchanged.
- The portal must not invent or submit customer sender details.
- The backend resolves customer sender and origin city from the active customer
  account and its active customer location.
- Customer shipment create requires exactly one usable active customer location.
- The destination city is the recipient/contact city, not the customer account
  city.
- Customer create only creates the shipment, but it must seed lifecycle
  ownership correctly so the existing post-create actions can operate.
- The final customer lifecycle truth does not belong in
  `shipment-lifecycle-architecture.md` until this customer-create work is
  complete and the temporary planning docs are archived.

## 4. Authority Model

### 4.1 Customer account is ship-from authority

For customer-created shipments, the customer account is the origin authority.
The backend must derive:

- `origin_account_id` from the authenticated active customer account;
- `from_city_id` from the active customer account location's `destination_id`;
- `sender.company_name` from the active customer account name;
- `sender.phone` from the active customer account location phone;
- `sender.name` from `location.contact_name || account.name` only as a
  server-derived compatibility value for the current shipment schema.

The portal must not submit `sender` for customer create. If a customer request
includes `sender`, reject it with `shipment_sender_forbidden_for_account_origin` rather
than silently ignoring spoofable sender data.

The portal should not submit `from_city_id` for customer create. For direct API
backward compatibility, the backend may accept a supplied `from_city_id` only
when it equals the derived customer-location city. If it differs, reject with
`shipment_from_city_id_origin_location_mismatch`.

Existing `origin_account_id` behavior stays symmetric with current service
rules: omit it normally; if supplied, it must equal the active customer account
or the request fails with the existing account-context mismatch error.

Customer-created shipments must also initialize lifecycle current-control to
the origin account at create time. The portal must not submit
`current_account_id`; the backend derives it from the authenticated active
customer account. This is creation-time lifecycle seeding, not a new lifecycle
action.

Without this seed, customer-origin shipments can be visible by standing but have
no current controller after pickup, which suppresses the existing handoff and
dispatch actions.

### 4.2 Customer location readiness

A usable customer origin location means:

- exactly one active location belongs to the active customer account;
- that location has a `destination_id`;
- the destination exists, is active, and has type `city`;
- the location has a valid phone number for the derived sender snapshot.

Current code already prevents creating a second active customer location by
checking `countActiveByAccountId` during location creation. Still, the shipment
resolver must not assume perfect data. If it finds zero active locations, more
than one active location, a bad destination, or a missing/invalid phone, it must
fail with a typed setup error instead of choosing arbitrarily.

This shipment slice does not make `/accounts` creation atomic with location
creation and does not migrate existing zero-location customers. The hard backend
enforcement is at `POST /shipments`; the portal should surface the missing setup
state before the user reaches submit.

### 4.3 Contact is ship-to authority

For customer-created shipments, the recipient/contact owns the destination
details:

- `to_city_id` comes from recipient input or the matched contact's `city_id`;
- if contact lookup returns `city_id`, the portal pre-fills destination from
  `contact.city_id`;
- if the recipient is new or the matched contact has no saved `city_id`, the
  customer must choose destination manually;
- `area` and `address` come from recipient input, optionally pre-filled from
  contact address memory;
- the customer account location must never be used as destination.

## 5. Backend Contract Changes

### 5.1 Conditional customer validation

Update `createShipmentValidation` so sender validation follows account type:

- non-customer shipment create keeps the existing `sender`, `sender.name`, and
  `sender.phone` requirements;
- customer shipment create does not require `sender`;
- customer shipment create rejects a supplied `sender` object with
  `shipment_sender_forbidden_for_account_origin`.

This mirrors the existing account-type-aware pattern already used for
`handover_method`, but with the opposite shape: customer network handover is
required, customer private handover is not applicable, and customer sender is
forbidden.

### 5.2 Customer origin resolver

Replace the current customer-origin `from_city_id` requirement in the shipment
create service with a customer-location resolver:

- load active locations for the active customer account;
- require exactly one usable active location;
- derive `from_city_id` from that location's `destination_id`;
- synthesize the sender snapshot from account/location data before persistence;
- compare optional client-supplied `from_city_id` against the derived city and
  reject mismatches;
- keep logistics default-location derivation/matching unchanged.

Required new service errors:

| Error                                            | Meaning                                                                |
| ------------------------------------------------ | ---------------------------------------------------------------------- |
| `shipment_origin_location_required`              | Active account has no active origin location.                          |
| `shipment_origin_location_ambiguous`             | Active account has more than one active origin location.               |
| `shipment_origin_location_destination_invalid`   | Origin location has no usable active city destination.                 |
| `shipment_origin_location_phone_required`        | Origin location has no valid sender phone.                             |
| `shipment_from_city_id_origin_location_mismatch` | Supplied `from_city_id` differs from the backend-derived origin city.  |
| `shipment_sender_forbidden_for_account_origin`   | Request attempted to submit sender data for an account-derived sender. |

Add matching `messageKeys` and controller mappings so the portal can show setup
and validation errors without parsing raw messages.

Message copy for these errors must use neutral wording such as "account",
"workspace", "origin location", or "sender details". Do not call the actor a
"customer" in error keys or user-facing error messages.

### 5.3 Customer request payload

The customer portal should submit:

- `recipient.name`
- `recipient.phone`
- optional `recipient.contact_id`
- optional `recipient.company_name`
- optional `recipient.external_id`
- `to_city_id`
- `delivery_type`
- `area` when `delivery_type === "to_address"`
- optional `address`
- `package_type_id`
- `package_count`
- `is_cod`
- `cod_amount`
- optional `reference_number`
- `fulfillment_type`
- `handover_method` only when `fulfillment_type === "network"`
- optional `partner_id`
- optional `route_chain`

The customer portal must not submit:

- `sender`
- `from_city_id`
- `origin_account_id`
- `current_account_id`
- `current_status`
- `current_holder`
- `active_assignment`
- any other lifecycle projection field.

Recipient `external_id` is allowed for customer create. For customer-origin
recipient resolution, phone remains the identity anchor and `external_id` is an
account-local saved contact field: a submitted value is written onto the
phone-matched recipient contact unless that value already belongs to a different
active contact in the same account. Logistics create keeps the existing strict
shipment cross-check behavior.

### 5.4 Delivery type scope

Customer portal v1 supports `delivery_type: "to_address"` only. The UI should not
expose pickup-location delivery in this slice.

The backend should not remove or break existing `pickup_location` support in this
shipment slice. Customer pickup-location semantics are out of scope for this
portal implementation and need a separate product decision before being exposed.

### 5.5 Delivery method mapping

Customer UI delivery method maps to backend fulfillment:

| UI option           | Backend fields                                                                                 |
| ------------------- | ---------------------------------------------------------------------------------------------- |
| `Private Fleet`     | `fulfillment_type: "private"`, no `handover_method`, no required partner or route chain        |
| `Ship with Carrier` | `fulfillment_type: "network"`, `handover_method: "drop_off"` for v1, selected partner required |

For `Ship with Carrier`:

- linked/account-backed partner sends `partner_id` plus one pending
  `route_chain` hop for `partner.linked_account_id`;
- local/off-platform partner sends `partner_id` only;
- backend still validates partner/account/routing integrity.
- `request_pickup` is intentionally not the customer portal default in v1. It
  has backend lifecycle meaning for pickup/claim flows and should only be sent
  when the product explicitly supports carrier pickup from the origin.

### 5.6 Customer post-create lifecycle readiness

Customer shipment create must initialize enough lifecycle state for existing
actions to work after creation:

- `current_holder` starts as the customer origin account, as with other create
  flows;
- `current_account_id` is backend-derived as the customer origin account for
  private and network customer shipments;
- portal payloads must not submit lifecycle projection fields, including
  `current_account_id`.

Expected post-create action behavior after pickup:

- Private Fleet: origin admin/operations can dispatch/start delivery using the
  existing dispatch flow.
- Ship with Carrier, linked/account-backed partner: origin admin/operations can
  report the outbound handoff to the linked account-backed route hop. Keep the
  existing backend action key/endpoint for account handoff, but use the
  customer-facing label `Report Handover`.
- Ship with Carrier, local/off-platform partner: origin admin/operations can
  report handoff to the partner through the existing partner handoff action,
  already labeled `Report Handover`.
- Driver behavior for account-backed handoff remains deferred to mobile work;
  do not invent driver account-route handoff semantics in this slice.

This does not move the final customer lifecycle contract into
`shipment-lifecycle-architecture.md` yet. Once customer create and the immediate
post-create action surfaces are complete and reviewed, the final truth should be
folded into the lifecycle architecture doc and the temporary customer planning
docs archived.

### 5.7 Recipient contact refresh

Customer-origin shipment create refreshes the recipient contact record from
the submitted recipient details so the next customer-create form can prefill
from the latest saved values. This is the intended product behavior;
earlier drafts of this plan said the opposite — that wording was wrong and
has been replaced.

On every successful customer create, the resolved recipient contact is
written with:

- `name` — submitted recipient name
- `company_name` — submitted recipient company (when supplied)
- `external_id` — submitted recipient external id (when supplied)
- `city_id` — derived from shipment `to_city_id`
- `area` — submitted shipment area (always written for `to_address`)
- `address` — submitted shipment address (when supplied)

For existing recipient contacts, including soft-deleted rows restored by
customer-origin create, `undefined` (omitted) optional inputs preserve the
existing contact value. Explicit `null` clears the field where validation allows
it.

External id is mutable account-local saved contact data, not a protected
shipment cross-check on the customer-origin recipient path. Phone remains the
identity anchor:

- a submitted external id that is unused (or already on the phone-matched
  contact) is set on the recipient contact;
- a submitted external id that resolves to a different active contact in
  the same account is rejected with `contact_external_id_phone_conflict`
  (mapped to `shipment_recipient_external_id_phone_conflict`);
- a submitted external id whose per-account uniqueness collides at write
  time surfaces `contact_duplicate_external_id` (mapped to
  `shipment_recipient_external_id_taken`);
- the existing strict shipment cross-check rules (no silent backfill,
  reject mismatch) continue to apply for **logistics** create — only the
  customer-origin recipient path uses the saved-contact refresh semantics.

Sender contact resolution is **not** affected. Customer-origin sender is
account/location-derived and the customer flow does not create, restore,
or update a sender contact row (see [§4.1](#41-customer-account-is-ship-from-authority)).
Logistics recipient resolution is also unchanged: it stays on the strict
shipment-side resolver with no saved-contact field refresh.

This refines the future-looking write-back wording in
`contact_modal_update_plan.md` Slice 4. For customer recipient contact refresh,
this doc wins.

## 6. Portal Flow

### 6.1 Entry point

The shipment list Create button should be available when:

- active account has `shipments.create`;
- active account type is `customer` or `logistics`.

Dialog selection:

- logistics account opens the existing logistics create dialog;
- customer account opens the new customer create dialog.

For customer accounts, the portal should check whether the account has a usable
origin location before letting the user submit. If setup is missing, show a clear
setup-required state or CTA instead of letting the final submit fail without
context. The backend remains the source of truth and must enforce the same rule.

### 6.2 Step 1: Recipient details

Fields:

- External ID
- Phone
- Full Name
- Company Name
- Destination
- Delivery Type, fixed to Delivery to Address for v1
- Area
- Address

Lookup behavior:

- phone lookup starts as soon as the existing Syrian phone validator says the
  phone is valid;
- external ID lookup starts after at least 4 trimmed characters;
- v1 uses existing exact contact lookup behavior;
- prefix/autocomplete external ID search is out of scope unless a new backend
  search contract is added.

On contact match:

- fill `recipient.contact_id`;
- prefill full name, company name, destination, area, and address when present;
- keep fields editable before submit;
- do not call a separate contact-update endpoint during shipment create;
- on submit, the backend customer-create flow refreshes the recipient contact
  record from the submitted values.

Conflict behavior:

- if phone and external ID resolve to different contacts, block create and show
  a clear conflict error;
- if the phone-resolved contact has no stored external ID, the submitted
  external ID is saved onto that recipient contact by the backend customer-create
  flow.

### 6.3 Step 2: Shipment details

Fields:

- Package Type
- Quantity
- Reference Number
- Delivery Method
- Delivery Partner when delivery method is `Ship with Carrier`

Validation:

- package type is required;
- quantity is required and must be an integer greater than or equal to 1;
- reference number is optional;
- delivery partner is required only for `Ship with Carrier`.

### 6.4 Step 3: Review

Review must show:

- sender derived from customer account/location;
- recipient name and phone;
- route as customer origin city to recipient destination city;
- carrier or private fleet selection;
- delivery type, area, and address;
- package quantity and type;
- COD amount when applicable.

Submit creates the shipment and then shows the success state with:

- tracking ID;
- Print;
- Create Another;
- View Shipment.

After successful customer create, the portal must refresh the shipment list
state so returning to the list shows the newly created shipment without a manual
browser refresh. Use the same shipment-list query family as the existing list
view and prove the customer create path invalidates/refetches it.

## 7. Testing Plan

Backend tests:

- customer create succeeds when `sender` and `from_city_id` are omitted and the
  active customer account has exactly one usable active location;
- customer create fails with `shipment_origin_location_required` when the
  customer account has no active location;
- customer create fails with `shipment_origin_location_ambiguous` when data
  corruption leaves multiple active customer locations;
- customer create fails with `shipment_origin_location_destination_invalid`
  when the customer location destination is missing, inactive, or not a city;
- customer create fails with `shipment_origin_location_phone_required` when
  the customer location has no valid phone;
- customer create derives `from_city_id` from the customer location
  `destination_id`;
- customer create derives sender company from account name and sender phone from
  customer location phone;
- customer create rejects supplied `sender` with `shipment_sender_forbidden_for_account_origin`;
- customer create accepts a supplied `from_city_id` only when it matches the
  derived customer location city;
- customer create rejects mismatched `from_city_id` with
  `shipment_from_city_id_origin_location_mismatch`;
- customer private fulfillment persists without partner or route chain;
- customer network fulfillment requires explicit partner or route chain;
- customer private and network create persist `current_account_id` as the
  customer origin account;
- linked partner persists `partner_id` plus route-chain hop;
- local partner persists `partner_id` without route-chain hop;
- after pickup, origin admin/operations see a `Report Handover` action for
  customer network shipments with selected partner routing;
- after pickup, origin admin/operations can dispatch private-fleet customer
  shipments through the existing dispatch flow;
- customer create refreshes the matched recipient contact's `name`,
  `company_name`, `external_id`, `city_id` (from `to_city_id`), `area`,
  and `address` from the submitted values;
- omitted optional recipient fields preserve existing values on existing
  recipient contacts;
- a submitted recipient `external_id` that belongs to a different active
  contact in the same account is rejected with
  `shipment_recipient_external_id_phone_conflict`;
- logistics shipment create does NOT refresh recipient saved contact fields
  and continues to use the strict shipment cross-check rules;
- logistics create tests remain unchanged.

Portal tests:

- customer account with `shipments.create` sees Create Shipment;
- logistics account still opens the existing logistics dialog;
- customer create does not submit `sender` or `from_city_id`;
- missing customer origin-location setup blocks or clearly explains create before
  final submit;
- phone lookup fires only when phone is valid;
- external ID lookup fires only after 4 trimmed characters;
- contact match pre-fills recipient destination, area, and address;
- destination comes from contact/user input, not customer account location;
- Private Fleet payload maps to private fulfillment with no handover method;
- Ship with Carrier payload maps to network fulfillment, drop-off handover, and
  selected partner;
- review screen displays backend-derived sender/origin and recipient destination
  correctly.
- successful customer create refreshes the shipment list query state so the
  newly created shipment appears when returning to the list without a manual
  browser refresh.

## 8. Out Of Scope

- Full lifecycle action cycle beyond the immediate post-create readiness needed
  for pickup, handoff, and dispatch surfaces.
- Driver assignment.
- New pickup or handover action implementation beyond wiring customer-created
  shipments into existing actions.
- Customer pickup-location UI/semantics.
- Prefix/autocomplete external ID backend search.
- Saved recipient contact field refresh for **logistics** shipment create
  (logistics keeps the strict shipment cross-check rules; customer-origin
  recipient refresh is in scope per [§5.6](#56-recipient-contact-refresh)).
- Sender contact write-back for any account type (sender for customer is
  account/location-derived; sender for logistics keeps the strict
  shipment cross-check).
- Changing logistics create behavior.
- Migrating existing customer accounts to force a location outside the shipment
  create enforcement path.
