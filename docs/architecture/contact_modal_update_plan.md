# Contact Modal Update Plan

Date: 2026-05-06

## 1. Goal

Add a lean contact-address memory flow for customer shipment creation.

When a customer account enters a known contact again, the shipment form
should prefill the contact's current saved city, neighborhood, and
address so the customer does not retype routine business delivery
details.

This is not a multi-address/address-book feature. A contact has one
current saved address for now.

## 2. Current Model Fit

Contacts are already account-scoped.

The same normalized phone number may exist under different accounts, so
Account A can know a person as one contact and Account B can know the
same phone as a different contact. Keep that boundary.

The update should extend the existing account-scoped contact model. Do
not introduce a global contact graph, global address search, or
cross-account contact merge.

## 3. Contact Address Shape

Add optional current-address fields directly to `contacts`:

- `city_id`
- `neighborhood` or `area`
- `address`

`city_id` must be stored as an id because shipment create selects city
by id.

The saved contact address is the owning account's current known address
for that contact. It is not an address history and not a list of address
choices.

## 4. Matching Rule

During customer shipment creation, resolve contacts within the active
account only.

Match by:

1. exact `external_id`, when provided; or
2. normalized `phone_number`, when `external_id` is absent.

If both `external_id` and phone are provided and they resolve to two
different contacts in the same account, fail with an explicit conflict.
Do not guess, merge, or silently switch contacts.

## 5. Shipment Create Behavior

When a contact is resolved for a customer shipment:

- prefill contact name, company, phone, `city_id`, neighborhood, and
  address in the shipment form
- keep all prefilled fields editable
- on submit, store immutable shipment snapshots from the submitted
  values
- update the account contact's current saved address from the submitted
  `city_id`, neighborhood, and address

Contact updates after shipment creation must not mutate historical
shipments.

## 6. UX Boundaries

Do not add:

- address picker
- multiple saved addresses per contact
- address labels or address types
- default-address selector
- address history
- global contact search

The user flow should stay simple: type/select contact, fields prefill,
user edits if needed, submit.

## 7. Logistics Boundary

Contact address fields are not logistics locations.

They must not:

- create or reference `locations`
- grant membership or account authority
- affect `membership.default_location_id`
- affect route-chain standing
- affect current-holder or custody semantics
- affect pickup-location routing

## 8. Suggested Implementation Scope

Backend:

- Extend `src/modules/contacts/contacts.model.js` with optional current
  address fields.
- Extend contact validation and service logic to accept, validate, and
  persist the fields.
- Validate `city_id` as an active city/destination using the same source
  of truth as shipment create.
- Extend shipment-create contact resolution/update logic to match by
  `external_id` or normalized phone within the active account and update
  the contact's current saved address after successful submit.

Portal:

- Extend contact lookup/prefill in shipment create.
- Prefill city, neighborhood, and address from the resolved contact.
- Keep fields editable and submit the normal shipment payload.
- Do not add address management UI in this phase.

Docs:

- Tighten `contacts.md` so the optional address fields are described as
  one current saved address, with multi-address explicitly deferred.

## 9. Test Coverage

API tests should cover:

- same phone allowed across different accounts
- account-local match by `external_id`
- account-local match by normalized phone
- conflict when `external_id` and phone resolve to different contacts
- saved contact address prefill/update behavior on shipment create
- shipment snapshots remain immutable after contact updates

Portal tests should cover:

- entering/selecting a known contact prefills `city_id`, neighborhood,
  and address
- fields remain editable before submit
- submit uses normal shipment create payload
- no address picker/type/default-address UI is introduced

## 10. Non-Goals

- Multi-address contacts.
- Address labels, address types, address defaulting, or address history.
- Global contact identity or cross-account contact lookup.
- Logistics location creation or authority changes.
- Route-chain, custody, scanner, pickup-location, or shipment lifecycle
  changes.
