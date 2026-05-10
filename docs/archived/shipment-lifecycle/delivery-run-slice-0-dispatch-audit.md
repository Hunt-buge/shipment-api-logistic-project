> **Historical note — superseded.** This pre-implementation audit captured the
> old `dispatch_to_driver -> out_for_delivery` contract and the Slice 1
> correction plan. Current truth for `dispatch_to_driver` lives in
> [`shipment-lifecycle-architecture.md`](../../architecture/shipment-lifecycle-architecture.md)
> (§ Lifecycle Flows → `dispatch_to_driver`, § API Surface, § Next Action
> Cascade). Code and tests remain authoritative.

# Delivery Run Slice 0 — dispatch_to_driver Audit

## 1. Scope

This audit documents the current `dispatch_to_driver` contract before
Slice 1 changes its lifecycle meaning. It maps every backend, test, and
client dependency that today assumes:

```text
dispatch_to_driver -> event_type: out_for_delivery
                  -> current_status: out_for_delivery
                  -> current_holder: driver
                  -> current_account_id: unchanged
                  -> route_chain: not mutated
```

…so Slice 1 can correct that contract to:

```text
dispatch_to_driver -> event_type: transferred
                  -> current_status: in_transit (preserved)
                  -> current_holder: driver
                  -> current_account_id: unchanged
                  -> route_chain: not mutated
```

No production code, tests, portal, or mobile code are changed in this
slice. The only edited file is this audit document.

Authoritative sources:

- code (current behavior) — `src/modules/shipments/`
- tests (pinned behavior) — `tests/`
- planning docs (target behavior) — the two correction docs in
  `docs/architecture/`

When code/tests and target docs disagree, the audit records the
mismatch but does not fix it.

## 1.1 Product Correction After Audit

This audit originally recommended removing the driver branch from
`dispatch_to_driver` because the driver-facing label was `Start Delivery`.
That recommendation was too broad.

Corrected product truth:

- the stale driver label `Start Delivery` must be removed from
  `dispatch_to_driver`;
- drivers must still be able to take custody without depending on
  admin/operations;
- backend custody can continue to use `dispatch_to_driver`;
- driver-facing copy should be pickup-oriented:
  - `Pick Up For Delivery` when the parcel should later be included in Start
    Delivery Run;
  - `Pick Up For Dropoff` when the parcel is being carried to a partner,
    account, or location handoff;
- this driver pickup keeps `current_status = in_transit` and emits
  `transferred`;
- Start Delivery Run is a separate route-level managed state, not a shipment
  detail action and not a replacement for driver custody pickup;
- that managed run state needs `started_at` and expiry semantics so Confirm
  Delivery can fail closed when the driver is not in an active, non-expired run.

Any implementation prompt for Slice 1 correction should treat the original
"remove driver self-dispatch" recommendation below as superseded.

## 2. Executive Verdict

Slice 1 is ready to prompt with the following decisions baked in:

1. Keep the action key `dispatch_to_driver`. Only its event-type and
   user-facing meaning change. Endpoint, error keys, success copy,
   admin/ops body contract, and portal binding all stay.
2. **Superseded by §1.1**: remove the stale driver `Start Delivery` label, but
   preserve driver self-custody as pickup for route.
3. Block re-dispatch when the current holder is already a driver. With
   driver custody preserving `in_transit`, the existing predicate would
   otherwise let admin/ops re-dispatch to a different driver — that is
   Slice 4's `take_over_delivery` territory and should not leak into
   Slice 1.
4. Acknowledge that `Confirm Delivery` stays disabled until a managed Start
   Delivery Run includes the held delivery shipment. The gap is intentional:
   custody pickup is not the same as starting recipient-facing delivery.

Approved follow-through for Slice 1:

- Correct driver self-custody in Slice 1. Driver "Start Delivery" does not
  belong to `dispatch_to_driver`, but driver pickup-for-route does.
- Block re-dispatch when `current_holder.holder_type === 'driver'`. Driver-to-
  driver movement is Slice 4's `take_over_delivery`, not Slice 1.
- Ship the Slice 1 correction before Delivery Run because the driver must be
  able to pick up custody before any route-level Start Delivery Run can include
  the shipment.
- Leave unused `success.shipment_dispatched_to_driver` alone in Slice 1.
- Defer old event-derivation test-description cleanup until Slice 2 unless it
  directly breaks Slice 1.

## 3. Current Code Truth

### 3.1 Endpoint and route gate

- Route: `POST /shipments/:id/actions/dispatch-to-driver`.
- Definition: [shipments.routes.js:342-350](../../src/modules/shipments/shipments.routes.js#L342-L350).
- Middleware chain:
  - `authMiddleware`
  - `requireAccountContext`
  - `requireAccountRoles(['admin', 'operations', 'driver'])`
  - `dispatchToDriverActionValidation`
  - `validateRequest`
  - `shipmentsController.performDispatchToDriverAction`
- Swagger summary still reads "V1 last-mile dispatch — current
  controller dispatches a driver for last-mile delivery", and the
  description explicitly says the action records `out_for_delivery`
  ([shipments.routes.js:323-337](../../src/modules/shipments/shipments.routes.js#L323-L337)).

### 3.2 Validator

- File: [shipments.validation.js:457-465](../../src/modules/shipments/shipments.validation.js#L457-L465).
- Accepts: `param('id').isMongoId()` and optional `body('driver_user_id').isMongoId()`.
- Roles are not split at the validator. Role-aware "required for
  admin/ops, must equal authenticated user for drivers" rules live in
  the service.

### 3.3 Controller

- File: [shipments.controller.js:1730-1765](../../src/modules/shipments/shipments.controller.js#L1730-L1765).
- Forwards `{ driver_user_id }` from body to the service alongside
  `{ account, user, userRoles, activeMembership, initiated_by_user_id }`.
- Wraps the response as `{ event, shipment_projection }` envelope using
  `formatShipmentEventEnvelope` and `formatShipmentProjectionEnvelope`.
- Error map ([shipments.controller.js:1715-1720](../../src/modules/shipments/shipments.controller.js#L1715-L1720)):
  - `shipment_dispatch_to_driver_not_eligible` → `validation.shipment_dispatch_to_driver_not_eligible`
  - `shipment_dispatch_to_driver_role_invalid` → `validation.shipment_dispatch_to_driver_role_invalid`
  - `shipment_dispatch_driver_user_id_required` → `validation.shipment_dispatch_driver_user_id_required`
  - `shipment_dispatch_driver_invalid` → `validation.shipment_dispatch_driver_invalid`
- HTTP-status mapping ([shipments.controller.js:1722-1728](../../src/modules/shipments/shipments.controller.js#L1722-L1728)):
  - `shipment_not_found` → 404
  - `shipment_event_no_standing` → 403
  - `shipment_dispatch_to_driver_role_invalid` → 403
  - `shipment_event_sequence_conflict` → 409
  - default → 400.
- Success status: 201 with `messageKeys.success.shipmentEventRecorded`
  (the standalone `'success.shipment_dispatched_to_driver'` key in
  [responseMessages.js:306](../../src/utils/responseMessages.js#L306)
  is registered but not used by this handler).

### 3.4 Service orchestrator

- File: `performDispatchToDriverAction` at
  [shipments.service.js:4030-4135](../../src/modules/shipments/shipments.service.js#L4030-L4135).
- Pre-checks:
  - account standing ([4058](../../src/modules/shipments/shipments.service.js#L4058))
  - role must be `admin` / `operations` / `driver`
    ([4048-4051](../../src/modules/shipments/shipments.service.js#L4048-L4051))
  - common eligibility ([4062](../../src/modules/shipments/shipments.service.js#L4062))
- Admin/ops branch ([4069-4090](../../src/modules/shipments/shipments.service.js#L4069-L4090)):
  - re-asserts `received_at` on own active hop
  - requires `driver_user_id` in body
  - looks up the driver's user role via `userRolesRepository.findUserRole`
    and verifies `account_id` and `role: 'driver'` match
- Driver branch ([4091-4103](../../src/modules/shipments/shipments.service.js#L4091-L4103)):
  - if a `driver_user_id` is supplied it must equal the authenticated user
  - actor must have an active driver role on the controlling account
  - effective driver is always the authenticated user
- Event written ([4105-4134](../../src/modules/shipments/shipments.service.js#L4105-L4134)):
  - `event_type: 'out_for_delivery'`
  - `from_holder` snapshot of `shipment.current_holder`
  - `to_holder = { holder_type: 'driver', user_id: <effective driver> }`
- Recording goes through `module.exports.recordShipmentEvent` with no
  `afterProjectionWrite` hook; route_chain is not touched.

### 3.5 Predicates

- `isDispatchToDriverEligibleCommon`
  ([shipments.service.js:3042-3066](../../src/modules/shipments/shipments.service.js#L3042-L3066)):
  - `current_status === 'in_transit'`
  - `isCurrentControllingAccount(shipment, accountId)`
  - `current_holder.holder_type !== 'partner'`
  - `getExpectedRouteReceiverAccountId(shipment) === null`
  - `!isTransferToPartnerEligible(shipment, accountId)`
  - `!isPickupLocationCollectionState(shipment, accountId)`
- `isDispatchToDriverEligibleAdmin`
  ([3073-3078](../../src/modules/shipments/shipments.service.js#L3073-L3078)):
  - common predicate plus own active hop's `received_at` set
- `isDispatchToDriverEligibleDriver`
  ([3084-3088](../../src/modules/shipments/shipments.service.js#L3084-L3088)):
  - common predicate plus `hasActiveDriverRoleInAccount`

### 3.6 Next-action descriptors

- `resolveDispatchToDriverNextAction`
  ([shipments.service.js:3090-3126](../../src/modules/shipments/shipments.service.js#L3090-L3126)):
  - Admin/ops descriptor:
    ```js
    {
      key: 'dispatch_to_driver',
      label: 'Dispatch to Driver',
      endpoint: '/shipments/<id>/actions/dispatch-to-driver',
      method: 'POST',
      requires: [{
        key: 'driver_user_id',
        type: 'driver_select',
        label: 'Dispatch to',
        required: true,
      }],
    }
    ```
  - Driver descriptor:
    ```js
    {
      key: 'dispatch_to_driver',
      label: 'Start Delivery',
      endpoint: '/shipments/<id>/actions/dispatch-to-driver',
      method: 'POST',
      requires: [],
    }
    ```

### 3.7 Cascade rank

- `resolveShipmentNextAction` ordering
  ([shipments.service.js:2444-2575](../../src/modules/shipments/shipments.service.js#L2444-L2575)):
  1. pickup
  2. receive_from_account
  3. report_handover
  4. report_delivered
  5. transfer_to_account
  6. transfer_to_partner
  7. transfer_to_location
  8. **dispatch_to_driver**
  9. confirm_delivery
  10. confirm_collection
- Predicates that prevent dispatch from shadowing earlier ranks:
  - `getExpectedRouteReceiverAccountId !== null` blocks dispatch in
    favour of `receive_from_account` / `report_handover` / `report_delivered`
    / `transfer_to_account`.
  - `isTransferToPartnerEligible(...)` true blocks dispatch in favour of
    `transfer_to_partner`.
  - For admin/ops: `received_at == null` on own active hop blocks
    dispatch in favour of `receive_from_account`.
  - `current_holder.holder_type === 'partner'` blocks dispatch (Slice 1
    surfaces `report_delivered` for the post-partner-handoff shape).
  - `isPickupLocationCollectionState(...)` true blocks dispatch in favour
    of the pickup-location collection branch.
  - `current_status !== 'in_transit'` shifts the cascade out of dispatch
    range entirely (status-disjoint with `confirm_delivery`,
    `confirm_collection`).

### 3.8 Projection

- Handler for `out_for_delivery` events: `applyOutForDelivery`
  ([shipment_events.projection.js:290-298](../../src/modules/shipments/shipment_events.projection.js#L290-L298)):
  - `current_status = 'out_for_delivery'`
  - `current_holder` updated from `event.to_holder`
  - `applyAccountResponsibility` runs but driver `to_holder` is
    non-account, so `current_account_id` is unchanged
    ([applyAccountResponsibility 126-131](../../src/modules/shipments/shipment_events.projection.js#L126-L131)).
- `transferred` projection (`applyTransferred`,
  [219-288](../../src/modules/shipments/shipment_events.projection.js#L219-L288))
  preserves `out_for_delivery` and `delivered` via
  `PRESERVE_ON_TRANSFERRED`; outside those phases it advances/keeps
  `in_transit`. This is exactly the semantics Slice 1 wants —
  no projection change is required.

### 3.9 Confirmation derivation

- Test-pinned in `tests/shipments.event-command.service.test.js`:
  - admin/ops dispatching another driver →
    `recordedConfirmationState() === 'reported'`
    ([line 1110](../../tests/shipments.event-command.service.test.js#L1110)).
  - driver dispatching self →
    `recordedConfirmationState() === 'confirmed'`
    ([line 989](../../tests/shipments.event-command.service.test.js#L989)).
  - admin dispatching another driver →
    `'reported'`
    ([line 1002](../../tests/shipments.event-command.service.test.js#L1002)).

### 3.10 Lifecycle event vocabulary

- `SHIPMENT_EVENT_TYPES` includes both `out_for_delivery` and
  `transferred` ([lifecycle-constants test 26-40](../../tests/shipments.lifecycle-constants.test.js#L26-L40)).
- `dispatch_to_driver` is **explicitly forbidden** as an event type
  ([42-53](../../tests/shipments.lifecycle-constants.test.js#L42-L53)).
- Slice 1's swap of `event_type: 'out_for_delivery'` to
  `event_type: 'transferred'` therefore stays inside the canonical
  vocabulary; no constants test must change.

## 4. Current Action Semantics

### 4.1 Where it's routed

`POST /shipments/:id/actions/dispatch-to-driver` →
`shipmentsController.performDispatchToDriverAction` →
`shipmentsService.performDispatchToDriverAction`.

### 4.2 Request body contract

- Admin/ops:
  ```json
  { "driver_user_id": "<active driver mongo id in controlling account>" }
  ```
  Required (orchestrator throws `shipment_dispatch_driver_user_id_required`
  if missing).
- Driver:
  ```json
  {}
  ```
  An empty body is the contract. Supplying a `driver_user_id` other than
  the authenticated user yields `shipment_dispatch_driver_invalid`.

### 4.3 Roles allowed

Route gate accepts `admin`, `operations`, `driver`
([shipments.routes.js:346](../../src/modules/shipments/shipments.routes.js#L346)).
Service rejects anything else with
`shipment_dispatch_to_driver_role_invalid`
([shipments.service.js:4048-4051](../../src/modules/shipments/shipments.service.js#L4048-L4051)).

### 4.4 Predicate that gates it

`isDispatchToDriverEligibleCommon` (see §3.5). Admin/ops and driver
overlays sit on top of that single predicate.

### 4.5 Event recorded

Today: `event_type: 'out_for_delivery'`
([shipments.service.js:4129](../../src/modules/shipments/shipments.service.js#L4129)).

### 4.6 from_holder / to_holder

- `from_holder`: snapshot of `shipment.current_holder` (account /
  location / driver / partner). If `current_holder` is missing the
  orchestrator throws `shipment_dispatch_to_driver_not_eligible`
  ([4108-4111](../../src/modules/shipments/shipments.service.js#L4108-L4111)).
- `to_holder`: `{ holder_type: 'driver', user_id: <effective_driver> }`.

### 4.7 Projection effects

- `current_status` → `'out_for_delivery'`.
- `current_holder` → `{ holder_type: 'driver', user_id, acquired_at }`.
- `current_account_id` → unchanged (driver `to_holder` is non-account).
- `last_event_at` → event `created_at`.

### 4.8 Route_chain mutation

None. The orchestrator calls `recordShipmentEvent` with no
`afterProjectionWrite` hook ([4126-4134](../../src/modules/shipments/shipments.service.js#L4126-L4134)),
and projection's `applyOutForDelivery` does not touch `route_chain`.

### 4.9 current_account_id mutation

None. Driver `to_holder` is non-account.

### 4.10 Error keys thrown

- `shipment_event_payload_invalid`
- `shipment_event_no_standing`
- `shipment_dispatch_to_driver_role_invalid`
- `shipment_not_found`
- `shipment_dispatch_to_driver_not_eligible`
- `shipment_dispatch_driver_user_id_required`
- `shipment_dispatch_driver_invalid`
- (passthrough) `shipment_event_sequence_conflict`

### 4.11 Controller mappings

See §3.3.

## 5. Current next_action And Scanner Semantics

### 5.1 next_action per role

- Admin and Operations: descriptor at §3.6 with `requires: [{ key: 'driver_user_id', ... }]`.
- Driver: descriptor at §3.6 labelled `Start Delivery`, no requires.
- Test pins:
  - Admin descriptor pinned end-to-end
    ([detail-view integration line 543-568](../../tests/shipments.detail-view.next-action.integration.test.js#L543-L568)).
  - Driver descriptor pinned end-to-end
    ([detail-view integration line 570-584](../../tests/shipments.detail-view.next-action.integration.test.js#L570-L584)
    and the no-reliance variant 600-613).

### 5.2 Cascade rank and shadowing predicates

See §3.7. The non-trivial point for Slice 1: every other action that
ranks above dispatch is gated by a predicate that explicitly **excludes**
the dispatch shape. This works in both directions — when dispatch's
predicate is true, none of the higher-ranked actions match; when one of
those actions matches, dispatch's predicate is false. The cascade is
already designed so that swapping dispatch's downstream effect does
**not** break the cascade order.

### 5.3 Scanner exposure

`resolveScannerAction` ([shipments.service.js:2283-2314](../../src/modules/shipments/shipments.service.js#L2283-L2314))
is status-disjoint:

- `current_status === 'created'` → `pickup`
- `current_status === 'in_transit'` → `transfer_to_location` (via
  `resolveScannerTransferToLocationAction`)
- `current_status === 'out_for_delivery'` → `confirm_delivery` (via
  `resolveScannerConfirmDeliveryAction`)
- All other statuses → `null`.

`dispatch_to_driver` is **never** surfaced by scanner today. The driver
`Start Delivery` descriptor only appears on the portal/mobile shipment
detail view, not on the scanner-result endpoint. After Slice 1 the
scanner exposure stays the same: pickup at created, transfer_to_location
at in_transit, confirm_delivery at out_for_delivery. No scanner change
is required for Slice 1.

## 6. Tests Pinning Current Behavior

### 6.1 Service-level (must change in Slice 1)

`tests/shipments.actions.dispatch-to-driver.service.test.js` —
770 lines, every test in this file is dispatch-specific.

Resolver block (`resolveShipmentNextAction — dispatch_to_driver cascade`):

- L89  — admin sees dispatch_to_driver in own-network in_transit shape
  with no predetermined location.
- L114 — customer-origin admin sees dispatch_to_driver for a private
  fleet customer shipment after pickup.
- L143 — operations sees dispatch_to_driver under the same eligibility.
- L165 — **driver sees `Start Delivery` (no requires)** when actor has
  driver role on B.
- L192 — driver from a wrong account sees null.
- L218 — A admin with B pending downstream still sees
  transfer_to_account, not dispatch.
- L237 — regular partner shipment surfaces transfer_to_partner.
- L254 — post-partner-handoff `current_holder=partner` does NOT surface
  dispatch (instead Slice 1's `report_delivered`).
- L278 — admin with active hop `received_at=null` sees
  receive_from_account.
- L297 — **driver with active hop `received_at=null` still sees
  Start Delivery**.
- L322 — does not surface dispatch when status is not in_transit.

Orchestrator block (`performDispatchToDriverAction`):

- L385 — **admin records `event_type: 'out_for_delivery'`** to the
  selected driver, with a `from_holder` snapshot of the account holder.
- L410 — **driver records `out_for_delivery` to self** (ignores body
  driver_user_id when it matches authenticated user).
- L430 — admin missing `driver_user_id` is rejected.
- L441 — admin with invalid driver is rejected.
- L454 — driver cannot dispatch another driver via body.
- L465 — admin rejected when active hop has `received_at == null`.
- L482 — driver allowed even when active hop has `received_at == null`.
- L498 — pending account receiver blocks dispatch.
- L517 — partner-handoff shape blocks dispatch.
- L533 — post-partner-handoff is rejected.
- L548 — does NOT mutate route_chain (no `updateShipmentRouteChain`,
  no `afterProjectionWrite`).
- L566 — preserves `current_account_id`.
- L582 — admin/ops path produces `reported` confirmation_state.
- L613 — driver path produces `confirmed` confirmation_state.
- L638-678 — generic standing/role/not-found rejections.

Pickup-location collection guard block:

- L702 — admin does NOT see dispatch for the pickup_location
  final-hop received shape (returns `null`).
- L710 — driver does NOT see dispatch for the same shape.
- L718 — admin orchestrator rejects with
  `shipment_dispatch_to_driver_not_eligible`.
- L729 — driver orchestrator rejects with same key.
- L740 — to_address final-hop received shape DOES surface dispatch.
- L756 — pickup_location with status already `ready_for_pickup` never
  surfaces dispatch (cascade returns `confirm_collection` instead).

### 6.2 Endpoint-level (must change in Slice 1)

`tests/shipments.actions.dispatch-to-driver.endpoint-spec.test.js`:

- L90 — admin success returns 201 with mocked event_type and
  current_status both `'out_for_delivery'`. Mock literals must change to
  `'transferred'` and `'in_transit'`.
- L113 — driver success returns 201 with `confirmation_state: 'confirmed'`.
- L133 — admin missing `driver_user_id` → 400 mapped to
  `shipment_dispatch_driver_user_id_required`.
- L149 — invalid driver id at validator → 400.
- L159 — role-gate forbids non-allowed role → 403.
- L170 — `shipment_dispatch_to_driver_role_invalid` → 403.
- L186 — `shipment_event_no_standing` → 403.
- L199 — `shipment_not_found` → 404.
- L212 — `shipment_event_sequence_conflict` → 409.
- L225 — `shipment_dispatch_driver_invalid` → 400.
- L241 — invalid shipment id at validator → 400.

### 6.3 Detail-view next_action integration (must change)

`tests/shipments.detail-view.next-action.integration.test.js`,
describe block at L473:

- L543 — admin sees `Dispatch to Driver` descriptor (label, endpoint,
  requires).
- L570 — driver sees `Start Delivery` descriptor.
- L586 — admin with active hop `received_at=null` sees
  receive_from_account.
- L600 — driver with active hop `received_at=null` still sees
  `Start Delivery`.
- L615 — A admin with B pending downstream sees transfer_to_account
  (cascade precedence).

### 6.4 Projection (must change)

`tests/shipments.projection.test.js`:

- L378 — `out_for_delivery` event moves projection to `out_for_delivery`
  with current_holder = to_holder. Stays valid for route-level
  `start_delivery_run`; not directly broken by Slice 1.
- L398 — `out_for_delivery` to driver does NOT change
  `current_account_id`. Stays valid.
- L421 — **V1 dispatch_to_driver end-state pin**:
  `status='out_for_delivery'`, holder=driver, account=receiving. This
  is the canonical fixture explicitly modelling current
  dispatch-to-driver. Slice 1 must replace it with a `transferred`-event
  fixture asserting `status='in_transit'`, holder=driver, account
  preserved.
- L259 (`describe('transferred event')`) — preserves out_for_delivery
  status when transferring inside last-mile (driver-to-driver). Still
  valid; Slice 4 leans on it.

### 6.5 Confirm-delivery interaction (carries assumption)

`tests/shipments.actions.confirm-delivery.service.test.js`:

- L156 — does not surface confirm_delivery from `in_transit`
  (out_for_delivery is the only confirm_delivery status). The current
  comment explicitly mentions "Pre-Slice-3 the cascade winner here was
  dispatch_to_driver". Slice 1 keeps the in_transit→null path; Slice 3
  changes it.
- L427 — orchestrator rejects when status is not `out_for_delivery`.
  Stays valid through Slice 1; Slice 3 layers the new admin/ops
  in_transit path through `report_delivered`, not confirm_delivery.

### 6.6 Account-custody cascade (cross-checks)

`tests/shipments.actions.account-custody.service.test.js`:

- L268 — comment "V1 dispatch_to_driver owns this slot now" remains
  accurate after Slice 1; the cascade rank is unchanged.
- L1382 — dispatch_to_driver remains BLOCKED for pickup_location
  ready_for_pickup. Slice 1 does not change this.

### 6.7 Event-command derivation (must update labels, not behavior)

`tests/shipments.event-command.service.test.js`:

- L307 — table-driven happy-path matrix for `out_for_delivery` event.
  Stays valid for route-level `start_delivery_run`.
- L989 — driver self → confirmed for `out_for_delivery`. Stays valid for
  delivery-run emitted events.
- L1002 — admin records to_holder driver for someone else → reported.
  Stays valid for Slice 2 and remains valid as the post-Slice-1 rule for
  `transferred` driver to_holder (the derivation key is to_holder
  identity, not event type).
- L1110 — `out_for_delivery: dispatch/admin → reported`. The label says
  "dispatch" but the assertion is about the event derivation, not the
  action. Slice 1 should rename or repoint this so the comment matches
  the new model (the test stays mechanically correct because the rule
  fires on `out_for_delivery` event + admin actor + driver to_holder,
  which is now a delivery-run event shape).

### 6.8 Lifecycle constants (no change required)

`tests/shipments.lifecycle-constants.test.js`:

- L26 — `SHIPMENT_EVENT_TYPES` includes both `out_for_delivery` and
  `transferred`. Slice 1's swap stays inside this set.
- L42 — `dispatch_to_driver` is NOT a canonical event type; Slice 1
  must keep that invariant true (it is, because Slice 1 never adds
  `dispatch_to_driver` as an event_type).

### 6.9 Customer-create flows

`tests/shipments.create.routing.service.test.js`,
`tests/shipments.actions.pickup.service.test.js`,
`tests/shipments.create.contacts-integration.service.test.js`:

- These tests pin pre-pickup state (current_account_id derivation,
  pickup eligibility). They do NOT directly assert dispatch behavior.
- The single customer-create dependency on dispatch is in the dispatch
  resolver test at L114
  (`tests/shipments.actions.dispatch-to-driver.service.test.js`):
  the customer-origin admin sees `dispatch_to_driver` after pickup.
  Slice 1 keeps that surface (label still `Dispatch to Driver`,
  endpoint same), only the post-action lifecycle effect changes.

### 6.10 Scanner

`tests/shipments.scanner-result.pickup.test.js` and
`tests/shipments.scanner-result.slice-4.test.js` cover pickup,
transfer_to_location, and confirm_delivery. **Neither references
`dispatch_to_driver`** — confirmed by `grep`. Scanner is unaffected.

## 7. Portal Dependencies

Repo: `/Users/Faris/shanoo/shanoo-portal`, branch `main`, clean.

### 7.1 Type model

[`src/features/shipments/components/ShipmentDetailView.tsx`](../../../shanoo-portal/src/features/shipments/components/ShipmentDetailView.tsx):

- L83 — `'dispatch_to_driver'` is part of `NextActionKey`.
- L608 — comment notes that `pickup` and `dispatch_to_driver` share the
  driver-select submit pattern.

### 7.2 Renderer

The shipment detail action card derives its UI from the backend
`next_action` descriptor. When `next_action.requires` includes a
`driver_user_id` descriptor with `type: 'driver_select'`, the portal
renders the split driver-select control and submits
`{ driver_user_id }`. The trigger label and the inline Confirm label
both come from `next_action.label` (no portal-side hard-coded copy).

### 7.3 Tests

`src/features/shipments/components/ShipmentDetailView.test.tsx` — the
"Slice 2 dispatch_to_driver driver-select regression" describe block at
L1091 pins:

- Backend descriptor shape (label `Dispatch to Driver`, endpoint, the
  `driver_user_id` requires entry).
- Drivers fetched from `/accounts/users`.
- Submit POST to the dispatch endpoint with `{ driver_user_id }`.
- Trigger and inline Confirm both render the backend label.
- API error path renders the resolved API message.

Slice 1 does not require portal code or test changes — the admin/ops
descriptor stays the same. If Slice 1 removes the driver branch, the
portal still renders nothing for that role (driver `next_action` becomes
`null`) without test churn, because no portal test asserts a driver
`Start Delivery` rendering today.

### 7.4 List view

[`src/features/shipments/lib/shipment-ui.ts`](../../../shanoo-portal/src/features/shipments/lib/shipment-ui.ts):

- L210 / L217 — `'out_for_delivery'` is a tab.
- L224-230 — `TAB_STATUS_MAP.out_for_delivery = ['out_for_delivery']`.

[`src/features/shipments/components/ShipmentsListView.test.tsx`](../../../shanoo-portal/src/features/shipments/components/ShipmentsListView.test.tsx):

- L240 — tab key `shipments_ui.tab_out_for_delivery`.
- L302/309 — clicking the tab issues a query with
  `current_status: 'out_for_delivery'`.

After Slice 1 the `out_for_delivery` tab will simply contain fewer
shipments — those that have been dispatched but not yet started for
delivery now stay under `in_transit`. The tab itself, the mapping, and
the list view tests all stay valid. Product visibility note: Slice 1
should brief stakeholders that the `Out for Delivery` tab gets thinner
until Slice 2 ships.

### 7.5 Locale strings

`out_for_delivery` and `tab_out_for_delivery` strings in
[`src/messages/en.json`](../../../shanoo-portal/src/messages/en.json) and
[`src/messages/ar.json`](../../../shanoo-portal/src/messages/ar.json).
These remain valid because `out_for_delivery` is still the lifecycle
state introduced by route-level Start Delivery Run.

Portal grep for raw `shipment_dispatch` / `shipmentDispatch` returns
zero hits — no API key or copy is duplicated client-side.

## 8. Mobile Dependencies

Repo: `/Users/Faris/shanoo/shanoo-mobile`, branch `main`, clean.

### 8.1 Direct references

`git grep -n "dispatch_to_driver|dispatch-to-driver|Start Delivery|Dispatch to Driver|out_for_delivery"` returns **zero hits**.

### 8.2 Scanner action handling

Mobile is fully backend-driven for scanner-result descriptors:

- [`src/features/scanner/lib/scannerResult.types.ts:9-15`](../../../shanoo-mobile/src/features/scanner/lib/scannerResult.types.ts#L9-L15)
  declares a generic `ScannerAction` shape (`key: string`, `label`,
  `screen`, `endpoint`, `method`).
- [`src/features/scanner/components/ScannerActionConfirmScreen.tsx:33-56`](../../../shanoo-mobile/src/features/scanner/components/ScannerActionConfirmScreen.tsx#L33-L56)
  payload-builder special-cases the legacy `shipment.pickup_from_sender`
  key only. Every other key submits an empty body.

Because backend `resolveScannerAction` does not surface
`dispatch_to_driver`, mobile never receives a dispatch action through
the scanner-result endpoint. Slice 1 does not change scanner exposure,
so mobile remains untouched.

### 8.3 Detail view

Mobile shipment detail uses
[`src/features/shipments/view/lib/getShipmentByTrackingId.api.test.ts`](../../../shanoo-mobile/src/features/shipments/view/lib/getShipmentByTrackingId.api.test.ts)
read-only endpoint; no dispatch action surfaces are wired up on mobile
detail today. No mobile changes required for Slice 1.

## 9. Customer-Create Lifecycle Dependencies

Customer create paths affected by this audit:

- Customer **private fleet** (no route_chain hops, no partner_id):
  - After pickup, admin's next_action today is `dispatch_to_driver`
    (test at
    `tests/shipments.actions.dispatch-to-driver.service.test.js:114`).
  - Slice 1 keeps that surface: admin still sees `Dispatch to Driver`
    with the `driver_user_id` requires entry. The downstream effect
    changes (`in_transit` retained, holder becomes driver, no
    `out_for_delivery` until Slice 2 managed Start Delivery Run).
- Customer **linked / account-backed partner**:
  - Pickup → transfer_to_account → receive_from_account → in_transit
    under the receiving account → dispatch_to_driver. Same Slice 1
    effect: dispatch becomes a custody handoff, not a delivery start.
- Customer **local / off-platform partner**:
  - Reaches `transfer_to_partner`; `dispatch_to_driver` is intentionally
    blocked by predicate. Slice 1 unchanged.
- Customer **network request_pickup**:
  - Pre-pickup state. Slice 1 unchanged.

There are no customer-create tests that assert post-dispatch lifecycle
state. The only customer-create dependency is the post-pickup `next_action`
descriptor surface, which Slice 1 keeps.

## 10. Product Tenant Check

Tenant:

> No account should rely on another account to complete lifecycle work
> once the shipment has become its custody/control responsibility.

### 10.1 Does Slice 1 introduce a new block?

No. Slice 1's `dispatch_to_driver` predicate already requires
`getExpectedRouteReceiverAccountId === null` (no pending downstream
account hop). The current controller can dispatch without depending on
any other account. Slice 1 narrows behavior (custody handoff instead of
faked delivery start) but does not add new dependence.

### 10.2 What does Slice 1 leave for later slices?

- **`start_delivery_run` (Slice 2) — route-responsibility cleanup and active-run
  state**: the route-level action must not blindly block on a pending downstream
  hop when the current controller is intentionally completing final mile. It
  also needs active driver/account run state with `started_at` and expiry
  semantics so `Confirm Delivery` can fail closed when no active, non-expired
  run exists.
- **`report_delivered` current-controller path (Slice 3) —
  route-responsibility cleanup**: same shape; the Path C addition for
  in_transit / out_for_delivery to-address current-controller delivery
  must not regress to a blind pending-hop block. Slice 3's design
  problem.

### 10.3 What stays in Slice 1 vs deferred?

- Slice 1 correction: change dispatch's effect to `transferred`; preserve
  admin/ops dispatch and driver self-custody; remove the driver `Start Delivery`
  label and replace it with pickup-for-route language.
- Slice 2: introduce route-level driver `start_delivery_run`; design active-run
  state, expiry, and route-responsibility cleanup for in_transit→out_for_delivery.
- Slice 3: extend admin/ops `report_delivered` to in_transit /
  out_for_delivery; design route-responsibility cleanup for current-
  controller closure.

The tenant violation Slice 1 must not introduce is not present in the
current Slice 1 design.

## 11. Slice 1 Required Changes

### 11.1 Backend behavior changes

In `src/modules/shipments/shipments.service.js`,
`performDispatchToDriverAction`:

- Change `event_type` from `'out_for_delivery'` to `'transferred'`.
- Keep the same `from_holder` snapshot construction.
- Keep `to_holder = { holder_type: 'driver', user_id }`.
- Keep "no `afterProjectionWrite` hook, no route_chain mutation".
- Add a new predicate clause (or move it into
  `isDispatchToDriverEligibleCommon`): reject when
  `current_holder.holder_type === 'driver'`. This blocks re-dispatch and
  defers driver-to-driver custody movement to Slice 4's
  `take_over_delivery`.

In `resolveDispatchToDriverNextAction`:

- Remove the `driver` branch (return `null` for drivers).
- Keep the admin/ops branch unchanged (label `Dispatch to Driver`,
  `driver_user_id` requires entry).

In `isDispatchToDriverEligibleDriver`:

- Either delete the function (preferred) or leave it returning `false`
  permanently. Slice 0 recommends deletion.

### 11.2 Route gate

In `src/modules/shipments/shipments.routes.js`:

- Drop `driver` from the `requireAccountRoles([...])` array on the
  `/actions/dispatch-to-driver` route.
- Update the Swagger description to remove "the authenticated driver
  dispatches themselves" and "no-reliance rule" prose, and to describe
  the new `transferred` semantics. Keep the explicit "Does NOT mutate
  route_chain" / "Does NOT move current_account_id" assurances — they
  remain true.

### 11.3 Controller

In `src/modules/shipments/shipments.controller.js`:

- Update the inline header comment for `performDispatchToDriverAction`
  (currently "V1 last-mile dispatch handler. Server-derived event payload
  (`out_for_delivery` to the dispatched driver)") to describe the new
  `transferred` semantics.
- Error map and HTTP-status map stay the same.

### 11.4 Service comments / cascade comments

Comments at:

- [shipments.service.js:2480-2495](../../src/modules/shipments/shipments.service.js#L2480-L2495)
  ("dispatch_to_driver — current controller dispatches a driver for
  last-mile delivery") need updating to "current controller hands custody
  to a driver while preserving in_transit".
- [shipments.service.js:3020-3041](../../src/modules/shipments/shipments.service.js#L3020-L3041)
  predicate header ("dispatches a driver for last-mile delivery once
  the shipment is in transit") same edit.
- The "no-reliance rule" prose in the predicate header
  ([3080-3089](../../src/modules/shipments/shipments.service.js#L3080-L3089))
  should be deleted along with the driver branch.

### 11.5 Response messages

In `src/utils/responseMessages.js`:

- Keep `'validation.shipment_dispatch_to_driver_not_eligible'` /
  `'validation.shipment_dispatch_to_driver_role_invalid'` /
  `'validation.shipment_dispatch_driver_user_id_required'` /
  `'validation.shipment_dispatch_driver_invalid'` — copy still fits.
- Optionally update the "Dispatching a driver is not the current
  available action" copy to match new product framing.

### 11.6 No projection change required

`applyTransferred` already keeps `current_status: 'in_transit'` outside
of `PRESERVE_ON_TRANSFERRED` shapes and preserves driver `to_holder`
non-account semantics on `current_account_id`. No edits to
`shipment_events.projection.js` are needed.

### 11.7 No scanner change required

`resolveScannerAction` does not surface `dispatch_to_driver` today and
will not after Slice 1. No edits to scanner resolver paths.

## 12. Slice 1 Expected Files

Backend code (must change):

- [src/modules/shipments/shipments.service.js](../../src/modules/shipments/shipments.service.js)
- [src/modules/shipments/shipments.routes.js](../../src/modules/shipments/shipments.routes.js)
- [src/modules/shipments/shipments.controller.js](../../src/modules/shipments/shipments.controller.js)

Backend code (likely no change but verify):

- [src/modules/shipments/shipments.validation.js](../../src/modules/shipments/shipments.validation.js)
  — keep `dispatchToDriverActionValidation`. `driver_user_id` stays
  optional at the validator; service-level enforcement still works.
- [src/modules/shipments/shipment_events.projection.js](../../src/modules/shipments/shipment_events.projection.js)
  — no change.
- [src/modules/shipments/shipment_route_chain.helpers.js](../../src/modules/shipments/shipment_route_chain.helpers.js)
  — comment refs to "dispatch_to_driver defensive guard" stay
  semantically correct; review wording.
- [src/utils/responseMessages.js](../../src/utils/responseMessages.js)
  — copy review.
- [src/config/messageKeys.shared.json](../../src/config/messageKeys.shared.json)
  — no key removal (compat for clients that read keys directly).

Backend tests (must change):

- [tests/shipments.actions.dispatch-to-driver.service.test.js](../../tests/shipments.actions.dispatch-to-driver.service.test.js)
- [tests/shipments.actions.dispatch-to-driver.endpoint-spec.test.js](../../tests/shipments.actions.dispatch-to-driver.endpoint-spec.test.js)
- [tests/shipments.detail-view.next-action.integration.test.js](../../tests/shipments.detail-view.next-action.integration.test.js)
- [tests/shipments.projection.test.js](../../tests/shipments.projection.test.js)
  (the L421 V1 dispatch end-state pin is the only must-change fixture
  there; keep the other `out_for_delivery` event tests for Slice 2)
- [tests/shipments.event-command.service.test.js](../../tests/shipments.event-command.service.test.js)
  (L1110 description rename only; mechanics unchanged)

Backend tests (review only):

- [tests/shipments.actions.confirm-delivery.service.test.js](../../tests/shipments.actions.confirm-delivery.service.test.js)
  — comment note at L156-160 about "Pre-Slice-3 the cascade winner here
  was dispatch_to_driver" stays accurate through Slice 1.
- [tests/shipments.actions.account-custody.service.test.js](../../tests/shipments.actions.account-custody.service.test.js)
  — comments stay accurate.
- [tests/shipments.lifecycle-constants.test.js](../../tests/shipments.lifecycle-constants.test.js)
  — no change.

Portal (no change for Slice 1):

- `src/features/shipments/components/ShipmentDetailView.tsx`
- `src/features/shipments/components/ShipmentDetailView.test.tsx`
- `src/features/shipments/lib/shipment-ui.ts`
- `src/features/shipments/components/ShipmentsListView.test.tsx`
- locale files

Mobile (no change for Slice 1):

- nothing — there are zero references to `dispatch_to_driver` /
  `out_for_delivery` / `Start Delivery` in the mobile repo.

## 13. Slice 1 Required Tests

### 13.1 Tests to update

In `tests/shipments.actions.dispatch-to-driver.service.test.js`:

- Replace L385 "admin records out_for_delivery" with
  "admin records transferred" (assert
  `payload.event_type === 'transferred'`,
  `payload.to_holder.holder_type === 'driver'`,
  `payload.to_holder.user_id === DRIVER_USER_ID`).
- Replace L410 "driver records out_for_delivery to self" with a driver
  pickup-for-route assertion: driver caller records `transferred`, status stays
  `in_transit`, holder becomes the authenticated driver, and the label is not
  `Start Delivery`.
- Replace L165 / L297 driver `Start Delivery` resolver pins with
  driver pickup labels (`Pick Up For Delivery` / `Pick Up For Dropoff`) for the
  appropriate in-transit shapes.
- Replace L482 "driver allowed even when active hop received_at=null"
  with the corrected driver self-custody rule for the shape product approves.
- Replace L613 "driver path produces confirmed confirmation_state" with
  the corrected driver pickup confirmation-state expectation for a transferred
  event.
- Update the orchestrator setup `recordSpy` mock implementation: change
  `event_type: 'out_for_delivery'` → `'transferred'`, and
  `current_status: 'out_for_delivery'` → `'in_transit'` in the mock
  projection return (lines 367-376).

In `tests/shipments.actions.dispatch-to-driver.endpoint-spec.test.js`:

- Update L93 / L116 mock returns: `event_type: 'transferred'`,
  `current_status: 'in_transit'`.
- Replace L113 driver-success test so it proves driver pickup-for-route returns
  `transferred` / `in_transit`, not `out_for_delivery`.

In `tests/shipments.detail-view.next-action.integration.test.js`:

- Update L570 / L600 driver-facing tests so they assert pickup-for-route labels
  instead of stale `Start Delivery`.
- L543 admin descriptor pin stays valid.
- L586 (admin received_at=null → receive_from_account) stays valid.
- L615 (A admin with B pending downstream → transfer_to_account) stays
  valid.

In `tests/shipments.projection.test.js`:

- Replace L421 "V1 dispatch_to_driver end-state" fixture with a
  `transferred`-event fixture asserting `current_status='in_transit'`,
  `current_holder` is the driver, `current_account_id` is preserved.

### 13.2 Tests to add

Service:

- admin/ops dispatch records `event_type: 'transferred'` (positive).
- post-dispatch projection: `current_status === 'in_transit'`,
  `current_holder.holder_type === 'driver'`,
  `current_account_id` preserved.
- driver self-custody remains allowed without admin/operations.
- next_action: drivers see pickup-for-route labels for eligible in-transit
  custody pickup shapes.
- post-dispatch (driver-held in_transit) — admin/ops do NOT see
  `dispatch_to_driver` again (re-dispatch block).
- post-pickup (driver-held in_transit) — driver detail/scanner shows disabled
  `Confirm Delivery` with `You must start delivery run to confirm` until the
  managed active run exists.

Endpoint:

- 201 admin success returns `event_type: 'transferred'`,
  `current_status: 'in_transit'` (mock-level pin on the new mock).
- driver actor is accepted for the approved self-custody shape.

Detail-view integration:

- B admin (received_at set) sees `Dispatch to Driver` and the same
  requires entry (regression).
- B driver (received_at set) sees the approved pickup-for-route action.

### 13.3 Tests to leave alone

- Cascade ordering tests in
  `tests/shipments.actions.dispatch-to-driver.service.test.js`
  L218 / L237 / L254 / L278 / L322 — predicates are unchanged.
- Pickup-location collection guard block at L683-769 — predicates are
  unchanged.
- Lifecycle constants test.
- Portal `Slice 2 dispatch_to_driver driver-select regression` block.
- Portal list view `out_for_delivery` tab tests.

## 14. Risks And Open Decisions

### 14.1 Risks

1. **Functional gap for own-network to_address**: after custody pickup,
   delivery confirmation remains disabled until Slice 2 introduces managed
   Start Delivery Run. This is correct product flow, not a reason to fake
   `out_for_delivery` during pickup.
   - Mitigation: ship Slice 1 correction first, then Slice 2 managed run.
2. **Driver tab visibility on portal**: `out_for_delivery` tab content
   shrinks until Slice 2 ships.
   - Mitigation: brief stakeholders. No code change.
3. **Re-dispatch shape**: with `in_transit` preserved and driver-held,
   the existing predicate would still allow admin/ops re-dispatch to a
   different driver. Slice 1 must add an "exclude driver-held" guard or
   accept driver-to-driver custody movement at in_transit (not covered
   by Slice 4).
   - Recommendation: add the guard in Slice 1; revisit in Slice 4 if
     product asks for in_transit driver-to-driver hand-offs.
4. **External API consumers** reading the dispatch event stream will see
   the `event_type` shift from `out_for_delivery` to `transferred`.
   Internal portal/mobile clients refresh from projection so they don't
   notice; integration partners might.
   - Mitigation: document in the Slice 1 changelog/release notes.
5. **Stale comments**: a number of `dispatch_to_driver` comments in the
   service and tests still describe "last-mile dispatch" / "no-reliance
   rule". Slice 1 must rewrite, not silently leave behind.
6. **Customer-create regression risk**: the post-pickup `next_action`
   surface for private-fleet customer admin remains
   `dispatch_to_driver`. Slice 1 must keep that test green; the only
   change is the post-action effect, which the test does not assert.

### 14.2 Approved decisions

- **D1 superseded**: do not remove driver self-custody. Remove only the stale
  driver `Start Delivery` label from `dispatch_to_driver`; preserve driver
  pickup-for-route.
- **D2 approved**: block re-dispatch when `current_holder.holder_type ===
  'driver'` in Slice 1. This keeps `in_transit` driver-to-driver movement
  outside Slice 1's scope.
- **D3 updated**: ship the Slice 1 correction before Slice 2. Slice 2 depends on
  drivers being able to pick up custody before a managed Start Delivery Run can
  move eligible held parcels to `out_for_delivery`.
- **D4 approved**: leave `success.shipment_dispatched_to_driver` alone in Slice
  1. It is unused by the current dispatch handler and has no functional impact.
- **D5 approved**: defer the old "out_for_delivery: dispatch/admin → reported"
  derivation test label/comment cleanup until Slice 2 unless it directly breaks
  Slice 1.

## 15. Commands And Evidence

Working directory: `/Users/Faris/shanoo/shanoo-api`. Branch:
`feature/delivery-run-slice-0-dispatch-audit`.

### 15.1 Branch setup

```bash
pwd
git status --short --branch
git fetch origin
git log --oneline -3 origin/main
git checkout -b feature/delivery-run-slice-0-dispatch-audit
```

### 15.2 Backend grep

```bash
git grep -n "dispatch_to_driver" -- 'src/'
git grep -n "performDispatchToDriverAction" -- 'src/'
git grep -n "isDispatchToDriverEligible" -- 'src/'
git grep -n "resolveDispatchToDriverNextAction" -- 'src/'
git grep -n "out_for_delivery" -- 'src/'
git grep -n "Start Delivery" -- 'src/' 'tests/'
git grep -n "Dispatch to Driver" -- 'src/' 'tests/'
git grep -n "confirm_delivery" -- 'src/modules/shipments/'
git grep -n "scanner" -- 'src/modules/shipments/'
git grep -n "shipment_dispatch" -- 'src/' 'tests/'
git grep -n "applyOutForDelivery\|applyTransferred\|applyDelivered" -- 'src/'
```

### 15.3 Test discovery

```bash
find . -path ./node_modules -prune -o -type f \( -name "*.test.js" -o -name "*.spec.js" \) -print \
    | xargs grep -l "dispatch_to_driver\|dispatch-to-driver\|performDispatchToDriverAction\|isDispatchToDriverEligible\|resolveDispatchToDriverNextAction"
grep -nE "describe\(|it\(|test\(" tests/shipments.actions.dispatch-to-driver.service.test.js
grep -nE "describe\(|it\(|test\(" tests/shipments.actions.dispatch-to-driver.endpoint-spec.test.js
grep -nE "describe\(|it\(" tests/shipments.detail-view.next-action.integration.test.js
grep -nE "describe\(|it\(" tests/shipments.projection.test.js
grep -nE "describe\(|it\(" tests/shipments.lifecycle-constants.test.js
grep -nE "describe\(|it\(" tests/shipments.event-command.service.test.js
grep -n "out_for_delivery" tests/shipments.actions.confirm-delivery.service.test.js
```

### 15.4 Portal grep

```bash
cd /Users/Faris/shanoo/shanoo-portal
git status --short --branch
git grep -n "dispatch_to_driver"
git grep -n "Start Delivery"
git grep -n "Dispatch to Driver"
git grep -n "out_for_delivery"
git grep -n "shipment_dispatch\|shipmentDispatch"
```

Result summary:

- `dispatch_to_driver`, `Dispatch to Driver`, `out_for_delivery`
  matched only in
  `src/features/shipments/components/ShipmentDetailView.tsx`,
  `src/features/shipments/components/ShipmentDetailView.test.tsx`,
  `src/features/shipments/components/ShipmentsListView.test.tsx`,
  `src/features/shipments/lib/shipment-ui.ts`,
  `src/messages/en.json`, `src/messages/ar.json`.
- `Start Delivery` returned **zero hits** in portal.
- `shipment_dispatch` / `shipmentDispatch` returned **zero hits** in
  portal.

### 15.5 Mobile grep

```bash
cd /Users/Faris/shanoo/shanoo-mobile
git status --short --branch
git grep -n "dispatch_to_driver"
git grep -n "Start Delivery"
git grep -n "Dispatch to Driver"
git grep -n "out_for_delivery"
git grep -n "shipment_dispatch\|shipment.dispatch"
```

Result summary:

- All searches above returned **zero hits** in the mobile repo. Mobile
  has no references to dispatch, out_for_delivery, or any related
  copy. Backend `resolveScannerAction` does not surface
  `dispatch_to_driver`, so mobile remains unaffected by Slice 1.

### 15.6 Verification (audit-doc only)

```bash
git diff --check -- docs/architecture/delivery-run-slice-0-dispatch-audit.md
git status --short --branch
git diff --name-only
git ls-files --others --exclude-standard
```
