# Shanoo Shipping Platform — Phase 1 (Master Data Foundation) v1.2

## Goal

Define and build all required master data so a logistics company can create valid shipments using coverage-based serviceability.

---

## Scope

This phase includes only:

- Destinations
- Package Types
- Locations
- Account Coverage

This phase excludes:

- Pricing
- Shipments business flow expansion
- Label generation architecture details
- Currency logic

---

## Core Principles

1. Operator-Controlled System
   All master data is managed by operator admins.

2. Coverage as Serviceability Truth
   Serviceability is controlled only by account coverage on city destinations.

3. Soft Deletion Only
   No hard deletes for master data rows. Use is_active false.

4. Clean Separation

- Global master data: destinations and package types
- Account-scoped master data: locations and coverage

---

## Data Models

### 1. Destinations

Fields:

- id
- name (required, unique with parent_id and type)
- name_ar
- parent_id (ref to destinations)
- type (required, enum: country, governorate, city, district, neighborhood)
- is_active (default true)
- created_at
- updated_at

Hierarchy rules:

- country -> governorate
- governorate -> city
- city -> district
- district -> neighborhood
- neighborhood has no children

Validation summary:

- Parent required or forbidden by type
- Parent-child compatibility enforced
- Self-parent blocked
- Cycle prevention enforced
- Uniqueness enforced on name + parent + type

### 2. Package Types

Fields:

- id
- name (required, unique)
- name_ar
- is_active (default true)
- created_at
- updated_at

### 3. Locations

Fields:

- id
- account_id (required, ref to accounts)
- name (required, unique with account_id)
- name_ar
- destination_id (required, ref to destinations)
- latitude
- longitude
- address_line
- contact_name
- phone_number
- is_active (default true)
- created_at
- updated_at

Notes:

- Belongs to one account
- Belongs to one destination
- Represents a physical facility or place
- Does not represent an organization
- Must not be used to represent partner companies
- Is independent of partner records
- Business customer accounts are limited to one location
- Operator and logistics accounts may have multiple locations

### 4. Account Coverage

Fields:

- id
- account_id (required, ref to accounts)
- destination_id (required, ref to destinations, must be city)
- can_ship_from (boolean)
- can_deliver_to (boolean)
- is_active (default true)
- created_at
- updated_at

Purpose:
Defines city-level ship-from and deliver-to permissions per account.

Business rules:

- account_id must belong to logistics or operator account type
- destination_id must be a city destination
- destination must be active at sync time
- managed by sync (PUT): upsert union and deactivate removed rows
- duplicate city IDs in submitted arrays are rejected before processing

Indexes:

- unique (account_id, destination_id)
- (account_id, is_active)
- (destination_id, is_active)

---

## Coverage Model (Authoritative)

Locations are operating places owned by an account. A location's
`destination_id` points at the city used by membership default-location and
shipment origin derivation. Coverage remains a separate serviceability model:
coverage decides whether a logistics account can ship from or deliver to a
city; it does not replace membership default-location authority.

A coverage row represents:

- (logistics_account_id, destination_id)

Fields:

- can_ship_from (boolean)
- can_deliver_to (boolean)
- is_active

### Serviceability Rule (Mandatory)

A shipment is valid if:

1. logistics account is active
2. from_city_id exists in coverage with:
   - is_active = true
   - can_ship_from = true
3. to_city_id exists in coverage with:
   - is_active = true
   - can_deliver_to = true

No route checks exist in the system.

### Edge Cases

- Missing coverage row -> shipment invalid
- is_active = false -> treated as non-existent
- coverage does NOT auto-inherit from parent destination
- coverage is evaluated strictly at city level

### Constraints

- destination_id MUST be city-level only
- one row per (account_id, destination_id)
- unique index enforced

### Examples

Example valid:

- Damascus -> Hama where from_city coverage has is_active=true and can_ship_from=true, and to_city coverage has is_active=true and can_deliver_to=true

Example invalid:

- can_ship_from = false on origin
- missing coverage on destination

---

## Permissions

Operator Admin:

- full CRUD on phase 1 master data
- full sync on any account coverage

Logistics Admin:

- no phase 1 mutation scope by default
- read own account coverage where exposed

Driver:

- no access

---

## Required Endpoints

### Destinations

- GET /destinations
- POST /destinations
- PATCH /destinations/:id
- PATCH /destinations/:id/deactivate

### Package Types

- GET /package-types
- POST /package-types
- PATCH /package-types/:id
- PATCH /package-types/:id/deactivate

### Locations

- GET /locations
- POST /locations
- PATCH /locations/:id
- PATCH /locations/:id/deactivate

### Account Coverage

- GET /account-coverage
- PUT /account-coverage/:account_id

---

## Build Order

1. Destinations
2. Package Types
3. Locations
4. Account Coverage

---

## Completion Criteria

Phase 1 is complete when:

- destinations, package types, locations, and coverage are fully functional
- all endpoints are secured and validated
- response format is consistent across modules
- shipment serviceability is fully coverage-based

---

## Summary

Phase 1 provides the operational master-data backbone through:

- valid geography
- valid package types
- account-managed locations
- account coverage serviceability controls

Coverage is the sole operational serviceability model in this phase.

Future pricing and routing logic will build on coverage.
No separate routing system exists in Phase 1.
