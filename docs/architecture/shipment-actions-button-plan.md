# Shipment Actions Button Plan

Date: May 3, 2026

Updated: May 4, 2026 - account custody action names and reliance rules clarified.

Scope: backend-derived shipment detail action availability and the portal action button. This plan introduces `next_action` only. It does not introduce `available_actions`.

## Goal

Show the correct next shipment action to the logged-in user on the Shipment Detail page without duplicating lifecycle authority in the frontend.

The portal renders what the backend says is currently actionable. The backend remains responsible for:

- account standing
- current-control / expected-receiver authority
- role checks
- current shipment state checks
- physical actor checks for driver actions
- holder snapshot construction
- action validity
- event recording
- confirmation state derivation

The frontend must not decide whether an event is `reported` or `confirmed`.

## Current System Context

The system already has these foundations:

- `POST /shipments/:id/events` records v3 shipment events.
- Backend derives `confirmation_state`.
- `POST /shipments/:id/events` is the lower-level event recording path. User-facing action endpoints must perform action-specific authority checks before delegating to it; standing-only event authority must not be treated as sufficient for `next_action` eligibility.
- Active account standing is based on:
  - `origin_account_id`
  - `current_account_id`
  - eligible account-backed `route_chain` hops
- `current_holder.account_id` is not account standing.
- Scanner action infrastructure exists conceptually through `resolveScannerAction`, but it currently returns `null`.
- Legacy lifecycle endpoints such as `/pickup-from-sender` were removed.
- Pickup `next_action` is the first implemented action surface. Route-chain actions must extend the same backend-derived model instead of adding frontend inference.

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

Reason: for each viewer, only one strict next action should be shown. The portal detail page is not an open action menu. Historical confirmations, if added later, must be modeled separately from `next_action`.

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

They are account-level actors. They may record operational truth for the active account when that account has the relevant current-control or expected-receiver authority, but they must not skip the lifecycle.

For the first action:

- Action key: `pickup`
- Label: `Record Pickup`
- Required input: `driver_user_id`
- UI input label: `Picked up by`

Admin/operations cannot record pickup without selecting the person who physically picked it up.

Admin/operations must not be given delivery or later lifecycle actions while the shipment is still at the pickup step.

For route-chain actions:

- admin/operations of the current/origin/active-hop account may record the next outbound movement when that account currently controls the shipment.
- admin/operations of the first pending hop may receive or accept the incoming account custody when that hop is the expected receiver.
- admin/operations of completed hops keep visibility/standing but do not keep current-control actions.
- admin/operations of local/off-platform `partner_id` records do not gain Shanoo account authority from that partner reference.

### Driver

Drivers are physical actors. They do not have to be pre-assigned by admin to become actors. A driver can receive `next_action` when the shipment state expects a driver as the next physical actor for the current controlling account, and the authenticated user has an active driver role in that account.

Driver action authority is state-derived and account-scoped:

- the authenticated driver is always the actor; clients cannot submit another `driver_user_id` for driver actions.
- the driver must belong to the account that currently has movement authority, such as the origin/current account or the active route-chain hop aligned with `current_account_id`.
- a driver of the next pending hop does not receive action authority merely because that account has route-chain standing.
- pending-hop driver standing is visibility/route participation only until the shipment reaches a state where that account is the current/active controlling account and the next physical movement expects a driver.

Examples:

- A driver of the origin/current account may perform pickup or outbound transfer when that account controls the next move and the movement expects a driver holder.
- A driver of `hop[0]` may perform the transfer from `hop[0]` to `hop[1]` when `hop[0]` is the active/current controlling account and the next move expects a driver.
- A driver of `hop[0]` may perform out-for-delivery or delivery flow when `hop[0]` is the active/current controlling account and delivery is the expected next physical move.
- A driver of pending `hop[1]` must not get the next action just because `hop[1]` is the expected receiving account.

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
- may allow state-derived driver action without admin assignment when the current movement expects a driver
- must be backend-controlled
- must be audited
- must not be silently treated as normal next-step behavior

## Route-Chain Next-Action Authority

Route-chain standing and route-chain action authority are separate.

Standing grants visibility and participation in the route history. It does not grant every next move.

The normal route-chain action authority rules are:

- origin/current account: may act when it controls the next movement.
- active route-chain hop: may act when aligned with `current_account_id` and the route state expects that hop to move the shipment onward.
- first pending route-chain hop: may receive or accept the incoming account custody as the expected receiver.
- completed route-chain hop: keeps standing, but does not keep current-control actions.
- cancelled route-chain hop: no standing and no action authority.
- local/off-platform `partner_id`: no Shanoo account standing and no account action authority.

Role-specific route-chain behavior:

- admin/operations are account-level actors for the current controlling account or expected receiving account.
- drivers are physical actors for the current controlling account when the state expects a driver; they are not generic account authorities.
- drivers of a pending receiving hop do not get `next_action` from pending-hop standing alone.

Account custody action keys use account language, not route-chain implementation language:

- `transfer_to_account`: the current controlling Shanoo account reports handoff to the next account-backed route participant.
- `receive_from_account`: the expected receiving Shanoo account confirms receipt from another Shanoo account.
- `transfer_to_partner`: future action for handoff to a local/off-platform partner.

Use `route_chain.hops` only when describing the data structure. Do not use `hop` in action keys. Do not use `dispatch` or `handover` as internal action keys for these account custody actions.

User-facing labels should be operational language:

- `transfer_to_account`: `Handover Shipment` or `Handover to {Account Name}`.
- `receive_from_account`: `Confirm Receipt`.
- `transfer_to_partner`: `Handover to Partner`.

A reported inbound account transfer may make the receiving account the `current_account_id` so that account can see and manage the shipment. That reported transfer is not the same as confirmed receipt. Admin/operations for the receiving account should see `receive_from_account` as the next administrative action before outward account-level movement. Driver physical actions are different: if a receiving-account driver is otherwise eligible for a physical next step, lack of a prior admin/operations receipt confirmation must not automatically block the driver. The driver action is its own physical custody claim and remains backend-authorized per action.

The underlying event command may still be `transferred`; action endpoint names should describe the business action and the backend should build the event payload.

`receive_from_account` must use route-chain-specific authority. Do not reuse older broad receive/claim helpers unless they have first been narrowed to the expected route receiver. In particular, no off-route operator/logistics account may claim receive authority merely because it is an operator/logistics account.

`POST /shipments/:id/events` remains the event recording primitive, but it is not the product authority model for action buttons. Action endpoints must enforce their own current-control / expected-receiver / driver-actor predicates before calling the event recording path.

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

1. `transfer_to_account` for the current controlling account reporting handoff to the next account-backed route participant.
2. `receive_from_account` for the expected receiving account confirming receipt.
3. `transfer_to_partner` for handoff to a local/off-platform partner.
4. `out-for-delivery`.
5. `deliver`.

Each action must define:

- actor eligibility
- required inputs
- current state/holder requirements
- whether the action may delegate to `POST /shipments/:id/events` after stricter action authority passes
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
- No direct portal/mobile use of `POST /shipments/:id/events` as a substitute for action endpoints.
- No route-chain receive implementation based on broad off-route operator/logistics claim behavior.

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
- driver next action does not require admin assignment when the current state expects a driver actor
- driver of a pending route-chain hop does not receive next action from standing alone
- admin/operations of the expected pending hop can receive/accept incoming account custody
- completed route-chain hop retains standing but receives no current-control next action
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
