# Lifecycle Rule Editability — Code-First Audit

## 1. Status

This is a **code-first editability audit**. The question is: when a
normal lifecycle business rule changes, what code do you have to
touch, and is the spread justified or accidental?

Architecture docs were intentionally **not consulted as authority**.
The following docs were not read for this audit:

- `docs/architecture/shipment-lifecycle-architecture.md`
- `docs/architecture/lifecycle-business-logic-refactor-plan.md`
- `docs/architecture/lifecycle-business-logic-refactor-audit.md`
- `docs/architecture/lifecycle-architecture-docs-cleanup-plan.md`
- `docs/architecture/lifecycle-architecture-docs-cleanup-audit.md`

Every claim below cites the current code or a current test.

## 2. Executive Verdict

**Mixed, weighted heavily toward poor file organisation and inline
duplication — not duplicated business policy.**

When the three traced rule changes are followed end to end, the
predicates are already shared across detail, scanner, workspace, and
submit. The "chase across surfaces" feeling comes from three real
issues, in this order of impact:

1. **`shipments.service.js` is 7,468 lines mixing eligibility,
   resolvers, scanner-cascade, workspace classifier, submit
   handlers, label resolution, projection plumbing, and shipment
   CRUD.** A rule edit forces a reviewer to scroll past hundreds of
   unrelated functions. There is no architectural ambiguity — the
   call graph is clean — but the spatial layout is not. See
   [`shipments.service.js`](../../src/modules/shipments/shipments.service.js)
   `wc -l` ≈ 7,468, ~110 top-level functions.
2. **Driver-self-match plumbing repeats inside every driver-branch
   resolver.** Four lines of `if (!user||!user.user_id) … if
   (!hasActiveDriverRoleInAccount(...) ) … const holderUserId = …
   if (holderUserId !== ...) return null;` are inlined in
   `resolveScannerTransferToLocationAction`,
   `resolveScannerTransferToPartnerAction`,
   `resolveScannerTransferToAccountAction`,
   `resolveDispatchToDriverNextAction` (driver branch),
   `resolveTransferToAccountNextAction` (driver branch),
   `resolveTransferToPartnerNextAction` (driver branch),
   `resolveTransferToLocationNextAction` (driver branch). The
   driver-self gate is not architecture — it is a helper that
   should exist.
3. **Two route-position predicates with overlapping but not
   identical scope are both consulted by the fanout gate.**
   `isStartDeliveryRunShipmentEligible`
   ([`shipments.service.js:5697`](../../src/modules/shipments/shipments.service.js))
   checks `getExpectedRouteReceiverAccountId !== null` at line 5732
   AND `hasDownstreamPendingHop === true` at line 5765. Both can
   match the same shape; they exist for distinct skip-reason codes.
   That is *intentional* (the reason codes are user-visible
   telemetry), but a future rule edit must remember to update both
   sites if the route-position semantics change.

What is **not** the pain:

- **Duplicate eligibility policy.** Every `is*Eligible*` predicate
  has exactly one definition and is consumed by detail resolver +
  scanner resolver (when scanner-supported) + submit handler.
- **Stale documentation.** Real, but downstream of (1)–(3); fixing
  docs without fixing the file size and the driver-self plumbing
  would not stop the next rule edit from feeling sprawling.
- **Missing tests.** The parity contract test at
  [`tests/shipments.scan-track-action-parity.contract.test.js`](../../tests/shipments.scan-track-action-parity.contract.test.js)
  (1,237 lines) is comprehensive.

**Recommendation: file split along existing seams + extract one
driver-self-match helper. Reject central resolver, context/facts
object, action-per-module split, and state machine — none are
warranted by the traces.**

## 3. Rule Change Trace: Account-Held Downstream Hop

### 3.1 Trace Table

| Business question | Owning function (file:line) | Detail next_action | Scanner action | Workspace task | Submit handler | Projection / advance | Delivery-run fanout | Label / disabled reason | Tests pinning current behavior | Tests needing update if rule flips | Placement verdict |
|---|---|---|---|---|---|---|---|---|---|---|---|
| Is dispatch eligible from an account-held shipment with a downstream pending account hop? | `isDispatchPickupHolderState` [`shipments.service.js:3721`](../../src/modules/shipments/shipments.service.js); `isDispatchToDriverEligibleCommon` [`:3765`](../../src/modules/shipments/shipments.service.js); does **not** consult `getExpectedRouteReceiverAccountId`. | `resolveDispatchToDriverNextAction` [`:3860`](../../src/modules/shipments/shipments.service.js) → admin branch via `isDispatchToDriverEligibleAdmin` [`:3787`](../../src/modules/shipments/shipments.service.js); driver via `isDispatchToDriverEligibleDriver` [`:3800`](../../src/modules/shipments/shipments.service.js). | `resolveScannerDispatchToDriverAction` [`:2829`](../../src/modules/shipments/shipments.service.js) calls `isDispatchToDriverEligibleDriver` directly. | `classifyDriverWorkspaceTask` [`:6212`](../../src/modules/shipments/shipments.service.js) does **not** consult dispatch eligibility — it asks `isDriverPickupForDeliveryShape` for *label intent only*. Workspace task type is independent of eligibility. | `performDispatchToDriverAction` [`:5027`](../../src/modules/shipments/shipments.service.js) re-asserts `isDispatchToDriverEligibleCommon` at `:5059`; admin branch additionally re-checks `received_at` at `:5070-5073`. | Driver self-pickup records `transferred`; no route-chain advance helper invoked (no hop is being received here). | `isStartDeliveryRunShipmentEligible` [`:5697`](../../src/modules/shipments/shipments.service.js) skips fanout via `getExpectedRouteReceiverAccountId` (line 5732, `PENDING_ACCOUNT_HANDOFF`) — fanout would relabel `transferred` → `out_for_delivery` for final-mile only. | Admin: `messageKeys.shipmentAction.dispatchToDriver`; driver: chosen by `resolveDriverPickupLabelKey` → `driverPickupForDelivery` or `driverPickupForDropoff` [`:3853`](../../src/modules/shipments/shipments.service.js). | `B driver with B account-held + downstream pending account hop sees Pick Up For Dropoff` in [`tests/shipments.actions.dispatch-to-driver.service.test.js`](../../tests/shipments.actions.dispatch-to-driver.service.test.js); `surfaces dispatch_to_driver with Pick Up For Dropoff when an account-held shipment has a pending downstream account hop` in [`tests/shipments.scanner-result.dispatch.test.js`](../../tests/shipments.scanner-result.dispatch.test.js); `B admin with B account-held + downstream pending account hop sees transfer_to_account` and `…AND received_at=null still sees receive_from_account first` in dispatch service test; `drop_off task — pending downstream account hop is classified as drop_off` in [`tests/shipments.driver-workspace.service.test.js:461`](../../tests/shipments.driver-workspace.service.test.js). | If the rule flips back, all four tests above plus the `driver self-pickup with a live run skips the fanout when a pending downstream account hop exists` test in [`tests/shipments.actions.dispatch-to-driver.service.test.js:1291`](../../tests/shipments.actions.dispatch-to-driver.service.test.js). | **Good.** One predicate (`isDispatchPickupHolderState`) is the holder-state authority; cascade rank handles admin precedence; label key flips by another single predicate (`isDriverPickupForDeliveryShape`). No duplicate decisions. |
| Is `transfer_to_account` (driver branch) still the right action when the driver is the current holder and a downstream account hop is pending? | `isTransferToAccountEligible` [`shipments.service.js:3558`](../../src/modules/shipments/shipments.service.js): requires controlling-account + `getExpectedRouteReceiverAccountId !== null` + (if actor has its own hop) `active+received_at`. | `resolveTransferToAccountNextAction` driver branch [`:3582-3613`](../../src/modules/shipments/shipments.service.js) requires holder is auth user. | `resolveScannerTransferToAccountAction` [`:2780`](../../src/modules/shipments/shipments.service.js) — same predicate + driver-self-match plumbing. | Workspace task type is `drop_off` (the same `classifyDriverWorkspaceTask` decision based on `isDriverPickupForDeliveryShape`, not on which action is eligible). | `performTransferToAccountAction` [`:4426`](../../src/modules/shipments/shipments.service.js) re-asserts `isTransferToAccountEligible` at `:4467`; route-chain advance helper `applyTransferToAccountAdvance` ([`shipment_route_chain.helpers.js:273`](../../src/modules/shipments/shipment_route_chain.helpers.js)) runs via `afterProjectionWrite` to flip hop statuses. | `applyAccountResponsibility` (in [`shipment_events.projection.js`](../../src/modules/shipments/shipment_events.projection.js)) moves `current_holder` for account-typed `to_holder`; route-chain advance flips `pending → active` and stamps the prior hop. | N/A — `transfer_to_account` does not enter the fanout path. | `messageKeys.shipmentAction.reportHandover` for admin; `messageKeys.shipmentAction.confirmHandover` for driver. | `returns transfer_to_account action for the current driver when a pending downstream account hop exists (Slice 6B)` in [`tests/shipments.scanner-result.slice-4.test.js:650`](../../tests/shipments.scanner-result.slice-4.test.js); `current driver sees transfer_to_account with label "Confirm Handover" (Slice 6B)` in [`tests/shipments.detail-view.next-action.integration.test.js:603`](../../tests/shipments.detail-view.next-action.integration.test.js); `logistics-driver: downstream account-hop parity holds across both surfaces` in [`tests/shipments.scan-track-action-parity.contract.test.js:1223`](../../tests/shipments.scan-track-action-parity.contract.test.js). | Same three tests if the rule flips. | **Good.** Same predicate, two consumers (scanner + detail), one submit re-check. Cascade rank prevents collision with dispatch (rank 5 vs 8). |
| Is admin still gated on `received_at` when dispatching from an account-held shipment? | `isDispatchToDriverEligibleAdmin` [`:3787-3791`](../../src/modules/shipments/shipments.service.js) composes the common predicate then requires `findActiveHopForAccount(...).received_at`. | `resolveDispatchToDriverNextAction` admin branch [`:3871-3886`](../../src/modules/shipments/shipments.service.js). | N/A — scanner is driver-only at [`:2482`](../../src/modules/shipments/shipments.service.js) `(activeMembership?.role !== 'driver') return null`. | N/A. | `performDispatchToDriverAction` re-checks `received_at` at [`:5070-5073`](../../src/modules/shipments/shipments.service.js) with explicit error code. | N/A. | If admin is blocked, cascade falls to `receive_from_account` (rank 2). | `B admin with B active hop received_at=null sees receive_from_account, NOT dispatch_to_driver` in [`tests/shipments.actions.dispatch-to-driver.service.test.js:442`](../../tests/shipments.actions.dispatch-to-driver.service.test.js); `…AND received_at=null still sees receive_from_account first (cascade rank 2 wins over dispatch)` at line 672 of the same file. | Same two tests. | **Good.** Two-line composition; reasserted at write site; tests pin both. |

### 3.2 Editability Verdict

To change this rule (e.g. require receipt for driver too), you edit
**one predicate**: `isDispatchToDriverEligibleDriver`
([`:3800-3806`](../../src/modules/shipments/shipments.service.js)).
The detail resolver, the scanner resolver, and the submit handler
pick it up automatically. The label decision is independent and
unaffected. Workspace classification is independent and unaffected.
Tests to update: the four pinning tests above.

**Editability is already good.** The pain a reviewer feels is
finding the predicate in the 7,468-line file, not reasoning about
where the rule lives.

## 4. Rule Change Trace: Final-Mile Vs Dropoff Pickup

### 4.1 Trace Table

| Business question | Owning function (file:line) | Detail next_action | Scanner action | Workspace task | Submit handler | Projection / advance | Delivery-run fanout | Label / disabled reason | Tests pinning current behavior | Tests needing update | Placement verdict |
|---|---|---|---|---|---|---|---|---|---|---|---|
| Is the driver's pickup label "Pick Up For Delivery" or "Pick Up For Dropoff"? | `isDriverPickupForDeliveryShape` [`:3830-3836`](../../src/modules/shipments/shipments.service.js): `delivery_type === 'to_address'` && no `collection_location_id` && `!hasNonCancelledPartnerHop` && `!hasDownstreamPendingHop`. | `resolveDispatchToDriverNextAction` driver branch at [`:3894`](../../src/modules/shipments/shipments.service.js) calls `resolveDriverPickupLabelKey` [`:3853`](../../src/modules/shipments/shipments.service.js). | `resolveScannerDispatchToDriverAction` [`:2855`](../../src/modules/shipments/shipments.service.js) calls the same `resolveDriverPickupLabelKey`. | `classifyDriverWorkspaceTask` [`:6212-6222`](../../src/modules/shipments/shipments.service.js) composes the same `isDriverPickupForDeliveryShape` — true ⇒ `deliver`, false ⇒ `drop_off`. | None — label is read-only. The submit handler treats both pickup intents as the same action. | None. | Independent. | `messageKeys.shipmentAction.driverPickupForDelivery` vs `driverPickupForDropoff`. | `B driver sees Pick Up For Delivery for to_address shipment with no collection_location_id` and `B driver sees Pick Up For Dropoff when a pending typed location route hop is the next route step` in [`tests/shipments.actions.dispatch-to-driver.service.test.js:221,256`](../../tests/shipments.actions.dispatch-to-driver.service.test.js); `surfaces the dispatch action with Pick Up For Delivery when the active hop received_at is null and no downstream hop remains` in [`tests/shipments.scanner-result.dispatch.test.js:209`](../../tests/shipments.scanner-result.dispatch.test.js); `drop_off task — pending downstream typed location hop is classified as drop_off` and `deliver task — admin receipt pending on the current active hop (received_at=null) with no downstream hop classifies as deliver` in [`tests/shipments.driver-workspace.service.test.js`](../../tests/shipments.driver-workspace.service.test.js). | Same set. | **Good.** Single predicate (`isDriverPickupForDeliveryShape`); the function's own doc-comment at `:3826-3829` explicitly lists its three consumers. |
| Does start-delivery-run fanout fire for this shape? | `isStartDeliveryRunShipmentEligible` [`:5697-5770`](../../src/modules/shipments/shipments.service.js): driver-held + `to_address` + not collection-location-state + no pending downstream account / partner / location / `collection_location_id` + `!hasDownstreamPendingHop`. | Indirectly — the disabled `confirm_delivery` driver-held in_transit descriptor uses `isDriverHeldPreRunConfirmDeliveryShape` [`:5785-5788`](../../src/modules/shipments/shipments.service.js) which is exactly `isStartDeliveryRunShipmentEligible(...) === null`. | Same disabled descriptor surfaces via `resolveScannerConfirmDeliveryAction` (status-disjoint dispatcher in `resolveScannerAction` [`:2502`](../../src/modules/shipments/shipments.service.js)). | The disabled-vs-enabled choice in `buildWorkspaceTaskDescriptor` [`:6224-6281`](../../src/modules/shipments/shipments.service.js) reads `hasActiveRun` not the predicate, but the task-type choice via `classifyDriverWorkspaceTask` is the same `isDriverPickupForDeliveryShape`. | Pickup fanout: `performPickupAction` [`:4202`](../../src/modules/shipments/shipments.service.js) re-runs `isStartDeliveryRunShipmentEligible` to decide whether to emit the immediate `out_for_delivery` event. Dispatch fanout: `performDispatchToDriverAction` [`:5171`](../../src/modules/shipments/shipments.service.js) re-runs the same predicate. Start-Run endpoint: `performStartDeliveryRunAction` [`:6109`](../../src/modules/shipments/shipments.service.js) reads it per shipment. | `applyTransferred` ([`shipment_events.projection.js:219`](../../src/modules/shipments/shipment_events.projection.js)) preserves `current_status` from `PRESERVE_ON_TRANSFERRED` when fanout doesn't fire; the OFD event flips status to `out_for_delivery`. | The same predicate IS the fanout authority. | If the predicate skips, `START_DELIVERY_RUN_SKIP_REASONS.*` carries the skip code which is rendered in driver-facing disabled descriptors. | Multiple in [`tests/shipments.actions.start-delivery-run.service.test.js`](../../tests/shipments.actions.start-delivery-run.service.test.js) and `driver self-pickup with a live run …` block in [`tests/shipments.actions.dispatch-to-driver.service.test.js:1069+`](../../tests/shipments.actions.dispatch-to-driver.service.test.js). | A change to fanout would touch all four call sites (pickup, dispatch, start-run, disabled-descriptor). | **Tolerable.** Single predicate but five call sites. The five sites map cleanly to five distinct moments where fanout eligibility matters; each is intentional. Could be reduced if the disabled-descriptor used a thin wrapper. |
| Does workspace classification stay aligned with the label? | `classifyDriverWorkspaceTask` [`:6212`](../../src/modules/shipments/shipments.service.js) — one line: `if (isDriverPickupForDeliveryShape(shipment)) return { type: 'deliver' }; return { type: 'drop_off' };`. | N/A. | N/A. | The above plus `buildWorkspaceTaskDescriptor` [`:6224`](../../src/modules/shipments/shipments.service.js) which composes the classification with `hasActiveRun` + status to produce the workspace card. | N/A. | N/A. | N/A. | `messageKeys.shipmentWorkspace.taskDeliver` vs `taskDropOff`; disabled reasons via `messageKeys.shipmentWorkspace.disabledRunRequiredToConfirm` / `disabledDeliveryNotStarted` / `disabledRunRequiredToDropOff`. | `drop_off task — …` and `deliver task — …` blocks in [`tests/shipments.driver-workspace.service.test.js`](../../tests/shipments.driver-workspace.service.test.js) lines 461–525. | Same. | **Good.** Workspace classifier is one composing line; its doc-comment at `:6214-6217` names the single-source-of-truth invariant. |

### 4.2 Editability Verdict

To change the label rule (e.g. include a new clause), you edit
`isDriverPickupForDeliveryShape` ([`:3830`](../../src/modules/shipments/shipments.service.js)).
Three surfaces pick it up automatically: detail label, scanner
label, workspace task type.

The cost is in fanout: `isStartDeliveryRunShipmentEligible` is a
distinct predicate (it includes the driver-self holder check and
the `to_address` clause) that *partially* overlaps. A rule that
changes "final-mile shape" must consider whether the fanout
predicate also needs the change. The two predicates are not
merge-candidates — their inputs are different (one takes
`accountId`+`driverUserId`, the other takes just `shipment`) and
their outputs are different (one returns a skip reason enum, the
other returns boolean). But the conceptual overlap is real.

**Editability is good for the label and good for the workspace;
tolerable for fanout** because the rule change must be considered
in two predicates.

## 5. Rule Change Trace: Location Holder Vs Collection Location

### 5.1 Trace Table

| Business question | Owning function (file:line) | Detail next_action | Scanner action | Workspace task | Submit handler | Projection / advance | Delivery-run fanout | Label / disabled reason | Tests pinning current behavior | Tests needing update | Placement verdict |
|---|---|---|---|---|---|---|---|---|---|---|---|
| Does `report_delivered` surface when current holder is a `location`? | `isCurrentControllerReportDeliveredEligible` [`:3410`](../../src/modules/shipments/shipments.service.js) — line 3425 explicit: `if (holderType === 'location') return false;`. | `resolveReportDeliveredNextAction` Path C [`:3469`](../../src/modules/shipments/shipments.service.js). | N/A — `report_delivered` is admin-only; scanner is driver-only. | N/A. | `performReportDeliveredAction` [`:4702`](../../src/modules/shipments/shipments.service.js) re-asserts the predicate at [`:4735`](../../src/modules/shipments/shipments.service.js) (composes Path A / Path B / Path C). | None — `delivered` projects via `applyDelivered`. | N/A. | `messageKeys.shipmentAction.reportDelivered`. | `admin in current-controller in_transit to_address location-held shape does NOT see Report Delivered (parcel is mid-transit at a location)` in [`tests/shipments.actions.report-delivered.service.test.js:1059`](../../tests/shipments.actions.report-delivered.service.test.js). | Same. | **Good.** One-line guard inside the action's eligibility predicate. The doc-comment at `:3418-3424` explicitly states the why (`location` holder is mid-transit, not delivered). |
| When does `confirm_collection` belong vs `confirm_delivery`? | `isConfirmCollectionEligible` [`:4160-4166`](../../src/modules/shipments/shipments.service.js): `current_status === 'ready_for_pickup'` && `delivery_type === 'collection_location'` && controlling-account && no downstream pending account hop. Disjoint from `isConfirmDeliveryEligible` [`:4024-4031`](../../src/modules/shipments/shipments.service.js) which requires `current_status === 'out_for_delivery'` && `delivery_type === 'to_address'`. | `resolveConfirmDeliveryNextAction` [`:4033`](../../src/modules/shipments/shipments.service.js) and `resolveConfirmCollectionNextAction` [`:4173`](../../src/modules/shipments/shipments.service.js). | `resolveScannerConfirmDeliveryAction` [`:2615`](../../src/modules/shipments/shipments.service.js); `confirm_collection` is intentionally not scanner-supported. | Workspace task type is `deliver` only when `isDriverPickupForDeliveryShape` holds — collection_location shipments are forced to `drop_off`. | `performConfirmDeliveryAction` [`:6556`](../../src/modules/shipments/shipments.service.js) re-asserts at [`:6589`](../../src/modules/shipments/shipments.service.js); `performConfirmCollectionAction` [`:6672`](../../src/modules/shipments/shipments.service.js) re-asserts at [`:6705`](../../src/modules/shipments/shipments.service.js). | `applyTransferred` ([`shipment_events.projection.js:243-289`](../../src/modules/shipments/shipment_events.projection.js)) auto-transitions to `ready_for_pickup` when the final hop receives in collection-location mode. | `confirm_collection` does not fanout. `confirm_delivery` does not consult fanout (it is the *closure* of fanout). | `messageKeys.shipmentAction.confirmDelivery` vs `messageKeys.shipmentAction.confirmCollection`. | Per-action test files: `tests/shipments.actions.confirm-collection.service.test.js`, `tests/shipments.actions.confirm-delivery.service.test.js`. | Same. | **Good.** Two strictly disjoint predicates by status + delivery type. The cascade cannot pick both. |
| Does a `location`-held shipment block dispatch / transfer-to-location? | `isDispatchPickupHolderState` [`:3721-3729`](../../src/modules/shipments/shipments.service.js) — `location` holder is **allowed** for dispatch (driver picks the parcel back up). `isTransferToLocationEligible` [`:3948-3950`](../../src/modules/shipments/shipments.service.js) — `location` holder is **excluded** (parcel already at the location; would loop). | Detail and scanner inherit. | Detail and scanner inherit. | Workspace classifier consumes via `isDriverPickupForDeliveryShape`. | Both submit handlers re-assert. | Already-at-location guard in `applyTransferred`. | N/A. | N/A. | Coverage via dispatch and transfer-to-location service tests; existing assertions on the location-holder behavior. | Same. | **Good.** Each action owns its own holder-state rule; the two rules disagree on `location` for legitimate reasons (one is pickup, one is drop). |
| Is the collection-location final-hop received state shadowed everywhere it should be? | `isCollectionLocationState` ([`shipment_route_chain.helpers.js:770`](../../src/modules/shipments/shipment_route_chain.helpers.js)). Consumers in [`shipments.service.js`](../../src/modules/shipments/shipments.service.js): `isDispatchToDriverEligibleCommon` [`:3779`](../../src/modules/shipments/shipments.service.js), `isTransferToLocationEligible` [`:3961`](../../src/modules/shipments/shipments.service.js), `isStartDeliveryRunShipmentEligible` [`:5724`](../../src/modules/shipments/shipments.service.js). | Inherited. | Inherited. | Inherited (via the eligibility predicates above). | Inherited. | Auto-transition itself is in `applyTransferred`. | Inherited. | N/A. | Test cases inside `tests/shipments.actions.dispatch-to-driver.service.test.js` (collection-location collection state), `tests/shipments.actions.transfer-to-location.service.test.js`, `tests/shipments.actions.start-delivery-run.service.test.js`. | Same. | **Good.** Single helper in `shipment_route_chain.helpers.js`; three consumers in `shipments.service.js`. Three matches the three actions that needed defense-in-depth. |

### 5.2 Editability Verdict

To change the location-holder rule for `report_delivered`, you edit
one line at [`shipments.service.js:3425`](../../src/modules/shipments/shipments.service.js).
The collection-location distinction is encoded in `isCollectionLocationState`,
which is one helper in `shipment_route_chain.helpers.js` with three
consumers. The two confirm-actions stay disjoint by construction
(status + delivery_type are non-overlapping).

**Editability is good.** This rule area is the cleanest of the
three — likely because the three actions involved (`report_delivered`,
`confirm_collection`, `confirm_delivery`) have been touched
recently and the predicates were refactored with explicit
disjointness comments.

## 6. Ownership Map

| Concern | Current owner |
|---|---|
| Route position (first pending hop, downstream pending hop, expected receiver, route exhausted) | [`route_plan/shipment_route_plan.rules.js`](../../src/modules/shipments/route_plan/shipment_route_plan.rules.js) — single authority, no duplication elsewhere. |
| Custody standing (`hasAccountStanding`, `hasAcceptedCustodyHistory`, `findActiveHopForAccount`, etc.) | [`shipment_route_chain.helpers.js`](../../src/modules/shipments/shipment_route_chain.helpers.js) — used by the eligibility predicates in `shipments.service.js`. |
| Action eligibility (per action) | `is*Eligible*` predicates in [`shipments.service.js`](../../src/modules/shipments/shipments.service.js), each defined once. |
| Scanner descriptor (per action) | `resolveScanner*Action` functions in [`shipments.service.js`](../../src/modules/shipments/shipments.service.js) lines 2560–5660. Each calls the same `is*Eligible` predicate the detail surface uses. |
| Detail next_action descriptor | `resolve*NextAction` functions in [`shipments.service.js`](../../src/modules/shipments/shipments.service.js) plus the cascade orchestrator `_resolveShipmentNextAction` [`:2898`](../../src/modules/shipments/shipments.service.js). |
| Workspace task classification | `classifyDriverWorkspaceTask` [`:6212`](../../src/modules/shipments/shipments.service.js) + `buildWorkspaceTaskDescriptor` [`:6224`](../../src/modules/shipments/shipments.service.js). |
| Submit guard (per action) | `perform*Action` functions in [`shipments.service.js`](../../src/modules/shipments/shipments.service.js). Each re-asserts the same predicate it shares with the resolver. |
| Projection / event application | [`shipment_events.projection.js`](../../src/modules/shipments/shipment_events.projection.js) (status, holder) + route-chain advance helpers in [`shipment_route_chain.helpers.js`](../../src/modules/shipments/shipment_route_chain.helpers.js) (hop advancement). |
| Delivery-run fanout eligibility | `isStartDeliveryRunShipmentEligible` [`:5697`](../../src/modules/shipments/shipments.service.js) — single predicate, five call sites (pickup, dispatch, start-run, disabled-descriptor, workspace-disabled-reason). |
| Labels (action) | Resolved through `mapReadableMessage(messageKeys.shipmentAction.*, locale)` at the resolver layer. No duplication; no portal/mobile transformation (Translation Ownership Laws respected). |
| Disabled reasons | Resolved through `messageKeys.shipmentAction.*` for action descriptors and `messageKeys.shipmentWorkspace.*` for workspace cards; assembled in `buildWorkspaceTaskDescriptor` and (for confirm_delivery) `withAvailabilityDefaults`. |

**The ownership model is correct.** Each concern has a single
authority. There is no policy duplication.

## 7. Duplication Vs Legitimate Separation

| Repeated-looking pattern | File:line examples | Classification |
|---|---|---|
| Eligibility predicate called from detail resolver, scanner resolver, and submit handler | `isDispatchToDriverEligibleCommon` called at [`:3872`](../../src/modules/shipments/shipments.service.js) (detail), [`:2843`](../../src/modules/shipments/shipments.service.js) via `Driver` variant (scanner), [`:5059`](../../src/modules/shipments/shipments.service.js) (submit) | **Legitimate read/write separation.** Three intentional moments. |
| Driver-self-match plumbing (`if (!user||!user.user_id)`; `if (!hasActiveDriverRoleInAccount(...))`; `const holderUserId=…`; `if (holderUserId !== user.user_id)`) | `resolveScannerTransferToLocationAction` [`:2710-2718`](../../src/modules/shipments/shipments.service.js); `resolveScannerTransferToPartnerAction` [`:2749-2757`](../../src/modules/shipments/shipments.service.js); `resolveScannerTransferToAccountAction` [`:2790-2798`](../../src/modules/shipments/shipments.service.js); `resolveTransferToAccountNextAction` (driver branch); `resolveTransferToPartnerNextAction` (driver branch); `resolveTransferToLocationNextAction` (driver branch); `resolveDispatchToDriverNextAction` driver branch implicit | **True duplication of plumbing.** Should be a helper `isDriverSelfHolder(shipment, user, userRoles, accountId)` — boring name, single source. |
| Scanner descriptor envelope (`{ key, label, screen, method, endpoint }`) repeated per scanner resolver | `resolveScannerTransferToLocationAction` returns this shape at [`:2723`](../../src/modules/shipments/shipments.service.js); same for partner, account, dispatch, etc. | **Descriptor formatting.** Acceptable; differs only in the message key. Could be a single `buildDriverScannerDescriptor({ key, labelKey, endpoint })`. |
| Detail descriptor envelope (`{ key, label, endpoint, method, requires }`) repeated per detail resolver | Various `resolve*NextAction` functions; all routed through `withAvailabilityDefaults` [`:5820`](../../src/modules/shipments/shipments.service.js). | **Descriptor formatting.** `withAvailabilityDefaults` already normalises `enabled`/`disabled_reason`; the rest of the shape is action-specific (`requires` varies). Acceptable. |
| `isStartDeliveryRunShipmentEligible` checks `getExpectedRouteReceiverAccountId !== null` AND `hasDownstreamPendingHop === true` (the second can match anything the first matches plus more) | [`:5732`](../../src/modules/shipments/shipments.service.js) and [`:5765`](../../src/modules/shipments/shipments.service.js) | **Test-only / telemetry duplication.** The two checks exist to emit different skip-reason codes (`PENDING_ACCOUNT_HANDOFF` vs `PENDING_LOCATION_DROPOFF`). Removing one would collapse the telemetry. Reword the comments to make the relationship explicit; do not merge. |
| Stale "Slice N / Phase N" comments referencing planning state | 113 hits across `shipments.controller.js` and `shipments.service.js` (`rg -n "Phase [0-9]\|V3 Phase\|Slice [0-9]"`) | **Stale / misleading comment.** Universal Runtime Hygiene Law 2 violations. Comment-only cleanup. |
| `applyTransferred` collection-location auto-transition logic at projection time | [`shipment_events.projection.js:243-289`](../../src/modules/shipments/shipment_events.projection.js) | **Legitimate read/write separation.** Projection is the write authority for status flips that are not user-initiated. Not duplicated elsewhere. |
| Re-checking `received_at` in the dispatch admin submit handler at [`:5070-5073`](../../src/modules/shipments/shipments.service.js) while the predicate at [`:3787-3791`](../../src/modules/shipments/shipments.service.js) already checks it | Same predicate, two call sites | **Legitimate read/write separation** — the submit handler emits a stable error key (`shipment_dispatch_to_driver_not_eligible`) for the rejected case; the predicate returns boolean. The submit-side re-check exists to give a deterministic error code path independent of how the predicate is composed. Acceptable. |

**True duplication: one — the driver-self-match plumbing.**

## 8. Architecture Options

| # | Option | Verdict | Why |
|---|---|---|---|
| 1 | Keep current structure; **file split only** along the seven seams in `shipments.service.js` (creation/labels, eligibility predicates, detail-cascade + resolvers, scanner-cascade + resolvers, workspace classifier, submit handlers, projection/confirmation plumbing); **extract one driver-self-match helper**. | **Recommended.** | The traces show ownership is already right; the pain is locating predicates in a 7,468-line file and inlined plumbing. File split and one helper resolve both with zero behaviour change. |
| 2 | Action eligibility modules **by action** (one file per action: pickup, dispatch, transfer_to_account, …). | **Acceptable but weaker.** | Splitting by action would scatter helper composition. `isCollectionLocationState` is consumed by three actions; moving it into one of them creates an import direction that the others must follow. Per-seam split (Option 1) keeps shared helpers in one eligibility module. |
| 3 | Central action resolver that emits a single canonical decision shape consumed by all surfaces. | **Reject.** | Predicates are already shared. A central resolver would add an intermediate object and would need surface-specific adapters anyway (scanner has `screen`; detail has `requires`; workspace has `enabled`/`disabled_reason`/task_type). Net: one new vocabulary, no removed logic. |
| 4 | Context / facts object that snapshots derived booleans (`isDriverHolder`, `hasDownstream`, `isFinalMile`, etc.) and feeds the resolvers. | **Reject.** | A facts projection is an attractive nuisance. Today the predicates compute these booleans on every call, against the canonical helpers. Snapshotting them creates two ways to read the same fact (the snapshot and the underlying helper) and the snapshot will drift the moment a new helper appears. The plan that proposed this already flagged the risk; the trace confirms there is nothing to gain. |
| 5 | Full lifecycle state machine. | **Reject.** | The cascade is already disjoint by predicate-shape (verified in § 4.1 trace and the cascade-disjointness analysis in the test suite). A state machine would re-encode the predicates as transition guards and add transition tables. Vocabulary cost is large; payoff is zero. |

## 9. Recommended Architecture

The smallest architecture that makes future rule edits obvious:

1. **Keep all current predicates as-is.** They are the canonical
   authority. No rename. No move out of `shipments.service.js`
   unless Step 2 fires.
2. **Split `shipments.service.js` along the seven existing seams**
   (creation/labels, eligibility predicates, detail-cascade
   + per-action detail resolvers, scanner-cascade + per-action
   scanner resolvers, workspace classifier + descriptor, submit
   handlers, projection/confirmation plumbing). The file
   `shipments.service.js` becomes a barrel re-exporter; nothing
   else changes for callers. New files under
   `src/modules/shipments/`.
3. **Extract `isDriverSelfHolder(shipment, user, userRoles, accountId)`**
   (or whatever boring name fits) as a single helper, called by
   every driver-branch resolver (detail and scanner). Behaviour
   preserving.
4. **Optional cleanup:** boring rewording of the planning-vocab
   comments inside the new files (`Phase N`, `Slice N`, etc.) so
   the seven new files do not inherit the smell. Comment-only;
   wire-contract tokens (`shipment_legacy_lifecycle_unsupported`)
   preserved verbatim.

What to **not** build:

- Central resolver.
- Context/facts object.
- State machine.
- Per-action eligibility modules.
- New label intent contract (`rule_id`, etc.).
- New disabled-reason vocabulary.
- New cascade.

## 10. Implementation Slices

Each slice is justified only by traced findings above.

### Slice A — Extract `isDriverSelfHolder` Helper

**Goal.** Replace the 4-line driver-self-match plumbing in ~7
resolver call sites with one helper call.

**Allowed files.** `src/modules/shipments/shipments.service.js` only.

**Forbidden files.** Tests, Portal, Mobile, projection module,
route-plan rules, controller, architecture docs.

**Behaviour boundary.** Pure refactor. Every existing test passes
with no edit.

**Tests.** None added. Existing tests serve as the safety net.

**Verification commands.**
- `npx jest tests/shipments --runInBand` — green.
- `rg -n "if \(.*holderUserId !== String\(user\.user_id\)\)" src/modules/shipments/shipments.service.js` — must shrink to ≤ 1 hit (inside the new helper).
- `git diff --check`.

**Stop conditions.** Stop if any predicate signature changes; stop
if the helper would alter behaviour for the partner-handed-off
shape (current resolvers carry small per-branch differences — the
helper must encode the union, not narrow the gate).

### Slice B — File Split Of `shipments.service.js` Along Seven Seams

**Goal.** Move existing functions into seven new files in
`src/modules/shipments/`. `shipments.service.js` becomes a barrel
re-exporter so callers and tests remain unchanged.

**Allowed files.**
- New files in `src/modules/shipments/`.
- `src/modules/shipments/shipments.service.js` (turn into barrel).

**Forbidden files.** Tests, controller, route-plan rules,
projection module, Portal, Mobile, architecture docs.

**Behaviour boundary.** Pure file move. No symbol rename. No
predicate rewrite. No cascade reorder.

**Tests.** None added. Existing suites pass with no edit because
imports go through the barrel.

**Verification commands.**
- `wc -l src/modules/shipments/shipments.service.js` after split — should be < 300 (barrel).
- `npx jest tests/shipments --runInBand` — green.
- `rg -n "require\('./shipments.service'\)" src` — every existing call site continues to resolve through the barrel.
- `git diff --check`.

**Stop conditions.** Stop if a function must be touched non-mechanically (rename, signature change). Defer that to a follow-up.

### Slice C — Optional Comment Cleanup In The New Files

**Goal.** Replace `Phase N`/`Slice N`/`V3 Phase` comments with
current-behaviour wording inside the seven new files created by
Slice B. Wire-contract tokens such as
`shipment_legacy_lifecycle_unsupported` preserved verbatim.

**Allowed files.** The seven new files created by Slice B and
`src/modules/shipments/shipments.controller.js`.

**Forbidden files.** Tests, route-plan rules, projection module,
Portal, Mobile, architecture docs.

**Behaviour boundary.** Comment-only.

**Tests.** Run `npx jest --runInBand` as a safety net for accidental non-comment edits.

**Verification commands.**
- `rg -n "Phase [0-9]\|V3 Phase\|Slice [0-9]\|temporary" src/modules/shipments` — must drop to 0.
- `rg -n "shipment_legacy_lifecycle_unsupported" src/modules/shipments` — must remain at 4 hits.
- `git diff --check`.

**Stop conditions.** Stop on any non-comment edit. Stop if a
comment cannot be reworded without first understanding what the
code does (this signals a real ambiguity that deserves its own
slice).

### Not Justified By The Trace

- Building a central resolver.
- Building a context/facts object.
- Splitting eligibility modules by action.
- Adding `rule_id` / `intent` wire fields.
- Touching the route-plan rules layer.
- Touching the projection module.

## 11. Open Decisions

Decisions that the trace cannot answer alone:

1. **Should the seven new files live under
   `src/modules/shipments/` directly, or in nested folders
   (`shipments/eligibility/`, `shipments/resolvers/`,
   `shipments/actions/`)?** This is a code-organisation
   preference; either preserves the call graph.
2. **Should `classifyDriverWorkspaceTask` live in the workspace
   module or in the eligibility module?** It composes
   `isDriverPickupForDeliveryShape` from the eligibility module.
   Both placements are defensible; the call site is workspace-only,
   so colocating with the descriptor builder feels slightly
   stronger. Either is acceptable.
3. **Should `isStartDeliveryRunShipmentEligible`'s two route-
   position checks be merged?** Today they emit distinct skip-reason
   enum values which are consumed by tests and (likely) telemetry.
   Merging would lose telemetry resolution; keeping is fine.
   Recommend keeping as-is and adding a one-line comment that the
   two checks exist for skip-reason granularity.

## 12. Final Recommendation

Proceed with Slice A then Slice B. Run Slice C only if reviewers ask
for cleaner comments inside the new files.

- Slice A is small and the trace explicitly identifies one helper
  worth extracting.
- Slice B is mechanical and removes the primary editability
  friction (file size).
- Slice C is optional polish; it does not affect editability.

Reject the central-resolver / facts-object / state-machine
directions. The traces show they would not reduce the number of
files a rule edit touches, would not improve test discoverability,
and would not remove any current logic — they would only add a new
intermediate vocabulary.

## Appendix — Evidence Commands Run

- `git status --short --branch` (clean except this branch's three
  allowed audit/plan/audit files plus the new audit doc).
- `git fetch origin` (no output).
- `git diff --check` (clean).
- `rg -n "isDispatchPickupHolderState|isDispatchToDriverEligibleCommon|isDispatchToDriverEligibleDriver|isDispatchToDriverEligibleAdmin|resolveDriverPickupLabelKey|isDriverPickupForDeliveryShape|isStartDeliveryRunShipmentEligible|classifyDriverWorkspaceTask" src/modules/shipments tests`
  → call-graph map covering 60+ hits across the four expected
  consumers (detail, scanner, submit, workspace).
- `rg -n "getExpectedRouteReceiverAccountId|hasDownstreamPendingHop|isRouteExhausted|getExpectedLocationReceiver|getExpectedPartnerReceiverId|getFirstPendingHop" src/modules/shipments`
  → confirmed `route_plan/shipment_route_plan.rules.js` as the
  single authority and ~20 service-side consumers.
- `grep -n "^function resolveScanner|^function resolveDispatch|^function resolvePickup|^function resolveReceive|^function resolveReport|^function resolveTransfer|^function resolveConfirm" src/modules/shipments/shipments.service.js`
  → 8 scanner resolvers + 10 detail resolvers + cascade.
- `grep -n "^function perform" src/modules/shipments/shipments.service.js`
  → 13 submit handlers; each re-asserts its own eligibility
  predicate.
- `grep -n "applyTransferred|applyPickedUp|applyAccountResponsibility|applyDelivered|applyTransferToAccountAdvance|applyReceiveFromAccountAdvance|applyReportHandoverAdvance|isFinalAccountReceiverByRouteChain" src/modules/shipments/shipment_events.projection.js src/modules/shipments/shipment_route_chain.helpers.js`
  → projection-side applies in `shipment_events.projection.js`;
  route-chain advance hooks in `shipment_route_chain.helpers.js`.
- Read sections: `shipments.service.js` lines 2472–2864 (scanner
  cascade + scanner resolvers), 2898–3140 (detail cascade), 3134–3450
  (per-action detail resolvers and predicates including
  `isCurrentControllerReportDeliveredEligible`), 3558–3650
  (transfer_to_account / transfer_to_partner), 3721–3900 (dispatch +
  label key), 3935–4180 (transfer_to_location / confirm_delivery /
  confirm_collection), 5697–5790 (start-delivery-run predicate),
  6212–6282 (workspace classifier + descriptor). Read tests:
  dispatch, scanner-dispatch, scanner-slice-4 (Slice 6B), detail
  next-action integration, driver workspace, report-delivered
  service, scan-track parity contract.

No Jest suite was run as part of this audit (audit is documentation
only). Behavior claims are anchored to test names that current code
makes pass.
