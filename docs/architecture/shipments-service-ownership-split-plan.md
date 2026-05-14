# Shipments Service Ownership Split Plan

## 1. Goal

Split `src/modules/shipments/shipments.service.js` by current ownership seams without changing runtime behaviour.

The target is not a new lifecycle framework. The target is a smaller, navigable service layer where shipment-core code, lifecycle eligibility, descriptors, submit handlers, workspace shaping, delivery-run handling, and event recording each live in boringly named files.

The current ownership model is mostly correct:

- Route-position truth stays in `route_plan/shipment_route_plan.rules.js`.
- Custody and route-chain advancement helpers stay in `shipment_route_chain.helpers.js`.
- Projection stays in `shipment_events.projection.js`.
- Controller DisplayValue mapping stays in `shipments.controller.js`.
- Lifecycle service code is split by surface/ownership, not by action.

## 2. Final File Layout

Use exactly these filenames unless a slice proves a dependency cycle that requires a smaller adjustment:

```text
src/modules/shipments/
  shipments.service.js
  shipments.create.service.js
  shipments.read.service.js
  shipments.labels.service.js
  shipments.lifecycle.eligibility.service.js
  shipments.lifecycle.next-action.service.js
  shipments.lifecycle.scanner.service.js
  shipments.lifecycle.submit.service.js
  shipments.lifecycle.delivery-runs.service.js
  shipments.lifecycle.workspace.service.js
  shipments.lifecycle.events.service.js
```

`shipments.service.js` is the public compatibility facade at the end. Existing controller/test imports should continue to use `require('./shipments.service')`.

Do not create files named `rules`, `engine`, `context`, `manager`, `processor`, `flow`, `policy`, `v2`, `legacy`, or `helpers`. Those names either hide ownership or invite framework drift.

## 3. Dependency Rules

These rules are the guardrails that stop the split from becoming a maze:

- `eligibility` may import route-plan and route-chain helpers.
- `next-action`, `scanner`, `workspace`, `delivery-runs`, and `submit` may import `eligibility`.
- `eligibility` must not import `next-action`, `scanner`, `workspace`, `delivery-runs`, or `submit`.
- `submit` may import route-chain advance helpers and call the public facade for `recordShipmentEvent`.
- `recordShipmentEvent` spy compatibility is sacred: existing `jest.spyOn(shipmentsService, 'recordShipmentEvent')` tests must continue to intercept write paths.
- Projection logic must not move into resolvers or eligibility predicates.
- Route-plan truth must not move into service files.
- No tests should need edits in a mechanical split slice.

## 4. Slices

### Slice 0 — Already Done: Driver Self-Holder Helper

Status: completed in commit `76e1237`.

Purpose:

- Centralized repeated driver-current-holder plumbing into `isDriverSelfHolder`.
- Behaviour-preserving.
- No split yet.

### Slice 1 — Extract Label Generation

Risk: lowest.

Move into `shipments.labels.service.js`:

- `classifyLabelState`
- storage-key and upload cleanup helpers
- HTML extraction/build helpers
- retry helpers
- `generateLabels`

Keep unchanged:

- Function names.
- Export names.
- Controller imports through `shipments.service.js`.

Allowed files:

- `src/modules/shipments/shipments.service.js`
- `src/modules/shipments/shipments.labels.service.js`

Forbidden:

- Tests.
- Lifecycle files.
- Controller.
- Route-plan / projection / helper modules.

Acceptance:

- No behaviour change.
- `shipments.service.js` re-exports `generateLabels`.
- Focused label tests and full shipment tests pass.

### Slice 2 — Extract Read/List/Detail Assembly

Risk: low to medium.

Move into `shipments.read.service.js`:

- `attachCityNames`
- `getShipmentById`
- `getShipmentByTrackingId`
- `getShipmentViewById`
- routing/detail reference loaders
- holder display-name resolution
- `listShipments`
- basic assignment helpers only if they do not pull lifecycle predicates with them

Keep lifecycle controlling-account helpers in lifecycle eligibility if they are used by action predicates.

Allowed files:

- `src/modules/shipments/shipments.service.js`
- `src/modules/shipments/shipments.read.service.js`

Acceptance:

- Controller still imports through `shipments.service.js`.
- Detail/list response tests pass.
- No label, create, submit, scanner, or projection behaviour changes.

### Slice 3 — Extract Create Orchestration

Risk: medium.

Move into `shipments.create.service.js`:

- tracking ID generation helpers
- create context resolution
- create-time routing validation
- service-route compile call
- collection-location validation
- contact snapshot helpers
- `buildInitialCurrentHolder`
- `createShipment`

Important boundary:

- Calling `compileServiceRouteTemplateHops` during creation does not make route-plan rules owned by create. The route-plan module remains the authority.

Allowed files:

- `src/modules/shipments/shipments.service.js`
- `src/modules/shipments/shipments.create.service.js`

Acceptance:

- Create-flow tests pass with no edits.
- No lifecycle action/next-action/scanner files touched.

### Slice 4 — Extract Read-Side Lifecycle

Risk: medium to high, but architecturally important.

Move into `shipments.lifecycle.eligibility.service.js`:

- `hasActiveDriverRoleInAccount`
- `isDriverSelfHolder`
- pickup eligibility helpers
- every `is*Eligible*` predicate
- `isDispatchPickupHolderState`
- `isDriverPickupForDeliveryShape`
- `resolveDriverPickupLabelKey`
- `hasNonCancelledPartnerHop`
- `isPartnerHolderBackedByActiveRouteHop`
- `isStartDeliveryRunShipmentEligible`
- `isDriverHeldPreRunConfirmDeliveryShape`
- scanner-only action eligibility predicates
- `START_DELIVERY_RUN_SKIP_REASONS`

Move into `shipments.lifecycle.next-action.service.js`:

- `resolveShipmentNextAction`
- `_resolveShipmentNextAction`
- every `resolve*NextAction`
- `withAvailabilityDefaults`

Import eligibility predicates from `shipments.lifecycle.eligibility.service.js`.

Move into `shipments.lifecycle.scanner.service.js`:

- `resolveScannerAction`
- every `resolveScanner*Action`

Import eligibility predicates from `shipments.lifecycle.eligibility.service.js`.

Allowed files:

- `src/modules/shipments/shipments.service.js`
- `src/modules/shipments/shipments.lifecycle.eligibility.service.js`
- `src/modules/shipments/shipments.lifecycle.next-action.service.js`
- `src/modules/shipments/shipments.lifecycle.scanner.service.js`

Acceptance:

- No predicate logic changes.
- No predicate renames.
- No cascade reorder.
- Detail `next_action` tests pass.
- Scanner result tests pass.
- Scanner envelope shape unchanged.
- Submit handlers untouched.
- No controller changes unless a require path needs the existing facade export preserved.

### Slice 5 — Extract Driver Runtime Surfaces

Risk: medium.

Move into `shipments.lifecycle.delivery-runs.service.js`:

- `isLiveDeliveryRun`
- `loadDriverConfirmDeliveryRunGate`
- `ensureActiveDeliveryRun`
- `formatDeliveryRunEnvelope`
- `performStartDeliveryRunAction`

Import fanout eligibility from `shipments.lifecycle.eligibility.service.js`.

Move into `shipments.lifecycle.workspace.service.js`:

- `classifyDriverWorkspaceTask`
- `buildWorkspaceTaskDescriptor`
- workspace display helpers
- `formatDriverWorkspaceShipment`
- `getDriverWorkspace`
- completed-workspace formatting helpers

Import `isDriverPickupForDeliveryShape` from eligibility.

Allowed files:

- `src/modules/shipments/shipments.service.js`
- `src/modules/shipments/shipments.lifecycle.delivery-runs.service.js`
- `src/modules/shipments/shipments.lifecycle.workspace.service.js`

Acceptance:

- Start-delivery-run tests pass.
- Pickup/dispatch active-run fanout tests pass.
- Driver workspace tests pass.
- Workspace labels still come from backend message keys.
- No duplicate final-mile/dropoff rule introduced.
- No event-recording move yet.

### Slice 6 — Extract Write-Side Lifecycle

Risk: high to highest. This slice may be split into 6A and 6B if the `recordShipmentEvent` spy seam gets noisy.

#### Slice 6A — Extract Submit Handlers, Keep Event Boundary Stable

Risk: high.

Move into `shipments.lifecycle.submit.service.js`:

- every `perform*Action` except `performStartDeliveryRunAction` if it already moved in Slice 5
- `buildHolderSnapshotOrThrow`
- `rejectIfActionPayloadHasFields`
- `readMembershipDefaultLocationId`

Do not move `recordShipmentEvent` yet.

Submit handlers must call the public facade for event writes so the existing spy seam survives:

```js
const shipmentsService = require('./shipments.service');
// ...
return shipmentsService.recordShipmentEvent(...);
```

Acceptance:

- All action service tests pass.
- Existing `jest.spyOn(shipmentsService, 'recordShipmentEvent')` tests still intercept.
- No tests edited.

#### Slice 6B — Extract Event Write Boundary

Risk: highest. Do only after Slice 6A is merged and stable.

Move into `shipments.lifecycle.events.service.js`:

- `defensiveValidateHolder`
- `buildHolderSnapshot`
- event actor/holder matching helpers
- `deriveConfirmationState`
- `recordShipmentEvent`

Preserve public facade compatibility:

- `shipments.service.js` must still export `recordShipmentEvent`.
- Submit handlers must still call through `require('./shipments.service').recordShipmentEvent(...)`, unless tests are deliberately updated in a separate approved slice.

Acceptance:

- All action tests pass.
- Full suite passes.
- Grep proves write paths still call the facade export, not a private copy that bypasses spies.

## 5. Final State

By the end:

- `shipments.service.js` is a facade/barrel only.
- Shipment core lives in create/read/labels files.
- Lifecycle predicates live in eligibility.
- Detail descriptors live in next-action.
- Scanner descriptors live in scanner.
- Write handlers live in submit.
- Delivery-run subsystem lives in delivery-runs.
- Driver workspace shaping lives in workspace.
- Event recording/write mechanics live in events.
- Route-plan, route-chain helper, projection, controller, repository, validation, and constants ownership stays unchanged.

## 6. Global Stop Conditions

Stop any slice immediately if:

- A test must be edited for a mechanical move.
- A function must be renamed.
- A function signature must change.
- A cascade order changes.
- A predicate body changes.
- `recordShipmentEvent` spy interception breaks.
- A circular import appears.
- A module starts importing from a higher-level consumer.
- Runtime comments/names gain planning vocabulary.
- The change requires touching Portal or Mobile.

## 7. Required Verification Per Slice

Every slice must run:

```bash
git status --short --branch
git diff --name-only
git ls-files --others --exclude-standard
git diff --check
```

Then run focused tests for the moved surface and `npx jest --runInBand` before final readiness.

For any slice touching lifecycle labels, workspace labels, scanner labels, or disabled reasons, verify Translation Ownership Laws:

- backend-owned labels use `messageKeys.shared.json` and `mapReadableMessage`;
- clients receive DisplayValue `{ key, label }` where applicable;
- dynamic names remain data, not catalogue entries.

## 8. What Not To Build

Do not build:

- central resolver;
- facts/context object;
- state machine;
- rules engine;
- per-action service files;
- new wire fields such as `rule_id`;
- new disabled-reason vocabulary;
- frontend/mobile adapters;
- compatibility shims.

The split is boring on purpose. The current rules mostly work; the problem is that they are buried.
