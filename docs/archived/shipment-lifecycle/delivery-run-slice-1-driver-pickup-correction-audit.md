# Delivery Run Slice 1 Correction — Driver Pickup Audit

> **Historical note — superseded.** This is the pre-implementation audit for Delivery Run Slice 1 (corrected `dispatch_to_driver` to record `transferred` and preserve `in_transit`). Slice 1 has shipped. Current truth lives in [`shipment-lifecycle-architecture.md`](../../architecture/shipment-lifecycle-architecture.md) § Lifecycle Flows → `dispatch_to_driver`, § API Surface → Action Endpoint Matrix, and § Delivery Run Subsystem. The plan / slices docs this audit cited are also archived alongside this file. Code and tests remain authoritative.

## 1. Branch

- Working directory: `/Users/Faris/shanoo/shanoo-api`.
- Branch: `feature/delivery-run-slice-1-driver-pickup-audit`.
- Created from up-to-date `origin/main` (`git pull --ff-only` was clean — `Already up to date.`).
- Confirmed `main` includes:
  - `128be17 docs: correct delivery run pickup semantics`
  - `a88f27f fix: make dispatch to driver a custody handoff`
  - `5ef4443 docs: audit dispatch to driver lifecycle contract`
  - `3524aa8 docs: plan delivery run lifecycle correction`
- No commits, no pushes, working tree clean apart from this audit doc.

## 2. Files Changed

- One new untracked file: `docs/architecture/delivery-run-slice-1-driver-pickup-correction-audit.md`.
- No production code, no tests, no portal/mobile, no other docs.

## 3. Current Post-Slice-1 Code Truth

### 3.1 Route gate — driver removed

[shipments.routes.js:348-356](../../src/modules/shipments/shipments.routes.js#L348-L356):

```js
router.post(
    '/:id/actions/dispatch-to-driver',
    authMiddleware,
    requireAccountContext,
    requireAccountRoles(['admin', 'operations']),
    dispatchToDriverActionValidation,
    validateRequest,
    shipmentsController.performDispatchToDriverAction
);
```

The `'driver'` role was removed. Drivers are blocked at the route gate
with HTTP 403 before they can reach the controller.

Swagger description ([shipments.routes.js:325-343](../../src/modules/shipments/shipments.routes.js#L325-L343))
explicitly says "Admin/operations only. Drivers cannot call this
endpoint."

### 3.2 Service orchestrator role check — driver rejected

[shipments.service.js:4040-4043](../../src/modules/shipments/shipments.service.js#L4040-L4043):

```js
const role = activeMembership?.role;
if (role !== 'admin' && role !== 'operations') {
    throw new Error('shipment_dispatch_to_driver_role_invalid');
}
```

A driver actor is rejected at the orchestrator before any predicate or
shipment lookup runs — even when the route gate is bypassed (e.g. an
internal caller with admin standing).

The service body handling ([shipments.service.js:4068-4080](../../src/modules/shipments/shipments.service.js#L4068-L4080))
unconditionally requires `body.driver_user_id` and looks up the driver
membership via `userRolesRepository.findUserRole`. There is no longer a
"if role === 'driver': supplied is optional, default to auth user" branch.

### 3.3 Resolver — driver branch removed

[shipments.service.js:3093-3117](../../src/modules/shipments/shipments.service.js#L3093-L3117):

```js
function resolveDispatchToDriverNextAction({ shipment, account, role, shipmentId }) {
    const endpoint = `/shipments/${shipmentId}/actions/dispatch-to-driver`;

    if (role === 'admin' || role === 'operations') {
        if (!isDispatchToDriverEligibleAdmin(shipment, account._id)) return null;
        return {
            key: 'dispatch_to_driver',
            label: 'Dispatch to Driver',
            endpoint,
            method: 'POST',
            requires: [
                {
                    key: 'driver_user_id',
                    type: 'driver_select',
                    label: 'Dispatch to',
                    required: true,
                },
            ],
        };
    }

    // Drivers do not initiate `dispatch_to_driver`. They must receive
    // null here so no stale label appears on driver detail views.
    return null;
}
```

The signature lost `user` and `userRoles` arguments. The function
`isDispatchToDriverEligibleDriver` was deleted entirely — see the diff
in [a88f27f](https://github.com/shanoo-io/shanoo-api/commit/a88f27f).

### 3.4 Common predicate — re-dispatch block kept

[shipments.service.js:3049-3079](../../src/modules/shipments/shipments.service.js#L3049-L3079):

```js
function isDispatchToDriverEligibleCommon(shipment, accountId) {
    if (!shipment || !accountId) return false;
    if (shipment.current_status !== 'in_transit') return false;
    if (!isCurrentControllingAccount(shipment, accountId)) return false;
    if (shipment.current_holder && shipment.current_holder.holder_type === 'partner') {
        return false;
    }
    // Re-dispatch block: a shipment already held by a driver is in
    // `in_transit` driver custody. Moving it to a different driver is
    // Slice 4's `take_over_delivery`, not Slice 1's dispatch.
    if (shipment.current_holder && shipment.current_holder.holder_type === 'driver') {
        return false;
    }
    if (getExpectedRouteReceiverAccountId(shipment) !== null) return false;
    if (isTransferToPartnerEligible(shipment, accountId)) return false;
    if (isPickupLocationCollectionState(shipment, accountId)) return false;
    return true;
}
```

The re-dispatch block (driver-held shape returns false) is the only
predicate change Slice 1 added beyond the role/branch removal. This is
the correct guard and must NOT be reverted.

### 3.5 Event emitted

[shipments.service.js:4108-4117](../../src/modules/shipments/shipments.service.js#L4108-L4117):

```js
return module.exports.recordShipmentEvent(
    shipmentId,
    {
        event_type: 'transferred',
        from_holder: fromHolder,
        to_holder: toHolder,
    },
    { account, user, initiated_by_user_id }
);
```

Event swap is correct: `transferred` instead of `out_for_delivery`.
Status preservation, holder change, account preservation, route_chain
non-mutation are all intact via projection's `applyTransferred`.

### 3.6 Cascade rank — comment now says admin/ops only

[shipments.service.js:2480-2487](../../src/modules/shipments/shipments.service.js#L2480-L2487):

```text
//   8. dispatch_to_driver     (admin/ops current controller hands
//                              custody to a driver while preserving
//                              `in_transit` — predicate excludes the
//                              partner-handoff, pending-account-hop,
//                              and already-driver-held shapes so the
//                              upstream branches always own those.
//                              Drivers do not see this action.)
```

### 3.7 Scanner — unchanged

[shipments.service.js:2283-2314](../../src/modules/shipments/shipments.service.js#L2283-L2314).
`resolveScannerAction` still has three status branches:

- `created` → `pickup`
- `in_transit` → `transfer_to_location` (driver must already be current_holder)
- `out_for_delivery` → `confirm_delivery` (driver must be current_holder)

There is **no scanner branch for "driver pickup"**. A driver scanning a
shipment they do not yet hold gets `result_type: shipment_view`.

### 3.8 Controller / error map / validator

- Controller header rewritten to "Custody-handoff dispatch handler" with
  no driver mention ([shipments.controller.js:1712-1720](../../src/modules/shipments/shipments.controller.js#L1712-L1720)).
- `SHIPMENT_DISPATCH_TO_DRIVER_ERROR_KEY_MAP` and HTTP-status map are
  untouched — `shipment_dispatch_to_driver_role_invalid` still maps to
  403, the other dispatch-specific keys keep their existing mappings.
- Validator unchanged ([shipments.validation.js:462-465](../../src/modules/shipments/shipments.validation.js#L462-L465)) —
  `driver_user_id` is still optional at the wire and required at the
  service for admin/ops.

### 3.9 Tests — driver-removal pinned end-to-end

`tests/shipments.actions.dispatch-to-driver.service.test.js`:

- L200 — "B driver does NOT see dispatch_to_driver — drivers no longer surface this action".
- L328 — "B driver with B active hop received_at=null does NOT see dispatch_to_driver (driver branch is removed in Slice 1)".
- L483 — "driver self-dispatch is rejected at the orchestrator role check".
- L498 — "driver supplying their own user_id is still rejected (driver branch removed)".
- L533 — "driver attempting to dispatch another driver via body is rejected at the role check".
- L565 — "driver actor is rejected even on the received_at=null shape that previously took the no-reliance path".
- L848 — "driver orchestrator rejects dispatch with role_invalid (driver branch removed in Slice 1)".

`tests/shipments.actions.dispatch-to-driver.endpoint-spec.test.js`:

- L114 — "driver actor is rejected by the route gate (driver branch removed in Slice 1)" (asserts HTTP 403).

`tests/shipments.detail-view.next-action.integration.test.js`:

- L571 — "B driver (received_at set) does NOT see dispatch_to_driver".
- L595 — "B driver with active hop received_at=null does NOT see dispatch_to_driver (driver branch removed; pre-Slice-1 no-reliance path is gone)".

`tests/shipments.projection.test.js`:

- L421 — projection end-state pin is correct: `transferred` event,
  status stays `in_transit`, holder=driver, account preserved. Stays
  valid through the correction.

`tests/shipments.scanner-result.pickup.test.js`:

- L217 — `expect(serialized).not.toMatch(/dispatch-to-driver/)`. Pickup
  scanner result excludes dispatch endpoint string. Stays valid.

`tests/shipments.scanner-result.slice-4.test.js` — covers the existing
three scanner branches; no dispatch reference.

## 4. Wrong Behavior Introduced By Slice 1

Per Slice 0 audit §1.1 product correction, Slice 1 over-shot the target.
The issue is not the lifecycle change; it is the loss of driver
self-custody.

### 4.1 Tenant violation

The product tenant from the lifecycle correction plan and Slice 0
audit:

> No account should rely on another account to complete lifecycle work
> once the shipment has become its custody/control responsibility.

Today a driver cannot take custody of a shipment without admin or
operations dispatching them first. That makes the driver dependent on
admin/ops to begin a delivery run, which violates the tenant for the
own-network and customer-private-fleet shapes specifically.

### 4.2 Stale label was over-corrected

Slice 0 §1.1 explicitly authorises removing the stale `Start Delivery`
label from `dispatch_to_driver`, while preserving driver self-custody:

> the stale driver label `Start Delivery` must be removed from
> `dispatch_to_driver`;
> drivers must still be able to take custody without depending on
> admin/operations;
> backend custody can continue to use `dispatch_to_driver`;

Slice 1 removed both the label and the branch.

### 4.3 Symptoms in the codebase

- Route gate accepts only admin/ops.
- Orchestrator role check rejects driver actors with
  `shipment_dispatch_to_driver_role_invalid` before the predicate runs.
- Resolver returns `null` for any driver caller.
- `isDispatchToDriverEligibleDriver` predicate is deleted.
- Tests pin "driver does not see / cannot call" rather than the
  corrected pickup-for-route behavior.

### 4.4 Functional gap pin

`tests/shipments.detail-view.next-action.integration.test.js:609` pins
"post-dispatch admin/ops on a driver-held in_transit own-network
to_address shipment receives next_action: null (Slice 1 functional gap
pin)". That gap is product-correct (admin/ops have done their part;
driver hasn't started run yet) — but it's currently reachable only after
admin/ops dispatch. With the correction, driver self-dispatch must be
the path that fills the gap *before* admin/ops are involved.

## 5. Minimal Correction Plan

The correction is restoration plus a label rule. No re-architecting.

### 5.1 Restore route gate

[shipments.routes.js:352](../../src/modules/shipments/shipments.routes.js#L352):

Change

```js
requireAccountRoles(['admin', 'operations']),
```

back to

```js
requireAccountRoles(['admin', 'operations', 'driver']),
```

Update the Swagger summary/description ([shipments.routes.js:325-343](../../src/modules/shipments/shipments.routes.js#L325-L343))
to describe both branches:

- Admin/operations dispatch a selected active driver and supply
  `driver_user_id`.
- Drivers self-pickup with an empty body; supplying a `driver_user_id`
  that does not match the authenticated user is rejected.
- Both branches emit `transferred`, preserve `in_transit`, change
  `current_holder` to the driver, preserve `current_account_id`, and
  do not mutate `route_chain`.
- Re-dispatch is rejected when the shipment is already driver-held.

### 5.2 Restore service orchestrator driver branch

[shipments.service.js:4040-4080](../../src/modules/shipments/shipments.service.js#L4040-L4080):

- Accept `'driver'` in the role check:
  ```js
  if (role !== 'admin' && role !== 'operations' && role !== 'driver') {
      throw new Error('shipment_dispatch_to_driver_role_invalid');
  }
  ```
- Re-introduce the role branching for `effectiveDriverUserId`:
  - Admin/ops branch keeps the existing `findActiveHopForAccount`
    accepted-custody check, the body `driver_user_id` requirement, the
    `userRolesRepository.findUserRole` lookup, and
    `effectiveDriverUserId = String(supplied)`.
  - Driver branch:
    - skip the accepted-custody (`received_at`) check (no-reliance
      rule);
    - if `payload.driver_user_id` is supplied and differs from
      `user.user_id`, throw `shipment_dispatch_driver_invalid`;
    - require `hasActiveDriverRoleInAccount(userRoles, user.user_id, controllingAccountId)`,
      otherwise throw `shipment_dispatch_driver_invalid`;
    - `effectiveDriverUserId = String(user.user_id)`.

The pre-Slice-1 driver branch is the canonical shape — it can be
restored verbatim from commit [a88f27f](../../). The re-dispatch block
in `isDispatchToDriverEligibleCommon` already covers driver-to-driver
re-pickup, so no extra guard is needed there.

### 5.3 Restore driver eligibility predicate

[shipments.service.js (deleted Slice 1)](../../src/modules/shipments/shipments.service.js):

```js
function isDispatchToDriverEligibleDriver(shipment, accountId, userRoles, userId) {
    if (!isDispatchToDriverEligibleCommon(shipment, accountId)) return false;
    if (!hasActiveDriverRoleInAccount(userRoles, userId, String(accountId))) return false;
    return true;
}
```

This is unchanged from the pre-Slice-1 implementation. Common predicate
(now with the re-dispatch block) plus active driver role on the
controlling account.

### 5.4 Restore resolver driver branch with new label rule

[shipments.service.js:3093-3117](../../src/modules/shipments/shipments.service.js#L3093-L3117):

- Re-add `user` and `userRoles` to the function signature.
- Keep the admin/ops branch as-is.
- Add the driver branch:
  ```js
  if (role === 'driver') {
      if (!user || !user.user_id) return null;
      if (!isDispatchToDriverEligibleDriver(shipment, account._id, userRoles, user.user_id)) {
          return null;
      }
      return {
          key: 'dispatch_to_driver',
          label: resolveDriverPickupLabel(shipment),
          endpoint,
          method: 'POST',
          requires: [],
      };
  }
  ```
- `resolveDriverPickupLabel` is the new helper described in §6.

### 5.5 Restore call-site arguments in the cascade

[shipments.service.js:2546-2554](../../src/modules/shipments/shipments.service.js#L2546-L2554):

```js
const dispatch = resolveDispatchToDriverNextAction({
    shipment,
    account,
    user,
    userRoles,
    role,
    shipmentId,
});
```

`user` and `userRoles` are already in scope at the cascade site
(`resolveShipmentNextAction` accepts them — see
[shipments.service.js:2444](../../src/modules/shipments/shipments.service.js#L2444)),
so this is purely re-passing them through.

### 5.6 Cascade comment

[shipments.service.js:2480-2487](../../src/modules/shipments/shipments.service.js#L2480-L2487)
must be updated to drop "Drivers do not see this action" and replace it
with "Drivers see a pickup-for-route descriptor with label derived from
delivery shape".

### 5.7 Controller header

[shipments.controller.js:1712-1720](../../src/modules/shipments/shipments.controller.js#L1712-L1720)
header rewrite must include both branches: admin/ops dispatch and
driver self-pickup.

### 5.8 No projection change

Projection is already correct — `transferred` to a driver to_holder
keeps `in_transit`, updates the holder, leaves `current_account_id`
alone. No edits to `shipment_events.projection.js`.

### 5.9 No event-vocabulary change

`SHIPMENT_EVENT_TYPES` already includes `transferred` and forbids
`dispatch_to_driver` as an event type. No edits to lifecycle constants.

### 5.10 No portal change

Portal renders the backend `next_action` descriptor verbatim. The new
driver descriptor (with `Pick Up For Delivery` / `Pick Up For Dropoff`
label and an empty `requires`) flows through the existing renderer.

### 5.11 No mobile change in this slice

Mobile shipment detail view shows the backend `next_action` descriptor
the same way portal does — once driver `next_action` is restored, the
mobile detail view will show the new pickup label automatically. No
mobile edits.

The scanner question is decided in §7 (defer to Slice 6).

### 5.12 No response-message changes

All four `validation.shipment_dispatch_*` keys keep their meaning. The
admin-oriented "Dispatching a driver is not the current available
action…" copy still reads correctly for admin/ops; drivers only see the
short `not_eligible` key, never the prose copy verbatim. Optionally
adjust copy in a later docs-only pass.

## 6. Exact Label Decision

### 6.1 Rule

For the driver branch of `resolveDispatchToDriverNextAction`, the
descriptor `label` is determined by shipment fields visible on the
detail-view payload:

```js
function resolveDriverPickupLabel(shipment) {
    if (
        shipment.delivery_type === 'to_address'
        && !shipment.pickup_location_id
    ) {
        return 'Pick Up For Delivery';
    }
    return 'Pick Up For Dropoff';
}
```

The rule is intentionally derived from durable shipment plan fields,
not from cascade re-evaluation, because the label must be stable for the
duration that the action is offered.

### 6.2 Why this matches code truth

- Dispatch eligibility predicate
  (`isDispatchToDriverEligibleCommon`, [shipments.service.js:3049-3079](../../src/modules/shipments/shipments.service.js#L3049-L3079))
  excludes shapes where the next operational step is a partner / account
  handoff:
  - `getExpectedRouteReceiverAccountId !== null` blocks pending account
    receivers (those would surface `transfer_to_account` /
    `report_handover`).
  - `isTransferToPartnerEligible` blocks partner-handoff shapes.
  - `isPickupLocationCollectionState` blocks final-hop pickup-location
    collection.
- Therefore, when dispatch eligibility holds, the only remaining
  "dropoff next" shape is "shipment will be carried to a planned
  intermediate or final location": that is exactly what
  `pickup_location_id` encodes.
- `delivery_type === 'to_address' && !pickup_location_id` is the
  final-mile shape — the only one Slice 2 will move to
  `out_for_delivery` via Start Delivery Run. So that shape gets
  `Pick Up For Delivery`.
- Every other dispatch-eligible shape has a planned dropoff target
  (either a `pickup_location_id` set, or `delivery_type === 'pickup_location'`)
  and gets `Pick Up For Dropoff`.

### 6.3 Cascade interaction caveat

`transfer_to_location` (rank 7) for admin/ops fires whenever
`pickup_location_id` is set and the current_holder is not already a
location/partner. So in practice, the "Pick Up For Dropoff" shape
rarely surfaces dispatch_to_driver to admin/ops — admin sees
`transfer_to_location` first.

Drivers do NOT have this shadowing problem: `transfer_to_location` for
drivers requires the driver to already be the current_holder
([shipments.service.js:3209-3217](../../src/modules/shipments/shipments.service.js#L3209-L3217)),
which is impossible before they've picked up. So driver dispatch
correctly surfaces "Pick Up For Dropoff" for the planned-location shape
even when admin/ops would see `transfer_to_location`.

### 6.4 Backend authority

Both labels are emitted by the backend `next_action` descriptor; portal
and mobile must render them verbatim. There is no client-side eligibility
inference. This matches the lifecycle-correction plan §7.0
"`next_action` is part of every slice".

## 7. Scanner Question

### 7.1 Decision: defer scanner exposure to Slice 6

The minimal correction restores backend driver self-custody and the
detail-view descriptor. Adding a scanner branch for "driver scans a
shipment they do not yet hold to take custody" is a NEW UX, not a
restoration. Per the slices doc §9 (`Slice 6 — Mobile Scanner And Run
UX`), scanner additions for driver pickup belong to that slice.

### 7.2 Why not now

`resolveScannerAction` ([shipments.service.js:2283-2314](../../src/modules/shipments/shipments.service.js#L2283-L2314))
is a status-disjoint dispatch. The `in_transit` branch currently calls
`resolveScannerTransferToLocationAction`, which requires the driver to
already be the current_holder. To surface driver pickup via scanner,
that branch would have to:

1. First check `dispatch_to_driver` driver eligibility (driver NOT
   current_holder, current account is controller, etc.).
2. Fall through to `transfer_to_location` if the driver IS the current
   holder.

That ordering change is non-trivial and adds a new mobile UX surface —
exactly what Slice 6 is scoped for. Doing it inside the Slice 1
correction would broaden scope beyond "restore what Slice 1 removed".

### 7.3 What Slice 6 owns

- New scanner branch for `in_transit` non-holder-driver shapes
  surfacing the same `dispatch_to_driver` action with a scanner-style
  descriptor (likely `screen: 'confirm'`, `method: 'POST'`,
  `endpoint: /shipments/<id>/actions/dispatch-to-driver`).
- Mobile UX for confirming custody pickup (similar to confirm_delivery
  hold-to-confirm).
- Tests in `tests/shipments.scanner-result.*.test.js`.

### 7.4 Detail-view-only is enough for the correction

Mobile shipment detail view (read-only by tracking id, separate from
the scanner-result endpoint) already renders backend `next_action`
descriptors. Once the resolver's driver branch is restored, both portal
and mobile detail views show the new pickup label without any
client-side change.

## 8. Tests Currently Pinning The Wrong Behavior

### 8.1 Service-level (must change)

`tests/shipments.actions.dispatch-to-driver.service.test.js`:

- L200 "B driver does NOT see dispatch_to_driver — drivers no longer
  surface this action" → must change to "B driver sees pickup label
  (Pick Up For Delivery / Pick Up For Dropoff) for the matching shape".
- L201-L203 — supporting comment "Slice 1 removes the driver branch
  from dispatch_to_driver. The legacy driver `Start Delivery`
  descriptor is gone; drivers must not see a stale dispatch_to_driver
  surface." — comment must be rewritten to "Slice 1 corrected: drivers
  see pickup-for-route labels, not the stale `Start Delivery` label."
- L328 "B driver with B active hop received_at=null does NOT see
  dispatch_to_driver (driver branch is removed in Slice 1)" → must
  change to "B driver with active hop received_at=null still sees
  pickup label (no-reliance rule restored)".
- L483 "driver self-dispatch is rejected at the orchestrator role
  check" → must change to "driver self-dispatch records `transferred`
  with to_holder = auth user".
- L498 "driver supplying their own user_id is still rejected (driver
  branch removed)" → must change to "driver supplying their own
  user_id is admitted (effective driver = auth user)".
- L533 "driver attempting to dispatch another driver via body is
  rejected at the role check" → must change to "driver supplying a
  different user_id is rejected with `shipment_dispatch_driver_invalid`"
  (the pre-Slice-1 error key, not `_role_invalid`).
- L565 "driver actor is rejected even on the received_at=null shape
  that previously took the no-reliance path" → must change to "driver
  actor IS admitted on the received_at=null shape (no-reliance rule
  restored)".
- L848 "driver orchestrator rejects dispatch with role_invalid
  (driver branch removed in Slice 1)" → must change to "driver
  orchestrator rejects dispatch with
  `shipment_dispatch_to_driver_not_eligible` for the pickup_location
  final-hop received shape" (the predicate still blocks it; the role
  check no longer does).

### 8.2 Endpoint-level (must change)

`tests/shipments.actions.dispatch-to-driver.endpoint-spec.test.js`:

- L114 "driver actor is rejected by the route gate (driver branch
  removed in Slice 1)" → must change to "driver actor is admitted by
  the route gate; orchestrator records `transferred` to self".
  - The matching mock setup at L92-L100 already returns
    `event_type: 'transferred'` and `current_status: 'in_transit'` —
    that mock can be reused for the driver case.

### 8.3 Detail-view integration (must change)

`tests/shipments.detail-view.next-action.integration.test.js`:

- L571 "B driver (received_at set) does NOT see dispatch_to_driver —
  drivers no longer surface this action" → must change to "B driver
  (received_at set) sees Pick Up For Delivery for to_address shipment
  with no pickup_location_id".
- L595 "B driver with active hop received_at=null does NOT see
  dispatch_to_driver (driver branch removed; pre-Slice-1 no-reliance
  path is gone)" → must change to "B driver with active hop
  received_at=null still sees Pick Up For Delivery (no-reliance rule
  restored)".
- L609 "post-dispatch admin/ops on a driver-held in_transit own-network
  to_address shipment receives next_action: null (Slice 1 functional
  gap pin)" → STAYS VALID; the re-dispatch block keeps admin/ops
  next_action null after pickup. But add a sibling test pinning that
  the *driver* who is the new current_holder also receives
  `next_action: null` after pickup (no Slice 2 surface yet).

### 8.4 Tests that stay valid (regression coverage)

- L121 "customer origin admin sees dispatch_to_driver for a
  private-fleet customer shipment whose driver has not yet picked up
  (account-held in_transit)" — admin/ops surface unchanged.
- L153 "customer origin admin does NOT see dispatch_to_driver once the
  shipment is driver-held (re-dispatch block; cascade returns null)" —
  re-dispatch block stays.
- L347 "admin does NOT see dispatch_to_driver when current_holder is
  already a driver (resolver-level re-dispatch block)" — re-dispatch
  block stays.
- L586 "admin rejected when current_holder is already a driver
  (re-dispatch block)" — orchestrator-level re-dispatch block stays.
- L643 "isDispatchToDriverEligibleCommon (via resolver + orchestrator)
  rejects the driver-held shape consistently" — stays.
- All cascade-precedence tests (`transfer_to_account` /
  `transfer_to_partner` / pickup_location collection guard) — stay.
- L421 projection end-state pin — stays.
- Endpoint validator / role-gate / 5xx-mapping tests — stay (just the
  "driver-rejected-at-route" test from §8.2 needs to change).

## 9. Tests To Add Or Change

### 9.1 New tests

`tests/shipments.actions.dispatch-to-driver.service.test.js`:

- "B driver in in_transit own-network shape sees `Pick Up For Delivery`
  when `delivery_type='to_address'` and `pickup_location_id` is null".
  Pins `key: 'dispatch_to_driver'`, `label: 'Pick Up For Delivery'`,
  `requires: []`, correct endpoint.
- "B driver in in_transit shape with `pickup_location_id` set sees
  `Pick Up For Dropoff`". Pins the alternate label.
- "B driver in in_transit `delivery_type='pickup_location'` shape sees
  `Pick Up For Dropoff`". Pins the delivery_type-only path to the same
  label.
- "Driver self-dispatch records `transferred` with `to_holder.user_id ===
  auth user`, projection stays `in_transit`, holder becomes auth user".
- "Driver self-dispatch on the active-hop received_at=null shape is
  admitted (no-reliance rule restored)".
- "Driver supplying their own user_id in the body is admitted; the
  effective dispatched driver is the auth user".
- "Driver supplying a different user_id is rejected with
  `shipment_dispatch_driver_invalid`".
- "Driver does NOT see dispatch_to_driver when current_holder is already
  a driver (predicate's re-dispatch block fires for drivers too)".
- "Driver scanning a partner-handoff shape does NOT see dispatch
  (predicate excludes)".

`tests/shipments.actions.dispatch-to-driver.endpoint-spec.test.js`:

- "Driver success — empty body returns 201 with `transferred` event,
  `current_status: 'in_transit'`, `current_holder.user_id` is the auth
  driver".
- "Driver supplying their own user_id explicitly is admitted (201)".
- "Driver supplying a different user_id maps to 400
  `validation.shipment_dispatch_driver_invalid`".

`tests/shipments.detail-view.next-action.integration.test.js`:

- "B driver (received_at set) sees `Pick Up For Delivery` descriptor"
  (replaces L571).
- "B driver (received_at=null) sees `Pick Up For Delivery` descriptor
  (no-reliance)" (replaces L595).
- "Customer origin driver sees `Pick Up For Delivery` for private-fleet
  to_address customer shipment after admin pickup" — exercises the
  customer flow.
- "Driver-held post-pickup driver sees `next_action: null` (no Slice 2
  surface yet)" — pins the post-pickup driver gap so Slice 2's
  Start Delivery Run surface is the next thing that fills it.
- "Pickup-location to_address shipment with `pickup_location_id` set
  surfaces `Pick Up For Dropoff` for the driver" — covers the alt
  label.

### 9.2 No projection test additions

L421 already pins the `transferred` end-state with status=in_transit.
The driver self-pickup vs admin-dispatch distinction is at the
orchestrator/resolver layer and does not change projection.

### 9.3 No scanner test changes

Per §7, scanner is untouched in this correction.

## 10. Exact Implementation File List

### 10.1 Files that MUST change

Backend code:

- [src/modules/shipments/shipments.routes.js](../../src/modules/shipments/shipments.routes.js)
  — re-add `'driver'` to `requireAccountRoles` and rewrite the
  Swagger description to cover both branches.
- [src/modules/shipments/shipments.service.js](../../src/modules/shipments/shipments.service.js)
  — restore the orchestrator driver branch, restore
  `isDispatchToDriverEligibleDriver`, restore the resolver driver
  branch with the new `resolveDriverPickupLabel`, re-pass `user`/`userRoles`
  at the cascade call site, and update the cascade comment.
- [src/modules/shipments/shipments.controller.js](../../src/modules/shipments/shipments.controller.js)
  — rewrite the `performDispatchToDriverAction` header comment to
  cover both branches. Error map and HTTP-status map are unchanged.

Backend tests:

- [tests/shipments.actions.dispatch-to-driver.service.test.js](../../tests/shipments.actions.dispatch-to-driver.service.test.js)
  — replace the "driver removed" assertions listed in §8.1; add the
  new tests in §9.1.
- [tests/shipments.actions.dispatch-to-driver.endpoint-spec.test.js](../../tests/shipments.actions.dispatch-to-driver.endpoint-spec.test.js)
  — flip the "driver rejected at route gate" test and add the driver
  success / driver-other-id tests in §9.1.
- [tests/shipments.detail-view.next-action.integration.test.js](../../tests/shipments.detail-view.next-action.integration.test.js)
  — flip the two "driver does not see dispatch" tests and add the
  pickup-for-dropoff and post-pickup-null tests in §9.1.

### 10.2 Files that MUST NOT change

Backend code:

- [src/modules/shipments/shipment_events.projection.js](../../src/modules/shipments/shipment_events.projection.js)
  — projection is already correct.
- [src/modules/shipments/shipment_route_chain.helpers.js](../../src/modules/shipments/shipment_route_chain.helpers.js)
  — predicates and route-chain helpers are unchanged.
- [src/modules/shipments/shipments.validation.js](../../src/modules/shipments/shipments.validation.js)
  — wire validator keeps `driver_user_id` optional; service layer keeps
  role-aware enforcement.
- [src/config/messageKeys.shared.json](../../src/config/messageKeys.shared.json)
  — no key removal or addition; existing four dispatch keys still fit.
- [src/utils/responseMessages.js](../../src/utils/responseMessages.js)
  — copy still reads correctly for admin/ops; drivers see only the
  short keys.
- The scanner resolver functions (`resolveScannerAction`,
  `resolveScannerPickupAction`, `resolveScannerConfirmDeliveryAction`,
  `resolveScannerTransferToLocationAction`) — Slice 6 owns scanner
  changes.

Backend tests that stay untouched:

- `tests/shipments.projection.test.js` (L421 stays).
- `tests/shipments.lifecycle-constants.test.js`.
- `tests/shipments.event-command.service.test.js`.
- `tests/shipments.actions.account-custody.service.test.js`.
- `tests/shipments.actions.confirm-delivery.service.test.js` and
  `tests/shipments.actions.confirm-delivery.endpoint-spec.test.js`.
- `tests/shipments.scanner-result.pickup.test.js` (the "no
  dispatch-to-driver" string assertion still holds; pickup scanner
  result endpoint does not change).
- `tests/shipments.scanner-result.slice-4.test.js`.

Other repos:

- `/Users/Faris/shanoo/shanoo-portal` — no changes. The driver
  descriptor flows through the existing `next_action` renderer.
- `/Users/Faris/shanoo/shanoo-mobile` — no changes. Detail-view
  rendering picks up the new label automatically; scanner additions
  are deferred to Slice 6.

### 10.3 Docs that MUST NOT change

- `docs/architecture/delivery-run-lifecycle-correction-plan.md` — target
  business truth is unchanged.
- `docs/architecture/delivery-run-lifecycle-correction-slices.md` —
  slice plan is unchanged.
- `docs/architecture/delivery-run-slice-0-dispatch-audit.md` — Slice 0
  audit (with the §1.1 product correction) stands as-is and is the
  authority for the rule this correction enforces.

## 11. Explicit Non-Goals

- No projection changes. `applyTransferred` is already correct; do not
  edit `shipment_events.projection.js`.
- No event-vocabulary changes. `transferred` is already canonical;
  `dispatch_to_driver` is already excluded from `SHIPMENT_EVENT_TYPES`.
- No new event types. The action emits the existing `transferred` event.
- No Start Delivery Run implementation. Slice 2 owns route-level managed
  run state, `started_at`, expiry, and the
  `in_transit` → `out_for_delivery` movement.
- No `take_over_delivery`. Slice 4 owns driver-to-driver custody at
  `out_for_delivery`.
- No `report_delivered` from in_transit. Slice 3 owns admin/ops Path C.
- No scanner UX additions. Slice 6 owns mobile scanner pickup.
- No portal edits. The portal renderer is backend-driven.
- No mobile edits in this correction.
- No `dispatchToDriverActionValidation` schema changes.
- No new error keys or success keys.
- No locale string additions in the portal — driver detail view shows
  the backend label verbatim.
- No removal of the re-dispatch guard (`current_holder.holder_type ===
  'driver'`) added by Slice 1; it must stay.
- No removal of the cascade-rank shadowing semantics; the cascade order
  is unchanged.
- No re-introduction of the stale `Start Delivery` driver label. Driver
  branch must use the new pickup labels only.
- No widening of dispatch's eligibility predicate beyond what
  Slice 1 currently enforces. The correction only restores the role/
  branch path that Slice 1 removed.
- No edits to anything outside the file list in §10.1.

## 12. Final Verdict

**Ready to prompt implementation.**

The Slice 0 audit §1.1 product correction unambiguously names the rule;
this audit translates it into a five-anchor restoration with one new
helper (`resolveDriverPickupLabel`) whose decision rule is fully
derivable from current shipment fields.

No product decision is outstanding. The label rule, the role gate, the
predicate, and the orchestrator branch all map to the pre-Slice-1 shape
plus the re-dispatch block that Slice 1 introduced (which stays) and
the new label.

## Appendix A — Commands Run

```bash
git status --short --branch
git fetch origin
git checkout main
git pull --ff-only origin main
git log --oneline -8                        # confirms 128be17 + a88f27f present on main
git checkout -b feature/delivery-run-slice-1-driver-pickup-audit
git status --short --branch
git diff --name-only
git ls-files --others --exclude-standard

# code inspection
grep -n "requireAccountRoles.*dispatch\|dispatch-to-driver\|resolveDispatchToDriverNextAction\|performDispatchToDriverAction\|Start Delivery\|Pick Up" \
    src/modules/shipments/shipments.routes.js \
    src/modules/shipments/shipments.service.js \
    src/modules/shipments/shipments.controller.js
grep -n "Start Delivery\|driver.*dispatch\|role_invalid\|next_action.*null\|dispatch_to_driver" \
    tests/shipments.actions.dispatch-to-driver.service.test.js \
    tests/shipments.actions.dispatch-to-driver.endpoint-spec.test.js \
    tests/shipments.detail-view.next-action.integration.test.js

# scanner inspection (read-only, no edits)
grep -n "resolveScannerAction\b\|function resolveScanner" src/modules/shipments/shipments.service.js
grep -n "dispatch_to_driver\|dispatch-to-driver" \
    tests/shipments.scanner-result.pickup.test.js \
    tests/shipments.scanner-result.slice-4.test.js

# portal/mobile cross-check
( cd /Users/Faris/shanoo/shanoo-portal &&
  git grep -n "Pick Up\|Start Delivery\|Dispatch to Driver\|dispatch_to_driver" )
( cd /Users/Faris/shanoo/shanoo-mobile &&
  git grep -n "Pick Up\|Start Delivery\|Dispatch to Driver\|dispatch_to_driver" )

# slice 1 commit inspection
git show a88f27f --stat
git show a88f27f -- src/modules/shipments/shipments.routes.js
git show a88f27f -- src/modules/shipments/shipments.service.js
git show a88f27f -- src/modules/shipments/shipments.controller.js

# verification
git diff --check
git status --short --branch
git diff --name-only
git ls-files --others --exclude-standard
```

## Appendix B — Pre-Slice-1 Driver Branch (For Reference Only)

The pre-Slice-1 driver branch from
[shipments.service.js (commit before a88f27f)](../../) is the canonical
shape to restore. Reproduced here so the implementation prompt has the
exact starting point:

```js
// Driver dispatch is the no-reliance path: a driver who belongs to the
// current controlling account can take custody without waiting for
// admin/operations to confirm receipt first. The route_chain hop's
// received_at is intentionally NOT a precondition for this path.
function isDispatchToDriverEligibleDriver(shipment, accountId, userRoles, userId) {
    if (!isDispatchToDriverEligibleCommon(shipment, accountId)) return false;
    if (!hasActiveDriverRoleInAccount(userRoles, userId, String(accountId))) return false;
    return true;
}
```

```js
// Inside resolveDispatchToDriverNextAction:
if (role === 'driver') {
    if (!user || !user.user_id) return null;
    if (!isDispatchToDriverEligibleDriver(shipment, account._id, userRoles, user.user_id)) {
        return null;
    }
    return {
        key: 'dispatch_to_driver',
        label: resolveDriverPickupLabel(shipment), // NEW — replaces 'Start Delivery'
        endpoint,
        method: 'POST',
        requires: [],
    };
}
```

```js
// Inside performDispatchToDriverAction (driver branch):
if (role === 'driver') {
    // Drivers cannot dispatch another driver. Any supplied
    // driver_user_id that does not match the authenticated user is
    // rejected; the authenticated user is always the actor.
    const supplied = payload && typeof payload === 'object' ? payload.driver_user_id : null;
    if (supplied && String(supplied) !== String(user.user_id)) {
        throw new Error('shipment_dispatch_driver_invalid');
    }
    if (!hasActiveDriverRoleInAccount(userRoles, user.user_id, controllingAccountId)) {
        throw new Error('shipment_dispatch_driver_invalid');
    }
    effectiveDriverUserId = String(user.user_id);
}
```

The only intentional difference vs pre-Slice-1: the `event_type` stays
`'transferred'` (Slice 1's correct change), and the predicate's
`current_holder.holder_type === 'driver'` re-dispatch block (Slice 1's
correct addition) applies to the driver path automatically since
`isDispatchToDriverEligibleDriver` calls
`isDispatchToDriverEligibleCommon` first.
