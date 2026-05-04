# Shipment Actions Button Plan

Date: May 3, 2026

Scope: backend-derived shipment detail action availability and the portal action button. This plan introduces `next_action` only. It does not introduce `available_actions`.

## Goal

Show the correct next shipment action to the logged-in user on the Shipment Detail page without duplicating lifecycle authority in the frontend.

The portal renders what the backend says is currently actionable. The backend remains responsible for:

- account standing
- role checks
- current shipment state checks
- holder snapshot construction
- action validity
- event recording
- confirmation state derivation

The frontend must not decide whether an event is `reported` or `confirmed`.

## Current System Context

The system already has these foundations:

- `POST /shipments/:id/events` records v3 shipment events.
- Backend derives `confirmation_state`.
- Active account standing is based on:
  - `origin_account_id`
  - `current_account_id`
  - eligible account-backed `route_chain` hops
- `current_holder.account_id` is not account standing.
- Scanner action infrastructure exists conceptually through `resolveScannerAction`, but it currently returns `null`.
- Legacy lifecycle endpoints such as `/pickup-from-sender` were removed.
- `resolvePickupFromSenderActionEligibility` and `hasActiveDriverRoleInAccount` exist as useful pickup-action foundations, but they are not currently wired into active action responses.

## Design Decision

Add a single backend-derived field to the account-scoped shipment detail response:

```json
{
  "next_action": null
}
```

or:

```json
{
  "next_action": {
    "key": "pickup",
    "label": "Record Pickup",
    "endpoint": "/shipments/123/actions/pickup",
    "method": "POST",
    "requires": [
      {
        "key": "driver_user_id",
        "type": "driver_select",
        "label": "Picked up by",
        "required": true
      }
    ]
  }
}
```

Do not add `available_actions` yet.

Reason: for admin/operations portal workflows, only one strict next action should be shown. The portal detail page is not an open action menu.

## Endpoint Naming

Use business action names only.

Allowed pattern:

```text
POST /shipments/:id/actions/pickup
```

Do not use endpoint names such as:

```text
/report-pickup
/confirm-pickup
```

The backend may record the resulting event as `reported` or `confirmed`, but the route name describes the business action, not the trust level.

## Actor Model

### Admin / Operations

Admin and operations users are strict sequential actors in the portal.

They may record operational truth, but they must not skip the lifecycle.

For the first action:

- Action key: `pickup`
- Label: `Record Pickup`
- Required input: `driver_user_id`
- UI input label: `Picked up by`

Admin/operations cannot record pickup without selecting the person who physically picked it up.

Admin/operations must not be given delivery or later lifecycle actions while the shipment is still at the pickup step.

### Driver

Drivers are physical actors.

For pickup:

- Action key: `pickup`
- Label: `Confirm Pickup`
- Required input: none
- Backend uses authenticated `user.user_id`

The backend may derive `confirmed` when the authenticated user matches the driver holder.

Future driver/scanner/mobile flows may be more physically lenient than the admin portal, but that must be explicit and backend-controlled. Catch-up behavior is not part of this first implementation.

## Strict vs Lenient Rule

Admin/operations portal detail:

- strict `next_action`
- no skipping
- no delivery from `created`
- no arbitrary action list

Driver/scanner/mobile later:

- may support explicit catch-up actions
- must be backend-controlled
- must be audited
- must not be silently treated as normal next-step behavior

## Pickup Action V1

### Backend Detail Response

For eligible admin/operations:

```json
{
  "next_action": {
    "key": "pickup",
    "label": "Record Pickup",
    "endpoint": "/shipments/123/actions/pickup",
    "method": "POST",
    "requires": [
      {
        "key": "driver_user_id",
        "type": "driver_select",
        "label": "Picked up by",
        "required": true
      }
    ]
  }
}
```

For eligible driver:

```json
{
  "next_action": {
    "key": "pickup",
    "label": "Confirm Pickup",
    "endpoint": "/shipments/123/actions/pickup",
    "method": "POST",
    "requires": []
  }
}
```

For no available action:

```json
{
  "next_action": null
}
```

### Pickup Submit Endpoint

```text
POST /shipments/:id/actions/pickup
```

Admin/operations request body:

```json
{
  "driver_user_id": "..."
}
```

Driver request body:

```json
{}
```

### Backend Responsibilities

The pickup endpoint must:

1. Load the shipment.
2. Require active account context.
3. Require standing through `origin_account_id`, `current_account_id`, or eligible account-backed `route_chain` hops.
4. Resolve the controlling account using existing pickup custody rules where applicable.
5. Validate pickup is the correct current action.
6. For admin/operations:
   - require `driver_user_id`
   - validate selected driver belongs to the controlling account
   - validate selected driver is active and not deleted
7. For driver:
   - use authenticated `user.user_id`
   - validate the user has an active driver role in the controlling account
8. Build the event payload server-side.
9. Call the existing event recording path.
10. Let backend confirmation derivation decide `reported` vs `confirmed`.
11. Return a result that lets the portal refetch or update the detail page.

The portal must not construct raw `from_holder` or `to_holder` event snapshots.

## Action Resolver

Add a resolver such as:

```text
resolveShipmentNextAction({
  shipment,
  account,
  user,
  userRoles,
  activeMembership,
  surface
})
```

For v1, this resolver only returns pickup or null.

It should reuse existing concepts where possible:

- account standing
- `hasActiveDriverRoleInAccount`
- pickup controlling-account logic
- event command validation/recording
- backend confirmation derivation

## Portal Behavior

Shipment Detail should render a right-side card:

- title: Available Action
- if `next_action` exists, render it
- if `next_action` is null, show a translated no-action state

For admin/operations pickup:

- show driver select labeled `Picked up by`
- require selection before submit
- submit to `next_action.endpoint`
- refetch shipment detail on success

For driver pickup:

- show `Confirm Pickup`
- no driver selector

Portal must not:

- infer next action from status
- infer authority from role/account type
- decide reported vs confirmed
- build event holder snapshots
- expose internal ids in UI
- show multiple actions in v1

## Future Actions

Future actions depend on routing truth. Do not add post-pickup actions until create-time routing clearly distinguishes real Shanoo account route-chain hops (`route_chain`) from local/off-platform partners (`partner_id`). See [shipment-routing-plan.md](shipment-routing-plan.md).

Future actions should be added one at a time:

1. `receive-at-location`
2. `handover`
3. `out-for-delivery`
4. `deliver`

Each action must define:

- actor eligibility
- required inputs
- current state/holder requirements
- server-side event payload construction
- confirmation derivation behavior
- portal UI requirements

Do not introduce broad `available_actions` until there is a real product need for multiple simultaneous actions.

## Non-Goals

- No `available_actions` in v1.
- No full action matrix.
- No delivery catch-up in v1.
- No scanner action revival in v1.
- No legacy lifecycle endpoint revival.
- No frontend authority engine.
- No raw holder/account/user/location ids in UI.
- No assignment flow.
- No label generation.
- No package table changes.

## Tests

### Backend

Add tests for:

- admin/operations sees `Record Pickup` when pickup is the next valid action
- admin/operations does not see later actions from `created`
- admin/operations pickup requires `driver_user_id`
- selected driver must belong to controlling account
- selected driver must be active and not deleted
- driver sees `Confirm Pickup` when eligible
- driver pickup uses authenticated user
- non-standing account gets no action and cannot submit pickup
- `current_holder.account_id` alone does not grant action
- pickup endpoint calls existing event recording path
- backend derives confirmation state

### Portal

Add tests for:

- action card renders `next_action`
- no-action state renders when `next_action` is null
- admin/operations pickup renders `Picked up by` selector
- submit disabled until required input is filled
- submit posts to backend endpoint
- detail refetches after success
- error state renders on failure
- driver pickup renders without driver selector
- no reported/confirmed logic exists in frontend
- no raw internal ids render

## Implementation Phases

### Phase 1: Backend Contract

- Add `next_action` to shipment detail response.
- Implement pickup-only action resolver.
- Add `POST /shipments/:id/actions/pickup`.
- Add backend tests.

### Phase 2: Portal UI

- Render right-side action card.
- Support pickup action only.
- Add driver select for admin/operations.
- Submit and refetch.
- Add portal tests.

### Phase 3: Routing-Aware Next Actions

- Resume post-pickup actions only after the routing plan is implemented.
- For shipments routed to a real Shanoo account partner, derive next actions from `route_chain`, `current_account_id`, and any concrete `pickup_location_id`.
- For shipments routed to a local/off-platform partner, derive only actions the current Shanoo account can report, such as reported external transfer/delivery to `partner_id`.
- Do not allow local `partner_id` to grant account standing or confirmation rights.
- Do not require a concrete pickup location when the selected local partner itself is the pickup/delivery party.

These phases may ship in one PR if kept focused, but they should be reviewed independently.
