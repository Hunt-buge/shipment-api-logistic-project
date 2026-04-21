# Shanoo Shipping Platform — Phase 1 (Master Data Foundation) v1.1

## Goal
Define and build all required master data so a logistics company can create its first valid shipment label in later phases.

---

## Scope
This phase includes ONLY:
- Destinations
- Package Types
- Routes (undirected)
- Account Routes (assignment layer)
- Locations
- Account Coverage (city-level ship-from / deliver-to per account)

This phase EXCLUDES:
- Pricing
- Shipments
- Label generation
- Currency logic

---

## Core Principles

1. Operator-Controlled System  
   All master data is managed by operator admins only.

2. Operational First (Not Pricing)  
   Routes exist to constrain and validate operations, not pricing.

3. Undirected Routes  
   Route A ↔ B is identical to B ↔ A.

4. Soft Deletion Only  
   No hard deletes. Use `is_active = false`.

5. Clean Separation  
   - Global data (routes)
   - Account-specific data (route assignments, locations)

---

## Data Models

### 1. Destinations
Fields:
- id
- name (required, unique with parent_id and type)
- name_ar
- parent_id (ref to destinations)
- type (required, enum: country, governorate, city, district, neighborhood)
- is_active (default: true)
- created_at
- updated_at

#### Destinations Hierarchy Rules
Hierarchy matrix:
- country -> governorate
- governorate -> city
- city -> district
- district -> neighborhood
- neighborhood -> no children

Rules:
- No skipped levels.
- No same-level parenting.
- No reverse parenting.
- Country has no parent.

#### Edit and Move Behavior
- Parent change is allowed even if the node has children.
- Move is valid only if the resulting tree remains valid.
- Cycles are not allowed.

#### Type Change Rules
- Type change is allowed.
- New type must have a valid parent for that type.
- New type must keep valid direct children for that type.
- Type change is blocked if children become invalid.
- Validation is done on final state, not field-by-field.

#### Validation Summary
- Parent is required or forbidden by type.
- Parent-child compatibility is enforced.
- Self-parent is blocked.
- Cycle prevention is enforced.
- Uniqueness is enforced on name + parent + type.
- Inactive does not affect structure.

---

### 2. Package Types
Fields:
- id
- name (required, unique)
- name_ar
- is_active (default: true)
- created_at
- updated_at

---

### 3. Routes (Global)
Fields:
- id
- destination_a_id (required, ref to destinations, normalized A < B)
- destination_b_id (required, ref to destinations, normalized A < B)
- is_active (default: true)
- created_at
- updated_at

Rules:
- Must normalize pair before saving (destination_a_id < destination_b_id)
- Unique on (destination_a_id, destination_b_id)
- Represents a global valid route

---

### 4. Account Routes (Assignment Layer)

Fields:
- id
- account_id (required, ref to accounts)
- route_id (required, ref to routes)
- is_active (default: true)
- created_at
- updated_at

Purpose:
Defines which routes a specific account can operate.

Business Rules:
- `account_id` must belong to an account with `account_type = logistics`
- Unique on (account_id, route_id)

Lifecycle:
- Created once
- Activated / Deactivated (no hard delete)
- New routes start with no assignments

Route Usability:
A route is usable only if:
- route.is_active = true
- account_route.is_active = true

---

### 5. Locations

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
- is_active (default: true)
- created_at
- updated_at

Purpose:
Defines generic account-owned locations tied to destinations.

Fields:
- id
- account_id
- name
- destination_id
- address_line
- contact_name
- phone_number
- is_active
- created_at
- updated_at

Notes:
- Belongs to one account
- Belongs to one destination
- Customer business accounts are limited to one location
- Operator and logistics accounts may have multiple locations
- Multiple per destination allowed

---

### 6. Account Coverage

Fields:
- id
- account_id (required, ref to accounts)
- destination_id (required, ref to destinations, must be type = city)
- can_ship_from (boolean)
- can_deliver_to (boolean)
- is_active (default: true)
- created_at
- updated_at

Purpose:
Defines which cities a logistics or operator account can ship from and deliver to.

Business Rules:
- `account_id` must belong to an account with `account_type` of `logistics` or `operator`
- `destination_id` must reference a destination with `type = city`
- Destination must be `is_active = true` at time of sync
- Managed via sync endpoint (PUT): full replace — union upsert then deactivate removed rows
- Duplicate city IDs within the same submitted array are explicitly rejected before processing

Lifecycle:
- Rows are never hard-deleted
- Deactivated when omitted from sync payload
- Inactive persisted rows are surfaced in the edit UI but filtered from the sync payload on save

Indexes:
- Unique on (account_id, destination_id)
- (account_id, is_active)
- (destination_id, is_active)

---

## Permissions

Operator Admin:
- Full CRUD on all modules
- Full sync on any account's coverage

Logistics Admin:
- No control in Phase 1 (read-only later)
- Read own account coverage

Driver:
- No access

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

### Routes
- GET /routes
- POST /routes
- PATCH /routes/:id
- PATCH /routes/:id/deactivate

### Account Routes
- GET /account-routes
- POST /account-routes
- PATCH /account-routes/:id/deactivate

### Locations
- GET /locations
- POST /locations
- PATCH /locations/:id
- PATCH /locations/:id/deactivate

---

## Build Order

1. Destinations  
2. Package Types  
3. Routes  
4. Account Routes  
5. Locations  

---

## Completion Criteria

Phase 1 is complete when:

- Operator can configure all master data
- All endpoints are secured and validated
- All data uses consistent response format
- System is ready for CMS (Phase 2)
- System is ready for shipment creation (Phase 3)

---

## Summary

Phase 1 builds the operational backbone of the platform.

It ensures:
- Valid geography
- Valid package types
- Valid operational routes
- Account-level route constraints
- Location setup

No pricing. No shipments.

Just a clean, controlled system ready for real usage.
