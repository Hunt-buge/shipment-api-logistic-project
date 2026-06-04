# Own-Network Logistics Happy-Path Audit

> **Historical note.** This document is source material. For current shipment lifecycle truth, use [`shipment-lifecycle-architecture.md`](../../architecture/shipment-lifecycle-architecture.md); code and tests remain authoritative.

Date: 2026-05-05

> **Superseded status note (2026-05-06).** This audit captured the
> pre-implementation state. It is retained as historical audit context,
> but the blocker statements below are no longer current. The Own-Network
> slices now implement `confirm_delivery`, `confirm_collection`,
> `transfer_to_location`, pickup-location transfer close-out to
> `ready_for_pickup`, and driver scanner support for pickup,
> `transfer_to_location`, and `confirm_delivery`.
>
> Current transfer-to-location contract: clients submit `{}`; any field,
> including `location_id`, is rejected. The receiving location is derived
> server-side from `shipment.pickup_location_id`. Membership
> `default_location_id` remains actor authority for admin/ops
> confirmation, not a client-selected shipment target. Read historical
> phrases such as "BLOCKED", "MISSING", "pickup-only scanner", and
> transfer body `{ location_id }` below as pre-slice findings only.

Scope: Read-only audit of the logistics own-network happy path in
`shanoo-api`. Verifies whether a logistics company can create and handle
its own shipments through its own locations and drivers under the
existing v3 shipment lifecycle / event / projection / holder /
next_action architecture.

This is a verification exercise, not a design exercise. No code, tests,
or other docs were modified to produce it. Findings are grouped:
executive verdict → happy-path trace → decision matrices → per-question
answers → gaps & risks → test gap map → recommended next builder slice.

## 1. Executive Verdict

**Status: BLOCKED on the final step.**

The architecture supports an own-network happy path from creation
through `out_for_delivery`, but **there is no client action endpoint
that lets a logistics account record a `delivered` event for its own
shipment when it is also `current_account_id`**. After
`performDispatchToDriverAction` (`src/modules/shipments/shipments.service.js`
around line 3312), `resolveShipmentNextAction` returns `null` for every
role, and every escape hatch is intentionally walled off:

- `report_delivered` requires `accountId !== current_account_id`
  (`src/modules/shipments/shipments.service.js:2372`). In own-network
  the active account _is_ current.
- `POST /shipments/:id/events` is gated to
  `requireAccountTypes(['operator'])`
  (`src/modules/shipments/shipments.routes.js:121`). Logistics cannot
  use it.

This is anticipated and documented in
`docs/architecture/report-delivered-action-plan.md` §9: _"Customer/origin-only flows without route_chain hops never trigger `report_delivered` … They retain the operator-admin `/events` escape hatch."_ The deferred slice it points to is `confirm_delivery` (the explicit non-goal in §10 of the same plan).

A second, less critical gap: **own-location custody
(drop-at-own-warehouse)** has no client action either — backend
supports `to_holder = { holder_type: 'location', location_id }` and
confirmation derivation is correct
(`src/modules/shipments/shipments.service.js:3633-3648`), but only
`POST /events` (operator-admin) emits it.

Everything else on the happy path — create, pickup, dispatch,
projection, next_action cascade for in-flight states, scanner pickup,
authorization gates, default-location derivation — already works
against the existing architecture. The fix is one new action surface
inside the existing v3 framework, not a new framework.

## 2. Happy-Path Trace

| #   | Actor                              | Endpoint                               | Request shape                                                                  | Expected event                                           | Expected confirmation_state                       | Expected projection                                                                                                            | Expected next_action after                                                                                                                  | Implementation status                   |
| --- | ---------------------------------- | -------------------------------------- | ------------------------------------------------------------------------------ | -------------------------------------------------------- | ------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------- |
| 1   | A admin/ops creates                | `POST /shipments`                      | full create body, `from_city_id` omitted, `route_chain` empty, no `partner_id` | `created` (`confirmed`, set explicitly at create)        | `confirmed`                                       | `current_status='created'`, `current_holder={account, A}`, `current_account_id=A`, `route_chain.hops=[]`                       | **A admin/ops:** `pickup` (Record Pickup, requires `driver_user_id`). **A driver:** `pickup` (Confirm Pickup, no body).                     | Works                                   |
| 2   | A admin/ops or A driver picks up   | `POST /:id/actions/pickup`             | admin/ops: `{driver_user_id}`; driver: `{}`                                    | `picked_up`                                              | admin/ops → `reported`; driver-self → `confirmed` | `current_status='in_transit'`, `current_holder={driver, user_id}`. `current_account_id` unchanged (driver to_holder ≠ account) | **A admin/ops:** `dispatch_to_driver` (Dispatch to Driver, requires `driver_user_id`). **A driver:** `dispatch_to_driver` (Start Delivery). | Works                                   |
| 3   | A admin/ops or A driver dispatches | `POST /:id/actions/dispatch-to-driver` | admin/ops: `{driver_user_id}`; driver: `{}`                                    | `out_for_delivery`                                       | admin/ops → `reported`; driver-self → `confirmed` | `current_status='out_for_delivery'`, `current_holder={driver, user_id}`. `route_chain` untouched.                              | **`null` for everyone.**                                                                                                                    | Works (but next step has nowhere to go) |
| 4   | A admin/ops or driver delivers     | **MISSING**                            | n/a                                                                            | `delivered` (would derive `reported` per Phase 2A1 rule) | `reported`                                        | should yield `current_status='delivered'`, `current_holder={recipient}`                                                        | n/a                                                                                                                                         | **BLOCKER** — no client endpoint        |

### 2a. Optional own-location pause (in_transit, before dispatch)

| #   | Actor                                           | Endpoint    | Expected event                                         | Notes                                                                                                                                                                                                                              | Status                                                                             |
| --- | ----------------------------------------------- | ----------- | ------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------- |
| 2.5 | A admin/ops or driver drops at A-owned location | **MISSING** | `transferred` with `to_holder={location, location_id}` | Backend `deriveConfirmationState` would correctly emit `confirmed` if `location.account_id === A` (`shipments.service.js:3633-3648`). Projection's `applyTransferred` keeps `current_account_id` (location holder is non-account). | No client endpoint; only `POST /events` writes this and that's gated to `operator` |

## 3. Decision Matrices

### 3.1 Reported vs Confirmed (existing `deriveConfirmationState`)

`deriveConfirmationState` (`src/modules/shipments/shipments.service.js:3655`)
is event-type + receiving-side-anchor based, not actor-role based.

| Event              | to_holder                  | Admin actor                                      | Operations actor | Driver actor                                   | Location-holder target |
| ------------------ | -------------------------- | ------------------------------------------------ | ---------------- | ---------------------------------------------- | ---------------------- |
| `created`          | account=A                  | confirmed (set explicitly at create)             | confirmed        | n/a                                            | n/a                    |
| `picked_up`        | driver D                   | reported (admin ≠ driver D)                      | reported         | confirmed iff `user.user_id === D`             | n/a                    |
| `transferred`      | location L (A-owned)       | confirmed (server resolves `L.account_id === A`) | confirmed        | reported (driver path doesn't anchor location) | n/a                    |
| `transferred`      | account A (self / receive) | confirmed (active = to_holder.account_id)        | confirmed        | n/a                                            | n/a                    |
| `out_for_delivery` | driver D                   | reported                                         | reported         | confirmed iff `user.user_id === D`             | n/a                    |
| `delivered`        | recipient                  | reported (Phase 2A rule, unconditional)          | reported         | reported                                       | n/a                    |

This matches product intent. **No mismatch with code.** The only nuance
is that admin/operations dropping at an A-owned location DO derive
`confirmed` because location ownership resolves server-side
(`shipments.service.js:3636-3644`) — that's the "current Shanoo account
is the receiving side via location" rule.

### 3.2 next_action by Role × State (own-network, no hops, no partner)

Cascade order (`shipments.service.js:2141-2180`):
pickup → receive_from_account → report_handover → report_delivered →
transfer_to_account → transfer_to_partner → dispatch_to_driver.

| current_status     | current_holder            | A admin / ops                                  | A driver                                                   | Why other actions are excluded                                                                                                                                                                                 |
| ------------------ | ------------------------- | ---------------------------------------------- | ---------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `created`          | account=A                 | `pickup` (Record Pickup)                       | `pickup` (Confirm Pickup, only if active driver role on A) | every other predicate requires `in_transit` / `delivered` / `ready_for_pickup`                                                                                                                                 |
| `in_transit`       | driver=A's driver         | `dispatch_to_driver` (requires driver_user_id) | `dispatch_to_driver` (Start Delivery, no body)             | receive: needs hops Path-A or Path-B; report\_\*: needs `accountId !== current_account_id` and accepted-custody-history shape; transfer_to_account: needs pending hop; transfer_to_partner: needs `partner_id` |
| `out_for_delivery` | driver                    | **null**                                       | **null**                                                   | every predicate excludes `out_for_delivery`                                                                                                                                                                    |
| `delivered`        | (recipient, hypothetical) | null                                           | null                                                       | terminal                                                                                                                                                                                                       |

**Confirmed:** cascade order does NOT surface `report_handover` /
`report_delivered` / `transfer_to_account` during own-network — all are
gated on `getExpectedRouteReceiverAccountId !== null` or
accepted-custody-history of an account that handed off. None of those
hold in own-network. This is correct behavior, but it leaves the
`out_for_delivery` slot empty.

### 3.3 Scanner Result by Role × State (own-network)

`resolveScannerAction` (`src/modules/shipments/shipments.service.js:2044`)
only handles `pickup` and only for drivers. Admin/ops always fall back
to `result_type: 'shipment_view'`.

| Status             | A driver (active driver role on A)         | A admin / ops | A unrelated driver |
| ------------------ | ------------------------------------------ | ------------- | ------------------ |
| `created`          | action envelope: `pickup` (Confirm Pickup) | shipment_view | shipment_view      |
| `in_transit`       | shipment_view                              | shipment_view | shipment_view      |
| `out_for_delivery` | shipment_view                              | shipment_view | shipment_view      |
| `delivered`        | shipment_view                              | shipment_view | shipment_view      |

**Matches product intent for pickup** (driver scanner preflight). Other
scanner action support is deferred — `SCANNER_ACTION_LABEL_KEYS = {}`
(`src/modules/shipments/shipments.controller.js:512`). Not a blocker
for this audit but a documented gap if scanner-driven dispatch/deliver
is ever needed.

### 3.4 Authorization Matrix (own-network endpoints)

| Endpoint                                       | Route role gate                                         | Service authority predicate                                                                                                                                                          | Standing predicate                                                           | Wrong account/role/driver/location → expected error/status                                                                                                                                                                                                                                                                         |
| ---------------------------------------------- | ------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `POST /shipments`                              | admin/operations (`shipments.routes.js:41`)             | logistics origin ⇒ derive from `activeMembership.default_location_id`; rejects mismatched explicit `from_city_id`.                                                                   | n/a (creating)                                                               | wrong account: `shipment_logistics_origin_account_mismatch` 400; missing default location: `member_default_location_required` 400; cross-account default-location: `member_default_location_account_mismatch` 400                                                                                                                  |
| `POST /:id/actions/pickup`                     | admin/operations/driver (`shipments.routes.js:148`)     | `resolvePickupFromSenderControllingAccount` ⇒ active = current_holder.account_id (default rule for own-network)                                                                      | `hasAccountStanding` (origin/current/non-cancelled hop)                      | wrong account: `shipment_event_no_standing` 403; wrong role (e.g. customer): 403 at gate; admin missing `driver_user_id`: `shipment_pickup_driver_user_id_required` 400; admin's chosen driver not active driver in A: `shipment_pickup_driver_invalid` 400; driver with no active role in A: `shipment_pickup_driver_invalid` 400 |
| `POST /:id/actions/dispatch-to-driver`         | admin/operations/driver (`shipments.routes.js:320`)     | `isDispatchToDriverEligibleAdmin/Driver`: current-control + non-collection + (admin only) own-active-hop-must-have-received_at                                                       | `hasAccountStanding`                                                         | wrong role: `shipment_dispatch_to_driver_role_invalid` 403; admin missing `driver_user_id`: 400; driver-trying-to-dispatch-other: `shipment_dispatch_driver_invalid` 400; non-current account: `shipment_dispatch_to_driver_not_eligible` 400                                                                                      |
| `POST /:id/events` (admin escape)              | **operator-admin only** (`shipments.routes.js:121-122`) | `recordShipmentEvent` validates command shape and standing                                                                                                                           | `hasAccountStanding`                                                         | logistics admin: 403 at gate (cannot use); wrong holder shape: typed validator errors                                                                                                                                                                                                                                              |
| `POST /:id/actions/receive-from-account`       | admin/operations                                        | `isReceiveFromAccountEligible` (Path A or B)                                                                                                                                         | standing                                                                     | own-network without hops: never eligible (Path A needs active hop, Path B needs first pending hop). Returns `shipment_receive_from_account_not_expected_receiver`                                                                                                                                                                  |
| `POST /:id/actions/report-delivered`           | admin/operations                                        | `isReportDeliveredEligible` requires `accountId !== current_account_id` AND `hasAcceptedCustodyHistory` AND no pending downstream hop AND status in `{in_transit, ready_for_pickup}` | standing                                                                     | own-network: A _is_ current_account_id ⇒ `shipment_report_delivered_not_eligible` 400                                                                                                                                                                                                                                              |
| `POST /:id/actions/transfer-to-partner`        | admin/operations/driver                                 | `isTransferToPartnerEligible` requires `partner_id` set AND empty hops AND `current_holder=driver`                                                                                   | standing                                                                     | own-network without partner_id: `shipment_transfer_to_partner_not_eligible` 400                                                                                                                                                                                                                                                    |
| `GET /:id/view`                                | admin/operations/driver (`shipments.routes.js:392`)     | `isShipmentDetailContextVisible` ⇒ `hasShipmentStanding` only (current_holder.account_id is NOT visibility for detail view)                                                          | standing                                                                     | non-standing: 404                                                                                                                                                                                                                                                                                                                  |
| `GET /by-tracking/:tracking_id/scanner-result` | admin/operations/driver                                 | scanner returns action only for eligible driver, else `shipment_view`                                                                                                                | scanner has its own `hasAccountStanding` check (`shipments.service.js:2058`) | mismatched account/role: shipment_view fallback (not error)                                                                                                                                                                                                                                                                        |

## 4. Audit Q&A

### Q1 — Create-time own-logistics state

For `POST /shipments` from logistics A admin/ops with no `from_city_id`,
no `route_chain`, no `partner_id`
(`src/modules/shipments/shipments.service.js:263-324`):

- `origin_account_id` = A
- `current_account_id` = A (defaulted from origin if payload omits —
  explicit comment at `shipments.service.js:303-313`)
- `fulfillment_type` = `network` (logistics is forced; mismatch rejects
  with `shipment_logistics_fulfillment_type_must_be_network`)
- `from_city_id` = derived from
  `activeMembership.default_location_id.destination_id`
- `current_status` = `created` (explicitly set at
  `shipments.service.js:781`, not via projection)
- `current_holder` = `{ holder_type: 'account', account_id: A,
acquired_at: createdAt }` (`shipments.service.js:592`)
- `route_chain` = `{ hops: [] }`
- `partner_id` = `null`
- Initial event = sequence_no=1, `created`, `from_holder=null`,
  `to_holder={account, A, acquired_at}`, `confirmation_state='confirmed'`
  (`shipments.service.js:802-815`)

Default-location derivation only feeds `from_city_id`; nothing in the
create path treats it as a shipment-level location field. **No code
path introduces `from_location_id`** (confirmed by Slice 2 grep,
`docs/architecture/default-location/slice-2-completed-work.md` §9).

### Q2 — Default location dependency

Reader: only `resolveActiveMemberDefaultLocationDestinationId`
(`shipments.service.js:167`) reads
`activeMembership.default_location_id.destination_id`. Tolerant of
populated docs / raw strings / Mongoose `ObjectId` via
`isRawObjectIdLike` (`shipments.service.js:142`).

Tests cover: missing membership; no `default_location_id`; inactive
location; cross-account location; missing destination; inactive
destination; non-city destination; raw-string fallback; raw `ObjectId`
fallback at both layers — see _"Slice 2 default-location derive/match"_
block in `tests/shipments.create.routing.service.test.js:759-1080`.

A membership default-location change after shipment creation **cannot**
affect in-flight shipments because `from_city_id` is persisted on the
shipment doc and is `immutable: true`
(`src/modules/shipments/shipments.model.js:283`).

### Q3 — Own-location custody

- **Representable in storage:** Yes. `currentHolderSchema` and
  `holderSnapshotSchema` both allow `holder_type: 'location'` with
  `location_id` ref (`shipments.model.js:71-83`,
  `shipment_events.model.js:31-35`). Phase 2A holder validation
  accepts `{ holder_type: 'location', location_id }` and rejects
  unrelated refs (`shipments.validation.js:507-552`).
- **Confirmation:** `activeActorIsReceivingSide` resolves
  `location.account_id` server-side and emits `confirmed` iff it
  matches active account (`shipments.service.js:3633-3648`).
  Client-supplied `account_id` on a location holder is forbidden by
  the trust boundary (`shipments.validation.js:540-549`,
  `shipments.service.js:3527-3536`).
- **Projection:** `applyTransferred` calls
  `applyAccountResponsibility(next, prev, event)`, which only touches
  `current_account_id` for `account` to_holders
  (`shipment_events.projection.js:122-127`). Location to_holder
  advances `current_holder` but leaves `current_account_id` alone —
  correct.
- **Action surface:** **None.** No `transfer-to-location` action
  endpoint exists in `shipments.routes.js`. Only `POST /:id/events`
  (operator-admin only) can emit a location-targeted `transferred`
  event.

### Q4 — Driver custody

- Admin/ops dispatch to driver: `performDispatchToDriverAction`
  (`shipments.service.js:3312`) requires `driver_user_id` body field;
  verifies `userRolesRepository.findUserRole({ user_id, account_id:
controllingAccountId, role: 'driver' })`.
- Driver acts as self: drivers may self-dispatch and self-pickup;
  payload's `driver_user_id` must equal authenticated user (or be
  omitted) (`shipments.service.js:3373-3385`).
- Confirmation: driver-self → `confirmed` (matches
  `to_holder.user_id`); admin/ops dispatch → `reported`
  (`shipments.service.js:3601-3608`).
- Driver active membership validated through `findUserRole` (which
  already requires `is_active=true` and `is_deleted!=true` per
  `src/modules/user_roles/user_roles.repository.js:27-35`) and
  `hasActiveDriverRoleInAccount` (`shipments.service.js:1965-1992`).

### Q5 — Admin/operations behavior (own-network)

Available actions: `pickup` (created), `dispatch-to-driver`
(in_transit). **None** in `out_for_delivery`.

Actions requiring explicit `driver_user_id` for admin/ops: `pickup`,
`dispatch-to-driver`. Drivers acting as self omit it.

Reported vs confirmed for admin/ops: every event recorded by admin/ops
in own-network is `reported` because admin/ops never anchors a
`confirmed` derivation:

- `picked_up` → driver to_holder, admin user ≠ driver user → reported
- `out_for_delivery` → driver to_holder, admin user ≠ driver user →
  reported

The only confirmable own-network admin/ops shape today is dropping the
parcel at a location they own — but that has no client action. The
created event is `confirmed` (set at create time, not via
deriveConfirmationState).

### Q6 — Reported vs confirmed flow vs `deriveConfirmationState`

For each happy-path event:

| Event                                  | Admin/Ops actor                               | Driver actor (self)                         | Code matches intent?                                                                                          |
| -------------------------------------- | --------------------------------------------- | ------------------------------------------- | ------------------------------------------------------------------------------------------------------------- |
| `created` (server-side at create)      | `confirmed` (constant)                        | n/a                                         | yes                                                                                                           |
| `picked_up` to driver D                | `reported`                                    | `confirmed` iff user=D                      | yes                                                                                                           |
| `transferred` to location L owned by A | `confirmed` (server resolves)                 | `reported` (driver doesn't anchor location) | yes — driver path is intentional per `docs/architecture/shipment-lifecycle-v3-event-recording-contract.md` §5 |
| `transferred` self-account (receive)   | `confirmed` (active acct = to_holder.account) | n/a (drivers don't take this path in V1)    | yes                                                                                                           |
| `out_for_delivery` to driver D         | `reported`                                    | `confirmed` iff user=D                      | yes                                                                                                           |
| `delivered` to recipient               | `reported` (always, Phase 2A)                 | `reported` (always)                         | yes — recipient-side auth deferred                                                                            |

**No mismatch between code and product intent.** The only thing missing
is an entry point so a logistics actor can submit the `delivered` event
in the first place.

### Q7 — Projection behavior

After each happy-path event
(`src/modules/shipments/shipment_events.projection.js`):

| Event                                   | current_status                                                                                                     | current_holder | current_account_id             | last_event_at              | route_chain                                                            |
| --------------------------------------- | ------------------------------------------------------------------------------------------------------------------ | -------------- | ------------------------------ | -------------------------- | ---------------------------------------------------------------------- |
| `created`                               | preserved from create-time baseline (typically 'created')                                                          | from to_holder | preserved from baseline        | preserved (null at create) | unchanged                                                              |
| `picked_up`                             | `in_transit`                                                                                                       | new driver     | unchanged (driver not account) | event.created_at           | unchanged                                                              |
| `transferred` to location               | `in_transit` (preserved if already last-mile/delivered)                                                            | location       | unchanged                      | event.created_at           | unchanged                                                              |
| `transferred` to account (receive self) | preserved if in `{out_for_delivery, delivered}`; else `in_transit`; pickup_location final-hop → `ready_for_pickup` | new account    | new account.account_id         | event.created_at           | hop received_at via `afterProjectionWrite` (action-orchestrator owned) |
| `out_for_delivery`                      | `out_for_delivery`                                                                                                 | new driver     | unchanged                      | event.created_at           | unchanged                                                              |
| `delivered`                             | `delivered`                                                                                                        | recipient      | unchanged                      | event.created_at           | unchanged                                                              |

Both `reported` and `confirmed` events advance projection
(`shipment_events.projection.js:63`).
`rejected`/`corrected`/`disputed` are ignored. This is documented
intent — the matrix doc explicitly says reported events "may advance
operational truth"
(`docs/architecture/shipment-lifecycle-v3-projection-matrix.md` §4).
No change needed.

### Q8 — next_action behavior

See §3.2 above. The own-network path **lacks a next_action for
`out_for_delivery`** — this is the blocker.

Cascade order does not accidentally surface `report_handover` /
`report_delivered` / `transfer_to_account` for own-network because each
predicate has either a `getExpectedRouteReceiverAccountId !== null`
requirement (kills handover/transfer for empty hops) or `accountId !==
current_account_id` (kills report\_\* for own-account). Verified by
`tests/shipments.actions.account-custody.service.test.js:236-256` ("no
pending account receiver does not surface any account-custody / report
action").

### Q9 — Scanner / result behavior

See §3.3 above. Scanner only emits a pickup descriptor. Action support
beyond pickup is deferred — `SCANNER_ACTION_LABEL_KEYS = {}`
(`shipments.controller.js:512`). Matches product intent for V1
(scanner is currently driver-only and pickup-only).

### Q10 — Authorization boundaries

See §3.4 above. All boundaries match the architecture:

- Route gates use `requireAccountRoles`
  (`src/middleware/requireAccountRoles.js`).
- Standing comes from `hasShipmentStanding` (origin / current /
  non-cancelled hop). `current_holder.account_id` does NOT grant
  detail-view standing (`shipments.controller.js:611-637` shows the
  by-tracking branch deliberately allows it; the detail-view branch at
  `shipments.controller.js:982-988` does not).
- Each action additionally enforces an action-specific predicate
  (eligibility) before delegating to `recordShipmentEvent`.

### Q11 — Existing test coverage map (own-network happy path)

| Step                      | Service test(s)                                                                                   | Endpoint test(s)                                                   |
| ------------------------- | ------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------ |
| Create (logistics origin) | `tests/shipments.create.routing.service.test.js:478-557, 759-1080`                                | `tests/shipments.create.endpoint-spec.test.js:297-340, 384-443`    |
| Pickup                    | `tests/shipments.actions.pickup.service.test.js:62-345, 345-598`                                  | `tests/shipments.actions.pickup.endpoint-spec.test.js`             |
| Dispatch to driver        | `tests/shipments.actions.dispatch-to-driver.service.test.js:88-740`                               | `tests/shipments.actions.dispatch-to-driver.endpoint-spec.test.js` |
| Projection per event      | `tests/shipments.projection.test.js:64-1180` (full lifecycle test at line 721)                    | n/a                                                                |
| next_action cascade       | `tests/shipments.actions.account-custody.service.test.js:74-313` and dispatch suite cascade tests | `tests/shipments.detail-view.next-action.integration.test.js`      |
| Scanner pickup            | `tests/shipments.scanner-result.pickup.test.js`                                                   | same                                                               |
| Standing helpers          | `tests/shipments.standing.helper.test.js`                                                         | n/a                                                                |

What's covered:

- Logistics-origin create with empty hops + no partner_id is allowed
  and persists `current_account_id = origin`
  (`tests/shipments.create.routing.service.test.js:502-558`).
- Logistics A post-pickup with B pending hop returns
  `transfer_to_account` (verifies cascade for the _multi-hop_ case) at
  `tests/shipments.create.routing.service.test.js:560-619`.
- Driver scanner pickup eligibility
  (`tests/shipments.scanner-result.pickup.test.js:147-247`).
- Dispatch covers the `in_transit` slot for the own-network shape via
  the cascade
  (`tests/shipments.actions.dispatch-to-driver.service.test.js:88-310`
  — tests use a logistics own-network shape with empty hops).

What is **not** covered (gap list in §5):

- End-to-end own-network walk: create → pickup → dispatch → delivered.
  No single test or suite walks all four steps. The closest is
  `tests/shipments.projection.test.js`'s "walks created → picked_up →
  transferred → out_for_delivery → delivered" (line 721) — but that's
  at the pure projection level, not the action orchestrator level, and
  it uses `transferred` (with manually constructed events) instead of
  the dispatch action.
- A test that asserts `next_action === null` after `dispatch_to_driver`
  on an own-network shipment — implicit in the cascade tests but not
  pinned as the "this is the gap" assertion.
- Detail view + next_action integration for an own-network logistics A
  admin in `out_for_delivery` (the integration suite covers
  `out_for_delivery` only via the dispatch state, not the post-dispatch
  state).
- Scanner action behavior for `in_transit` and `out_for_delivery`
  (deferred — scanner only handles pickup).
- An own-location custody integration test (`transferred` to A-owned
  location). Backend confirmation derivation HAS unit-level tests for
  location holders inside event-recording suites, but no own-network
  action flow end-to-end.

## 5. Gaps and Risks

### 5.1 Blockers

1. **No `delivered` action surface for own-network finals.**
   - Evidence: `resolveShipmentNextAction` returns null in
     `out_for_delivery`; `report_delivered` excludes A=current_account_id
     at `shipments.service.js:2372`; `POST /events` is
     `requireAccountTypes(['operator'])` at `shipments.routes.js:121`.
   - Doc evidence: `docs/architecture/report-delivered-action-plan.md`
     §9 explicitly leaves "customer/origin-only flows without
     route_chain hops" without a client surface and points to deferred
     `confirm_delivery`.
   - Architectural fit: this can be solved inside the existing v3
     framework by adding `POST /:id/actions/confirm-delivery` (or
     `deliver-to-recipient`) that records a `delivered` event with
     `to_holder = recipient`, derived `reported`, and admin/ops/driver
     role gating. **No new event type, no schema change, no projection
     change required.**

### 5.2 Important

2. **No own-location custody action.**
   - Evidence: backend supports the event/holder shape and the
     confirmation rule, but no client endpoint emits it.
   - Impact: a logistics admin who wants to record "parcel arrived at
     our Aleppo hub" while in-transit must use the operator-admin
     `/events` endpoint, which they can't access.
   - Fits inside existing architecture: would be `POST
/:id/actions/transfer-to-location` body `{ location_id }` that
     writes a `transferred` event with `to_holder={location,
location_id}`. Confirmation derives `confirmed` via existing
     `activeActorIsReceivingSide` rule. Ranks ahead of
     `dispatch_to_driver` in the cascade so it doesn't shadow
     last-mile.
   - This is product scope choice, not a strict happy-path blocker —
     own-network _can_ go directly create→pickup→dispatch→delivered
     without a location stop. Mark as important if "own warehouse
     pause" is part of the V1 product.

### 5.3 Cleanup / Risks

3. **Pickup-location semantics for own-network are ambiguous.**
   `delivery_type='pickup_location'` on a logistics own-network
   shipment with empty hops is allowed by `validateCreatePickupLocation`
   (`shipments.service.js:516-522`). The pickup_location auto-transition
   rule (`shipment_events.projection.js:239-249`) only fires on
   `transferred` to the final hop, so for own-network with no hops it
   never fires — the shipment stays `in_transit` until `delivered`. The
   `dispatch_to_driver` defensive guard at
   `shipments.service.js:2589-2597` defers only when
   `isPickupLocationCollectionState` matches a route-chain hop. For
   own-network pickup_location, dispatch fires anyway. This is
   technically consistent but the product semantics ("what does
   pickup_location mean when the logistics company itself is the pickup
   location?") aren't documented. **Cleanup, not blocker.**

4. **`available_actions` matrix stays absent.** Detail view emits
   exactly one `next_action`. Cleanup point in the future, not relevant
   to V1 happy path.

## 6. Test Gap Map

### Currently covering parts of the path

- Create logistics-origin: `tests/shipments.create.routing.service.test.js`,
  `tests/shipments.create.endpoint-spec.test.js`
- Pickup: `tests/shipments.actions.pickup.{service,endpoint-spec}.test.js`,
  `tests/shipments.scanner-result.pickup.test.js`
- Dispatch:
  `tests/shipments.actions.dispatch-to-driver.{service,endpoint-spec}.test.js`
- Projection per-event: `tests/shipments.projection.test.js` (including
  a full create→delivered walk at the projection level)
- Standing/cascade unit predicates: `tests/shipments.standing.helper.test.js`,
  `tests/shipments.actions.account-custody.service.test.js`

### Tests covering isolated pieces but not own-network end-to-end

- Projection walks the full lifecycle, but on hand-constructed events;
  doesn't exercise the action orchestrators.
- Dispatch integration tests cover `out_for_delivery` arrival but not
  what happens _after_ it (because nothing happens).

### Missing coverage to add (assuming a `confirm_delivery` slice)

**Service tests** (`tests/shipments.actions.confirm-delivery.service.test.js`):

- `resolveShipmentNextAction returns confirm_delivery for A admin/ops
in out_for_delivery (own-network)`
- `resolveShipmentNextAction returns confirm_delivery (no requires) for
A driver who is current_holder`
- `resolveShipmentNextAction returns null for an A driver who is NOT
current_holder`
- `confirm_delivery rejected when status not out_for_delivery`
- `performConfirmDeliveryAction records delivered with
to_holder=recipient and derives reported`
- `performConfirmDeliveryAction admin requires accepted custody (active
hop's received_at if any)` — mirrors dispatch's rule
- `performConfirmDeliveryAction does not mutate route_chain or
current_account_id`
- `performConfirmDeliveryAction is idempotent against the post-state
(status=delivered → not eligible)`

**Endpoint tests** (`tests/shipments.actions.confirm-delivery.endpoint-spec.test.js`):

- `POST /:id/actions/confirm-delivery 201 with event envelope`
- maps `_not_eligible` 400, `_role_invalid` 403, `event_no_standing`
  403, `not_found` 404, `sequence_conflict` 409
- rejects hostile body field
- rejects invalid shipment id

**Next-action / detail-view integration**
(`tests/shipments.detail-view.next-action.integration.test.js`):

- New describe block: `GET /:id/view — own-network logistics A in
out_for_delivery returns confirm_delivery`
- Pin `next_action: null` for an unrelated account (no standing).

**Projection** (`tests/shipments.projection.test.js`):

- Pin "delivered event in own-network preserves current_account_id =
  origin" (already implicit; add explicit test).

**Scanner** (deferred — scanner action support beyond pickup is itself
a deferred slice; not a happy-path blocker).

### Missing coverage to add inside the existing architecture (no new action)

Even without `confirm_delivery`, two tests are worth adding **today** to
pin the current behavior:

- `tests/shipments.actions.account-custody.service.test.js` should
  add: `own-network logistics A admin in out_for_delivery sees
next_action: null (documents the gap)`. This makes the blocker
  visible in the test suite and prevents a regression where someone
  "fixes" it by accidentally surfacing `report_delivered`.
- `tests/shipments.create.routing.service.test.js` should add an
  end-to-end-shaped service test (still mocking repository) that walks
  `createShipment → performPickupAction →
performDispatchToDriverAction` and asserts the projection at each
  step. Today the suite tests each in isolation.

## 7. Recommended Next Builder Slice

**Slice: `confirm_delivery` action — single action, fits inside
existing architecture.**

Scope (smallest viable):

1. New action endpoint `POST /shipments/:id/actions/confirm-delivery`.
   Reuses `accountCustodyActionValidation` (empty body) for admin/ops,
   plus a `driver_user_id`-optional body shape for symmetry with
   pickup/dispatch (drivers omit; admins may or may not need it
   depending on whether the receiving-side anchor is the recipient or
   the driver). **Recommendation: empty body for both roles.** The
   receiving-side anchor for `delivered` is `recipient` and `recipient`
   is always derived `reported` per Phase 2A — so the driver supplying
   `driver_user_id` adds nothing (admin/ops dispatch already pinned
   the driver, and the delivered event's from_holder snapshot from
   current_holder gives the audit trail).
2. New service helpers in
   `src/modules/shipments/shipments.service.js`:
   - `isConfirmDeliveryEligible(shipment, accountId)`:
     `current_status === 'out_for_delivery'` AND
     `isCurrentControllingAccount(shipment, accountId)`. (No
     accepted-custody-history clause — the actor is current, not a
     prior custodian.)
   - `resolveConfirmDeliveryNextAction({ shipment, account, user, role,
shipmentId })`: admin/ops always; driver only when
     `current_holder.user_id === user.user_id`.
   - `performConfirmDeliveryAction`: build `from_holder =
buildHolderSnapshotOrThrow(current_holder,
'shipment_confirm_delivery_not_eligible')`, `to_holder = {
holder_type: 'recipient' }`, delegate to `recordShipmentEvent`.
     No `afterProjectionWrite` (route_chain untouched, no received_at
     mutation).
3. Insert into the cascade at `shipments.service.js:2141-2180` **after**
   `dispatch_to_driver` (so dispatch wins for `in_transit`;
   confirm_delivery owns the `out_for_delivery` slot exclusively).
   Cascade rationale: dispatch-then-deliver, not
   deliver-without-dispatch.
4. Two new wire keys in `src/config/messageKeys.shared.json` and
   `src/utils/responseMessages.js`: `shipmentConfirmDeliveryNotEligible`,
   `shipmentConfirmDeliveryRoleInvalid`. Match the existing dispatch /
   report-delivered patterns.
5. Controller handler + status resolver mirroring
   `performReportDeliveredAction` (envelope `{event,
shipment_projection}`, 400/403/404/409 mapping).
6. Tests per §6.

Strict non-goals for this slice:

- No `available_actions` matrix.
- No scanner support (deferred per existing scope).
- No own-location custody action (separate slice if/when product wants
  it).
- No recipient-side authentication (`delivered` stays `reported`).
- No correction / dispute / cancellation hooks.
- No mobile / portal UI work.
- No new event types, no schema change.

After this slice, the own-network happy path is end-to-end functional
inside the existing v3 architecture. The deferred `confirm_delivery`
action mentioned in
`docs/architecture/report-delivered-action-plan.md` §11 is exactly this
work.
