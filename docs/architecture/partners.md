# Partner Architecture

This document is the canonical current contract for `partners`.

`partners` are account-scoped organizations an account works with for shipment handling. They are distinct from `accounts`, `contacts`, `users`, `user_roles`, `locations`, and network relationships.

Identity structure lives in [identity.md](identity.md). Contact behavior lives in [contacts.md](contacts.md). Authentication behavior lives in [auth.md](auth.md). Shipment lifecycle behavior lives in [shipment-lifecycle-architecture.md](shipment-lifecycle-architecture.md).

The current code is the source of truth. If this doc and the code disagree, the code wins and this doc is wrong.

---

## 1. Purpose And Scope

This is the single reference for how non-global shipment-handling organizations are represented from an account's point of view.

This document covers the current partner data model, generic `/partners` API, operator-admin partner-account linking API, authorization boundaries, and shipment-boundary rules.

Partners let an account represent organizations it works with, even when those organizations do not participate in Shanoo as global accounts.

Out of scope: pricing, settlement, onboarding workflow details outside the operator linking API, network-relationship behavior, and shipment lifecycle rules beyond the partner boundary described here.

## 2. Core Definition

`partners` are account-scoped organizations this account works with for shipment handling.

A partner may represent:

- an origin partner;
- a handover partner;
- a linehaul partner;
- a last-mile partner;
- a logistics provider;
- another shipment-handling organization known to the owning account.

A partner is not a global identity, user, contact, network relationship, or physical place.

A partner may have zero, one, or many locations, but locations are modeled separately. A partner is not required to have an associated location.

## 3. Core Entity Boundaries

### users

- Global people identified by phone number.
- Exist independently of any account.
- May receive account access only through `user_roles`.
- Do not represent organizations.

### accounts

- Global organizations that participate in Shanoo.
- May be `operator`, `logistics`, or `customer` accounts.
- Can have users through `user_roles`.
- Are the only global organization identity layer in Shanoo.

### contacts

- Account-scoped people.
- Represent sender, recipient, customer, staff contact, or other person relationships as known by one account.
- Do not represent organizations.
- Do not grant account access.

### partners

- Account-scoped organizations.
- Represent organizations this account works with for shipment handling.
- Are local to the owning account.
- May optionally link to a global logistics account.
- Are not replaced by linked accounts.

### user_roles

- Bind a global `user` to a global `account` with an account role.
- Are the only legitimate mechanism for granting user access to an account.
- Do not apply to partners.

## 4. Ownership And Identity Rules

Partners are owned by accounts. Each partner belongs to exactly one owning account, and the owning account controls its own partner records.

A partner record represents how the owning account knows an organization. The same real-world organization may appear as separate partner records under different accounts. Those records are not automatically the same identity.

Rules:

- A partner must not be treated as a global account.
- A partner must not be treated as a contact or user.
- A partner must not grant account access or create `user_roles`.
- A partner must not imply Shanoo participation by the represented organization.
- A partner remains account-scoped even when linked to a global account.

## 5. Current Data Model

Source: [partners.model.js](../../src/modules/partners/partners.model.js).

```text
partner {
  id
  account_id
  name
  phone_number
  city_id
  linked_account_id
  is_active
  is_deleted
  created_by
  created_at
  updated_at
}
```

| Field | Current rule |
| --- | --- |
| `account_id` | Required immutable ObjectId ref to the owning account. |
| `name` | Required trimmed string. Local organization label as known by the owning account. |
| `phone_number` | Required, normalized before persistence, and the account-local identity anchor. Raw/unformatted values are never persisted. |
| `city_id` | Optional ObjectId-shaped city reference. The partners service does not perform destination existence lookup for this field. |
| `linked_account_id` | Optional ObjectId ref to a global account; currently set only by operator-admin partner-linking routes. |
| `is_active` | Boolean, default `true`. Generic list excludes inactive rows unless `include_inactive=true`. |
| `is_deleted` | Boolean soft-delete flag, default `false`. Deleted rows are excluded from read surfaces but remain in uniqueness scope. |
| `created_by` | Required immutable ObjectId ref to the creating user. |
| `created_at` / `updated_at` | Mongoose timestamps. |

Indexes:

| Index | Current rule |
| --- | --- |
| `(account_id, phone_number)` | Unique. No partial filter because `phone_number` is required on every row. Includes soft-deleted rows so recreate-by-phone restores the deleted partner instead of inserting a duplicate. |
| `(account_id, is_deleted, is_active, name)` | List/search support. |
| `(account_id, linked_account_id)` | Partial index for rows that carry `linked_account_id`. |

Not present today: `normalized_phone_number`, `normalized_name`, name uniqueness, partner type, relationship roles, `external_id`, global partner identity fields, or network relationship fields.

## 6. Generic `/partners` API

Source: [partners.routes.js](../../src/modules/partners/partners.routes.js), [partners.controller.js](../../src/modules/partners/partners.controller.js), [partners.service.js](../../src/modules/partners/partners.service.js), [partners.validation.js](../../src/modules/partners/partners.validation.js).

Every generic `/partners` route is scoped to the active account and requires:

1. `authMiddleware`;
2. `requireAccountContext`;
3. `requireAccountRoles(['admin', 'operations'])`.

| Method & path | Purpose | Current behavior |
| --- | --- | --- |
| `POST /partners` | Create or restore a partner | Requires `name` and `phone_number`; accepts optional `city_id`; account and creator come from request context. Same-account normalized-phone duplicate on an active row returns `partner_duplicate_phone`; same-account soft-deleted phone restores that row. |
| `GET /partners` | List/search partners | Always account-scoped and excludes soft-deleted rows. Excludes inactive rows by default; `include_inactive=true` includes inactive rows. Supports `phone`, `name`, `city_id`, and `linked_account_id` filters. |
| `GET /partners/:id` | Fetch one partner | Returns `partner_not_found` for missing, deleted, or other-account rows. |
| `PATCH /partners/:id` | Update generic partner fields | Allows `name`, `phone_number`, `city_id`, and `is_active`. It intentionally does **not** accept `linked_account_id`; partner-account linking is operator-admin only. |
| `DELETE /partners/:id` | Soft-delete | Sets `is_deleted=true`; does not hard-delete. |

`city_id` is shape-validated as a Mongo id when supplied. The partners service does not validate that the destination exists or is active.

### Customer-Create Partner Candidates

`GET /partners/customer-shipment-candidates?from_city_id=<id>&to_city_id=<id>`
is a customer-create-only partner read path. It uses the same account context
and admin/operations role gate as the generic `/partners` list.

The endpoint returns active, non-deleted partners owned by the active account
that may carry a customer-origin shipment for the supplied city pair:

- unlinked/off-platform partners are always included because the system cannot
  verify their serviceability;
- linked partners are included only when the linked logistics account has an
  active `account_coverage` row for `from_city_id` with `can_ship_from: true`
  and an active row for `to_city_id` with `can_deliver_to: true`.

`partner.city_id` is not shipment serviceability; it remains only the partner's
stored city tag. Raw coverage rows are not exposed to callers. This endpoint is
not generic logistics-create partner selection.

## 7. Partner-Account Linking

A partner may have a `linked_account_id` that points to a real global Shanoo account. Linking associates the local partner record with a global account identity but does not replace the partner record.

Current linking API:

| Method & path | Purpose | Authorization |
| --- | --- | --- |
| `GET /operator/accounts/:accountId/partner-link-candidates` | Find active, non-deleted partner candidates that match admin user phone numbers on the target logistics account. | `authMiddleware` + `requireOperatorAdmin`; no active-account context. |
| `PATCH /operator/partners/:partnerId/link-account` | Set or clear `linked_account_id`. | `authMiddleware` + `requireOperatorAdmin`; no active-account context. |

Linking rules:

- The target linked account must exist, be active, and have `account_type === 'logistics'`.
- Candidate matching uses normalized phone numbers from active admin user roles on the target logistics account.
- Candidate rows are active, non-deleted partners searched globally across owner accounts.
- Linking mutates only `linked_account_id`.
- Clearing is done by sending `linked_account_id: null` to the operator route.
- Generic `PATCH /partners/:id` must not set or clear `linked_account_id`.

Linking does not turn the partner into an account, does not rewrite historical shipment records, does not automatically grant access to either account, and does not automatically create a network relationship.

The partner record answers:

```text
How does this account know this organization?
```

The linked account answers:

```text
Which global Shanoo account does this organization correspond to?
```

Both meanings must remain distinct.

## 8. Historical Records

Historical shipment records must preserve the local partner reference used at the time.

When a partner is later linked to a global account:

- historical shipment records must not be rewritten as if the linked account participated at the time;
- historical events must remain accurate to how they were recorded;
- the local partner reference remains valid historical context;
- future behavior may use the linked account where product rules allow.

Linking improves future coordination. It does not change historical participation.

## 9. Interaction With Shipments

Partners may appear in shipment-handling context as account-scoped organization references.

Partner references identify organizations or actors, not physical facilities. When shipment custody is at a known physical facility, shipment lifecycle rules use the location concept separately from the partner concept.

A partner may be used to represent:

- shipment origin organization;
- expected handover organization;
- reported handover organization;
- last-mile source organization;
- shipment-handling organization known by the owning account.

Shipment lifecycle rules and shipment create-time routing rules are governed by [shipment-lifecycle-architecture.md](shipment-lifecycle-architecture.md).

For routing:

- when the selected partner is linked to a real Shanoo logistics account, product rules may use that account as an account-backed route-chain hop;
- when the selected partner is local/off-platform, shipments use `partner_id` and the current Shanoo account remains responsible;
- `partner_id` does not grant account standing;
- a local partner can be used as a `partner` holder in reported events;
- a local partner does not require a location record;
- a partner location, when used, remains a separate `location` concept.

A partner reference does not itself prove participation, confirmation, dispute, or account-level visibility.

If a partner is not linked to a global account, it cannot directly confirm or dispute as a participating account. If a partner is linked to a global account, account-to-account behavior may become available only according to explicit product and lifecycle rules.

## 10. Interaction With Contacts

Contacts represent people. Partners represent organizations.

A contact may describe a person associated with a partner, but the contact is not the partner organization.

A company name stored on a contact is only the owning account's label for that person's employer. It is not a partner identity and not a global organization identity.

## 11. Network Relationships

Network relationships are future account-to-account behavior and only exist between global accounts.

A network relationship must not be required for local partner usage. A local partner may exist before the represented organization joins Shanoo, before a global account is linked, before a network relationship exists, and before shared visibility exists.

When both organizations are global accounts, a future network relationship layer may define active relationship status, shared shipment visibility, allowed handover behavior, confirmations, service areas, lanes, pricing, settlement, performance, or dispute history.

Those behaviors are not part of the partner identity itself.

## 12. Explicit Non-Rules

- Partners are not contacts, users, fake accounts, or global organization identities.
- Partners do not grant login or account access.
- Partners do not create `user_roles`.
- Partners do not require the represented organization to use Shanoo.
- Partners do not require a network relationship.
- Linking a partner to an account does not rewrite history.
- Linking a partner to an account does not replace the partner record.
- Generic `/partners` routes do not link or unlink global accounts.

## 13. Update Rules

When partner behavior changes, update this document in the same PR. In particular:

- Model or index changes in `partners.model.js` -> update §5.
- Generic `/partners` route, validation, auth, or response changes -> update §6.
- Customer-create partner-candidate behavior changes -> update §6 Customer-
  Create Partner Candidates.
- Operator partner-linking behavior changes -> update §7.
- Shipment lifecycle or routing behavior changes involving partners -> update this doc's boundary notes and the canonical shipment lifecycle doc.

Do not preserve stale wording for backwards compatibility. Replace it.
