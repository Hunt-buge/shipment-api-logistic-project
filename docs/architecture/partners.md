# Partner Architecture

This document defines the canonical architecture for `partners`.

`partners` are account-scoped organizations an account works with for shipment handling. They are distinct from `accounts`, `contacts`, `users`, and `user_roles`.

Identity structure lives in [identity.md](identity.md). Contact behavior lives in [contacts.md](contacts.md). Authentication behavior lives in [auth.md](auth.md). Shipment lifecycle behavior lives in [shipment-lifecycle-architecture.md](shipment-lifecycle-architecture.md).

## 1. Purpose

This is the single reference for how non-global shipment-handling organizations are represented from an account's point of view.

The purpose of `partners` is to let an account represent organizations it works with, even when those organizations do not participate in Shanoo as global accounts.

This document does not define schemas, endpoints, migrations, UI flows, pricing, settlement, onboarding, or network-routing behavior.

## 2. Core Definition

`partners` are account-scoped organizations this account works with for shipment handling.

A partner may represent:

- an origin partner
- a handover partner
- a linehaul partner
- a last-mile partner
- a logistics provider
- another shipment-handling organization known to the owning account

A partner is not a global identity.

A partner is not a user.

A partner is not a contact.

A partner is not a network relationship.

A partner represents an organization, not a physical place.

A partner may have zero, one, or many locations.

A partner is not required to have any associated location.

Locations are modeled separately from partners.

## 3. Core Entities Boundary

### users

- Global people identified by phone number.
- Exist independently of any account.
- May receive account access only through `user_roles`.
- Do not represent organizations.

### accounts

- Global organizations that participate in Shanoo.
- May be `operator`, `logistics`, or `customer` accounts.
- Can have users through `user_roles`.
- Can have account access, shipment visibility, confirmations, disputes, and account-scoped operational behavior.
- Are the only global organization identity layer in Shanoo.

### contacts

- Account-scoped people.
- Represent sender, recipient, customer, staff contact, or other person relationships as known by one account.
- Do not represent companies.
- Do not grant account access.
- May optionally link to global `users` through contact/user linking rules in [contacts.md](contacts.md).

### partners

- Account-scoped organizations.
- Represent organizations this account works with for shipment handling.
- Are local to the owning account.
- Are not global identities.
- Are not users.
- Are not contacts.
- May optionally link to a global `account_id` later.
- Are not replaced by linked accounts.

### user_roles

- Bind a global `user` to a global `account` with an account role.
- Are the only legitimate mechanism for granting user access to an account.
- Do not apply to partners.

## 4. Ownership Model

Partners are owned by accounts.

Each partner belongs to exactly one owning account.

The owning account controls its own partner records.

A partner record represents how the owning account knows an organization.

The same real-world organization may appear as separate partner records under different accounts.

Those records are not automatically the same identity.

The system does not enforce uniqueness of partner identity across different accounts.

## 5. Identity Rules

Partners are local organization references.

Rules:

- A partner must not be treated as a global account.
- A partner must not be treated as a contact.
- A partner must not be treated as a user.
- A partner must not grant account access.
- A partner must not create user roles.
- A partner must not imply Shanoo participation by the represented organization.
- A partner may be used as a local organizational reference in shipment handling context.
- A partner remains account-scoped even when linked to a global account.

## 6. Partner Identifier

Each partner must have a system-generated identifier that uniquely identifies the partner record within the owning account's scope.

This identifier is used for internal reference, linkage, and historical consistency.

The system-generated identifier does not replace real-world identification.

The owning account must still store sufficient human-readable identifying information, such as name and/or contact reference, to distinguish partners operationally.

## 7. Partner Shape

The canonical partner shape is:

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

This shape is the approved architecture reference for partners.

## 8. Linking To Global Accounts

A partner may have a `linked_account_id`.

`linked_account_id` points to a real global account.

Linking rules:

- Linking does not turn the partner into an account.
- Linking does not replace the partner record.
- Linking does not rewrite historical shipment records.
- Linking does not automatically grant access to either account.
- Linking does not automatically create a network relationship.
- Linking enables future account-to-account behavior where product rules allow it.
- The account-scoped partner record remains the owning account's local reference.
- Linking associates a partner record with a global account identity, but does not assert that all past interactions recorded under that partner were performed by that account.

The partner record answers:

```text
How does this account know this organization?
```

The linked account answers:

```text
Which global Shanoo account does this organization correspond to?
```

Both meanings must remain distinct.

## 9. Historical Records

Historical shipment records must preserve the local partner reference used at the time.

When a partner is later linked to a global account:

- historical shipment records must not be rewritten as if the linked account participated at the time
- historical events must remain accurate to how they were recorded
- the local partner reference remains valid historical context
- future behavior may use the linked account where product rules allow

Linking improves future coordination. It does not change historical participation.

## 10. Interaction With Shipments

Partners may appear in shipment-handling context as account-scoped organization references.

Partner references identify organizations or actors, not physical facilities.

When shipment custody is at a known physical facility, shipment lifecycle rules use the location concept separately from the partner concept.

A partner may be used to represent:

- shipment origin organization
- expected handover organization
- reported handover organization
- last-mile source organization
- shipment-handling organization known by the owning account

Shipment lifecycle rules remain governed by [shipment-lifecycle-architecture.md](shipment-lifecycle-architecture.md).

Shipment create-time routing rules are defined in [shipment-lifecycle-architecture.md](shipment-lifecycle-architecture.md).

For routing:

- when the selected partner is linked to a real Shanoo logistics account, future shipments may add that account as an account-backed `route_chain` hop
- when the selected partner is local/off-platform, shipments use `partner_id` and the current Shanoo account remains responsible
- `partner_id` does not grant account standing
- a local partner can be used as a `partner` holder in reported events
- a local partner does not require a location record
- a partner location, when used, remains a separate `location` concept

A partner reference does not itself prove participation, confirmation, dispute, or account-level visibility.

If a partner is not linked to a global account, it cannot directly confirm or dispute as a participating account.

If a partner is linked to a global account, account-to-account behavior may become available according to future network relationship rules.

## 11. Interaction With Contacts

Contacts represent people.

Partners represent organizations.

A contact may describe a person associated with a partner, but the contact is not the partner organization.

A partner may have associated people through contact records where product behavior needs that relationship, but the identity boundary must remain clear:

```text
partner = organization known by this account
contact = person known by this account
```

A company name stored on a contact is only the owning account's label for that person's employer. It is not a partner identity and not a global organization identity.

## 12. Network Relationships

Network relationships are future account-to-account behavior.

Network relationships only exist between global accounts.

A network relationship must not be required for local partner usage.

A local partner may exist before:

- the represented organization joins Shanoo
- a global account is linked
- a network relationship exists
- shared visibility exists
- account-to-account confirmations or disputes exist

When both organizations are global accounts, a future network relationship layer may define:

- active relationship status
- shared shipment visibility
- allowed handover behavior
- confirmation and rejection behavior
- service areas
- lanes
- pricing or settlement terms
- performance or dispute history

Those behaviors are not part of the partner identity itself.

## 13. Non-Rules

The following are explicit non-rules:

- Partners are not contacts.
- Partners are not users.
- Partners are not fake accounts.
- Partners are not global organization identities.
- Partners do not grant login or account access.
- Partners do not create `user_roles`.
- Partners do not require the represented organization to use Shanoo.
- Partners do not require a network relationship.
- Linking a partner to an account does not rewrite history.
- Linking a partner to an account does not replace the partner record.

## 14. Design Principles

- Keep global organization identity limited to real Shanoo accounts.
- Keep contacts limited to people.
- Use partners for account-scoped organization relationships.
- Preserve local naming and historical context.
- Allow future linking to global accounts without forcing early global deduplication.
- Let one account use Shanoo locally before its partners join.
- Let the system evolve into a connected network as more organizations become global accounts.

## 15. Placement Decision

This belongs in a dedicated architecture document: `partners.md`.

Reason:

- `identity.md` defines the top-level identity model.
- `contacts.md` owns account-scoped people.
- `partners.md` should own account-scoped organizations.
- Keeping partners separate avoids overloading `identity.md` while still aligning with it.
- Other modules can reference this document when they need partner behavior without importing shipment, contact, or auth details.
