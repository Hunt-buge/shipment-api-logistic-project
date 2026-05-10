> **Historical note — superseded.** This temporary contact-address
> memory plan has been folded into
> [`contacts.md`](../../architecture/contacts.md), which is the
> canonical current contract for contacts, saved address memory, and
> shipment-create contact resolution. Code and tests remain
> authoritative.

# Contact Modal Update Plan

Date: 2026-05-06

Status: Historical planning note. The canonical current contract is
[`contacts.md`](contacts.md). Where this temporary plan conflicts with
`contacts.md`, `contacts.md` wins.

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
- `area`
- `address`

`city_id` must be stored as an id because shipment create selects city by id.

The saved contact address is the owning account's current known address for that contact. It is not an address history and not a list of address choices. Only the *current* address is stored.

## 4. Matching Rule

During customer shipment creation, resolve contacts within the active
account only.

Lookup/prefill may search by:

1. exact `external_id`; or
2. normalized `phone_number`.

On shipment submit, phone remains the identity anchor. If `external_id` and
phone resolve to two different active contacts in the same account, fail with an
explicit conflict. Otherwise, customer-origin create may write the submitted
`external_id` onto the phone-matched recipient contact. Do not guess, merge, or
silently switch contacts.

## 5. Shipment Create Behavior

When a contact is resolved for a customer shipment:


- Prefill contact name, company, phone, `city_id`, `area`, and address in the shipment form
- Keep all prefilled fields editable
- On submit, store immutable shipment snapshots from the submitted values
- Update the recipient contact record from the submitted `name`,
  `company_name`, `external_id`, `city_id`, `area`, and `address`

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
- shipping preference memory (see contacts.md)

The user flow should stay simple: type/select contact, fields prefill, user edits if needed, submit.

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


---

## 8. Implementation Slices

The following slices must be implemented in order. Each slice must be verified (code/tests) and the docs updated in the same PR. Any change in architectural decision must be called out and reflected in both this plan and contacts.md.

**Slice 1: Update Architecture Docs (DONE)**
- Update `contacts.md` to record the address memory goal and non-goals.
- Update this plan to use canonical field names and reflect all architectural decisions.

**Slice 2: Model and Validation (DONE — bundled with the service-persistence pieces of Slice 3 below)**
- Added optional `city_id`, `area`, and `address` fields to [`contacts.model.js`](../../src/modules/contacts/contacts.model.js) with `default: null` and no uniqueness or partial index. `city_id` is `ObjectId` ref `destinations`.
- [`contacts.validation.js`](../../src/modules/contacts/contacts.validation.js) accepts each field as optional + nullable on both create and update, and added them to `ALLOWED_UPDATE_FIELDS`. `city_id` shape is `isMongoId`; existence + `type === 'city'` + `is_active` is enforced in the service via `destinationsRepository.findById` — the same source of truth `shipments.service.validateCity` uses for `from_city_id` / `to_city_id`. Failure throws `contact_city_id_invalid` (400 via `contacts.controller`).
- New message key: `validation.contact_city_id_invalid`.
- Tests added: `contacts.model.test.js` (schema shape + defaults + no index), `contacts.service.test.js` (create/edit/restore with and without address memory, all four `city_id` failure modes, null-clear semantics, no-field-touch when caller omits), `contacts.endpoint-spec.test.js` (validator shape rejection, service error mapping, null forwarding, PATCH wiring).
- Behavior of unrelated fields (`name`, `phone_number`, `external_id`, `company_name`, `linked_user_id`, snapshots) is unchanged.

**Slice 3: Service Logic (DONE — see Slice 2 above)**
- Contact create/edit/restore now persist `city_id` / `area` / `address` when the caller supplies them, and leave existing values untouched when they don't. Address memory is the *current* address only — no history collection, no list of saved addresses.
- At the time of this slice, `resolveShipmentContact` was intentionally **not**
  changed. Customer-origin shipment-create recipient refresh is handled later by
  the shipment integration contract recorded in `contacts.md`.

**Slice 4: Shipment Integration**
- Backend customer-origin shipment create now refreshes the recipient contact
  record from submitted values. Sender is account/location-derived and is not a
  contact. Logistics shipment create remains on the strict resolver and does
  not refresh saved recipient fields.
- Portal customer create still needs to prefill destination fields from saved
  contact fields when present.
- Ensure prefill is a convenience only; the user can override before submit.
- The portal must not call a separate contact-update endpoint during shipment
  create.
- Update tests for prefill and customer-origin recipient refresh flows.

**Note:** Portal/UI integration is deferred and not part of this plan. When the customer portal shipment flow is built, it must follow these architectural rules. If future portal work for other account types would conflict with these rules, it must be called out and resolved at that time. The backend must enforce all rules regardless of portal implementation.


// Portal/UI integration is not included in this implementation plan. See note above.

**Slice 6: Final Verification and Docs**
- Review all code and docs for consistency with architectural goals and non-goals.
- Ensure all deferred/out-of-scope items are clearly called out.
- Confirm all tests pass and docs are up to date.


Docs:
- Ensure `contacts.md` and this plan remain the canonical source of truth for contact address memory.
- Optional address fields must be described as one current saved address, with multi-address and shipping preference explicitly deferred/out of scope.


## 9. Test Coverage

API tests must cover:
- Same phone allowed across different accounts
- Account-local match by `external_id`
- Account-local match by normalized phone
- Conflict when `external_id` and phone resolve to different contacts
- Saved contact address prefill/update behavior on shipment create
- Shipment snapshots remain immutable after contact updates

Portal tests must cover:
- Entering/selecting a known contact prefills `city_id`, `area`, and address
- Fields remain editable before submit
- Submit uses normal shipment create payload
- No address picker/type/default-address UI is introduced


## 10. Non-Goals / Out of Scope

- Multi-address contacts
- Address labels, address types, address defaulting, or address history
- Global contact identity or cross-account contact lookup
- Logistics location creation or authority changes
- Route-chain, custody, scanner, pickup-location, or shipment lifecycle changes
- Shipping preference memory (explicitly out of scope)

---

**Reminder:** Each slice must be verified and the docs updated in the same PR. Any change in architectural decision must be called out and reflected in both this plan and contacts.md.
