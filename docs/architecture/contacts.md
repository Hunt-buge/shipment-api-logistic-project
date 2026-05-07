# Contacts Architecture

Canonical reference for the `contacts` module and the contact resolution that runs inside shipment create.

Identity structure lives in [identity.md](identity.md). Authentication mechanics live in [auth.md](auth.md). This doc covers what contacts are, how they are written, how shipments use them, and what is intentionally out of scope today.

The current code is the source of truth. If this doc and the code disagree, the code wins and this doc is wrong.

---

## 1. Purpose And Scope

A contact is an **account-local** record describing how a single account knows a person — a sender, a recipient, a recurring counterparty. Contacts are not a global identity (that's `users`) and they do not grant access to an account (that's `user_roles`).

In scope for this doc:

- The `contacts` collection schema as it exists today.
- Contact create / search / edit / delete / restore.
- Shipment-create resolution of `sender.contact_id` and `recipient.contact_id`.
- Linking a contact to a verified user via `linked_user_id`.
- API surface and authorization.
- Optional **address memory** on contacts and shipment-create auto-prefill from it (see Architectural Goals below).

Out of scope: anything not currently implemented in `src/modules/contacts` or `src/modules/shipments` (see [§14 Non-Goals / Deferred Behavior](#14-non-goals--deferred-behavior)).

### Architectural Goals

The following decisions are recorded here as the architectural source of truth for the address-memory feature. Some pieces are implemented; others are upcoming. Once a goal is fully wired, the matching sections of this doc must describe the current behavior (per [§15](#15-update-rules)).

- **Address memory on contacts (implemented at the model + service layer).** A contact carries an optional current address memory: `city_id`, `area`, `address`. Persisted by [§5 Create / Restore Behavior](#5-create--restore-behavior) and [§7 Edit Behavior](#7-edit-behavior); validated per [§4 Address-memory inputs](#address-memory-inputs). The contact carries the *current* memory only — there is no history of past addresses.
- **Shipment-create prefill on known-contact selection (not yet implemented).** When a known contact is selected during shipment create — matched by `phone_number` or `external_id` — the shipment's destination `city_id`, `area`, and `address` fields will be prefilled from the contact's saved address memory, if present. The operator can override any prefilled value before submit; the prefill is a convenience, not a constraint. Backend wiring for this lives in `resolveShipmentContact` and shipment-create and is tracked in `contact_modal_update_plan.md` (Slice 4).
- **No shipping-preference memory.** Contacts do **not** store a pickup-vs-delivery preference, and shipment create never auto-selects between pickup and delivery from contact history or prior shipments. The operator must always choose pickup or delivery explicitly on every shipment.

---

## 2. Current Data Model

Source: [contacts.model.js](../../src/modules/contacts/contacts.model.js).

| Field            | Type            | Required | Notes                                                                                          |
|------------------|-----------------|----------|------------------------------------------------------------------------------------------------|
| `account_id`     | ObjectId → accounts | yes  | Immutable. Every contact belongs to exactly one account.                                       |
| `name`           | string          | yes      | Trimmed. Account-local label — represents how *this* account knows the person.                 |
| `phone_number`   | string          | yes      | Stored already-normalized (E.164). There is **no** separate `normalized_phone_number` field.   |
| `company_name`   | string \| null  | no       | Optional, defaults to `null`.                                                                  |
| `external_id`    | string          | no       | Optional account-local identifier. **Omitted entirely when absent** (not stored as `null`).    |
| `linked_user_id` | ObjectId → users \| null | no | Informational link to a verified global user. See [§12](#12-contact--user-linking).          |
| `is_deleted`     | boolean         | yes      | Soft-delete flag. Default `false`.                                                             |
| `city_id`        | ObjectId → destinations \| null | no | Optional address-memory city. When set, must reference an active destination of type `city` — same source of truth shipment create uses for `from_city_id` / `to_city_id`. Default `null`. |
| `area`           | string \| null  | no       | Optional address-memory area / neighborhood label. Trimmed. Default `null`. Empty string and `null` are both accepted as "no value". |
| `address`        | string \| null  | no       | Optional address-memory street address. Trimmed. Default `null`. Empty string and `null` are both accepted as "no value". |
| `created_at` / `updated_at` | Date | auto    | Mongoose timestamps.                                                                           |

### Indexes

| Index                                  | Properties                                                                                                                                       |
|----------------------------------------|--------------------------------------------------------------------------------------------------------------------------------------------------|
| `(account_id, phone_number)`           | `unique: true`. **Includes soft-deleted rows** so a recreate-by-phone collides with the soft-deleted row and the service can restore it.         |
| `(account_id, is_deleted, name)`       | Non-unique. Backs name-search list queries scoped to active rows.                                                                                |
| `(phone_number, linked_user_id)`       | Non-unique. Backs the post-OTP user-link sweep.                                                                                                  |
| `(account_id, external_id)`            | `unique: true` with `partialFilterExpression: { external_id: { $type: 'string' } }`. Only rows that actually carry an `external_id` are indexed. |

---

## 3. Identity And Uniqueness

- **Account-scoped, not global.** Two different accounts may legitimately have a contact with the same `phone_number` and/or the same `external_id`.
- **Phone is the identity anchor.** Within one account, `phone_number` uniquely identifies a contact (active or soft-deleted).
- **`external_id` is account-local and optional.** When present, it must be unique within the owning account (active or soft-deleted rows both count, because the partial unique index covers any row that carries the field).
- **Contacts do not authenticate anyone.** Identity for *users* lives in [identity.md](identity.md). A linked user has no special privileges over the contact row beyond what `linked_user_id` exposes.

---

## 4. Normalization Rules

Source: [contacts.service.js — `ensureValidPhone`](../../src/modules/contacts/contacts.service.js), [contacts.validation.js — `normalizeAndValidatePhone`](../../src/modules/contacts/contacts.validation.js), and `src/utils/phone`.

- All phone input passes through `normalizePhoneNumber` + `isValidPhoneNumber` before any read or write. Invalid input throws `contact_phone_invalid`.
- `contacts.phone_number` is stored already-normalized. There is **no** second column, no parallel raw value, no client-supplied normalized field.
- `external_id` is trimmed. Empty string after trim is treated as "not provided"; explicit `null` means "clear the field" on update (`$unset`).
- `name` and `company_name` are trimmed.

### Address-memory inputs

- `city_id` is optional. When the caller provides a value, the validator (`createContactValidation` / `updateContactValidation`) checks that it is shaped like a Mongo id (`isMongoId`); the service then verifies it resolves to an **active destination of type `city`** by calling `destinationsRepository.findById` — the same source of truth shipment create uses for `from_city_id` / `to_city_id` (see `shipments.service.validateCity`). Failing any of those three checks (not found, wrong type, inactive) throws `contact_city_id_invalid`.
- `city_id`, `area`, and `address` are written with `$set` semantics on both create and edit:
  - field absent in the payload → no change (existing value preserved on edit / restore);
  - field set to `null` → cleared (stored as `null`); the destinations lookup is skipped for `null` `city_id`;
  - field set to a string → trimmed and stored as-is. Empty string is a valid stored value distinct from `null`.
- These fields are **never** required for create or edit and **never** auto-populated from any other source — only the explicit input writes them.

Callers comparing a phone against `users.phone_number` (e.g. the linked-user lookup) must also normalize first; the service does this defensively even when the auth flow already normalized.

---

## 5. Create / Restore Behavior

Source: [contacts.service.js — `createContact`](../../src/modules/contacts/contacts.service.js).

Required input: `account_id` (from active account context), `name`, `phone_number`. Optional: `company_name`, `external_id`, `city_id`, `area`, `address`.

Resolution order:

1. Normalize phone; reject if invalid.
2. Validate address-memory inputs per [§4 Address-memory inputs](#address-memory-inputs). When `city_id` is provided (and not `null`), the destinations lookup happens here; failure throws `contact_city_id_invalid` *before* any contact write.
3. Look up `(account_id, phone_number)`.
4. If `external_id` was supplied, look up `(account_id, external_id)`.
5. If both lookups hit, but they are **different rows** → `contact_external_id_phone_conflict`.
6. If only the external-id lookup hits → `contact_duplicate_external_id`.
7. If the phone hit is **active** → `contact_duplicate_phone`. (Use the contacts API to update it; create is for new identities.)
8. Resolve `linked_user_id` from the verified user with the same normalized phone (or `null`).
9. If the phone hit is **soft-deleted** → restore it: `$set` name / phone / `linked_user_id` / `is_deleted: false`, optionally `$set` or `$unset` `external_id` per submitted value, and `$set` any of `city_id` / `area` / `address` that the new submission carries (omitted fields preserve the existing values on the soft-deleted row).
10. Otherwise → insert a new row. `external_id` is omitted from the document when absent (so the partial unique index does not pick it up). `city_id` / `area` / `address` are only included in the insert when explicitly supplied; otherwise they fall back to the schema default of `null`.

E11000 from the write is mapped via `error.keyPattern` (no in-transaction reread): phone index → `contact_duplicate_phone`, external-id index → `contact_duplicate_external_id`.

---

## 6. Search And List Behavior

Source: [contacts.service.js — `listContacts`](../../src/modules/contacts/contacts.service.js), [contacts.repository.js — `findActiveByAccount`](../../src/modules/contacts/contacts.repository.js).

- Always scoped to the active account.
- Always excludes soft-deleted rows.
- Supports independent filters that compose with AND:
  - `phone` → normalized then exact match on `phone_number`. Invalid input throws `contact_phone_invalid`.
  - `external_id` → trimmed, exact match.
  - `name` → trimmed, escaped, case-insensitive `$regex` partial match.
- Results are sorted by `name` ascending.
- No global / cross-account search exists.

---

## 7. Edit Behavior

Source: [contacts.service.js — `updateContact`](../../src/modules/contacts/contacts.service.js).

Allowed fields: `name`, `phone_number`, `company_name`, `external_id`, `city_id`, `area`, `address` (enforced by [`updateContactValidation`](../../src/modules/contacts/contacts.validation.js)). Any other key in the update body is rejected with `contact_update_field_not_allowed`.

Field-by-field rules:

| Field          | Rule                                                                                                                                          |
|----------------|-----------------------------------------------------------------------------------------------------------------------------------------------|
| `name`         | Required non-empty after trim. Sets `name`.                                                                                                   |
| `phone_number` | Normalized + validated. If unchanged → no-op. If changed → uniqueness check inside the account (active **and** soft-deleted both collide, see [§3](#3-identity-and-uniqueness)). On change, `linked_user_id` is recomputed from the verified user with the new phone (or cleared to `null`). |
| `company_name` | Trimmed string or `null`.                                                                                                                     |
| `external_id`  | `null` → `$unset`. Same value as current → no-op. New value → uniqueness check via `findByAccountAndExternalId(excludeId)`. Conflict throws `contact_duplicate_external_id`. |
| `city_id`      | `null` → `$set` to `null`. String → `isMongoId` shape check at the validator, then destinations lookup must return an active `type: 'city'` destination, else `contact_city_id_invalid`. No uniqueness check (address memory is not a uniqueness anchor). |
| `area`         | Trimmed string or `null`. Empty string is a valid stored value distinct from `null`.                                                          |
| `address`      | Trimmed string or `null`. Empty string is a valid stored value distinct from `null`.                                                          |

Cross-account writes are blocked: a contact whose `account_id` does not match the active account returns `contact_not_found`.

E11000 on the update is mapped via `keyPattern` the same way as create (phone vs external-id index).

Editing a contact never updates historical shipment snapshots.

---

## 8. Delete / Restore Semantics

Source: [contacts.service.js — `deleteContact`, `createContact`, `resolveShipmentContact`](../../src/modules/contacts/contacts.service.js).

- Deletion is soft-delete: `is_deleted = true`. Rows are never removed.
- Soft-deleted rows do not appear in list/search but **do** participate in `(account_id, phone_number)` uniqueness — that's how restore works.
- A subsequent `createContact` (or shipment-resolve) for the same `(account_id, phone_number)` restores the soft-deleted row in place: name, `linked_user_id`, optional fields are taken from the new submission, `is_deleted` is flipped back to `false`.
- Stale `external_id` on a soft-deleted row is **unset on restore** when the new submission carries no `external_id`. It is not silently inherited.
- Historical shipments retain their original immutable `sender` / `recipient` snapshots regardless of contact deletion or restoration.

---

## 9. Shipment Integration

Source: [shipments.validation.js](../../src/modules/shipments/shipments.validation.js), [shipments.service.js — `resolveShipmentSideContact` + `createShipment`](../../src/modules/shipments/shipments.service.js), [contacts.service.js — `resolveShipmentContact`](../../src/modules/contacts/contacts.service.js).

### Wire shape (current)

Shipment `create` carries **nested** sender and recipient person snapshots. Top-level contact ids are explicitly forbidden by the validator.

```jsonc
{
  "sender": {
    "name": "...",
    "phone": "...",
    "contact_id": "<optional ObjectId>",
    "company_name": "<optional>",
    "external_id": "<optional>"
  },
  "recipient": {
    "name": "...",
    "phone": "...",
    "contact_id": "<optional ObjectId>",
    "company_name": "<optional>",
    "external_id": "<optional>"
  }
}
```

Forbidden (rejected at the validator):

- top-level `sender_contact_id`
- top-level `recipient_contact_id`
- any `account_id` / `location_id` / `partner_id` nested under sender or recipient — sender and recipient are **people**, not accounts or locations.

The vocabulary is `sender` and `recipient`. There is no `receiver` field anywhere in the current code.

### Resolution per side

For each side independently, inside the same transaction as the shipment insert (`options.session` is forwarded):

1. Validate and normalize the submitted phone (`shipment_sender_phone_invalid` / `shipment_recipient_phone_invalid` on failure).
2. Call `resolveShipmentContact({ account_id, contact_id, name, phone_number, external_id })`. The `account_id` used here is the shipment's `origin_account_id`.
3. The returned `{ contact_id }` is written into the shipment's `sender.contact_id` / `recipient.contact_id`.
4. The shipment's `sender` / `recipient` snapshot is built from the **submitted** values (normalized phone + trimmed name + optional `company_name` / `external_id`). The snapshot is immutable; later contact edits do not change it.

Per-side errors thrown by `resolveShipmentContact` are translated by `SHIPMENT_CONTACT_ERROR_MAP` to side-specific shipment errors (e.g. `contact_phone_mismatch` → `shipment_sender_contact_phone_mismatch`).

### Snapshot vs contact

The shipment renders `sender` / `recipient` from its **own immutable snapshot**. The linked `contact_id` is a pointer to the current contact row, useful for navigation and aggregation, but it never overrides the snapshot at render time.

---

## 10. Explicit `contact_id` Validation

When `sender.contact_id` or `recipient.contact_id` is supplied:

- The contact must exist, belong to the active account (`origin_account_id`), and not be soft-deleted — otherwise `contact_not_found`.
- The contact's stored `phone_number` must equal the submitted normalized phone — otherwise `contact_phone_mismatch`.
- If `external_id` is submitted on the same side, it must equal the contact's stored `external_id` — otherwise `contact_external_id_mismatch`.
- If the submitted `name` differs from the contact's stored name, the contact's name is updated in-place. The shipment snapshot still stores the submitted name verbatim.

There is no "guess" path: explicit `contact_id` never silently swaps to a different contact, and never silently writes a missing `external_id` onto the row.

---

## 11. `external_id` Rules

Two surfaces use `external_id`, with **different strictness**:

### Contacts API (create / update)

- Optional. Trimmed; empty → not provided. `null` on update means clear (`$unset`).
- Unique within the account (partial unique index on `(account_id, external_id)`).
- `createContact` may set it on a new row or set/clear it during restore-from-soft-deleted.
- `updateContact` may set, change, or clear it independently.

### Shipment create

Phone is the identity anchor; `external_id` is a *cross-check*, not a way to mutate the contact.

| Situation                                                                                                        | Behavior                                                                 |
|------------------------------------------------------------------------------------------------------------------|--------------------------------------------------------------------------|
| Active phone-matched contact already carries the same stored `external_id`.                                      | OK. No change.                                                           |
| Active phone-matched contact carries a **different** stored `external_id`.                                       | Fail: `contact_external_id_mismatch` → `shipment_<side>_external_id_mismatch`. |
| Active phone-matched contact carries **no** stored `external_id`, and shipment submits one.                      | Fail: `contact_external_id_not_set_on_contact` → `shipment_<side>_external_id_not_on_contact`. **Shipment create never silently backfills.** |
| Soft-deleted phone-matched contact, restoring; submitted `external_id` present → `$set`. Absent → `$unset` (stale value cleared). | OK; restored row reflects the submitted intent.                          |
| `external_id` resolves to a different row than `phone_number` in the same account.                               | Fail: `contact_external_id_phone_conflict` → `shipment_<side>_external_id_phone_conflict`. |
| New contact created from shipment, `external_id` submitted but already taken in this account (E11000 on partial index). | Fail: `contact_duplicate_external_id` → `shipment_<side>_external_id_taken`. |

To attach an `external_id` to an existing contact, callers must use `PATCH /contacts/:id` — not the shipment flow.

---

## 12. Contact ↔ User Linking

Source: [contacts.service.js — `linkVerifiedUserToContactsByPhone`, `resolveLinkedUserIdForPhone`](../../src/modules/contacts/contacts.service.js).

`linked_user_id` is **informational**. It does **not**:

- grant the user any access to the account that owns the contact;
- create or modify `user_roles`;
- imply account membership;
- affect authorization in any way.

Only `user_roles` controls access. See [identity.md](identity.md).

When the link is set:

- On contact create / restore, the service looks up a verified user by the same normalized phone. If found, `linked_user_id` is set during the same write.
- On contact phone edit, `linked_user_id` is recomputed (set to the matching verified user, or cleared to `null`).
- After successful OTP verification, `linkVerifiedUserToContactsByPhone` performs an `updateMany` on contacts where `phone_number` matches and `linked_user_id IS NULL`. This is best-effort — it never throws back into the auth flow, never overwrites a non-null `linked_user_id`, and never touches `user_roles`.
- The lookup forwards `options.session` so the link is computed inside the caller's transaction when one is active.

A user may legitimately be linked to contacts in multiple accounts. A user may have no contacts. A contact may have no linked user. None of these states grant or imply access.

---

## 13. API Surface And Authorization

Source: [contacts.routes.js](../../src/modules/contacts/contacts.routes.js).

| Method & path                | Purpose                                  | Notes                                                              |
|------------------------------|------------------------------------------|--------------------------------------------------------------------|
| `POST   /contacts`           | Create or restore-by-phone               | 201 on success; 409 on phone or external-id conflict; 400 on validation. |
| `GET    /contacts`           | List / search active contacts            | Filters: `phone`, `name`, `external_id`. Always account-scoped.    |
| `PATCH  /contacts/:id`       | Edit allowed fields                      | Only `name`, `phone_number`, `company_name`, `external_id`, `city_id`, `area`, `address`. |
| `DELETE /contacts/:id`       | Soft-delete                              | 200 on success; 404 if not found in active account.                |

Every contacts route requires, in order:

1. `authMiddleware` — authenticated user.
2. `requireAccountContext` — an active account in the request.
3. `requireAccountTypes(['customer', 'logistics'])` — **operator accounts are denied** (403 with `auth.forbidden`), even with `admin`/`operations` roles.
4. `requireAccountRoles(['admin', 'operations'])` — drivers and other roles are denied (403).

A `linked_user_id` does **not** grant access through this surface — only `user_roles` does.

Shipment integration does **not** flow through these routes — it goes through `resolveShipmentContact` from inside `shipments.service.createShipment`.

---

## 14. Non-Goals / Deferred Behavior

Explicitly **not** part of contacts today:

- **Shipment-create prefill from contact address memory.** The model, validation, and service-layer persistence of `city_id` / `area` / `address` on contacts are in place ([§2](#2-current-data-model), [§4](#4-normalization-rules), [§5](#5-create--restore-behavior), [§7](#7-edit-behavior)), but the shipment-create flow does **not yet** read those fields to prefill destination fields. That wiring is tracked in `contact_modal_update_plan.md` (Slice 4).
- **Pickup / delivery preference memory on contacts.** No shipping-mode preference is stored on a contact, and shipment create never auto-selects between pickup and delivery from contact history or prior shipments. The operator chooses the mode explicitly on every shipment. This is a deliberate architectural decision, not deferred work — it is **not** planned to change.
- **Address history on contacts.** Only the *current* address memory is kept. There is no per-contact log of past addresses; a new write to `city_id` / `area` / `address` simply overwrites the previous memory. There is no multi-address picker, address label/type, or default-address selector.
- **Operator account access to contacts.** Operator accounts are denied at the route gate.
- **Cross-account contact search or merging.** No global search, no de-duplication across accounts.
- **Name-based or fuzzy contact matching.** The only identity match is normalized `phone_number`.
- **Pre-creating contacts before shipment use.** Shipment create works without any pre-existing contact; it creates / restores / reuses as needed.
- **Live contact create on form typing.** Contact lookup may run during shipment form entry, but the contact write happens only on shipment submit.
- **Driver / operator / partner contact records.** Sender and recipient are *people* on the shipment; account/location/partner authority for shipment custody lives in `current_holder` and event holders, not on contact rows.
- **Updating shipment snapshots on contact edit.** Snapshots are immutable.

---

## 15. Update Rules

This document describes the **current** code. When code changes, update the matching section here in the same PR. In particular:

- New fields on `contacts.model.js` → update [§2 Current Data Model](#2-current-data-model).
- New error codes thrown by `contacts.service` → update [§5](#5--restore-behavior), [§7](#7-edit-behavior), or [§11](#11-external_id-rules) as appropriate, and the shipment translation table in [§11](#11-external_id-rules).
- New nested shipment person fields, or any change to forbidden top-level fields → update [§9](#9-shipment-integration).
- Changes to the route gate (account types or roles) → update [§13](#13-api-surface-and-authorization).
- New deferred work that someone might confuse with current behavior → put it in [§14](#14-non-goals--deferred-behavior).

Do not preserve stale wording for backwards compatibility. Replace it.
