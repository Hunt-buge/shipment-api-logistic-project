# Capability Model v1 Implementation Plan

## Objective

Implement the first production-ready slice of the capability model defined in `docs/architecture/capability-model.md`.

v1 establishes the foundation only:

- Backend resolves a small hardcoded capability map.
- `GET /accounts/context/current` returns capabilities with the active account context.
- Mobile uses capabilities to control bottom tab visibility.

This plan does not add dynamic permissions, account settings, policy engines, or new capability endpoints.

## Endpoint Impact

### Existing Endpoint To Modify

Modify:

```text
GET /accounts/context/current
```

It should return:

- active account
- active membership
- capabilities map

Example response shape:

```json
{
  "data": {
    "account": {},
    "membership": {},
    "capabilities": {
      "shipments.create": true,
      "shipments.scan": true,
      "shipments.track": true,
      "account.manage": false,
      "account.members.manage": false
    }
  }
}
```

### No New Capability Endpoints In v1

Do not add:

- `GET /capabilities`
- `GET /accounts/:id/capabilities`
- `PATCH /accounts/:id/capabilities`
- permission editor endpoints
- account settings endpoints
- operator override endpoints
- per-shipment capability endpoints

### Why Capabilities Belong In Account Context For v1

Capabilities belong in `GET /accounts/context/current` for v1 because:

- Mobile already loads active account context.
- Tab visibility depends on active account and active membership.
- Returning capabilities there avoids an extra API call.
- The active account context is already the boundary for account-scoped behavior.
- One existing endpoint keeps v1 simple and production-safe.

## Backend Plan

### Files To Create

Create:

```text
src/modules/capabilities/capabilities.service.js
```

### Files To Modify

Modify:

```text
src/modules/accounts/accounts.controller.js
```

Add or update tests in the nearest existing account context endpoint/service tests.

### Resolver Function

Add:

```js
function resolveCapabilities({ account, membership }) {
  return {
    "shipments.create": false,
    "shipments.scan": false,
    "shipments.track": false,
    "account.manage": false,
    "account.members.manage": false
  };
}
```

Export:

```js
module.exports = {
  resolveCapabilities
};
```

### Initial Capability Keys

Implement only these v1 keys:

- `shipments.create`
- `shipments.scan`
- `shipments.track`
- `account.manage`
- `account.members.manage`

### Minimal v1 Matrix

| account_type | role | shipments.create | shipments.scan | shipments.track | account.manage | account.members.manage |
| --- | --- | --- | --- | --- | --- | --- |
| `logistics` | `admin` | true | true | true | true | true |
| `logistics` | `operations` | true | true | true | false | false |
| `logistics` | `driver` | false | true | true | false | false |
| `customer` | `admin` | true | false | true | true | true |
| `customer` | `operations` | true | false | true | false | false |
| `customer` | `driver` | false | false | true | false | false |
| `operator` | `admin` | false | true | true | true | true |
| `operator` | `operations` | false | true | true | false | false |
| `operator` | `driver` | false | true | true | false | false |

Default rule:

- Unknown account type, unknown role, missing account, or missing membership returns all v1 capabilities as `false`.

### Account Context Integration

In `accounts.controller.js`, inside `getAccountContext`:

1. Resolve capabilities using `req.account` and `req.activeMembership`.
2. Return `capabilities` inside `data`.
3. Preserve the existing `account` and `membership` response shape.

Example:

```js
const { resolveCapabilities } = require('../capabilities/capabilities.service');

async function getAccountContext(req, res) {
  const membership = req.activeMembership;
  const capabilities = resolveCapabilities({
    account: req.account,
    membership
  });

  return res.status(200).json({
    message_key: messageKeys.success.accountContextLoaded,
    message: mapReadableMessage(messageKeys.success.accountContextLoaded),
    data: {
      account: {},
      membership: {},
      capabilities
    }
  });
}
```

### Backend Tests

Add focused coverage for:

- Logistics admin receives create, scan, track, account manage, member manage.
- Logistics driver receives scan and track, but not create.
- Customer admin receives create and track, but not scan.
- Missing or unknown role returns false for all capabilities.
- `GET /accounts/context/current` includes `data.capabilities`.

Do not test future capabilities in v1.

## Mobile Plan

### Files To Modify

Modify:

```text
src/features/accounts/api/accountContext.ts
src/lib/bootstrap/sessionBootstrap.ts
src/navigation/AppNavigation.tsx
src/features/shell/AppTabs.tsx
```

Add or update nearby tests only if they already cover bootstrap or tab rendering.

### Where Capabilities Are Read From

Read capabilities from:

```text
GET /accounts/context/current
```

Expected field:

```text
response.data.capabilities
```

After capabilities are loaded, mobile should treat missing capability keys as `false`.

### Capability Type

Add a typed capability map in `accountContext.ts`:

```ts
export type CapabilityKey =
    | "shipments.create"
    | "shipments.scan"
    | "shipments.track"
    | "account.manage"
    | "account.members.manage";

export type Capabilities = Partial<Record<CapabilityKey, boolean>>;
```

Extend `AccountContextResponse` so `data.capabilities` is typed.

### Capability Storage

v1 should keep storage minimal.

Preferred approach:

- Fetch current account context after authentication/bootstrap.
- Hold capabilities in React state near app navigation.
- Pass capabilities into `AppTabs`.

Avoid introducing global state libraries or persistent permission caches in v1.

After capabilities are loaded, missing keys default to a safe denied state:

- missing `shipments.track` means hide Track
- missing `shipments.scan` means hide Scan
- missing `shipments.create` means hide Ship
- missing `account.manage` means hide or limit Account management actions

Before capabilities are loaded, show loading or skeleton UI instead of rendering a denied/empty tab state.

### Tab Mapping

Bottom tabs map to capabilities:

| capability | tab |
| --- | --- |
| `shipments.track` | Track |
| `shipments.scan` | Scan |
| `shipments.create` | Ship |

The Account tab is always visible after login. It is not controlled by `account.manage`.

Account-page actions map to capabilities:

| capability | Account page behavior |
| --- | --- |
| `account.manage` | Show account management actions |
| `account.members.manage` | Show member management actions |

This preserves logout, active account info, language, and settings access for users who cannot manage the account.

### Mobile Rules

Mobile must not use role or account type for tab visibility.

Do not add logic like:

```ts
role === "driver"
account_type === "logistics"
```

Use only:

```ts
capabilities["shipments.create"]
capabilities["shipments.scan"]
capabilities["shipments.track"]
```

Account tab visibility does not require a capability. Only management actions inside Account are gated by `account.manage` or `account.members.manage`.

### Mobile Loading Behavior

Capability loading must be distinct from denied access:

- `undefined` or loading capability state means show loading or skeleton UI.
- Loaded response with a missing capability key means `false`.
- Loaded response with `capability: false` means denied for that UI surface.

Mobile should not briefly render an empty tab shell while account context capabilities are still loading.

## Step-by-Step Execution Order

1. Backend: create `src/modules/capabilities/capabilities.service.js`.
2. Backend: implement `resolveCapabilities({ account, membership })` with all v1 keys defaulting to `false`.
3. Backend: encode the minimal account type and role matrix.
4. Backend: extend `GET /accounts/context/current` to include `data.capabilities`.
5. Backend: add tests for resolver output and account context response.
6. Backend: run focused account/capability tests.
7. Mobile: extend account context response typing with capabilities.
8. Mobile: load capabilities from account context after authenticated bootstrap.
9. Mobile: pass capabilities into `AppTabs`.
10. Mobile: show Track, Scan, and Ship tabs based only on capability values.
11. Mobile: add or update focused tab visibility tests.
12. Mobile: keep Account tab visible after login and gate only Account management actions by capability.
13. Manual validation: log in as logistics admin and confirm Track, Scan, Ship, Account are visible.
14. Manual validation: log in as logistics driver and confirm Track, Scan, and Account are visible, Ship is hidden.
15. Manual validation: log in as customer admin and confirm Track, Ship, Account are visible, Scan is hidden.

## Acceptance Criteria

- `GET /accounts/context/current` returns `data.capabilities`.
- The response still includes active `account` and active `membership`.
- The capability map includes all five v1 keys.
- Missing or unknown account/role combinations return all v1 keys as `false`.
- Different roles return different capability sets.
- Mobile Track, Scan, and Ship tabs are controlled by capabilities.
- Account tab remains visible after login.
- Account management actions are controlled by `account.manage`.
- Member management actions are controlled by `account.members.manage`.
- Logistics driver does not see the Ship tab.
- Customer admin does not see the Scan tab.
- Mobile tab visibility has no role-based or account-type-based checks.
- Mobile shows loading or skeleton UI while capabilities are loading.
- No new capability endpoints are added.
- No lifecycle authorization behavior changes.
- No portal changes.

## Risk And Edge Cases

### Missing Capabilities

Risk:

- Older API responses or failed context loading may omit `capabilities`.

Rule:

- Missing capability means `false`.

Mobile behavior:

- While capabilities are loading, show loading or skeleton UI.
- After capabilities are loaded, hide gated tabs or actions when the capability is missing.

### Backward Compatibility

Risk:

- Older mobile builds will ignore `data.capabilities`.

Rule:

- Adding `data.capabilities` is backward-compatible because it is additive.
- Do not remove or rename existing account context fields.
- Capability names are append-only by default.

### Incomplete Account Context

Risk:

- Account or membership is missing, inactive, or unknown.

Backend behavior:

- Existing account-context middleware should continue rejecting invalid context.
- Resolver should still safely return all `false` if called with incomplete inputs.

### Capability Versus Authorization

Risk:

- A visible tab may imply that every action inside it is allowed.

Rule:

- Capabilities allow the user to attempt a workflow.
- Backend authorization still enforces exact request, account, role, shipment status, holder, and lifecycle rules.

### Mobile Fallbacks

Risk:

- Client developers may reintroduce `role === "driver"` or `account_type === "logistics"` checks.

Rule:

- Mobile tab visibility must use only capabilities.
- No role or account type fallback is allowed for tabs.
