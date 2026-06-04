# Service Routes Current Truth Audit

## 1. Status

Non-canonical. Truth-only. No recommendations, no proposed designs, no implementation plan.

This file records what the repository currently does today around `account_coverage`, `locations`, `partners`, and the shipment-create routing surface. `service_routes` does not exist in the repository; this audit captures the current state against which any future `service_routes` proposal would be measured.

Authoritative source order:

- Current code and tests under `src/` and `tests/` (API) and `src/` (Portal) are truth.
- Docs under `docs/architecture/` are secondary and may be stale; mismatches are listed under § 8 Doc Drift.

---

## 2. Current Data Models

### 2.1 `account_coverage`

Source: [src/modules/account_coverage/account_coverage.model.js](../../src/modules/account_coverage/account_coverage.model.js).

Fields:

- `account_id` — ObjectId, FK `accounts`, required.
- `destination_id` — ObjectId, FK `destinations`, required.
- `can_ship_from` — Boolean, default `false`.
- `can_deliver_to` — Boolean, default `false`.
- `is_active` — Boolean, default `true`.
- `created_at`, `updated_at` — timestamps.

Indexes:

- Unique `{ account_id: 1, destination_id: 1 }`.
- `{ account_id: 1, is_active: 1 }`.
- `{ destination_id: 1, is_active: 1 }`.

No FK or stored cross-reference to `locations`. Schema does not require the account to have any `locations` row in `destination_id` before a coverage row is created.

### 2.2 `locations`

Source: [src/modules/locations/locations.model.js](../../src/modules/locations/locations.model.js).

Fields:

- `account_id` — ObjectId, FK `accounts`, required.
- `name` — String, required, trimmed.
- `name_ar` — String, trimmed.
- `destination_id` — ObjectId, FK `destinations`, required.
- `latitude`, `longitude` — Number.
- `address_line` — String, trimmed.
- `contact_name` — String, trimmed.
- `phone_number` — String, trimmed.
- `is_active` — Boolean, default `true`.
- `created_at`, `updated_at` — timestamps.

Indexes:

- Unique `{ account_id: 1, name: 1 }`.

No `is_default` / `is_primary` / type-discriminator column on the row.

"Default location for a member" is stored on `user_roles.default_location_id`, not on `locations`. See [src/modules/user_roles/user_roles.model.js](../../src/modules/user_roles/user_roles.model.js).

### 2.3 `partners`

Source: [src/modules/partners/partners.model.js](../../src/modules/partners/partners.model.js).

Fields:

- `account_id` — ObjectId, FK `accounts`, required, immutable.
- `name` — String, trimmed; **not** model-required. Off-platform: the partner's identity (required-at-create in the service). Linked: an optional, clearable local **nickname**, never the official identity.
- `phone_number` — String, required on the model, trimmed (stored already-normalized). Off-platform: account-scoped match/identity anchor. Linked: link-time evidence only — **retired** (the API projects `null`; the stored bytes are soft-dropped, never cleared/migrated; editing it on a linked partner is rejected with `partner_linked_phone_not_editable`).
- `city_id` — ObjectId, default `null` (off-platform local coverage city; not used in route resolution).
- `linked_account_id` — ObjectId, FK `accounts`, default `null`. When set, the partner is a **projection of that account's identity**: official name = `linked_account.name`, no phone, account-owned served-city coverage. Linked-vs-off-platform is inferred from this field (no partner-type field).
- `is_active` — Boolean, default `true`.
- `is_deleted` — Boolean, default `false` (soft-delete flag).
- `created_by` — ObjectId, FK `users`, required, immutable.
- `created_at`, `updated_at` — timestamps.

Partner read responses (single `formatPartner` serializer) additionally project `official` (the `serviceRoute.official` DisplayValue when linked, else null), `linked_account` (`{ id, name }` when linked, else null), and `coverage.cities` (`[{ id, name, name_ar }]`). Coverage for a linked partner derives from the shared `locations` helper (see § 3.20); for an off-platform partner it is the single local `city_id`. Hydration is batched at the list layer (`accountsRepository.findByIds` + a batched destinations lookup) — no per-row N+1. See `partners.md` §4/§6.

Indexes:

- Unique `{ account_id: 1, phone_number: 1 }` (includes soft-deleted rows).
- `{ account_id: 1, is_deleted: 1, is_active: 1, name: 1 }`.
- Partial `{ account_id: 1, linked_account_id: 1 }` filtered to rows whose `linked_account_id` is an ObjectId.

### 2.4 Shipment routing fields

Source: [src/modules/shipments/shipments.service.js](../../src/modules/shipments/shipments.service.js) (createShipment persist block around lines 998–1058; route-chain helpers under [src/modules/shipments/shipment_route_chain.helpers.js](../../src/modules/shipments/shipment_route_chain.helpers.js)).

- `origin_account_id` — ObjectId, FK `accounts`.
- `current_account_id` — ObjectId, FK `accounts`.
- `route_chain.hops[]` — bounded ordered array. Each hop carries `{ index, account_id, status, received_at? }`. Statuses: `pending`, `active`, `completed`, `cancelled`. Hop `account_id` must reference a logistics account.
- `partner_id` — ObjectId, FK `partners`, optional top-level reference.
- `pickup_location_id` — ObjectId, FK `locations`, optional. Destination-side reference for recipient pickup (see § 3.5).
- `delivery_type` — enum `['to_address', 'pickup_location']` (declared in `CREATE_DELIVERY_TYPES` near [shipments.service.js:56](../../src/modules/shipments/shipments.service.js#L56)).
- `fulfillment_type` — enum used by service code: `'network'`, `'private'`.

`partner_id` and non-cancelled `route_chain.hops[]` are mutually exclusive at create time (see § 3.4).

---

## 3. Current API Behavior

### 3.1 Account-coverage routes

Source: [src/modules/account_coverage/account_coverage.routes.js](../../src/modules/account_coverage/account_coverage.routes.js).

- `GET /account-coverage?account_id=<id>&include_inactive=<bool>` — `authMiddleware` + `requireOperatorAdmin`. Lists active (or all) coverage rows for an account.
- `PUT /account-coverage/sync` — `authMiddleware` + `requireOperatorAdmin`. Body `{ account_id, ship_from_city_ids[], deliver_to_city_ids[] }`.

`syncCoverage` ([src/modules/account_coverage/account_coverage.service.js](../../src/modules/account_coverage/account_coverage.service.js)):

- Verifies the account exists and its `account_type` is in `['logistics', 'operator']` (`ELIGIBLE_ACCOUNT_TYPES`).
- Rejects duplicate IDs in either array.
- For every distinct city across the two arrays: looks up the `destinations` row; rejects if missing, if `type !== 'city'`, or if `is_active !== true`.
- Upserts one `account_coverage` row per city with `can_ship_from` and `can_deliver_to` set independently from the two input arrays.
- Deactivates existing rows whose `destination_id` is not in the submitted union.

`syncCoverage` does not consult `locations`. A coverage row may be written with `can_ship_from: true` for a city in which the account has zero `locations` rows.

### 3.2 Locations behavior

Source: [src/modules/locations/locations.service.js](../../src/modules/locations/locations.service.js).

- `createLocation` rejects with `customer_account_location_limit_reached` when the owning account's `account_type` is `customer` and an active location already exists (`countActiveByAccountId >= 1`).
- Logistics and operator accounts are not limited by count.
- Locations are uniqued per `(account_id, name)`.
- Deactivation is `is_active: false` (soft).

Read-side derivation of "default location for a member" is owned by the shipment-create resolver, not by the locations module. See § 3.4.

**Shared account-locations helper (single source of truth).** `locations.service.js` owns the one definition of "an account's active locations": `getActiveAccountLocations(account_id)` → `findAll({ account_id, is_active: true })` (name-ascending; locations have no `is_deleted`), and `getAccountServedCityIds(account_id)` → the above deduped by `destination_id`. Two consumers share it so they cannot drift:

- a linked partner's `coverage.cities` (the partners read model) consumes `getAccountServedCityIds`;
- service-route destination-branch resolution (`service_routes.service.js` `resolveAccountDestinationBranches`) consumes `getActiveAccountLocations` and narrows to the route's destination city **in memory** — a behavior-preserving refactor that keeps the name-ascending sort and the zero / exactly-one / multiple→null semantics unchanged.

A test asserts the served cities from coverage equal the distinct cities route resolution resolves a branch for (no drift).

### 3.3 Partners — customer shipment candidates

Source: [src/modules/partners/partners.service.js](../../src/modules/partners/partners.service.js) `findCustomerShipmentCandidates` (around line 437) and the wired route at [src/modules/partners/partners.routes.js](../../src/modules/partners/partners.routes.js) `GET /partners/customer-shipment-candidates`.

Route: `GET /partners/customer-shipment-candidates?from_city_id=&to_city_id=` — `authMiddleware`, `requireAccountContext`, `requireAccountRoles(['admin', 'operations'])`.

Service behavior:

- Loads active non-deleted partners for the calling account (`partnersRepository.findActiveByAccount({ account_id, include_inactive: false })`).
- Collects distinct `linked_account_id` values across those partners.
- If any are present: calls `accountCoverageRepository.findActiveByAccountIdsAndDestinations({ account_ids, destination_ids: [from_city_id, to_city_id] })`.
- For each linked account, builds eligibility `{ ship_from, deliver_to }` from coverage rows: `ship_from` is true when an active row exists for `from_city_id` with `can_ship_from === true`; `deliver_to` is true when an active row exists for `to_city_id` with `can_deliver_to === true`.
- Filter: a partner with `linked_account_id` is included only when both eligibility flags are true. Partners with `linked_account_id === null` are always included.

The candidate set is sourced from the calling account's own `partners` directory; it is not a global directory.

### 3.4 Shipment create — routing validation and compile

Source: [src/modules/shipments/shipments.service.js](../../src/modules/shipments/shipments.service.js) `resolveCreateShipmentContext` (around lines 310–494) and `validateCreateRouting` (around lines 499–602).

Context resolution:

- Logistics-origin path (`account_type === 'logistics'`): `from_city_id` is derived from the active member's `user_role.default_location_id`. The member's default location is resolved via `resolveActiveMemberDefaultLocationDestinationId`; errors include `member_default_location_required`, `member_default_location_invalid_or_inactive`.
- Customer-origin path (`account_type === 'customer'`): `from_city_id` is derived from the customer account's single active location (`resolveCustomerOriginLocationContext`). Multiple active locations or none triggers errors used by the dialog preflight.
- Customer-origin with `fulfillment_type === 'network'` requires at least one of: a non-cancelled `route_chain` hop or `partner_id`. Otherwise throws `shipment_routing_required`.
- Customer-origin `current_account_id` is fixed to the customer account.

`validateCreateRouting` rules:

- Each `route_chain.hops[]` entry: account must exist, be active, and have `account_type === 'logistics'`. Errors: `shipment_route_chain_hop_account_not_found`, `shipment_route_chain_hop_account_not_logistics`, `shipment_route_chain_hop_account_inactive`.
- `partner_id`, if supplied: must belong to `origin_account_id` and be active. Errors: `shipment_routing_partner_not_found`, `shipment_routing_partner_inactive`.
- Disjointness: `partner_id` together with any non-cancelled hop throws `shipment_partner_route_chain_conflict`. A carve-out: if every hop is cancelled AND `pickup_location_id` is supplied, the error becomes `shipment_pickup_location_local_partner_forbidden`.
- If `pickup_location_id` is supplied, `validateCreatePickupLocation` runs (see § 3.5).
- Customer-origin network-create coverage gate (logistics-context is intentionally exempt): build a set of `linked_account_ids` from (a) non-cancelled hop `account_id`s and (b) `routingPartner.linked_account_id` if the chosen partner is linked. If the set is non-empty, call `partnersService.assertCustomerShipmentCoverage({ linked_account_ids, from_city_id, to_city_id })`. The gate throws `shipment_coverage_ship_from_not_allowed` or `shipment_coverage_deliver_to_not_allowed` on missing eligibility.

`assertCustomerShipmentCoverage` ([src/modules/partners/partners.service.js](../../src/modules/partners/partners.service.js) around line 507) skips silently when `linked_account_ids` is empty. Off-platform partners (no `linked_account_id`) therefore bypass this gate.

Persist (around lines 998–1058): the shipment record stores `route_chain.hops` as supplied (after validation), `partner_id` as supplied, `pickup_location_id` as supplied or null, and the initial `current_holder` from `buildInitialCurrentHolder(...)`.

### 3.5 Pickup-location validation

Source: [src/modules/shipments/shipments.service.js](../../src/modules/shipments/shipments.service.js) `validateCreatePickupLocation` (around lines 604–672).

Rules in order:

1. Location must exist (`shipment_pickup_location_not_found`).
2. Location must be active (`shipment_pickup_location_inactive`).
3. `location.destination_id` must equal payload `to_city_id`; missing either side rejects (`shipment_pickup_location_city_mismatch`).
4. If `partner_id` is set and the non-cancelled hop count is 0, reject with `shipment_pickup_location_local_partner_forbidden`.
5. Owner check: location's `account_id` must be in an allow-set.
   - The allow-set starts as the set of non-cancelled hop `account_id`s.
   - If the allow-set is empty AND the create is in logistics context, the origin account is added to the allow-set (logistics self-handling).
   - Customer-origin contexts with an empty allow-set fall through to a rejection (`shipment_pickup_location_account_mismatch`).

`pickup_location_id` is destination-side (recipient pickup). There is no origin-side intake-location field on the shipment record.

### 3.6 Current route_chain hop behavior

Source: [src/modules/shipments/shipment_route_chain.helpers.js](../../src/modules/shipments/shipment_route_chain.helpers.js).

- Hop statuses: `pending`, `active`, `completed`, `cancelled`.
- `applyTransferToAccountAdvance` activates the first pending hop matching the receiver account (by stable hop index) and completes the sender hop if different.
- `applyReceiveFromAccountAdvance`: Path A stamps `received_at` on an existing active hop; Path B activates the first pending hop only when no other active hop exists.
- `applyReportHandoverAdvance` completes an active-unresolved hop (`active` with `received_at` null) and activates the next pending hop by index. Returns an `advanced` flag.

Hop maximum is enforced by `SHIPMENT_ROUTE_CHAIN_MAX_HOPS` (declared in the shipments module).

### 3.7 transfer_to_account eligibility

Source: [src/modules/shipments/shipments.service.js](../../src/modules/shipments/shipments.service.js) `isTransferToAccountEligible` (around line 3407).

- Shipment exists; `current_status === 'in_transit'`.
- Active account is the current controlling account.
- A downstream non-cancelled pending hop exists (`getExpectedRouteReceiverAccountId(shipment)` non-null).
- If the active account has its own hop in the chain, it must be active and have `received_at` non-null before transferring outward.

### 3.8 transfer_to_partner eligibility

Source: [src/modules/shipments/shipments.service.js](../../src/modules/shipments/shipments.service.js) `isTransferToPartnerEligible` (around line 3489) and `isOffPlatformPartnerShape`.

- `current_status === 'in_transit'`.
- Off-platform partner shape: `partner_id` is set and no hop is non-cancelled.
- Active account is the current controlling account.
- `current_holder.holder_type === 'driver'`.

### 3.9 transfer_to_location eligibility

Source: [src/modules/shipments/shipments.service.js](../../src/modules/shipments/shipments.service.js) `isTransferToLocationEligible` (around line 3745).

- `current_status === 'in_transit'`.
- Active account is the current controlling account.
- `current_holder.holder_type` is not `'partner'` and not `'location'`.
- Shipment has a `pickup_location_id` (predetermined target).
- No expected downstream route receiver (`getExpectedRouteReceiverAccountId(shipment) === null`).
- `isTransferToPartnerEligible` is not true.
- Not in pickup-location collection state.

The receiving location is derived server-side from `shipment.pickup_location_id`; clients do not supply a location id at action time.

### 3.10 receive_from_account eligibility

Source: [src/modules/shipments/shipments.service.js](../../src/modules/shipments/shipments.service.js) `isReceiveFromAccountEligible` (around line 3080).

Two disjoint paths:

- **Path A.** `current_status` is in `RECEIVE_PATH_A_STATUSES`, active account is the current controlling account, and `hasUnconfirmedInboundReceipt(shipment, accountId)` is true (the active account has a route-chain hop in `active` status with `received_at` null).
- **Path B.** `current_status` is in `RECEIVE_PATH_B_STATUSES`, the active account is the first pending hop (`isFirstPendingRouteHop`), AND `hasAnyActiveHop(shipment) === false`.

`hasUnconfirmedInboundReceipt`, `isFirstPendingRouteHop`, and `hasAnyActiveHop` all iterate `route_chain.hops[]` and key on `hop.account_id`, `hop.status`, and `hop.received_at`.

### 3.11 report_handover eligibility

Source: [src/modules/shipments/shipments.service.js](../../src/modules/shipments/shipments.service.js) `isReportHandoverEligible` (around line 3376).

- `current_status === 'in_transit'`.
- Active account is NOT the current controlling account.
- `hasAcceptedCustodyHistory(shipment, accountId)` is true — the active account previously held an `active` hop that was completed.
- `findReportHandoverDownstreamTarget(shipment)` returns a non-null target — i.e., there is an active-unresolved hop with a pending hop after it by stable index.

`findReportHandoverDownstreamTarget` at [shipment_route_chain.helpers.js:405](../../src/modules/shipments/shipment_route_chain.helpers.js#L405) walks `route_chain.hops[]` by index and returns the next pending hop's `account_id`.

### 3.12 report_delivered eligibility (three branches)

Source: [src/modules/shipments/shipments.service.js](../../src/modules/shipments/shipments.service.js).

- **`isReportDeliveredEligible`** (around line 3168) — prior-accepted-custodian escape hatch. `current_status` in `REPORT_DELIVERED_ELIGIBLE_STATUSES`, active account is NOT the current controlling account, `hasAcceptedCustodyHistory` is true, and `getExpectedRouteReceiverAccountId(shipment) === null` (no remaining pending downstream hop).
- **`isRegularPartnerOutcomeReportEligible`** (around line 3212) — post-handoff off-platform partner outcome. `current_status === 'in_transit'`, `isOffPlatformPartnerShape(shipment)` is true (top-level `partner_id` set AND no non-cancelled hops), active account is the current controlling account, current holder type is `'partner'`, holder `partner_id` matches `shipment.partner_id`.
- **`isCurrentControllerReportDeliveredEligible`** (around line 3265) — current-controller path. `delivery_type === 'to_address'`, status in `{'in_transit', 'out_for_delivery'}`, active account is the current controlling account, current holder is not `'partner'` or `'recipient'`, `getExpectedRouteReceiverAccountId(shipment) === null`, `isTransferToPartnerEligible` is false, and if the active account has an active route-chain hop it must have `received_at` set.

### 3.13 dispatch_to_driver eligibility (three predicates)

Source: [src/modules/shipments/shipments.service.js](../../src/modules/shipments/shipments.service.js).

- **`isDispatchToDriverEligibleCommon`** (around line 3576): `current_status === 'in_transit'`, active account is the current controlling account, current holder type is not `'partner'` or `'driver'`, `getExpectedRouteReceiverAccountId(shipment) === null`, `isTransferToPartnerEligible` is false, `isPickupLocationCollectionState(shipment, accountId)` is false.
- **`isDispatchToDriverEligibleAdmin`** (around line 3613): the common predicate plus, if the active account has an active route-chain hop, its `received_at` must be set.
- **`isDispatchToDriverEligibleDriver`** (around line 3626): the common predicate plus an active driver role in the account (`hasActiveDriverRoleInAccount`).

The driver-facing label key is selected by `resolveDriverPickupLabelKey` ([shipments.service.js:3649](../../src/modules/shipments/shipments.service.js#L3649)) which inspects `shipment.delivery_type` and `shipment.pickup_location_id`:

- `delivery_type === 'to_address'` AND no `pickup_location_id` → `shipmentAction.driverPickupForDelivery`.
- otherwise → `shipmentAction.driverPickupForDropoff`.

### 3.14 confirm_delivery eligibility

Source: [src/modules/shipments/shipments.service.js](../../src/modules/shipments/shipments.service.js) `isConfirmDeliveryEligible` (around line 3834).

- `current_status === 'out_for_delivery'`.
- `delivery_type === 'to_address'`.
- Active account is the current controlling account.
- `getExpectedRouteReceiverAccountId(shipment) === null`.

A driver-held pre-run disabled descriptor is surfaced through `isDriverHeldPreRunConfirmDeliveryShape` ([shipments.service.js:5531](../../src/modules/shipments/shipments.service.js#L5531)) and `loadDriverConfirmDeliveryRunGate`; the descriptor reads `current_holder.user_id` and the delivery-run gate state.

### 3.15 confirm_collection eligibility

Source: [src/modules/shipments/shipments.service.js](../../src/modules/shipments/shipments.service.js) `isConfirmCollectionEligible` (around line 3970).

- `current_status === 'ready_for_pickup'`.
- `delivery_type === 'pickup_location'`.
- Active account is the current controlling account.
- `getExpectedRouteReceiverAccountId(shipment) === null`.

Admin/operations role only at the resolver layer; driver path deferred.

### 3.16 origin_last_mile_handoff eligibility

Source: [src/modules/shipments/shipments.service.js](../../src/modules/shipments/shipments.service.js) `isOriginLastMileHandoffEligible` (around line 5181).

- `delivery_type === 'to_address'`.
- `current_status` in `{'in_transit', 'out_for_delivery'}`.
- Active account is `shipment.origin_account_id` AND not the current controller.
- Current holder is not the authenticated driver and not `'recipient'`.
- `getExpectedRouteReceiverAccountId(shipment) === null`.
- `hasActiveUnresolvedHop(shipment) === false`.

### 3.17 take_custody eligibility

Source: `isTakeCustodyEligible` in [src/modules/shipments/lifecycle/shipments.service.lifecycle.eligibility.js](../../src/modules/shipments/lifecycle/shipments.service.lifecycle.eligibility.js).

Admits `current_status` in `{'in_transit', 'out_for_delivery'}`, current controller as the active account, current holder as another driver, and an active driver role on the controlling account for the scanning user. Does not read route_chain shape directly; the post-custody eligibility check in the scanner proves that custody substitution would unlock a real follow-up action by re-running the direct cascade against an in-memory post-custody shipment copy.

### 3.18 Route-chain advancement helpers

Source: [src/modules/shipments/shipment_route_chain.helpers.js](../../src/modules/shipments/shipment_route_chain.helpers.js).

- `applyTransferToAccountAdvance(routeChain, { fromAccountId, toAccountId })` (around line 222) — first non-cancelled pending hop matching `toAccountId` (by stable index) transitions `pending → active`; matching active hop for `fromAccountId` transitions `active → completed`. Idempotent.
- `applyReceiveFromAccountAdvance(routeChain, { accountId, receivedAt })` (around line 328) — Path A stamps `received_at` on an existing active hop owned by `accountId`; Path B activates the first pending hop owned by `accountId` only when no other active hop exists.
- `applyReportHandoverAdvance(routeChain)` (around line 464) — completes an active-unresolved hop (`active` with `received_at` null) and activates the next pending hop by index. Returns `{ hops, advanced }`.
- `applyOriginReclaimRouteChain(routeChain, { previousControllerAccountId })` (around line 497) — for each `active` hop owned by `previousControllerAccountId` with `received_at` set, transitions `active → completed`. Returns `{ hops, mutated }`.

Every advancement helper above iterates `route_chain.hops[]` and reads `hop.account_id`, `hop.status`, `hop.received_at`, and (for ordering) `hop.index`. Cancelled hops are never reactivated by any helper.

`cloneHop` ([shipment_route_chain.helpers.js:186](../../src/modules/shipments/shipment_route_chain.helpers.js#L186)) returns `{ index, account_id, status, received_at }` — these are the only hop fields preserved across rebuild paths today.

### 3.19 Standing and current-control predicates

Source: [src/modules/shipments/shipment_route_chain.helpers.js](../../src/modules/shipments/shipment_route_chain.helpers.js).

- `hasRouteChainStanding(shipment, accountId)` (around line 114) — true when any non-cancelled hop's `account_id` matches.
- `hasShipmentStanding(shipment, accountId)` (around line 126) — origin or current account, or `hasRouteChainStanding`.
- `hasShipmentCurrentControl(shipment, accountId)` (around line 150) — `shipment.current_account_id` match. Documented rule: a hop with status `active` carries current-control only when its account matches `current_account_id`; misaligned hops are treated as data drift and current-control still tracks `current_account_id`. `partner_id` never has current-control.
- `isCurrentControllingAccount(shipment, accountId)` (around line 543) — alias of `hasShipmentCurrentControl` at the action layer.

### 3.20 Projection helpers

Source: [src/modules/shipments/shipment_events.projection.js](../../src/modules/shipments/shipment_events.projection.js).

- `applyAccountResponsibility(next, prev, event)` (around line 126) — if `event.to_holder` is an `account` holder, sets `next.current_account_id = event.to_holder.account_id`. Location and partner holders do not move `current_account_id`.
- `applyCreated`, `applyPickedUp`, `applyOutForDelivery`, `applyDelivered` (around lines 180, 209, 290, 300) — set the projected `current_holder` from the event, and call `applyAccountResponsibility` for account-holder events. `applyPickedUp` forces `current_status = 'in_transit'`.
- `applyTransferred` (around line 219) — bridges status:
  - If `delivery_type === 'pickup_location'` AND `event.to_holder` is an `account` holder that is the final non-cancelled account hop (`isFinalAccountReceiverByRouteChain`), status becomes `'ready_for_pickup'`.
  - If `delivery_type === 'pickup_location'` AND `event.to_holder` is a `location` holder whose `location_id` equals `shipment.pickup_location_id`, status becomes `'ready_for_pickup'`.
  - Otherwise the status preserves through if it is in `PRESERVE_ON_TRANSFERRED`, else falls to `'in_transit'`.
  - `applyAccountResponsibility` then runs.

The projection reads `route_chain.hops[].account_id` (via `isFinalAccountReceiverByRouteChain`) and `shipment.pickup_location_id` (for the location-holder branch).

> Note: this is the **shipment** event projection and is unchanged. The service-route **display** read model that names a linked partner is `service_routes.service.js` `buildHandlerDisplay`; see § 3.20a.

### 3.20a Service-route linked-partner display identity

Source: [src/modules/service_routes/service_routes.service.js](../../src/modules/service_routes/service_routes.service.js) `buildHandlerDisplay` + `buildDisplayContext`.

A linked partner's official identity is **account-owned**: every service-route surface that names a linked partner shows `linked_account.name`, not the owner's local partner nickname.

- `buildHandlerDisplay` resolves the linked-partner handler label from the linked account (keyed by `hop.account_id`), for both the converted-`location` hop and the `account` hop. It fails neutral (`label: null`) when the account can't be hydrated rather than falling back to the local name.
- `buildDisplayContext` batch-loads those accounts via `accountsRepository.findByIds` (the same batch primitive the partners list uses), so there is no per-row query.
- The `official` badge is the existing `serviceRoute.official` DisplayValue (unchanged).
- Availability (`hydrateAvailabilityOption`) already used the linked account name; the display list and the portal setup dropdown are now consistent with it.

### 3.21 Scanner result resolver

Source: [src/modules/shipments/shipments.service.js](../../src/modules/shipments/shipments.service.js) `resolveScannerAction` (around line 2345) and its per-action helpers.

Scanner-only action resolvers (all read the same predicates from § 3.7–3.16):

- `resolveScannerPickupAction` (line 2432)
- `resolveScannerConfirmDeliveryAction` (line 2486)
- `resolveScannerTransferToLocationAction` (line 2570)
- `resolveScannerTransferToPartnerAction` (line 2608)
- `resolveScannerTransferToAccountAction` (line 2648)
- `resolveScannerDispatchToDriverAction` (line 2696)
- `resolveScannerTakeCustodyAction` — public dispatcher runs the direct resolver first, then this resolver as the substitution probe; descriptor label is dynamically selected by the post-custody direct scanner action
- `resolveScannerOriginLastMileHandoffAction` (line 5237)

`confirm_collection` is intentionally not exposed via scanner; pickup-location collection is admin/operations detail-view only.

### 3.22 Detail next_action cascade

Source: [src/modules/shipments/shipments.service.js](../../src/modules/shipments/shipments.service.js) `resolveShipmentNextAction` (around line 2753).

Cascade order, all sharing the same `descriptor` shape `{ key, label, endpoint, method, requires, enabled, disabled_reason, screen? }`:

1. `pickup`
2. `receive_from_account` (Path A / Path B)
3. `report_handover`
4. `report_delivered` (three disjoint sub-paths in § 3.12)
5. `transfer_to_account`
6. `transfer_to_partner`
7. `transfer_to_location`
8. `dispatch_to_driver` (admin or driver branch)
9. `confirm_delivery` (admin OFD path; driver OFD or pre-run disabled descriptor)
10. `confirm_collection`
11. `take_custody` (driver-only, scanner-only — surfaces from the public dispatcher's substitution probe, not from the detail cascade)
12. `origin_last_mile_handoff` (driver-only, cross-account reclaim, scanner-only)

Each branch reads `route_chain.hops[]`, `partner_id`, `pickup_location_id`, `current_holder`, `current_status`, and `delivery_type` per its predicate.

### 3.23 Driver workspace task classification

Source: [src/modules/shipments/shipments.service.js](../../src/modules/shipments/shipments.service.js) `buildWorkspaceTaskDescriptor` (around line 5972) and `classifyDriverWorkspaceTask`.

Output shape: `{ type: 'deliver' | 'drop_off', label, enabled, disabled_reason }`.

Classification reads `shipment.delivery_type`, `shipment.pickup_location_id`, `shipment.current_status`, and whether the driver has an active delivery run. Today's two classifications:

- `deliver` — final-mile to-address shape; gating depends on active delivery run + `current_status === 'out_for_delivery'`.
- `drop_off` — any other in-flight shape (pickup-location, intermediate hop handoff, etc.). Gating depends on active delivery run.

Labels and disabled-reason strings (`'Deliver'`, `'Drop Off'`, `'You must start delivery run to confirm'`, `'You must start delivery run to drop off'`, `'Delivery has not started for this shipment yet'`) are emitted server-side as plain strings rather than message keys.

`buildDropOffTargetDisplay` ([shipments.service.js:6045+](../../src/modules/shipments/shipments.service.js#L6045)) computes the drop-off target display by checking `route_chain` first (non-cancelled pending hop is account-backed routing regardless of any stray `partner_id`).

---

## 4. Current Portal Behavior

### 4.1 Coverage UI

Files:

- [src/features/coverage/components/CoverageManagementView.tsx](../../../shanoo-portal/src/features/coverage/components/CoverageManagementView.tsx)
- [src/features/coverage/components/AccountCoverageSection.tsx](../../../shanoo-portal/src/features/coverage/components/AccountCoverageSection.tsx)

Page route: `/[locale]/coverage`.

Behavior:

- Operator-admin screen: select an account, edit `can_ship_from` and `can_deliver_to` independently per city.
- Edit modal table columns: `City`, `Ship From`, `Deliver To`, `Coverage` (derived display).
- Derived "Coverage" display values: `Ship From + Deliver To`, `Ship From Only`, `Deliver To Only`, `Not Covered`.
- Summary chips before/after edit group cities into the same three categories.
- API: `GET /account-coverage` and `PUT /account-coverage/sync` with `{ account_id, ship_from_city_ids[], deliver_to_city_ids[] }`.
- All user-facing strings hardcoded in JSX; no i18n keys for coverage-specific copy.
- No surface in this UI shows `locations` rows; no validation against location presence.

### 4.2 Locations UI

Files:

- [src/features/locations/components/LogisticsLocationsSection.tsx](../../../shanoo-portal/src/features/locations/components/LogisticsLocationsSection.tsx) — table of all active and inactive locations; add/edit dialog.
- [src/features/locations/components/CustomerLocationSection.tsx](../../../shanoo-portal/src/features/locations/components/CustomerLocationSection.tsx) — single-active-location inline editor; deactivation confirmation.
- [src/features/locations/components/LocationFormFields.tsx](../../../shanoo-portal/src/features/locations/components/LocationFormFields.tsx) — shared form fields.

Fields exposed: Name, Name (Arabic), Destination (City), Address, Latitude, Longitude, Contact Name, Phone Number. No coverage references.

### 4.3 Customer create shipment UI

File: [src/features/shipments/components/CustomerCreateShipmentDialog.tsx](../../../shanoo-portal/src/features/shipments/components/CustomerCreateShipmentDialog.tsx).

Behavior:

- Three steps: Recipient Details → Shipment Details → Review.
- Origin is not user-selectable; the dialog reads the customer's single active location via `GET /locations` and uses its `destination_id` as the origin city.
- Preflight rejects the dialog with one of three messages when the customer location is `missing`, `ambiguous` (more than one active), or `incomplete` (no destination_id or phone_number).
- "Delivery Method" radio: `Private Fleet` (sends `fulfillment_type: 'private'`) or `Ship with Carrier` (sends `fulfillment_type: 'network'`).
- If "Ship with Carrier" is selected, a "Delivery Partner" dropdown is populated from `GET /partners/customer-shipment-candidates?from_city_id=&to_city_id=`. The dropdown returns the customer account's own partners filtered by linked-account coverage; off-platform partners are always included.
- Submit payload to `POST /shipments`: for a linked-partner selection the dialog sends `route_chain: { hops: [{ index: 0, account_id, status: 'pending' }] }`; for an off-platform-partner selection the dialog sends `partner_id`. The dialog never sends `from_city_id`.

### 4.4 Logistics create shipment UI

File: [src/features/shipments/components/CreateShipmentDialog.tsx](../../../shanoo-portal/src/features/shipments/components/CreateShipmentDialog.tsx).

Behavior:

- Three steps: Sender & Shipment Details → Recipient & Delivery Options → Review.
- `from_city_id` is derived from the active member's default-location city and is not surfaced as a selector. Missing default-location error message: "No default location is set for your account member."
- "Delivery Through" dropdown is rendered only when from-city differs from to-city. It merges active partners and active own-account locations whose city matches the destination city. Each option carries a badge: `Partner` or `Location`.
- Delivery types: `Delivery` (to_address) or `Branch Pickup` (pickup_location_id).
- COD toggle + amount; package type + count; optional reference number.

### 4.5 Partner management UI (linked / official identity)

Files: [src/features/partners/components/PartnersDataTable.tsx](../../../shanoo-portal/src/features/partners/components/PartnersDataTable.tsx), [PartnerFormDialog.tsx](../../../shanoo-portal/src/features/partners/components/PartnerFormDialog.tsx), [lib/partner-ui.ts](../../../shanoo-portal/src/features/partners/lib/partner-ui.ts).

- Name cell is **one cell** (not two columns): the official name (`linked_account.name`) is the main line and carries the backend-provided `official` badge for linked partners; the local `name` nickname is an optional muted subline shown only when set. Off-platform partners show `name` with no subline and no badge.
- The table column is **Coverage** (not City), rendered from `coverage.cities`: the single local city for off-platform partners, the linked account's served cities for linked partners. Linked partners with no active coverage show a clear empty state.
- Linked partners show no phone (the phone column renders `-`). The edit dialog for a linked partner shows the read-only official identity, a clearable **nickname** field (not the required Name field), **no** phone field, and read-only Coverage (no city picker). Off-platform edit is unchanged (required name, phone field, city picker).
- The edit flow never submits `phone_number` for a linked partner; clearing the nickname submits `name: ''`.

### 4.6 Service-route setup + operator link UI identity

- The service-route setup partner dropdown (`ServiceRouteFormDialog.tsx`, via `PartnerHandlerOption.linked_account` in `service-route-ui.ts`) shows the linked partner's **official name** as primary, nickname secondary — consistent with the route display list and availability. Branch-selection behavior (zero/one/multiple) is unchanged.
- The operator partner-link UI (`PartnerLinkSection.tsx`) labels the candidate phone column as **link-time match evidence**, not an official company phone; after linking the partner carries no phone.

### 4.7 Deferred follow-up — shipment hop identity (out of scope)

Shipments still resolve `partner.name` **live** at display, so a linked partner's shipment hop currently shows the local nickname (and could blank if the nickname is cleared). Per product decision a shipment must FREEZE the official handler identity at creation rather than re-resolve `partner.name` live. This is a **separate follow-up** (no shipment files were touched by SHA-110): *"Shipment hop identity must be a frozen snapshot of the official handler name at creation (linked → `linked_account.name`), not a live `partner.name` read."*

---

## 5. Current Tests Pinning This Behavior

API tests under [tests/](../../tests/):

- `locations.endpoint-spec.test.js`, `locations.service.test.js` — locations CRUD; customer single-active-location limit.
- `partners.endpoint-spec.test.js`, `partners.model.test.js`, `partners.service.test.js` — partner CRUD; account-scope; linked-partner filtering on coverage in `findCustomerShipmentCandidates`.
- `operator-partner-linking.endpoint-spec.test.js`, `operator-partner-linking.service.test.js` — operator-admin linking of `linked_account_id`.
- `shipments.create.endpoint-spec.test.js`, `shipments.create.routing.service.test.js` — create-time routing validation: route_chain hop checks, partner_id checks, disjointness, customer-origin coverage gate.
- `shipments.create.customer-origin-resolver.service.test.js` — customer origin derivation from the single active location.
- `shipments.create.pickup-location.service.test.js` — `pickup_location_id` ownership and city-match rules.
- `shipments.create.contacts-integration.service.test.js` — sender/recipient contact wiring on create.
- `shipments.actions.transfer-to-location.endpoint-spec.test.js`, `shipments.actions.transfer-to-location.service.test.js` — `transfer_to_location` eligibility and dispatch.
- `shipments.actions.transfer-to-partner.endpoint-spec.test.js`, `shipments.actions.transfer-to-partner.service.test.js` — `transfer_to_partner` eligibility and dispatch.
- `shipments.detail-view.routing-refs.test.js`, `shipments.detail-view.routing-refs.service.test.js` — detail view exposure of route_chain, partner, and pickup-location references.
- `shipments.generate-labels.routing-refs.test.js` — label generation reading the same routing refs.

Portal tests under [shanoo-portal/src/features/shipments/components/](../../../shanoo-portal/src/features/shipments/components/):

- `CustomerCreateShipmentDialog.test.tsx` — pins origin-preflight messages, partner-candidate dropdown population, and the payload-shape branches for linked vs off-platform partner selections.
- `CreateShipmentDialog.test.tsx` — pins logistics-create payload shape and the merged "Delivery Through" option list.

A dedicated `account_coverage`-named test file is not present under `tests/`.

---

## 6. Current Field Couplings

Factual couplings between shipment routing fields and current readers.

### 6.1 Top-level `shipment.partner_id` currently drives off-platform routing

Used today by:

- `validateCreateRouting` ([shipments.service.js:499-602](../../src/modules/shipments/shipments.service.js#L499)) — partner ownership + active check; disjointness with non-cancelled hops via `shipment_partner_route_chain_conflict`; coverage gate input via `routingPartner.linked_account_id`.
- `isOffPlatformPartnerShape` ([shipment_route_chain.helpers.js / shipments.service.js:5440](../../src/modules/shipments/shipments.service.js#L5440)) — predicate "`partner_id` set AND no non-cancelled hops" used by:
  - `isTransferToPartnerEligible` (§ 3.8)
  - `isRegularPartnerOutcomeReportEligible` (§ 3.12 Path B)
- `buildDropOffTargetDisplay` (§ 3.23) — falls through to `partner_id` only when route_chain has no non-cancelled pending hop.
- Persisted into the shipment record at create time ([shipments.service.js:1023-1058](../../src/modules/shipments/shipments.service.js#L1023)).

Removing or repurposing `shipment.partner_id` would require coordinated updates to every reader above.

### 6.2 Top-level `shipment.pickup_location_id` currently drives both recipient pickup and internal routing target

Used today by:

- `validateCreatePickupLocation` ([shipments.service.js:604-672](../../src/modules/shipments/shipments.service.js#L604)) — ownership and city-match validation at create time; semantic is destination-side.
- `isTransferToLocationEligible` (§ 3.9) — required for the predicate to fire ("predetermined target"). The receiving location is derived server-side from `shipment.pickup_location_id`; clients never pass a location id at action time.
- `applyTransferred` projection branch (§ 3.20) — pickup_location auto-transition uses `event.to_holder.location_id === shipment.pickup_location_id` to move status to `ready_for_pickup`.
- `isPickupLocationCollectionState` ([shipment_route_chain.helpers.js:675](../../src/modules/shipments/shipment_route_chain.helpers.js#L675)) — used by `isDispatchToDriverEligibleCommon` to defer dispatch when the parcel is at the final pickup-location collection state.
- `resolveDriverPickupLabelKey` (§ 3.13) — picks between `driverPickupForDelivery` and `driverPickupForDropoff` based on presence of `pickup_location_id`.
- Persisted into the shipment record at create time.

The field is destination-side by validation (city must equal `to_city_id`) but is referenced by both recipient-collection logic (`confirm_collection`, projection auto-transition, dispatch gating) and the predetermined-target arm of `transfer_to_location` (which is the closest current expression of internal location routing).

### 6.3 `route_chain.hops[]` are account-only

Every hop carries `{ index, account_id, status, received_at? }` per `cloneHop` (§ 3.18). All readers under [src/modules/shipments/](../../src/modules/shipments) iterate hops on the assumption that:

- `hop.account_id` is the only identifier on a hop.
- The hop's "what is this" is implicit: an account custody step.
- Linked-account partner selections compile to a hop on the linked account at create time (truth audit § 3.4).
- Off-platform partners NEVER appear in `route_chain.hops[]`; they live at top-level `shipment.partner_id` only.
- Locations NEVER appear in `route_chain.hops[]`; they live at top-level `shipment.pickup_location_id` only.

`shipmentRouteChain*` validation keys ([messageKeys.shared.json:65-77](../../src/config/messageKeys.shared.json)) enforce account-only hop shape at create time.

### 6.4 Account responsibility / projection currently advances from account holders and account hops

- `applyAccountResponsibility` (§ 3.20) updates `current_account_id` only when `event.to_holder.holder_type === 'account'`.
- `isLocationHolder` and `isPartnerHolder` event branches in projection do NOT mutate `current_account_id`.
- `isCurrentControllingAccount` (§ 3.19) keys on `current_account_id`. A location or partner taking custody does not transfer current-control.
- Comment in `hasShipmentCurrentControl` ([shipment_route_chain.helpers.js:138-148](../../src/modules/shipments/shipment_route_chain.helpers.js#L138)) makes this explicit: "partner_id never has current-control."

---

## 7. Current Typed-Hop Readiness

Factual statement of code state versus a hypothetical typed-hop write shape.

### 7.1 Current readers assume account-only hops

Every helper, predicate, advancement function, and projection branch listed in §§ 3.6–3.23 and § 6.3 reads `hop.account_id` directly. None of them read or branch on a `hop.type` field. None of them tolerate a hop whose primary identifier is `location_id` or `partner_id`.

The hop persistence shape preserved by `cloneHop` (§ 3.18) is `{ index, account_id, status, received_at }`. No other hop fields survive a projection rebuild.

### 7.2 Off-platform partner routing lives outside `route_chain.hops[]`

The off-platform partner shape is `shipment.partner_id` set AND `route_chain.hops[]` contains no non-cancelled hop (see § 6.1). `isTransferToPartnerEligible`, `isRegularPartnerOutcomeReportEligible`, and `buildDropOffTargetDisplay` rely on this disjoint shape. Today no code path expects a partner to appear inside `route_chain.hops[]`.

### 7.3 Internal location routing target lives at `shipment.pickup_location_id`

The `transfer_to_location` action derives its target from `shipment.pickup_location_id` (§ 3.9, § 6.2). Today no code path expects a location to appear inside `route_chain.hops[]`, and `applyTransferred` reads `shipment.pickup_location_id` (not a hop's `location_id`) for the location-holder branch.

### 7.4 A typed-hop write shape would require coordinated updates

Introducing hops whose `type` field is `'location'` or `'partner'` and whose primary identifier is `location_id` or `partner_id` would require updates to:

- Hop persistence and cloning: `cloneHop` (§ 3.18).
- Hop iteration in advancement helpers: `applyTransferToAccountAdvance`, `applyReceiveFromAccountAdvance`, `applyReportHandoverAdvance`, `applyOriginReclaimRouteChain` (§ 3.18).
- Standing predicates: `hasRouteChainStanding`, `hasShipmentStanding`, `findHopForAccount`, `findActiveHopForAccount`, `getExpectedRouteReceiverAccountId`, `isFinalAccountReceiverByRouteChain`, `isFirstPendingRouteHop`, `hasUnconfirmedInboundReceipt`, `hasAcceptedCustodyHistory`, `findReportHandoverDownstreamTarget`, `hasAnyActiveHop`, `hasActiveUnresolvedHop`, `isPickupLocationCollectionState` (§ 3.18, § 3.19).
- Action eligibility predicates: `isTransferToAccountEligible`, `isReceiveFromAccountEligible`, `isReportHandoverEligible`, `isReportDeliveredEligible`, `isRegularPartnerOutcomeReportEligible`, `isCurrentControllerReportDeliveredEligible`, `isDispatchToDriverEligibleCommon` (+ Admin / Driver), `isTransferToLocationEligible`, `isTransferToPartnerEligible`, `isConfirmDeliveryEligible`, `isConfirmCollectionEligible`, `isOriginLastMileHandoffEligible`, `isTakeCustodyEligible`, `isOffPlatformPartnerShape`, `isDriverHeldPreRunConfirmDeliveryShape` (§ 3.7–3.17).
- Resolvers: every detail next-action resolver (§ 3.22) and every scanner action resolver (§ 3.21).
- Projection: `applyAccountResponsibility`, `applyTransferred`, `applyPickedUp`, `applyOutForDelivery`, `applyDelivered`, `applyCreated` (§ 3.20).
- Driver workspace: `classifyDriverWorkspaceTask`, `buildWorkspaceTaskDescriptor`, `buildDropOffTargetDisplay` (§ 3.23).
- Create-time validation: `validateCreateRouting`, `validateCreatePickupLocation` (§ 3.4–3.5).
- Create-time messageKey families: `shipmentRouteChain*`, `shipmentRoutingPartner*`, `shipmentPartnerRouteChainConflict`, `shipmentPickupLocation*` (§ 8).

None of these readers tolerates a typed hop today.

---

## 8. Current Translation / Error Surfaces Affected by Routing & Collection Changes

Factual enumeration of current message-key families and action-descriptor labels that today reference routing, coverage, partner, pickup-location, or collection concepts.

### 8.1 Validation keys

Source: [src/config/messageKeys.shared.json](../../src/config/messageKeys.shared.json) `validation` section; EN/AR resolution in [src/utils/responseMessages.js](../../src/utils/responseMessages.js).

- Coverage family (lines 21–26, 159–160, 261–262):
  - `coverageAccountTypeNotAllowed`
  - `coverageDestinationNotFound`
  - `coverageDestinationNotCity`
  - `coverageDestinationNotActive`
  - `coverageDuplicateShipFromIds`
  - `coverageDuplicateDeliverToIds`
  - `shipmentCoverageShipFromNotAllowed`
  - `shipmentCoverageDeliverToNotAllowed`
  - Plus success keys `accountCoverageFetched`, `accountCoverageSynced`.
- Route-chain family (lines 65–74):
  - `shipmentRouteChainInvalid`
  - `shipmentRoutingRequired`
  - `shipmentRouteChainTooManyHops`
  - `shipmentRouteChainStatusInvalid`
  - `shipmentRouteChainActiveSingletonViolation`
  - `shipmentRouteChainHopAccountInvalid`
  - `shipmentRouteChainHopIndexInvalid`
  - `shipmentRouteChainHopAccountNotFound`
  - `shipmentRouteChainHopAccountInactive`
  - `shipmentRouteChainHopAccountNotLogistics`
- Routing-partner family (lines 75–78):
  - `shipmentPartnerRouteChainConflict`
  - `shipmentRoutingPartnerInvalid`
  - `shipmentRoutingPartnerNotFound`
  - `shipmentRoutingPartnerInactive`
- Pickup-location family (lines 132–137):
  - `shipmentPickupLocationRequired`
  - `shipmentPickupLocationNotFound`
  - `shipmentPickupLocationAccountMismatch`
  - `shipmentPickupLocationInactive`
  - `shipmentPickupLocationCityMismatch`
  - `shipmentPickupLocationLocalPartnerForbidden`
- Transfer-action keys (lines 91–93, 101–102, 123–125):
  - `shipmentTransferToAccountNotEligible`
  - `shipmentTransferToAccountRoleInvalid`
  - `shipmentTransferToAccountNoReceiver`
  - `shipmentTransferToPartnerNotEligible`
  - `shipmentTransferToPartnerRoleInvalid`
  - `shipmentTransferToLocationNotEligible`
  - `shipmentTransferToLocationRoleInvalid`
  - `shipmentTransferToLocationLocationInvalid`

### 8.2 `delivery_type` and action descriptor labels

Source: [src/config/messageKeys.shared.json](../../src/config/messageKeys.shared.json).

- `deliveryTypeToAddress: "shipment.delivery_type.to_address"`
- `deliveryTypePickupLocation: "shipment.delivery_type.pickup_location"`
- `shipmentAction.driverPickupForDelivery: "shipment.action.driver_pickup_for_delivery"`
- `shipmentAction.driverPickupForDropoff: "shipment.action.driver_pickup_for_dropoff"`
- `shipmentAction.confirmDelivery: "shipment.action.confirm_delivery"`

### 8.3 Hardcoded action descriptor labels in code (not from `messageKeys.shared.json`)

Source: [src/modules/shipments/shipments.service.js](../../src/modules/shipments/shipments.service.js) resolvers.

- `transfer_to_account` descriptor: admin/ops label `"Report Handover"`.
- `transfer_to_partner` descriptor: admin/ops label `"Report Handover"`.
- `transfer_to_location` descriptor: admin/ops label `"Transfer to Location"`.
- `report_handover` descriptor: admin/ops label `"Report Handover"`.
- `confirm_collection` descriptor: admin/ops label `"Confirm Collection"`.
- `buildWorkspaceTaskDescriptor` (§ 3.23): `"Deliver"`, `"Drop Off"`, plus the three disabled-reason strings.

These labels are emitted as plain strings rather than message-key DisplayValues today.

### 8.4 Coverage-specific Portal copy (hardcoded JSX)

Source: [src/features/coverage/components/](../../../shanoo-portal/src/features/coverage/components/).

- "Coverage Management", "Edit Coverage", "Ship From", "Deliver To", "Coverage" (table headers).
- "Ship From + Deliver To", "Ship From Only", "Deliver To Only", "Not Covered" (derived display).
- "Ship", "Deliver" (checkbox labels).

No portal i18n entries for coverage screens.

---

## 9. Current Conflicts / Ambiguities

Stated as factual observations only.

1. **Coverage has no location cross-check.** `account_coverage` rows can be written for cities in which the account has zero `locations` rows. The schema, the `syncCoverage` service ([src/modules/account_coverage/account_coverage.service.js](../../src/modules/account_coverage/account_coverage.service.js)), and the customer-shipment-candidates filter ([src/modules/partners/partners.service.js](../../src/modules/partners/partners.service.js) around line 437) do not consult `locations`.

2. **The customer-origin coverage gate is asymmetric on partner type.** `assertCustomerShipmentCoverage` ([src/modules/partners/partners.service.js](../../src/modules/partners/partners.service.js) around line 507) returns silently when `linked_account_ids` is empty. Off-platform partners (no `linked_account_id`) therefore pass the gate unconditionally. The candidates filter behaves the same way (`if (!partner.linked_account_id) return true;`).

3. **Logistics-origin create has no coverage gate.** The gate in `validateCreateRouting` is entered only when `context._is_logistics_context !== true && context.fulfillment_type === 'network'` ([src/modules/shipments/shipments.service.js](../../src/modules/shipments/shipments.service.js) around line 581).

4. **`partner.city_id` is stored but unread for serviceability.** Code in `findCustomerShipmentCandidates` ([src/modules/partners/partners.service.js](../../src/modules/partners/partners.service.js)) routes serviceability through the linked account's coverage. `partner.city_id` is a partner tag only.

5. **Customer partner candidate pool is the customer's own directory.** `findCustomerShipmentCandidates` queries `partnersRepository.findActiveByAccount({ account_id })` where `account_id` is the calling customer account's. A customer with no partners has an empty dropdown.

6. **"Default location" lives on `user_roles`, not on `locations`.** [src/modules/user_roles/user_roles.model.js](../../src/modules/user_roles/user_roles.model.js) declares `default_location_id`. The `locations` row has no `is_default` field. A logistics member without `default_location_id` cannot originate a shipment.

7. **`pickup_location_id` is destination-side only.** `validateCreatePickupLocation` ([src/modules/shipments/shipments.service.js](../../src/modules/shipments/shipments.service.js) around line 628) enforces `location.destination_id === to_city_id`. There is no equivalent origin-side field on the shipment record for "customer drop-off location."

8. **Disjointness error variants for `partner_id` + hops.** `partner_id` with any non-cancelled hop throws `shipment_partner_route_chain_conflict`. The same shape with all hops cancelled AND `pickup_location_id` supplied throws `shipment_pickup_location_local_partner_forbidden` instead ([src/modules/shipments/shipments.service.js](../../src/modules/shipments/shipments.service.js) around lines 542–568).

9. **Coverage-write account-type eligibility includes operator accounts.** `ELIGIBLE_ACCOUNT_TYPES = ['logistics', 'operator']` in [src/modules/account_coverage/account_coverage.service.js](../../src/modules/account_coverage/account_coverage.service.js). Coverage rows can be written against operator accounts even though the routing readers (`findCustomerShipmentCandidates`, `assertCustomerShipmentCoverage`) consult coverage only for linked logistics accounts.

10. **Coverage UI strings are hardcoded.** Coverage screen labels ("Ship From", "Deliver To", "Coverage", "Ship From + Deliver To", etc.) are JSX literals in [src/features/coverage/components/AccountCoverageSection.tsx](../../../shanoo-portal/src/features/coverage/components/AccountCoverageSection.tsx) and [src/features/coverage/components/CoverageManagementView.tsx](../../../shanoo-portal/src/features/coverage/components/CoverageManagementView.tsx). Only validation/success messages for locations and `default_location_*` labels appear in the portal i18n catalogues.

---

## 10. Doc Drift

Listed against current code as truth.

- **[docs/architecture/master-data-phase1.md](master-data-phase1.md)** — Core Principle 2 states "Coverage as Serviceability Truth — Serviceability is controlled only by account coverage on city destinations." In code, the serviceability gate is applied only for customer-origin network creates and only to linked partners; off-platform partners and logistics-origin creates are not gated by coverage. The doc does not describe this asymmetry.

- **[docs/architecture/master-data-phase1.md](master-data-phase1.md)** — Lists Account Coverage and Locations under "Account-scoped master data" with "Clean Separation," but does not describe whether coverage and locations are cross-checked. Code currently does not cross-check them; the doc neither states this nor denies it.

- **[docs/architecture/partners.md](partners.md)** — Self-describes as "the canonical current contract for `partners`" and states "The current code is the source of truth. If this doc and the code disagree, the code wins." No specific drift item recorded here beyond that explicit deferral.

- **[docs/architecture/shipment-lifecycle-architecture.md](shipment-lifecycle-architecture.md)** — Describes the disjointness rule between `partner_id` and non-cancelled `route_chain.hops[]` and the off-platform-partner shape used by `transfer_to_partner`. Where it references coverage as the customer-origin network-create gate, the description matches the code path in `validateCreateRouting`. No drift identified in this audit's read.

- **No runtime `service_routes` implementation exists.** The repository does
  not contain a `service_routes` module, model, route, or test. Current
  `service_routes` architecture material is non-canonical planning context,
  not implemented runtime behavior.
