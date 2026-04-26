# Capability Model

## 1. Overview

Shanoo uses a capability-based access model to control UI visibility and feature access across account types and user roles.

The model exists to support one mobile app for multiple user contexts:

- Logistics accounts
- Customer accounts
- Operator platform accounts
- Membership roles: `admin`, `operations`, `driver`

Capabilities are resolved by the backend and consumed by clients. Mobile must not hardcode role behavior, account-type behavior, or navigation rules beyond checking named capabilities returned by the API.

This keeps permission decisions centralized, prevents scattered UI logic, and allows new product rules to be added without redesigning mobile navigation.

## 2. Core Concept

Capabilities are resolved from the active account context.

```text
capabilities = resolve(
  platform rules
  + account settings
  + membership role
  + resource context (optional)
)
```

The backend is the source of truth for capability resolution.

The mobile app receives capabilities for the authenticated user and active account context. It uses those capabilities to decide what to show and which actions to enable.

Capabilities grant access to attempt a workflow. They do not guarantee that a specific action on a specific resource will succeed.

The mobile app does not infer capabilities from:

- `account_type`
- `role`
- account profile
- user properties
- hardcoded role matrices

Those values may be displayed or cached as context, but they are not permission logic in the client.

Clients must not infer capabilities from other fields, even if those fields appear redundant with the capability map.

## 3. Capability Naming

Capability names are namespaced, action-based strings.

Pattern:

```text
<domain>.<action>
<domain>.<resource>.<action>
```

Examples:

- `shipments.create`
- `shipments.track`
- `shipments.scan`
- `shipments.pickup_from_sender`
- `shipments.receive_at_location`
- `shipments.dispatch_to_driver`
- `shipments.deliver_to_recipient`
- `account.manage`
- `account.members.manage`

Rules:

- Use namespaces for product domains.
- Use action names, not vague booleans.
- Prefer stable product language over implementation details.
- Do not encode roles in capability names.
- Do not encode UI elements in capability names.
- Use snake_case for multi-word actions.

Good:

```text
shipments.dispatch_to_driver
account.members.manage
```

Bad:

```text
isDriver
showShipTab
canDoStuff
adminMode
```

Capabilities should describe what the user can do, not how a client renders it.

## 4. v1 Scope

The first implementation uses a hardcoded backend resolver. It does not introduce database-managed account settings, permission editor UI, or dynamic policy rules.

Inputs:

- `account_type`
- active membership `role`

Output:

- a stable capability map for the active account context

Initial capability matrix:

| account_type | role | capabilities |
| --- | --- | --- |
| `logistics` | `admin` | `shipments.create`, `shipments.track`, `shipments.scan`, `shipments.pickup_from_sender`, `shipments.receive_at_location`, `shipments.dispatch_to_driver`, `shipments.deliver_to_recipient`, `account.manage`, `account.members.manage` |
| `logistics` | `operations` | `shipments.create`, `shipments.track`, `shipments.scan`, `shipments.pickup_from_sender`, `shipments.receive_at_location`, `shipments.dispatch_to_driver`, `shipments.deliver_to_recipient` |
| `logistics` | `driver` | `shipments.track`, `shipments.scan`, `shipments.pickup_from_sender`, `shipments.receive_at_location`, `shipments.deliver_to_recipient` |
| `customer` | `admin` | `shipments.create`, `shipments.track`, `account.manage`, `account.members.manage` |
| `customer` | `operations` | `shipments.create`, `shipments.track` |
| `customer` | `driver` | `shipments.track` |
| `operator` | `admin` | `shipments.track`, `shipments.scan`, `account.manage`, `account.members.manage` |
| `operator` | `operations` | `shipments.track`, `shipments.scan` |
| `operator` | `driver` | `shipments.track`, `shipments.scan` |

v1 intentionally keeps the matrix small and explicit. If a capability is not listed for a context, it is denied.

Default behavior: missing capability means `false`.

## 5. Backend Design

Capability resolution lives in one backend resolver function or service.

Recommended location:

```text
src/modules/capabilities/capabilities.service.js
```

Recommended public function:

```js
function resolveCapabilities({ account, membership, platformContext }) {
  return {
    "shipments.create": false,
    "shipments.track": true,
    "shipments.scan": true
  };
}
```

The resolver receives the active account and active membership. In v1, it uses only `account.account_type` and `membership.role`. Later versions may include account settings, operator overrides, feature flags, subscription tiers, geography, or shipment-level state.

All permission capability decisions must go through this resolver. New code must not bypass the resolver with direct checks such as `role === "driver"` or `account_type === "logistics"` for UI access.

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
      "account_profile": "standard",
      "is_active": true
    },
    "membership": {
      "membership_id": "membership-id",
      "role": "driver",
      "default_ship_from_city_id": "city-id",
      "default_ship_from_city": {
        "id": "city-id",
        "name": "Damascus",
        "name_ar": "دمشق",
        "is_active": true
      }
    },
    "capabilities": {
      "shipments.create": false,
      "shipments.track": true,
      "shipments.scan": true,
      "shipments.pickup_from_sender": true,
      "shipments.receive_at_location": true,
      "shipments.dispatch_to_driver": false,
      "shipments.deliver_to_recipient": true,
      "account.manage": false,
      "account.members.manage": false
    }
  }
}
```

The backend should return explicit `true` or `false` values for known capabilities in the current version. Unknown capabilities are treated as denied by clients.

Backend authorization remains enforced at route and service boundaries through middleware and domain checks. The capability resolver does not replace authorization.

Capabilities expose whether a user can attempt a workflow. Backend authorization decides whether the attempted action is allowed for the exact request, shipment, account, status, holder, confirmation requirement, and other resource-specific rules.

## 6. Mobile Integration

Mobile consumes capabilities from the account context response.

Mobile responsibilities:

- Store the active account context.
- Read named capabilities.
- Show or hide tabs.
- Enable or disable actions.
- Avoid role-based permission calculations.

Examples:

```text
shipments.create = true  -> show Ship tab
shipments.create = false -> hide Ship tab

shipments.scan = true    -> show Scan tab
shipments.scan = false   -> hide Scan tab

account.manage = true    -> show account management actions
account.manage = false   -> hide account management actions
```

Track and account pages may still be visible when appropriate, but their available actions must come from capabilities.

Mobile must not implement logic such as:

```text
if role === "driver" hide Ship
if account_type === "logistics" show Scan
```

Instead, mobile checks:

```text
if capabilities["shipments.create"] show Ship
if capabilities["shipments.scan"] show Scan
```

This keeps navigation stable when account rules change.

Missing capabilities must be treated as `false`. Mobile must not fall back to role, account type, or account profile checks when a capability is absent.

## 7. Scalability Strategy

The resolver is the extension point.

Future rules are added behind the same capability response shape. Mobile continues to consume named capabilities without knowing why they were granted or denied.

Future inputs can include:

- Account-level settings
- Operator-level overrides
- Feature flags
- Subscription tiers
- Geography rules
- Shipment-specific conditions
- Payment or COD settings
- Proof requirements
- Account profile restrictions

Example future resolver shape:

```text
capabilities = resolve({
  platformRules,
  account,
  accountSettings,
  membership,
  featureFlags,
  subscription,
  geography,
  resourceContext
})
```

The API contract remains stable:

```json
{
  "capabilities": {
    "shipments.create": true,
    "shipments.scan": false
  }
}
```

This means:

- Adding a new rule does not require mobile navigation rewrites.
- Adding a new role does not require mobile role checks.
- Adding account settings does not change the mobile permission model.
- Adding operator overrides does not change the mobile permission model.
- Adding new capabilities is additive.

For resource-specific permissions, the same naming pattern applies, but the resolver may be called with resource context.

Example:

```text
shipments.deliver_to_recipient
```

At account-context level, this means the user can generally access the delivery flow. At shipment-action level, backend authorization must still verify the specific shipment status, current holder, account ownership, and confirmation requirements.

Capabilities should be version-tolerant:

- Clients treat missing capabilities as `false`.
- New capabilities are additive.
- Capabilities are append-only by default.
- Existing capability names must not be renamed or removed without a migration.
- Deprecated capabilities stay in the response until clients are migrated.

## 8. Non-Goals

This document does not define:

- UI design
- Navigation redesign
- Role redesign
- Permission editor UI
- Account settings UI
- Policy engine integration
- Database-managed permissions
- Shipment lifecycle authorization internals

This model defines the architecture for backend-resolved capabilities and client consumption. It does not replace backend authorization, lifecycle validation, or account boundary enforcement.
