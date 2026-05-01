# Contact Architecture

This document defines the canonical behavioral specification for contacts.

It is the source of truth for:

- contact lifecycle
- contact uniqueness
- contact creation, reuse, editing, deletion, and restoration
- contact ↔ shipment interaction
- contact ↔ user linking

Identity structure lives in [identity.md](identity.md). Authentication mechanics live in [auth.md](auth.md).

## 1. Core Invariant

Contacts are account-scoped records.

A contact is unique per account by normalized `phone_number`.

There must never be more than one contact with the same normalized phone number under the same account.

Enforce database-level uniqueness on:

```text
(account_id, normalized_phone_number)
```

The same normalized phone number may exist in different accounts.

All phone comparisons, lookups, and uniqueness constraints must use `normalized_phone_number` exclusively.

`external_id` is optional. If present, it must be unique within the owning account.

Enforce database-level sparse or partial uniqueness on:

```text
(account_id, external_id)
```

The same `external_id` may exist in different accounts.

An active contact is a contact where `is_deleted = false`.

Users are globally unique by normalized phone number. Contacts are not global identities.

## 2. Contact Creation Strategy

Pre-creating contacts is never required.

Contacts may be created explicitly from contact management, but shipment creation must work without any pre-existing contact.

Minimal data required to create a contact:

- `account_id`, from active account context
- `name`
- `phone_number`
- `normalized_phone_number`, derived from `phone_number`

Optional contact fields:

- `company_name`
- `external_id`, unique within the owning account when present
- address/location fields
- `linked_user_id`

Before any create, lookup, edit, shipment resolution, or user-linking operation, phone numbers must be normalized using the same canonical normalization logic.

## 3. Contact Creation And Reuse

During shipment creation, contacts are resolved by:

```text
(account_id, normalized_phone_number)
```

Rules:

- If an active contact exists, reuse it.
- If no contact exists, create a new contact.
- If a soft-deleted contact exists with the same phone, restore it, update its fields from the submitted data, and set `is_deleted = false`.

There is no name-based matching.

There is no fuzzy matching.

There is no duplicate handling beyond phone uniqueness.

`external_id` may be used for lookup/search, but it must not silently override phone identity.

If submitted `external_id` matches one contact and submitted `normalized_phone_number` matches another contact in the same account, fail validation.

## 4. Contact Name Behavior

When shipment creation uses an existing contact matched by phone and the submitted name differs from the saved contact name:

- the contact name must be updated automatically
- update only that account's contact record
- do not update the user profile
- do not update contacts in other accounts
- still store the submitted name on the shipment snapshot

The contact name is account-local. It represents how that account currently knows the person.

This automatic contact-name update applies whenever a shipment uses an existing contact, including when `contact_id` is provided and validated.

## 5. Contact Creation UX

Contact lookup happens live during shipment form entry.

Typing a phone number should:

- normalize the phone number
- search contacts in the active account by exact normalized phone
- if found, prefill contact-backed fields
- if not found, allow full manual entry

No contact is created during typing.

A contact is created, reused, restored, or updated only when the shipment form is submitted.

## 6. Shipment Integration

Shipments must attach contact references and preserve immutable snapshots.

On shipment create, resolve both:

- `sender_contact_id`
- `receiver_contact_id`

Each side is resolved independently using the submitted or selected phone number.

Shipments must always store immutable snapshots:

- sender name
- sender phone
- receiver name
- receiver phone

The snapshot stores what was submitted on the shipment.

Contact updates after shipment creation do not change the shipment snapshot.

User profile updates do not change the shipment snapshot.

Rendering shipment sender/receiver data must use the shipment snapshot as the source of truth.

Contact data may be shown as related current contact information, but must not replace the shipment snapshot.

## 7. Explicit Contact ID Validation

If `sender_contact_id` or `receiver_contact_id` is provided during shipment creation:

- validate that the contact belongs to the active account
- validate that the submitted normalized phone matches the contact's stored normalized phone

If the submitted phone does not match the contact's stored phone:

- fail validation
- return an explicit error to the client
- do not proceed with the request
- do not guess
- do not override
- do not silently switch contacts

If validation passes and the submitted name differs from the contact name, update the contact name according to the contact name behavior rules.

## 8. Contact ↔ User Linking

Users are globally unique by normalized phone number.

Contacts may optionally link to users through `linked_user_id`.

This link is informational only.

It does not:

- grant account access
- create `user_roles`
- imply account membership
- affect authorization

After successful OTP verification:

1. Identify the verified user by normalized phone number.
2. Find contacts where:
   - `normalized_phone_number` equals the user's normalized phone number
   - `linked_user_id` is null
3. Set `linked_user_id = user.id`.

Never overwrite an existing `linked_user_id` that points to a different user.

If a contact already links to the same user, leave it unchanged.

If a verified user already exists when a contact is created or restored, set `linked_user_id` during contact creation/restoration.

If no verified user exists for the contact phone, leave `linked_user_id = null`.

## 9. Contact Phone Edits

Editing a contact phone number is allowed.

On contact phone edit:

- normalize the new phone number
- enforce uniqueness under the same account
- if another active or soft-deleted contact already has that normalized phone, fail validation
- recompute `linked_user_id`

Relinking rules after phone edit:

- if a verified user exists with the new normalized phone, set `linked_user_id` to that user
- if no verified user exists, clear `linked_user_id`

Changing a contact phone does not update historical shipment snapshots.

## 10. Contact External ID Edits

Editing `external_id` is allowed.

On `external_id` edit:

- enforce uniqueness under the same account when the new value is present
- if another active or soft-deleted contact already has that `external_id`, fail validation
- do not change `phone_number`, `normalized_phone_number`, or `linked_user_id`
- do not update historical shipment snapshots

## 11. Contact Deletion

Contacts are soft-deleted.

Deleting a contact sets:

```text
is_deleted = true
```

Soft-deleted contacts must not appear in normal list/search results.

If a contact is created again with the same account and normalized phone:

- restore the existing soft-deleted record
- update its fields from the new submitted data
- recompute `linked_user_id`
- set `is_deleted = false`

Historical shipments remain attached to their stored snapshots regardless of contact deletion or restoration.

## 12. Search Behavior

Contact search is always scoped to the active account.

Phone search:

- normalize the query
- perform exact match on `normalized_phone_number`
- returns at most one active contact

Name search:

- partial match against contact `name`
- active contacts only
- minimum input length is handled by UX

External ID search:

- exact match against `external_id`
- active contacts only
- scoped to the active account

No global contact search exists.

No cross-account contact search exists.

## 13. Minimal API Surface

Required contact behavior:

Create contact:

- scoped to active account
- requires `name` and `phone_number`
- normalizes phone
- creates if no contact exists
- restores if matching soft-deleted contact exists
- fails if matching active contact already exists
- enforces `external_id` uniqueness within the active account when present
- fails validation if submitted `external_id` matches one contact but submitted phone matches another contact
- links to verified user by phone if available

List contacts:

- active contacts only
- scoped to active account

Search contacts:

- active contacts only
- scoped to active account
- exact normalized phone search
- partial name search
- exact external ID search

Edit contact:

- scoped to active account
- allows editing name and optional fields
- allows editing phone
- enforces phone uniqueness
- enforces `external_id` uniqueness within the active account when `external_id` is updated
- recomputes `linked_user_id` on phone change

Delete contact:

- scoped to active account
- soft-delete only

Shipment contact resolution:

- resolves sender and receiver contacts during shipment submission
- reuses existing contacts by normalized phone
- restores soft-deleted contacts by normalized phone
- creates contacts only when needed
- updates contact name from submitted shipment name when an existing contact is reused
- always stores immutable shipment snapshots

## 14. Authorization Boundary

Contacts do not control access.

Only `user_roles` grants a user access to an account.

A user may be linked to a contact in an account and still have no access to that account.

A contact may exist without a linked user.

A user may exist without any contacts.

A user may be linked by phone to contacts across multiple accounts.
