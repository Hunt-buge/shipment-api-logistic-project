> **Historical note — superseded.** This default-location planning / slice document has been folded into active architecture docs. Current code-backed truth lives in [`capability-model.md`](../../architecture/capability-model.md) for account-context membership shape, [`shipment-lifecycle-architecture.md`](../../architecture/shipment-lifecycle-architecture.md) for shipment-create origin derivation, and [`master-data-phase1.md`](../../architecture/master-data-phase1.md) for location/destination data meaning. Code and tests remain authoritative.
> Do not treat this archived document as current implementation truth.



# Default Location Plan

Date: May 5, 2026

Status: Architecture planning document. This is not an implementation spec yet. It captures the clean model and rollout plan for replacing member-level default ship-from city with member-level default location.

## 1. Executive Summary

The current model stores `default_ship_from_city_id` on account membership records. That was convenient, but it is the wrong authority model.

A city is geography. A location is where a member operates.

The target model is:

```text
membership.default_location_id -> location.destination_id -> shipment.from_city_id
```

The chosen field name is:

```text
default_location_id
```

This means:

```text
for this user, in this account, their default operating location is this location
```

`default_ship_from_city_id` should be retired completely. It should not remain as a source of truth, a compatibility shim, or a permanent response field. Historical local data can be discarded or repaired manually once the clean baseline exists.

## 2. Core Decision

Lock in this model:

```text
one membership
one default_location_id
one operating location
city derived from that location
```

For now, every admin, operations user, and driver in an account has exactly one default location.

They operate from that location.

Future versions can add multi-location access or active-location selection if the product actually needs it. Do not add that complexity now.

## 3. Why Membership, Not User

The field belongs on the account membership, not the global user.

A single user can belong to multiple accounts:

```text
User Faris in Account A -> Damascus Hub
User Faris in Account B -> Aleppo Hub
```

So the location default is scoped to:

```text
user + account + role membership
```

not to the user globally.

## 4. Why Location, Not City

`default_ship_from_city_id` answers only geography:

```text
which city?
```

It does not answer operations authority:

```text
which branch, hub, station, or desk does this member work from?
```

`default_location_id` answers the authority question. The city comes from the location:

```text
location.destination_id
```

That gives shipment creation and shipment actions a cleaner foundation.

## 5. Shipping Meaning

A logistics account may still cover multiple cities.

`default_location_id` does not limit account coverage.

It only says where this member operates from by default.

Example:

```text
member.default_location_id = Aleppo Hub
Aleppo Hub.destination_id = Aleppo
shipment.from_city_id = Aleppo
```

For pickup-location delivery:

```text
from_city_id = member default location city
pickup_location_id = recipient collection location
to_city_id = pickup location city
```

Same-city shipments are valid:

```text
from location = Damascus Warehouse
pickup location = Damascus Branch 2
from_city_id = Damascus
to_city_id = Damascus
```

The city is the same, but the physical locations are different.

## 6. Final Target Contract

Membership stores:

```text
default_location_id
```

Account context returns:

```json
{
  "membership": {
    "membership_id": "...",
    "role": "operations",
    "default_location_id": "location-id",
    "default_location": {
      "id": "location-id",
      "name": "Damascus Main Hub",
      "name_ar": "...",
      "destination_id": "city-id",
      "destination": {
        "id": "city-id",
        "name": "Damascus",
        "name_ar": "Damascus",
        "is_active": true
      },
      "is_active": true
    }
  }
}
```

The final API should not return `default_ship_from_city_id` as an active contract.

If a migration script or temporary local repair tool mentions `default_ship_from_city_id`, that is implementation cleanup, not product contract.

## 7. Naming Rules

Use clean names in code.

Use:

```text
default_location_id
default_location
```

Do not use:

```text
default_operating_location_id
default_ship_from_city_id
v2_default_location_id
v3_default_location_id
phase_default_location_id
legacy_default_ship_from_city_id
```

No `v2`, `v3`, `phase`, or `legacy` naming in code fields.

Docs may describe rollout phases, but code should express the final model.

## 8. Non-Goals

This plan does not implement:

- multi-location user access
- active-location picker
- location-only admin roles
- pickup-location collection confirmation
- action button rewrite
- driver dispatch rewrite
- shipment lifecycle status changes
- compatibility shims for old local data

The goal is a clean baseline first.

## 9. Phase 0: Audit Current Usage

Goal: understand what must be removed or replaced.

Audit all active references to:

```text
default_ship_from_city_id
default_ship_from_city
shipment_member_default_ship_from_city_*
shipment_from_city_context_mismatch
```

Known areas:

- `user_roles` schema and repository population
- account member create/edit APIs
- account context response
- portal account context parser
- portal member forms
- mobile account context type
- mobile shipment create fallback
- shipment create validation/error handling
- tests and docs

Output:

- complete file list
- active behavior map
- deletion/replacement list
- implementation order

## 10. Phase 1: Backend Membership Field

Goal: replace city storage with location storage.

Change `user_roles` from:

```text
default_ship_from_city_id
```

to:

```text
default_location_id
```

Validation rules:

- location id must be valid
- location must exist
- location must belong to the membership account
- location must be active
- location must have a destination
- destination must be active and city-type

Add index:

```text
account_id + default_location_id
```

Remove the old city index when the field is removed.

## 11. Phase 2: Account Member APIs

Goal: member create/edit uses location only.

Request bodies should accept:

```text
default_location_id
```

Request bodies should not accept:

```text
default_ship_from_city_id
```

If clients still send `default_ship_from_city_id`, reject with a clear validation error. Do not silently adapt it.

Member list responses should return location-first data:

```text
default_location_id
default_location
```

The city may be included inside `default_location.destination` for convenience.

## 12. Phase 3: Account Context

Goal: account context exposes the final clean membership model.

Return:

```text
membership.default_location_id
membership.default_location
membership.default_location.destination
```

Do not return `default_ship_from_city_id` as a normal field.

Clients should derive ship-from city from:

```text
membership.default_location.destination_id
```

or:

```text
membership.default_location.destination.id
```

depending on response shape.

## 13. Phase 4: Local Data Reset Or Repair

Goal: avoid compatibility complexity.

Because the current data is local/historical and can be scrapped, do not overbuild migration adapters.

Allowed options:

1. Reset local user roles and recreate clean memberships with `default_location_id`.
2. Run a one-off repair script that maps old city defaults to locations for convenience.

The repair script may read `default_ship_from_city_id`, but the app should not keep relying on it.

If a role cannot be mapped cleanly, leave it for manual setup.

No guessing.

## 14. Phase 5: Portal Update

Goal: portal member management uses location.

Portal changes:

- member form selects default location
- payload sends `default_location_id`
- account context reads `default_location_id`
- UI shows location name and city
- remove city-only member default UI

Copy should use:

```text
Default Location
```

not:

```text
Default Ship From City
```

## 15. Phase 6: Mobile Update

Goal: mobile shipment create derives from-city from default location.

Mobile changes:

- account context type uses `default_location_id`
- create shipment screen reads `default_location`
- `from_city_id` is derived from `default_location.destination_id`
- remove direct dependency on `default_ship_from_city_id`
- update validation copy to mention default location, not default city

## 16. Phase 7: Shipment Create Ownership

Goal: backend owns the city derivation rule.

Recommended final behavior:

```text
if from_city_id is omitted:
  derive from activeMembership.default_location.destination_id

if from_city_id is supplied:
  require it to match activeMembership.default_location.destination_id
```

This prevents portal and mobile from implementing slightly different rules.

New error concepts:

- member default location required
- member default location invalid or inactive
- from_city_id does not match member default location city

Old default-city error keys should be removed or renamed, not kept as permanent aliases.

## 17. Phase 8: Location-Scoped Actions

Goal: return to action buttons with a clean authority model.

Once membership has `default_location_id`, physical actions can use a simple rule:

```text
member can operate only from membership.default_location_id
```

Initial V1 action authority can be simple:

```text
admin/operations/driver all have one default location
physical action must match that location when the action is location-bound
```

Future expansion can add:

- multiple allowed locations
- active location selector
- admin override with audit

Do not add those now.

## 18. Phase 9: Retire Default City Completely

Goal: remove the old model.

Remove:

- `user_roles.default_ship_from_city_id`
- old schema index
- account member request handling for city defaults
- account context city-default fields
- portal city-default form logic
- mobile city-default parsing
- old validation/error keys
- docs that describe city as membership authority

Final grep:

```text
default_ship_from_city_id
```

There should be no active code references.

## 19. Testing Strategy

Backend tests:

- create member with valid `default_location_id`
- edit member with valid `default_location_id`
- reject invalid location id
- reject location from another account
- reject inactive location
- reject location whose destination is inactive or not city-type
- reject `default_ship_from_city_id` in member create/edit
- account context returns `default_location_id` and `default_location`
- member list returns `default_location_id` and `default_location`
- shipment create derives `from_city_id` from default location when omitted
- shipment create rejects mismatched explicit `from_city_id`

Portal tests:

- member form posts `default_location_id`
- account context extracts default location
- UI labels use Default Location
- no create/edit payload sends `default_ship_from_city_id`

Mobile tests:

- account context type uses default location
- create shipment derives `from_city_id` from default location
- missing default location blocks or surfaces clear error
- no active mobile code reads `default_ship_from_city_id`

Final cleanup checks:

- grep confirms no active `default_ship_from_city_id` references

## 20. Open Product Decisions

Keep these small for now:

1. Should `default_location_id` be required for every account member, or only shipment-operating members?
2. Are admins allowed to perform every physical action from their default location only, or do admins get explicit override later?
3. Do drivers use the same `default_location_id` as their home station, or are driver actions assignment-only later?
4. Should backend shipment create derive `from_city_id` immediately, or should clients still send it for one short implementation step?

Recommendation:

```text
require default_location_id for shipment-operating members
derive from_city_id in backend
keep one location per membership for now
```

## 21. Recommended Execution Order

1. Audit current references.
2. Add `default_location_id` to membership.
3. Remove member default-city write path.
4. Return location-first account context.
5. Update portal.
6. Update mobile.
7. Move shipment create derivation to backend.
8. Remove old city-default code and tests.
9. Return to pickup-location action buttons using location authority.

## 22. Final Principle

The final model should be simple:

```text
membership has default_location_id
location has destination_id
shipment.from_city_id is derived from location.destination_id
physical actions can be checked against membership.default_location_id
```

No legacy field.

No compatibility shim.

No versioned field names in code.

No city-as-authority model.