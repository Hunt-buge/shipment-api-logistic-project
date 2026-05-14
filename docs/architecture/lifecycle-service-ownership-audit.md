# Lifecycle / Service Ownership Audit

## 1. Branch / Scope

- Branch: `feature/lifecycle-driver-self-holder-helper`.
- `git status`: clean. No diff, no untracked.
- No new branch created; this is a read-only audit. No edits.

## 2. Executive Verdict

- The ownership model is **already correctly layered** across `route_plan/`, `shipment_route_chain.helpers.js`, `shipment_events.projection.js`, and `shipments.service.js`. Lifecycle policy lives in the service; route-position truth lives in `route_plan/`; route-chain mutators live in `shipment_route_chain.helpers.js`; projection lives in `shipment_events.projection.js`. The controller does ONE thing that is genuinely lifecycle-related — status / holder / timeline DisplayValue mapping — and that is legitimate frontend-facing rendering.
- The pain is **file size and seam discovery** in `shipments.service.js` (7,452 lines, ~125 top-level functions). Splitting along the already-clean seams reduces the "where does this rule live" friction without changing ownership.
- **Risk that gates the split: `recordShipmentEvent` is invoked via `module.exports.recordShipmentEvent(...)` from ~16 sites inside `shipments.service.js` so that `jest.spyOn(shipmentsService, 'recordShipmentEvent')` can intercept in 10+ test files.** Any split that moves `recordShipmentEvent` or any of its callers to a different module without preserving this exact `module.exports.recordShipmentEvent` indirection pattern WILL break test mocks.

## 3. Ownership Map (`shipments.service.js`, 7,452 lines)

| Approx. lines | Function group | Bucket | Reason | Future move? | Major deps |
|---|---|---|---|---|---|
| 81–192 | Tracking ID gen, helper utils (`computeChecksum`, `generateTrackingCandidate`, `generateUniqueTrackingId`, `isDuplicateKeyError`, `isTrackingIdDuplicateKeyError`, `ensureValidPhone`, `validateCity`, `isRawObjectIdLike`) | **Shipment Core** | Creation-side primitives; no lifecycle decision. | Yes — into a creation helpers file. | `shipmentsRepository`, validation utils. |
| 193–870 | `resolveActiveMemberDefaultLocation`, `resolveCustomerOriginLocationContext`, `resolveCreateShipmentContext`, `validateCreateRouting`, `compileShipmentCreateServiceRoute`, `validateCreateCollectionLocation`, `resolveShipmentSideContact`, `resolveCustomerRecipientContactQuickFill`, `buildInitialCurrentHolder` | **Shipment Core** | Create-side business validation + initial state. Touches route_chain only at creation. | Yes — into a creation orchestrator file. | service-routes module, locations, partners, contacts, customers repos. |
| 883–1233 | `createShipment` | **Shipment Core** | Top-level create transaction. | Yes — into the creation orchestrator file. | All above + repository transactions. |
| 1235–1872 | Label generation (`classifyLabelState`, `makeShipmentStorageKey`, `hydrateShipmentLabelUrls`, `extractHeadBlock`, `extractLabelWrapper`, `buildMultiPageLabelHtml`, `cleanupUploadedFiles`, `withStorageRetry`, `generateLabels`) | **Shipment Core** | PDF/QR label generation; no lifecycle decision. | Yes — into a labels submodule. | `shipmentLabelService`, `storage` providers, Puppeteer. |
| 1874–2145 | `attachCityNames`, `getShipmentById`, `getShipmentByTrackingId`, `getShipmentViewById`, `loadShipmentRoutingRefs`, `loadDetailCollectionLocationDoc`, `resolvePartnerIdForDisplay`, `loadDetailPartnerDoc`, `loadDetailRouteChainAccounts`, `resolveHolderDisplayName` | **Shipment Core** (detail-view assembly) | Read + reference hydration + holder display name resolution. No eligibility decision. `resolveHolderDisplayName` is dynamic-name rendering (Translation Ownership Law 6). | Yes — into a detail-view-read file. | `shipmentsRepository`, `accountsRepository`, `locationsRepository`, `partnersRepository`, `destinationsRepository`. |
| 2147–2306 | `requireAssignableShipment`, `requireControllingAccountMatch`, `resolveReceiveAtLocationControllingAccount`, `resolvePickupFromSenderControllingAccount`, `assignShipment`, `unassignShipment` | **Shipment Core** (assignment / standing). `resolvePickupFromSenderControllingAccount` and `resolveReceiveAtLocationControllingAccount` are **pickup-controlling-account lifecycle rules** but live with assignment helpers. | Yes — split: assignment to its own file; the two `resolve*ControllingAccount` helpers stay with the action eligibility module. | `shipmentsRepository`, route-chain helpers. |
| 2308–2391 | `listShipments` | **Shipment Core** | List/filter, with standing filter. | Yes — into the read file. | `shipmentsRepository.listShipmentsForAccount`. |
| 2393–2497 | `hasActiveDriverRoleInAccount`, **`isDriverSelfHolder`**, `resolvePickupFromSenderActionEligibility` | **Lifecycle Core** (read-side gates) | Driver role + driver-self-holder + pickup eligibility. | Yes — into the eligibility module. | `hasShipmentStanding` (helpers). |
| 2499–2891 | `resolveScannerAction`, `resolveScannerPickupAction`, `resolveScannerConfirmDeliveryAction`, `resolveScannerTransferToLocationAction`, `resolveScannerTransferToPartnerAction`, `resolveScannerTransferToAccountAction`, `resolveScannerDispatchToDriverAction` | **Lifecycle Core** (scanner cascade + resolvers) | Driver-only scanner cascade; reuses every `is*Eligible*` predicate. | Yes — into a scanner-resolvers file. | Eligibility predicates, `messageKeys.shipmentAction`. |
| 2893–3139 | `resolveShipmentNextAction`, `_resolveShipmentNextAction` | **Lifecycle Core** (detail cascade) | Cascade orchestrator. Returns one descriptor. | Yes — into a next-action-cascade file. | Per-action resolvers. |
| 3141–4184 | Per-action eligibility predicates + per-action detail resolvers (`pickup`, `receive_from_account`, `report_delivered` Path A/B/C, `report_handover`, `transfer_to_account`, `transfer_to_partner`, `dispatch_to_driver` common/admin/driver, `transfer_to_location`, `confirm_delivery`, `confirm_collection`) + `isDispatchPickupHolderState`, `isDriverPickupForDeliveryShape`, `resolveDriverPickupLabelKey` | **Lifecycle Core** (eligibility + descriptors) | One predicate per action + one detail resolver per action. Driver pickup label intent (single source of truth). | Yes — into the eligibility/resolvers module. The label key helper stays with eligibility. | Route-plan rules, route-chain helpers, `messageKeys`. |
| 4186–5210 | `performPickupAction`, `buildHolderSnapshotOrThrow`, `rejectIfActionPayloadHasFields`, `performTransferToAccountAction`, `performReceiveFromAccountAction`, `performReportDeliveredAction`, `performReportHandoverAction`, `performTransferToPartnerAction`, `performDispatchToDriverAction` | **Lifecycle Core** (write-side orchestrators) | Re-assert eligibility, build event command, call `module.exports.recordShipmentEvent`, run route-chain advance via `afterProjectionWrite`. | Yes — into a submit-handlers module. | Eligibility predicates, `applyTransferToAccountAdvance` / `applyReceiveFromAccountAdvance` / `applyReportHandoverAdvance` / `applyOriginReclaimRouteChain` from helpers, `module.exports.recordShipmentEvent`. |
| 5215–5642 | `isTakeOverDeliveryEligible`, `resolveScannerTakeOverDeliveryAction`, `performTakeOverDeliveryAction`, `isOriginLastMileHandoffEligible`, `resolveScannerOriginLastMileHandoffAction`, `performOriginLastMileHandoffAction` | **Lifecycle Core** (scanner-only actions) | Driver-only actions that exist only on scanner. | Yes — colocate with scanner / submit handlers. | Helpers + repo. |
| 5644–5802 | `hasNonCancelledPartnerHop`, `isPartnerHolderBackedByActiveRouteHop`, **`isStartDeliveryRunShipmentEligible`**, `isDriverHeldPreRunConfirmDeliveryShape`, `withAvailabilityDefaults` | **Lifecycle Core** (fanout + descriptor wrapper) | Start-Run fanout predicate, pre-run visibility predicate, availability defaults wrapper. | Yes — into a delivery-run + descriptors file. `withAvailabilityDefaults` stays adjacent to the cascade. | Route-plan rules, route-chain helpers, `messageKeys`. |
| 5837–6193 | `isLiveDeliveryRun`, `loadDriverConfirmDeliveryRunGate`, `ensureActiveDeliveryRun`, `formatDeliveryRunEnvelope`, `performStartDeliveryRunAction` | **Lifecycle Core** (delivery-run subsystem) | Live-run gate; Start-Run handler. | Yes — into a delivery-run file. | `deliveryRunsRepository`, fanout predicate. |
| 6196–6536 | `classifyDriverWorkspaceTask`, `buildWorkspaceTaskDescriptor`, `buildCustomerDisplay`, `buildDestinationCityDisplay`, `normalizeCityIdField`, `buildDropOffTargetDisplay`, `formatDriverWorkspaceShipment`, `getDriverWorkspace`, `collectDriverWorkspaceCompletedBucket`, `formatDriverWorkspaceCompletedShipment` | **Lifecycle Core** (workspace classification) + **Shared Shipment Utilities** (display formatting inside the workspace) | Workspace task type comes from `isDriverPickupForDeliveryShape`. Display formatters are workspace-specific. | Yes — into a workspace module. | Eligibility predicate, `messageKeys.shipmentWorkspace`. |
| 6540–7036 | `performConfirmDeliveryAction`, `performConfirmCollectionAction`, `readMembershipDefaultLocationId`, `performTransferToLocationAction` | **Lifecycle Core** (terminal + transfer-to-location submit) | Submit handlers; re-assert eligibility; run advance. | Yes — into the submit-handlers module. | Eligibility predicates, helpers, repo. |
| 7038–7218 | `defensiveValidateHolder`, `buildHolderSnapshot`, `hasAccountStanding`, `actorMatchesHolder`, `activeActorIsReceivingSide`, `deriveConfirmationState` | **Projection / Event Core** (confirmation-state derivation + write-side holder shape) | These compute the confirmation-state for the event being recorded. Adjacent to projection plumbing. `hasAccountStanding` is a thin wrapper over the route-chain helper. | Yes — into the projection / write-mechanics module. | route-chain helpers. |
| 7221–7409 | `recordShipmentEvent` | **Projection / Event Core** + **Infrastructure boundary** | Writes the event, runs projection, calls repository updates inside a transaction, invokes `afterProjectionWrite` hook. THIS is what the entire write-side `module.exports.recordShipmentEvent` indirection exists for. | Yes — into the projection / write-mechanics module. **Must keep `module.exports.recordShipmentEvent` indirection** so existing `jest.spyOn` patterns in 10+ tests still work. | `shipmentEventsRepository`, `shipmentsRepository`, `projectShipment`, `deriveConfirmationState`. |
| 7411–7452 | `module.exports = {...}` barrel | **Infrastructure boundary** | The 28-symbol export surface; tests import this object. | Stays as the barrel after split. | — |

## 4. Outside-Service Lifecycle Map

| Owner file | Lifecycle-relevant content | Lifecycle-relevant? | Should remain outside service? | Consumer functions in `shipments.service.js` |
|---|---|---|---|---|
| [`shipment_lifecycle.constants.js`](../../src/modules/shipments/shipment_lifecycle.constants.js) (95 lines) | `SHIPMENT_STATUSES`, `SHIPMENT_EVENT_TYPES`, `CONFIRMATION_STATES`, `HOLDER_TYPES`, `SHIPMENT_ROUTE_CHAIN_HOP_STATUSES`, `SHIPMENT_ROUTE_CHAIN_MAX_HOPS`. | **Yes — schema-level vocabulary.** | **Stay.** Universal Hygiene Law 9 says vocabulary lives once. | `recordShipmentEvent`, `defensiveValidateHolder`, validation, model. |
| [`route_plan/shipment_route_plan.rules.js`](../../src/modules/shipments/route_plan/shipment_route_plan.rules.js) (880 lines) | Route-position truth: `getFirstPendingHop`, `getActiveHop`, `isRouteExhausted`, `hasDownstreamPendingHop`, `getExpectedAccountReceiverId`, `getExpectedLocationReceiver`, `getExpectedPartnerReceiverId`, `hasAccountRouteStanding`. **Route-plan mutators**: `advanceTransferToAccount`, `advanceReceiveFromAccount`, `advanceReportHandover`, `advanceTransferToLocation`, `advanceTransferToPartner`, `advanceOriginReclaim`. **Service-route compile**: `compileServiceRouteTemplateHops`. Validation: `normalizeRoutePlanHops`, `validatePersistedRoutePlanHops`. | **Yes — route-plan rule layer authority.** | **Stay.** Canonical. The service must not reimport these into a lifecycle file. | Eligibility predicates: `isDispatchToDriverEligibleCommon`, `isReceiveFromAccountEligible`, `isTransferToAccountEligible`, `isTransferToLocationEligible`, `isTransferToPartnerEligible`, `isReportDeliveredEligible`, `isReportHandoverEligible`, `isConfirmDeliveryEligible`, `isConfirmCollectionEligible`, `isOriginLastMileHandoffEligible`, `isDriverPickupForDeliveryShape`, `isStartDeliveryRunShipmentEligible`. Plus `createShipment` → `compileShipmentCreateServiceRoute` for compile. |
| [`shipment_route_chain.helpers.js`](../../src/modules/shipments/shipment_route_chain.helpers.js) (815 lines) | Custody & standing: `hasShipmentStanding`, `hasRouteChainStanding`, `hasShipmentCurrentControl`, `isCurrentControllingAccount`, `findHopForAccount`, `findActiveHopForAccount`, `getExpectedRouteReceiverAccountId`, `isExpectedRouteReceiver`, `hasUnconfirmedInboundReceipt`, `hasAcceptedCustodyHistory`, `hasAnyActiveHop`, `hasActiveUnresolvedHop`, `isFinalAccountReceiverByRouteChain`, `isCollectionLocationState`. **Mutators**: `applyTransferToAccountAdvance`, `applyReceiveFromAccountAdvance`, `applyReportHandoverAdvance`, `applyOriginReclaimRouteChain`, `findReportHandoverDownstreamTarget`. | **Yes — custody + route-chain advance authority.** | **Stay.** | Almost every eligibility predicate and every submit handler. |
| [`shipment_events.projection.js`](../../src/modules/shipments/shipment_events.projection.js) (325 lines) | `projectShipment`, `applyCreated`, `applyPickedUp`, `applyTransferred`, `applyOutForDelivery`, `applyDelivered`, `applyAccountResponsibility`. **Auto-transition** to `ready_for_pickup` for `collection_location` final-hop and location-holder branches lives inside `applyTransferred`. | **Yes — write-side projection authority** including a lifecycle auto-transition. | **Stay.** Projection must not move into action resolvers. | `recordShipmentEvent` only. |
| [`shipments.controller.js`](../../src/modules/shipments/shipments.controller.js) (2,343 lines), lifecycle-relevant subset | `SHIPMENT_STATUS_KEYS` (line 746), `HOLDER_TYPE_KEYS` (line 776), `HANDOVER_METHOD_KEYS` (line 796), `DELIVERY_TYPE_KEYS` (line 810), `TIMELINE_MILESTONES` (line 824), `STATUS_TO_TIMELINE_INDEX` (line 832), `formatShipmentStatus`, `formatHolderTypeDisplayValue`, `formatHandoverMethod`, `formatDeliveryType`, `buildShipmentTimeline`, `formatRouteChain`/`formatRouteChainHop`, `buildScannerActionEnvelope`, `buildScannerActionShipment`. | **Frontend-facing DisplayValue mapping.** Lifecycle-vocabulary-aware (must agree with the enum values projection emits), but it is rendering, not policy. Translation Ownership Law 2 + 3 respected (DisplayValue `{ key, label }` via `mapReadableMessage` + `messageKeys.shipmentView.*`). | **Stay in controller.** It is the HTTP envelope layer. | Used in `getShipmentView*` controller handler and scanner controller. |
| [`shipments.routes.js`](../../src/modules/shipments/shipments.routes.js) (889 lines) | Action endpoints + role gates + payload validators. | Lifecycle-vocabulary-aware but no policy. | **Stay.** | — |
| [`shipments.validation.js`](../../src/modules/shipments/shipments.validation.js) (669 lines) | `DELIVERY_TYPES = ['collection_location', 'to_address']` + request validators. | Schema vocabulary. | **Stay.** | — |
| [`shipments.repository.js`](../../src/modules/shipments/shipments.repository.js) (391 lines) | Repository filters reference `current_status`, `current_holder.*`, `route_chain.hops` (line 96, 120–134, 153–170). `updateShipmentCustodyTransfer` and projection-write helpers persist `current_status` / `current_holder` / `current_account_id`. | DB-shape coupling; not policy. | **Stay.** | `recordShipmentEvent`, list/read paths. |

## 5. Recommended Split

The smallest split that improves editability without changing ownership boundaries or behaviour:

```
src/modules/shipments/
├── shipments.service.js                   ← becomes barrel re-exporter (~80 lines)
├── route_plan/shipment_route_plan.rules.js  (unchanged)
├── shipment_route_chain.helpers.js          (unchanged)
├── shipment_events.projection.js            (unchanged)
├── shipment_lifecycle.constants.js          (unchanged)
└── (NEW files)
    ├── shipments.create.service.js          ← 81–1233    (tracking-id, context, validate-routing, createShipment)
    ├── shipments.labels.service.js          ← 1235–1872  (label generation pipeline)
    ├── shipments.read.service.js            ← 1874–2306  (getShipmentById/ByTrackingId/ViewById, refs, holder display, assign/unassign, list)
    ├── shipments.eligibility.service.js     ← 2393–2497 + every is*Eligible* predicate + isDispatchPickupHolderState + isDriverPickupForDeliveryShape + resolveDriverPickupLabelKey + hasNonCancelledPartnerHop + isPartnerHolderBackedByActiveRouteHop + isStartDeliveryRunShipmentEligible + isDriverHeldPreRunConfirmDeliveryShape + isTakeOverDeliveryEligible + isOriginLastMileHandoffEligible + START_DELIVERY_RUN_SKIP_REASONS
    ├── shipments.next-action.service.js     ← resolveShipmentNextAction + _resolveShipmentNextAction + every resolve*NextAction + withAvailabilityDefaults
    ├── shipments.scanner.service.js         ← resolveScannerAction + every resolveScanner*Action
    ├── shipments.workspace.service.js       ← classifyDriverWorkspaceTask + buildWorkspaceTaskDescriptor + getDriverWorkspace + buildDropOffTargetDisplay + formatDriverWorkspaceShipment + collectDriverWorkspaceCompletedBucket + formatDriverWorkspaceCompletedShipment
    ├── shipments.submit.service.js          ← every perform*Action + buildHolderSnapshotOrThrow + rejectIfActionPayloadHasFields + readMembershipDefaultLocationId
    ├── shipments.delivery-run.service.js    ← isLiveDeliveryRun + loadDriverConfirmDeliveryRunGate + ensureActiveDeliveryRun + formatDeliveryRunEnvelope + performStartDeliveryRunAction
    └── shipments.events.service.js          ← recordShipmentEvent + defensiveValidateHolder + buildHolderSnapshot + hasAccountStanding (re-export from helpers) + actorMatchesHolder + activeActorIsReceivingSide + deriveConfirmationState
```

**`shipments.service.js` becomes a compatibility barrel** re-exporting every public symbol so existing `require('./shipments.service')` callers and `jest.spyOn(shipmentsService, ...)` patterns continue to work unchanged. The barrel is the only correct shape because the `module.exports.recordShipmentEvent(...)` pattern (16 internal call sites + 10+ test spies) cannot be relocated without coordinated test edits.

**Split rule:** every file is reached only by its symbols' current exports; per-action coupling stays inside `shipments.submit.service.js` and `shipments.next-action.service.js`.

## 6. Non-Move List

| Function / concept | Why it must not move |
|---|---|
| `recordShipmentEvent` body relocated *outside* a file whose `module.exports` is `shipmentsService` | Tests use `jest.spyOn(shipmentsService, 'recordShipmentEvent')`. The 16 internal callers use `module.exports.recordShipmentEvent(...)`. The spy interception only works when the call site and the spy target reference the same `module.exports` object. Move only with the barrel preserved and all internal callers updated to read through the **barrel's** `module.exports`. |
| Route-plan helpers into `shipments.*.service.js` | They are the canonical authority for route-position truth. Moving them inward would create a cyclic dep with `shipment_route_chain.helpers.js`. |
| `applyTransferred` collection-location auto-transition into a resolver | This is projection-time auto-transition, not a user-initiated action. Moving it would let an action-write site forget the auto-transition. |
| `SHIPMENT_STATUS_KEYS` / `HOLDER_TYPE_KEYS` / `TIMELINE_MILESTONES` from `shipments.controller.js` into the service | Frontend-facing DisplayValue mapping; the controller is the HTTP envelope. Moving them into the service would couple the service to wire-shape decisions. |
| `isCollectionLocationState` from `shipment_route_chain.helpers.js` into the service | Three eligibility predicates already consume it; moving it inward would force them to import down a sibling. |
| `isStartDeliveryRunShipmentEligible` and `isDriverPickupForDeliveryShape` into separate fanout/label files | Both are eligibility predicates with multiple consumers (label, workspace, fanout, disabled descriptor). Keep them in `shipments.eligibility.service.js` so consumers do not chase across two files. |
| Per-action eligibility into per-action modules | Shared helpers like `isCollectionLocationState`, `hasDownstreamPendingHop`, `isDispatchPickupHolderState`, `isDriverPickupForDeliveryShape` are consumed across 3+ actions; per-action modules would create import zig-zag. Keep eligibility together. |

## 7. Risks / Stop Conditions

| Risk | Evidence | Mitigation |
|---|---|---|
| `jest.spyOn(shipmentsService, 'recordShipmentEvent')` breaks across split | 10+ test files: `shipments.actions.pickup.service.test.js:370`, `…pickup.route-integration.test.js:129`, `…transfer-to-location.service.test.js:302`, `…report-handover.service.test.js:213, 420, 482`, `…take-over-delivery.service.test.js:165`, `…confirm-collection.service.test.js:273`, `…driver-workspace.service.test.js:604`, plus the active-run dispatch fanout test. | The barrel form of `shipments.service.js` must export the same object reference tests already use. Internal callers must invoke `barrelExports.recordShipmentEvent(...)` via the barrel (or directly via `module.exports` of the new home if the spy target updates accordingly — but the safer choice is to keep the barrel as the spy target). |
| Cyclic deps if `shipments.eligibility.service.js` and `shipments.next-action.service.js` import each other | Cascade orchestrator calls each `resolve*NextAction`; each resolver calls eligibility predicates. Predicates do not call resolvers. | Cascade imports resolvers; resolvers import eligibility. One-way arrow. Safe. |
| Per-action submit handler depends on its own eligibility predicate AND on the route-chain advance helpers AND on `recordShipmentEvent` | Each `perform*Action` re-asserts a predicate (read-side parity) and then calls `module.exports.recordShipmentEvent`. | Submit module imports from eligibility module (one-way), and calls `barrel.recordShipmentEvent` to keep test spies working. |
| Translation Ownership Law 6 (dynamic names) | `resolveHolderDisplayName` (line 2078) reads partner / location / account / driver names from data; no catalogue lookup. | Currently respected. Preserve when moved into the read module. |
| Translation Ownership Law 2 (backend-emitted labels via dictionary) | Every action label resolves through `mapReadableMessage(messageKeys.shipmentAction.*, locale)` at the resolver site. | Currently respected. The label resolution must not move out of resolvers (no second renderer). |
| `STATUS_TO_TIMELINE_INDEX` in controller assumes the projection's status enum is stable | If `shipments.model.js` adds a new status, the controller's timeline lookup would silently fall back to `-1`. | Out of scope for the split, but flag for future timeline-rule change. |
| Workspace `buildDropOffTargetDisplay` derives dropoff target from `getExpectedLocationReceiver` / `route_chain` | Workspace module pulls from route-plan rules. | Workspace module imports from route-plan and eligibility; no cycle. |

## 8. Proposed Implementation Slices

**Slice 1 — Behaviour-preserving file split (the only slice required).**

- **Goal.** Move the function groups in § 3 into the new files in § 5. `src/modules/shipments/shipments.service.js` becomes a barrel re-exporting the same 28 public symbols.
- **Allowed files.**
  - `src/modules/shipments/shipments.service.js` (becomes barrel).
  - New files under `src/modules/shipments/` as named in § 5.
- **Forbidden files.** Tests, controller, route-plan rules, route-chain helpers, projection module, lifecycle constants, repository, validation, Portal, Mobile, architecture docs.
- **Behaviour change.** None. No symbol rename. No predicate rewrite. No cascade reorder. No comment rewording. No removal of unused symbols.
- **Internal call rules.**
  - All cross-module calls into `recordShipmentEvent` resolve through the barrel: e.g. inside `shipments.submit.service.js`, callers do `const barrel = require('./shipments.service'); … barrel.recordShipmentEvent(...)`. This preserves the `jest.spyOn(shipmentsService, 'recordShipmentEvent')` shape used by current tests.
  - The barrel imports each new file once and re-exports its named exports.
- **Tests.** None added. Existing suites must pass with zero edits.
- **Verification commands.**
  - `wc -l src/modules/shipments/shipments.service.js` after split → < 300 (barrel).
  - `npx jest tests/shipments --runInBand` → green.
  - `npx jest --runInBand` → green.
  - `rg -n "module.exports.recordShipmentEvent\(" src/modules/shipments` → still references the spy target.
  - `git diff --check` → clean.
- **Stop conditions.**
  - Stop if any function rename or signature change is required.
  - Stop if any test must be edited.
  - Stop if a circular import surfaces (Section 7 maps a safe DAG; if reality diverges, redesign before continuing).
  - Stop if the spy pattern in `tests/shipments.actions.*.service.test.js` files fails.

**Out of scope for Slice 1**: comment cleanup, doc updates, central resolver, facts object, state machine, per-action modules, helper renames, removing unused exports.

## 9. Evidence Commands

- `wc -l src/modules/shipments/shipments.service.js src/modules/shipments/*.js src/modules/shipments/route_plan/*.js` → 7,452 + 5,572 + 880 = ~14k lines total in the module.
- `grep -n "^function \|^async function "` across `shipments.service.js`, `shipment_route_chain.helpers.js`, `route_plan/shipment_route_plan.rules.js`, `shipment_events.projection.js` — produced the function inventory used in § 3 / § 4.
- `grep -n "module.exports.recordShipmentEvent\(" src/modules/shipments/shipments.service.js` → 16 internal call sites.
- `grep -rn "spyOn.*shipmentsService" tests/` → 10+ test files spy on `recordShipmentEvent`.
- `grep -n "shipmentsService\." src/modules/shipments/shipments.controller.js` → 28 controller call sites into the service (every public export is reachable from the HTTP layer).
- `grep -n "afterProjectionWrite\|applyTransferToAccountAdvance\|applyReceiveFromAccountAdvance\|applyReportHandoverAdvance\|applyOriginReclaimRouteChain\|projectShipment\|deriveConfirmationState" src/modules/shipments/shipments.service.js` → confirmed projection / advance coordination in `recordShipmentEvent` + every `perform*Action`.
- `grep -n "next_action|scanner|workspace.task|dispatch_to_driver|transfer_to_account|receive_from_account|report_handover|report_delivered|transfer_to_partner|transfer_to_location|confirm_delivery|confirm_collection|out_for_delivery|ready_for_pickup" src/modules/shipments/shipments.controller.js` → confirmed controller's lifecycle-vocabulary touchpoints are limited to (a) endpoint mapping + error code translation, (b) timeline / status / holder DisplayValue mapping, (c) scanner envelope build — all rendering, no policy.
- `grep -n "SHIPMENT_STATUSES|SHIPMENT_EVENT_TYPES|CONFIRMATION_STATES|HOLDER_TYPES|SHIPMENT_ROUTE_CHAIN_HOP_STATUSES|SHIPMENT_ROUTE_CHAIN_MAX_HOPS" src/modules/shipments/shipment_lifecycle.constants.js` → vocabulary lives once.
- `git status --short --branch`; `git diff --name-only`; `git ls-files --others --exclude-standard` → clean.

## 10. Final Readiness

**Ready for mechanical split prompt** — subject to one hard constraint: Slice 1 **must keep `shipments.service.js` as a barrel** so the `jest.spyOn(shipmentsService, 'recordShipmentEvent')` pattern in 10+ tests, and the 16 internal `module.exports.recordShipmentEvent(...)` callers, continue to work without touching any test. The split prompt must make that constraint explicit and forbid editing tests.
