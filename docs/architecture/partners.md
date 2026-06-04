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

| Field                       | Current rule                                                                                                                |
| --------------------------- | --------------------------------------------------------------------------------------------------------------------------- |
| `account_id`                | Required immutable ObjectId ref to the owning account.                                                                      |
| `name`                      | Required trimmed string. Local organization label as known by the owning account.                                           |
| `phone_number`              | Required, normalized before persistence, and the account-local identity anchor. Raw/unformatted values are never persisted. |
| `city_id`                   | Optional ObjectId-shaped city reference. The partners service does not perform destination existence lookup for this field. |
| `linked_account_id`         | Optional ObjectId ref to a global account; currently set only by operator-admin partner-linking routes.                     |
| `is_active`                 | Boolean, default `true`. Generic list excludes inactive rows unless `include_inactive=true`.                                |
| `is_deleted`                | Boolean soft-delete flag, default `false`. Deleted rows are excluded from read surfaces but remain in uniqueness scope.     |
| `created_by`                | Required immutable ObjectId ref to the creating user.                                                                       |
| `created_at` / `updated_at` | Mongoose timestamps.                                                                                                        |

Indexes:

| Index                                       | Current rule                                                                                                                                                                              |
| ------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `(account_id, phone_number)`                | Unique. No partial filter because `phone_number` is required on every row. Includes soft-deleted rows so recreate-by-phone restores the deleted partner instead of inserting a duplicate. |
| `(account_id, is_deleted, is_active, name)` | List/search support.                                                                                                                                                                      |
| `(account_id, linked_account_id)`           | Partial index for rows that carry `linked_account_id`.                                                                                                                                    |

Not present today: `normalized_phone_number`, `normalized_name`, name uniqueness, partner type, relationship roles, `external_id`, global partner identity fields, or network relationship fields.

## 6. Generic `/partners` API

Source: [partners.routes.js](../../src/modules/partners/partners.routes.js), [partners.controller.js](../../src/modules/partners/partners.controller.js), [partners.service.js](../../src/modules/partners/partners.service.js), [partners.validation.js](../../src/modules/partners/partners.validation.js).

Every generic `/partners` route is scoped to the active account and requires:

1. `authMiddleware`;
2. `requireAccountContext`;
3. `requireAccountRoles(['admin', 'operations'])`.

| Method & path          | Purpose                       | Current behavior                                                                                                                                                                                                                                              |
| ---------------------- | ----------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `POST /partners`       | Create or restore a partner   | Requires `name` and `phone_number`; accepts optional `city_id`; account and creator come from request context. Same-account normalized-phone duplicate on an active row returns `partner_duplicate_phone`; same-account soft-deleted phone restores that row. |
| `GET /partners`        | List/search partners          | Always account-scoped and excludes soft-deleted rows. Excludes inactive rows by default; `include_inactive=true` includes inactive rows. Supports `phone`, `name`, `city_id`, and `linked_account_id` filters.                                                |
| `GET /partners/:id`    | Fetch one partner             | Returns `partner_not_found` for missing, deleted, or other-account rows.                                                                                                                                                                                      |
| `PATCH /partners/:id`  | Update generic partner fields | Allows `name`, `phone_number`, `city_id`, and `is_active`. It intentionally does **not** accept `linked_account_id`; partner-account linking is operator-admin only.                                                                                          |
| `DELETE /partners/:id` | Soft-delete                   | Sets `is_deleted=true`; does not hard-delete.                                                                                                                                                                                                                 |

`city_id` is shape-validated as a Mongo id when supplied. The partners service does not validate that the destination exists or is active.

There is no customer-create partner-candidate endpoint. Customer and network shipment routing is selected through `service_route_id`, not through a partner read path; see §9.

## 7. Partner-Account Linking

### 7.1 What A Link Means

A partner may carry an optional `linked_account_id` that points to a real global Shanoo account. The link only identifies which global logistics account this account-scoped partner organization corresponds to. It:

- keeps the partner account-scoped; the partner record is not replaced by the linked account;
- grants no access, roles, or `user_roles` on either account;
- does not rewrite historical shipment records;
- does not automatically create a network relationship.

The partner record answers:

```text
How does this account know this organization?
```

The linked account answers:

```text
Which global Shanoo account does this organization correspond to?
```

Both meanings remain distinct.

### 7.2 Operator Linking Flow

Linking is an operator-admin onboarding action. The generic account-scoped `/partners` APIs cannot set or clear `linked_account_id` (`partners.validation.js:11-20`, `partners.service.js:221-226`); only the operator routes can.

| Method & path                                               | Purpose                                                                                                                          | Authorization                                                                                              |
| ----------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| `GET /operator/accounts/:accountId/partner-link-candidates` | Find active, non-deleted partner candidates whose normalized phone matches an active admin user on the target logistics account. | `authMiddleware` + `requireOperatorAdmin`; no active-account context (`operator_partner.routes.js:30-37`). |
| `PATCH /operator/partners/:partnerId/link-account`          | Set or clear `linked_account_id`.                                                                                                | `authMiddleware` + `requireOperatorAdmin`; no active-account context (`operator_partner.routes.js:39-46`). |

Rules (`partners.service.js:290-459`):

- The target/linked account must exist, be active, and have `account_type === 'logistics'`.
- Candidate matching builds a phone index from normalized `phone_number` of active, non-deleted **admin** `user_roles` on the target logistics account; operations/driver roles are not match anchors.
- Candidate partners are active, non-deleted, and searched globally across all owner accounts; the response carries one row per matched partner with a deterministic `matched_user`.
- Set the link by sending `linked_account_id: <id>`; clear it by sending `linked_account_id: null`.
- Re-linking an already-linked partner to a different account is rejected (`partner_relink_forbidden`). Operators must unlink first.
- Linking mutates `linked_account_id` only on the partner record. It does not turn the partner into an account.

### 7.3 Service-Route Effect

Service routes are the routing setup layer. A service-route template hop targeting a partner is typed `{ type: 'partner', partner_id }` only while that partner is unlinked; a linked partner target is an `account` hop `{ type: 'account', account_id: linked_account_id }`. Service-route setup validation rejects a `partner` hop whose partner has `linked_account_id` set (`service_routes.service.js:204-222`).

Because of that rule, linking converts matching service-route template hops **before** the partner link is written (`partners.service.js:438-458`, `service_routes.service.js:513-586`):

- Conversion is scoped to routes owned by the partner owner account (origin location `account_id === partner.account_id`).
- Only `partner` hops whose `partner_id` matches are converted from `{ type: 'partner', partner_id }` to `{ type: 'account', account_id: linked_account_id }`; hop index/order and other hops are preserved.
- Conversion pre-validates every affected route's resulting template for owner duplication and duplicate account hops. A conflict throws `partner_link_service_route_conversion_conflict` before any write, so a conversion conflict makes linking fail before the partner record is mutated.

Unlink clears `linked_account_id` and leaves service-route templates untouched. Account hops produced by an earlier link are **not** reverse-converted; no template provenance survives the hop-type flip (`partners.service.js:399-405`).

## 8. Historical Records

Historical shipment records must preserve the route-chain and partner references used at the time.

When a partner is later linked to a global account:

- historical shipment records must not be rewritten as if the linked account participated at the time;
- historical events must remain accurate to how they were recorded;
- the references recorded at the time remain valid historical context;
- future behavior may use the linked account where product rules allow.

Linking improves future coordination. It does not change historical participation.

## 9. Interaction With Shipments

### 9.1 Shipment Create Boundary

Shipment create does not accept a direct top-level `partner_id` or `route_chain`; both are forbidden create fields and rejected by request validation (`shipments.validation.js:56-65, 91-96`). Customer and network routing is selected through top-level `service_route_id`; the backend loads and compiles the selected service route server-side into typed `route_chain.hops[]` (`shipments.service.create.js:270-283, 456-648`).

- Account, location, and partner template hops compile into persisted typed `route_chain` hops; a linked partner is always an `account` hop, never a `partner` hop, and a `partner` template hop whose partner is linked is rejected at compile (`shipments.service.create.js:622-639`).
- The portal customer-create form submits `service_route_id` and never a top-level `partner_id` or `route_chain` (`customer-create-shipment-form.ts:26-27, 351, 394-395`).
- The portal service-route builder maps an unlinked partner to `{ type: 'partner', partner_id }` and a linked partner to `{ type: 'account', account_id: linked_account_id }` (`service-route-ui.ts:19-20, 159`).
- Create does not persist a top-level `shipment.partner_id` as a routing field; partner identity appears only on typed route hops and holder/event snapshots (`shipments.service.create.js:821-831`).
- Only account-backed `route_chain` hops grant account standing during routing; typed `partner` hops and local/off-platform partners do not (`shipments.service.create.js:689-696`).

### 9.2 Shipment Lifecycle Boundary

Partner records may appear in shipment-handling context as account-scoped organization references — as a typed `partner` route-chain hop, or as a `partner` holder/event snapshot where current code supports partner custody.

Partner references identify organizations or actors, not physical facilities. When shipment custody is at a known physical facility, shipment lifecycle rules use the `location` concept separately from the partner concept; a partner does not require a location record, and a partner location, when used, remains a separate `location` concept.

A partner may be used to represent:

- shipment origin organization;
- expected handover organization;
- reported handover organization;
- last-mile source organization;
- shipment-handling organization known by the owning account.

A partner reference does not itself prove participation, confirmation, dispute, or account-level visibility. An unlinked partner cannot directly confirm or dispute as a participating account. A linked partner enables account-to-account behavior only according to explicit product and lifecycle rules.

Route-chain authority, lifecycle predicates, and create-time routing rules are governed by [shipment-lifecycle-architecture.md](shipment-lifecycle-architecture.md). This document describes only the partner boundary.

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
- There is no customer-create partner-candidate endpoint; customer/network routing is selected via `service_route_id`.
- Shipment create does not accept or persist a top-level `partner_id` or `route_chain`.

## 13. Update Rules

When partner behavior changes, update this document in the same PR. In particular:

- Model or index changes in `partners.model.js` -> update §5.
- Generic `/partners` route, validation, auth, or response changes -> update §6.
- Operator partner-linking or service-route conversion behavior changes -> update §7.
- Shipment create or lifecycle behavior changes involving partners -> update §9 and the canonical shipment lifecycle doc.

Do not preserve stale wording for backwards compatibility. Replace it.
