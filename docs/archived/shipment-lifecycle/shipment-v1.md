# Shipment Module Requirements (v1)

> **Historical note.** This document is source material. For current shipment lifecycle truth, use [`shipment-lifecycle-architecture.md`](../../architecture/shipment-lifecycle-architecture.md); code and tests remain authoritative.

## 1. Overview

Shipment is the core entity.
A shipment is not a label.
One shipment can contain multiple packages.
Labels are print artifacts generated per package.

## 2. Data Model

### Shipment

| Field                | Type     | Required    | Notes                                                    |
| -------------------- | -------- | ----------- | -------------------------------------------------------- |
| tracking_id          | string   | Yes         | External shipment identifier, immutable, globally unique |
| sender.name          | string   | Yes         | Sender name                                              |
| sender.phone         | string   | Yes         | Sender phone                                             |
| sender.account_id    | objectId | No          | Registered business sender, when available               |
| sender.location_id   | objectId | No          | Sender location, when available                          |
| recipient.name       | string   | Yes         | Recipient name                                           |
| recipient.phone      | string   | Yes         | Recipient phone                                          |
| from_city_id         | objectId | Yes         | Origin city                                              |
| to_city_id           | objectId | Yes         | Destination city                                         |
| delivery_type        | enum     | Yes         | branch_pickup or to_address                              |
| handover_method      | enum     | Yes         | dropoff or collection                                    |
| branch_location_id   | objectId | Conditional | Required when delivery_type is branch_pickup             |
| area                 | string   | Conditional | Required when delivery_type is to_address                |
| address              | string   | No          | Optional detailed address note for address deliveries    |
| package_type_id      | objectId | Yes         | Package type reference                                   |
| package_count        | number   | Yes         | Must be 1 or more                                        |
| is_cod               | boolean  | Yes         | COD flag                                                 |
| cod_amount           | number   | Conditional | Required when is_cod is true; otherwise null or 0        |
| unit_price           | number   | No          | Optional informational price                             |
| total_amount         | number   | No          | Optional informational total                             |
| logistics_account_id | objectId | Yes         | Responsible logistics account                            |
| reference_number     | string   | No          | External client reference                                |
| status               | enum     | Yes         | Shipment-level status (v1 set below)                     |
| created_by           | objectId | Yes         | User who created shipment                                |
| created_at           | datetime | Yes         | System timestamp                                         |
| updated_at           | datetime | Yes         | System timestamp                                         |

### ShipmentPackage (separate collection)

| Field               | Type     | Required | Notes                     |
| ------------------- | -------- | -------- | ------------------------- |
| shipment_id         | objectId | Yes      | Parent shipment reference |
| package_tracking_id | string   | Yes      | Unique per package label  |
| package_index       | number   | Yes      | 1-based package sequence  |
| created_at          | datetime | Yes      | System timestamp          |

Clarifications:

- Each ShipmentPackage represents one physical piece.
- Each ShipmentPackage produces one printable label.

## 3. Tracking ID Design

### Shipment tracking_id

- 12-digit numeric string
- Format components (locked):
  - 1 = version
  - TTT = timestamp (last 3 digits)
  - NNNNNNNN = random or sequence
  - C = checksum
- Globally unique
- Immutable

### Package tracking

- Derived from shipment tracking_id
- Format: tracking_id-index
- Example: 112384729105-01
- Index is 2-digit padded sequence

## 4. Core Rules

### Coverage validation

On shipment creation, validate:

- logistics can_ship_from(from_city)
- logistics can_deliver_to(to_city)

If either fails:

- Block shipment creation.

### Sender rules

Sender may be:

- Registered account sender, or
- Manual walk-in sender

Sender fields must always exist:

- sender.name
- sender.phone

### Delivery rules

- branch_location_id is required when delivery_type is branch_pickup
- area is required when delivery_type is to_address
- address is optional when delivery_type is to_address

### COD rules

- If is_cod is true: cod_amount is required
- If is_cod is false: cod_amount must be null or 0

### Package rules

- package_count must be 1 or more
- Create exactly N ShipmentPackage records during shipment creation
- Each package must have a unique package_tracking_id

## 5. Status (v1)

Allowed shipment status values:

- created
- picked_up
- in_transit
- delivered
- failed

Clarifications:

- Status is shipment-level only.
- No package-level lifecycle in v1.

## 6. Minimal Flow

1. Select from_city
2. Select to_city
3. Select logistics
4. Enter sender
5. Enter recipient
6. Create shipment
7. System generates:
   - shipment tracking_id
   - N ShipmentPackage records

## 7. Out of Scope

- Pricing enforcement logic
- Shipment tracking history and events
- Driver assignment
- Delivery scheduling
- Notifications system
- Route modeling
- Package-level status lifecycle
