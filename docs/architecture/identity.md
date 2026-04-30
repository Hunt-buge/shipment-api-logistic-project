# Identity Architecture

This document defines the identity and relationship model of the system. It is the canonical source of truth for `users`, `accounts`, `contacts`, and `user_roles`. All other docs — including [auth.md](auth.md) — must align with it.

## 1. Purpose

This is the single reference for *who* exists in the system and *how* those entities relate. It does not describe authentication mechanics (those live in [auth.md](auth.md)) or capability resolution (that lives in [capability-model.md](capability-model.md)). When those documents talk about identity, they reference this one.

## 2. Core Entities

### users

- Global system identities, identified by phone number (verified via OTP).
- Exist independently of any account — a user may have no account access at all.
- Phone number is the unique key.
- Names, email, and verification flags live on the user record.

### accounts

- Organizations only. `account_type ∈ {operator, logistics, customer}`.
- An account **never** represents an individual person.
- An account does not own users; it has users through `user_roles`.

### contacts

- **Forward-looking** — the contacts module is not yet implemented in `src/modules/`. This doc defines the target shape so future code lands consistently.
- Account-scoped: every contact row belongs to exactly one account.
- Represents how a single account knows a person (a sender, a recipient, a recurring customer).
- Local and private to the owning account — not a globally shared identity.
- May optionally link to a `user` via `linked_user_id` when that person also exists as a global user.

### user_roles

- Contextual binding of a `user` to an `account` with a role (`admin | operations | driver`).
- Not a global identity property — a user has zero or more `user_roles`, one per account membership.
- The only legitimate mechanism for granting a user organizational access.

## 3. Ownership Model

- users are global system identities
- accounts are top-level organizations
- contacts are account-scoped (one account owns each contact row)
- contacts may reference a user, but accounts do **not** own users
- user_roles are the only legitimate user↔account binding

## 4. Relationships

```
Account (organization)
- owns many Contacts
- has many Users through user_roles

User (global identity)
- may belong to many Accounts through user_roles
- may be linked from many Contacts through linked_user_id
```

Cardinality:

- one user → many contacts (across many accounts)
- one account → many contacts
- one user → many accounts (via `user_roles`)
- one account → many users (via `user_roles`)

## 5. Contact Model (forward-looking)

| Field            | Required | Notes |
|------------------|----------|-------|
| `name`           | yes      | display name as the account knows the person |
| `company_name`   | no       | the account's label for the person's employer; not a normalized entity |
| `phone_number`   | yes      | not unique across accounts |
| `external_id`    | no       | per-account identifier; meaningless across accounts |
| location fields  | no       | city / address / coordinates as the account records them |
| `linked_user_id` | no       | optional FK to `users._id` when the contact corresponds to a known user |

Explicit non-rules:

- `external_id` is scoped per account — no global uniqueness, no cross-account lookup.
- There is **no** `company_id` reference on contacts. Companies are not modelled as separate entities.
- There is **no** `legal_name` field for now.

## 6. Design Principles

- Individuals are never modelled as accounts.
- Company entities are not normalized prematurely — `company_name` lives on the contact, not in a `companies` table.
- Contacts are flexible per-account records, not globally shared identities.
- `users` is the only global identity layer.
- Access is granted via `user_roles`, never inferred from contact links.

## 7. Interaction with Auth

- Auth (phone + OTP) creates / identifies `users`.
- Auth does **not** automatically grant access to any `account`.
- Account access requires a `user_roles` row; without one, a verified user has no organizational scope. (A future "personal mode" may relax this.)

Phone/OTP, sessions, and token mechanics live in [auth.md](auth.md).
