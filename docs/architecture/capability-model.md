# Capability Model

## 1. Overview

Shanoo uses backend-resolved capabilities to let clients decide which workflow surfaces to show for the authenticated user and active account context.

The model exists to support one operational product across multiple account contexts:

- Logistics accounts
- Customer accounts
- Operator platform accounts
- Membership roles: `admin`, `operations`, `driver`

Capabilities are intentionally narrow: they answer whether a user can enter or see a workflow surface. They do not authorize a specific shipment lifecycle transition.

## 2. Core Rules

Capabilities are resolved from the active account context.

```text
capabilities = resolve(active account + active membership + platform rules)
```

Core invariants:

- The backend is the source of truth for capability resolution.
- Clients consume named capabilities returned by the backend.
- Clients must not infer permission from `account_type`, `role`, account profile, user properties, or hardcoded role matrices.
- Missing capability values are denied.
- Capabilities do not replace backend authorization.
- Capabilities must never encode lifecycle transitions or custody-changing actions.
- Capabilities may only represent access to a workflow surface.

Backend shipment/action authorization still depends on active account context, role, shipment state, current holder, ownership/fulfillment/operator linkage, and service-level lifecycle rules.

## 3. Capability Naming

Capability names are namespaced, action-based strings.

Pattern:

```text
<domain>.<action>
<domain>.<resource>.<action>
```

Live v1 examples:

- `shipments.create`
- `shipments.track`
- `shipments.scan`
- `account.manage`
- `account.members.manage`

Rules:

- Use namespaces for product domains.
- Use action names for workflow surfaces, not lifecycle transfers.
- Prefer stable product language over implementation details.
- Do not encode roles in capability names.
- Do not encode UI component names in capability names.
- Do not encode custody-changing actions in capability names.
- Use snake_case for multi-word actions.

Good:

```text
shipments.scan
account.members.manage
```

Bad:

```text
isDriver
showShipTab
canReceiveShipment
shipmentCanBeDelivered
```

Capabilities should describe access to a workflow surface, not prove that a concrete resource action is allowed.

## 4. v1 Scope

The first implementation uses a hardcoded backend resolver. It does not introduce database-managed account settings, permission editor UI, dynamic policy rules, or resource-specific capabilities.

Inputs:

- `account_type`
- active membership `role`

Output:

- a stable capability map for the active account context

Live v1 keys:

- `shipments.create`
- `shipments.scan`
- `shipments.track`
- `account.manage`
- `account.members.manage`

v1 capability matrix:

| account_type | role         | shipments.create | shipments.scan | shipments.track | account.manage | account.members.manage |
| ------------ | ------------ | ---------------- | -------------- | --------------- | -------------- | ---------------------- |
| `logistics`  | `admin`      | true             | true           | true            | true           | true                   |
| `logistics`  | `operations` | true             | true           | true            | false          | false                  |
| `logistics`  | `driver`     | false            | true           | true            | false          | false                  |
| `customer`   | `admin`      | true             | true           | true            | true           | true                   |
| `customer`   | `operations` | true             | true           | true            | false          | false                  |
| `customer`   | `driver`     | false            | true           | true            | false          | false                  |
| `operator`   | `admin`      | false            | true           | true            | true           | true                   |
| `operator`   | `operations` | false            | true           | true            | false          | false                  |
| `operator`   | `driver`     | false            | true           | true            | false          | false                  |

Default behavior: unknown account type, unknown role, missing account, missing membership, or missing capability key means denied.

## 5. Backend Design

Capability resolution lives in one backend resolver service.

Current location:

```text
src/modules/capabilities/capabilities.service.js
```

Current public function:

```js
function resolveCapabilities({ account, membership }) {
  return {
    'shipments.create': false,
    'shipments.scan': true,
    'shipments.track': true,
    'account.manage': false,
    'account.members.manage': false,
  };
}
```

The resolver receives the active account and active membership. In v1, it uses only `account.account_type` and `membership.role`. Later versions may include account settings, operator overrides, feature flags, subscription tiers, geography, or other workflow-entry rules.

All capability decisions must go through this resolver. New client code must not bypass the resolver with direct checks such as `role === "driver"` or `account_type === "logistics"` for UI access.

Capabilities are exposed through the account context API:

```text
GET /accounts/context/current
```

Example response:

```json
{
  "message_key": "success.account_context_loaded",
  "message": "Account context loaded",
  "data": {
    "account": {
      "id": "account-id",
      "name": "Fast Logistics",
      "account_type": "logistics",
      "is_active": true
    },
    "membership": {
      "membership_id": "membership-id",
      "role": "driver",
      "default_location_id": "location-id",
      "default_location": {
        "id": "location-id",
        "name": "Damascus Hub",
        "name_ar": "Damascus Hub",
        "is_active": true,
        "destination_id": "city-id",
        "destination": {
          "id": "city-id",
          "name": "Damascus",
          "name_ar": "Damascus",
          "type": "city",
          "is_active": true
        }
      }
    },
    "capabilities": {
      "shipments.create": false,
      "shipments.scan": true,
      "shipments.track": true,
      "account.manage": false,
      "account.members.manage": false
    }
  }
}
```

The backend should return explicit `true` or `false` values for known v1 capabilities. Unknown capabilities are treated as denied by clients.

Backend authorization remains enforced at route and service boundaries through middleware and domain checks. The capability resolver does not replace authorization.

Membership default-location contract:

- `membership.default_location_id` is the persisted membership authority field
  on `user_roles`; it references a `locations` row.
- Account context and member-list responses expose both `default_location_id`
  and hydrated `default_location`, including nested
  `default_location.destination`.
- Logistics member create / edit requires a valid active account-owned
  default location whose destination is an active city.
- Customer and operator memberships are exempt from the default-location
  requirement.
- Retired `default_ship_from_city_id` / `default_ship_from_city` fields are
  not active account-context or member-list response fields.

## 6. Workflow Permission, Not Lifecycle Authorization

Capabilities allow workflow entry. They do not authorize a specific shipment lifecycle transition.

`shipments.scan` only allows entry to the scanner workflow. It does not authorize pickup, receive, dispatch, delivery, rejection, or any custody-changing action.

Bad pattern:

```text
capabilities["shipments.scan"] === true
therefore this shipment can be received at this location
```

Good pattern:

```text
capabilities["shipments.scan"] === true
therefore show the scanner workflow

POST /shipments/:id/receive-at-location
therefore backend checks account context, role, shipment status, current holder,
location ownership, linkage, confirmation rules, and lifecycle service rules
```

The same rule applies to Track and Ship. A capability may show the surface, but the backend decides whether the exact request is valid.

## 7. Mobile Integration

Mobile consumes capabilities from the account context response.

Mobile responsibilities:

- Store the active account context.
- Read named capabilities.
- Show or hide workflow surfaces.
- Avoid role-based, account-type-based, or profile-based permission calculations.
- Hide unauthorized UI instead of rendering unauthorized rows or buttons disabled.

Examples:

```text
shipments.create = true  -> show Ship tab
shipments.create = false -> hide Ship tab

shipments.track = true   -> show Track tab
shipments.track = false  -> hide Track tab

shipments.scan = true    -> show Scan tab
shipments.scan = false   -> hide Scan tab

account.members.manage = true  -> show member management row
account.members.manage = false -> hide member management row
```

Mobile v1 keeps capability types and normalization in the account context API module. Capability interpretation belongs in selector helpers, not inside screen rendering logic.

Current v1 mobile structure:

```text
accountContext.ts
  owns CapabilityKey, Capabilities, CAPABILITY_KEYS, normalizeCapabilities()

capabilitySelectors.ts
  owns canAccessTrack(), canAccessScan(), canCreateShipment(),
  canManageAccount(), canManageAccountMembers(), getVisibleTabs(),
  getAccountPageVisibility()
```

Current v1 prop flow is intentionally simple:

```text
AppNavigation -> AppTabs -> AccountScreen
```

Do not add a provider, hook, context, global state library, or persistent permission cache unless capability consumption later spreads deeply enough to justify it.

Mobile must not implement logic such as:

```text
if role === "driver" hide Ship
if account_type === "logistics" show Scan
```

Instead, mobile checks selectors derived from the capability map:

```text
getVisibleTabs(capabilities).ship
getVisibleTabs(capabilities).scan
getAccountPageVisibility(capabilities).showMembers
```

Missing capabilities must be treated as `false`. Mobile must not fall back to role, account type, or account profile checks when a capability is absent.

## 8. Future Extension Rules

The resolver is the extension point.

Future rules are added behind the same capability response shape. Mobile continues to consume named capabilities without knowing why they were granted or denied.

Future inputs can include:

- Account-level settings
- Operator-level overrides
- Feature flags
- Subscription tiers
- Geography rules
- Payment or COD settings
- Proof requirements
- Account profile restrictions

Future shipment or scanner UI may need more workflow-entry capabilities. Those capabilities must still represent access to a workflow surface only.

Lifecycle or custody-changing action names must not become live capabilities:

```text
shipments.pickup_from_sender
shipments.receive_at_location
shipments.dispatch_to_driver
shipments.deliver_to_recipient
```

If a future product decision needs capability checks near these workflows, use names and documentation that make the workflow-entry boundary explicit. Do not document or implement a capability as proof that a shipment may transition state or change holder.

Example future-safe framing:

```text
Capability: user can enter a scanner workflow.
Backend: decides whether this scan can receive, dispatch, deliver, or reject this shipment.
```

Capabilities should be version-tolerant:

- Clients treat missing capabilities as `false`.
- New capabilities are additive.
- Existing capability names must not be renamed or removed without a migration.
- Deprecated capabilities stay in the response until clients are migrated.

## 9. Non-Goals

This document does not define:

- UI design
- Navigation redesign
- Role redesign
- Permission editor UI
- Account settings UI
- Policy engine integration
- Database-managed permissions
- Shipment lifecycle authorization internals
- Portal capability convergence

This model defines the architecture for backend-resolved workflow-entry capabilities and client consumption. It does not replace backend authorization, lifecycle validation, custody rules, or account boundary enforcement.
