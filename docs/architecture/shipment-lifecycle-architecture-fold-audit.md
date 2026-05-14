# Shipment Lifecycle Architecture — Fold Audit (Slice 7C-A)

## 1. Status

Audit-only deliverable. No runtime code, tests, canonical doc, or split
plan were edited. The goal is to produce a code-backed, implementation-
ready edit map for folding
`docs/architecture/shipments-service-ownership-split-plan.md` into
`docs/architecture/shipment-lifecycle-architecture.md`, then deleting
the split plan.

Authoritative source order for every claim below:

1. Current code under `src/modules/shipments/` (post-Slice 7B).
2. `docs/architecture/implementation-laws.md`.
3. `docs/architecture/shipments-service-ownership-split-plan.md` — read
   as scaffolding evidence only, not as a permanent contract.
4. `docs/architecture/shipment-lifecycle-architecture.md` — read to
   identify what must change. Treated as stale, not as proof.

Archived docs (`docs/archived/shipment-lifecycle/...`) were not read for
truth; references to them in the canonical doc's disposition table are
correctly historical and stay as-is.

## 2. Verdict

**Proceed with fold.**

- The eight-slice split is complete (commits through Slice 7B). The
  canonical doc has zero references to any post-split filename. Every
  current-truth claim in the canonical doc carries an anchor that points
  at a path that no longer exists.
- The split plan's durable content is small (file layout +
  dependency-direction rules + no-build list + spy-seam invariant). It
  fits inside one new ownership section in the canonical doc.
- The split plan's bulk (Slices 0–6B with per-slice forbidden-file
  lists, risk labels, verification commands, stop conditions) is
  process scaffolding that belongs in archive, not in canonical
  architecture.
- No new architecture needs to be invented. No central resolver, no
  facts object, no rules engine, no state machine, no per-action
  modules. The fold is mechanical anchor refresh plus appending the
  durable rules.
- The split plan can be deleted after the fold lands, with a single
  archival link added to the canonical doc's *Older Lifecycle Doc
  Disposition* table.

## 3. Current Code Ownership Map (Truth)

Generated from `find src/modules/shipments -maxdepth 3 -type f | sort`
on the post-Slice-7B working tree. Each entry names a concrete file,
the export(s) that anchor the lifecycle concern, and the consumers
that read from it.

### 3.1 Public facade

- [`src/modules/shipments/shipments.service.js`](../../src/modules/shipments/shipments.service.js)
  (213 lines). Barrel re-exporter. Local non-facade code: `assignShipment`,
  `unassignShipment`, `requireAssignableShipment`,
  `requireControllingAccountMatch`, `resolveReceiveAtLocationControllingAccount`,
  and a `TERMINAL_ASSIGNMENT_STATUSES` set. Everything else is a re-export
  of a lifecycle / read / create / labels module.

### 3.2 HTTP boundary + persistence

- [`shipments.controller.js`](../../src/modules/shipments/shipments.controller.js) — Express handlers, DisplayValue mapping, response shaping.
- [`shipments.routes.js`](../../src/modules/shipments/shipments.routes.js) — Express route table.
- [`shipments.validation.js`](../../src/modules/shipments/shipments.validation.js) — express-validator chains.
- [`shipments.model.js`](../../src/modules/shipments/shipments.model.js) — Mongoose schema for the Shipment document.
- [`shipments.repository.js`](../../src/modules/shipments/shipments.repository.js) — Mongo ops for the Shipment document.

### 3.3 Service-level shipment core

- [`shipments.service.create.js`](../../src/modules/shipments/shipments.service.create.js) — `createShipment`, `resolveCustomerOriginLocationContext`, tracking-id generation, create-time routing validation, contact snapshot helpers, plus the internal cross-module helpers `isDuplicateKeyError` and `isRawObjectIdLike`.
- [`shipments.service.read.js`](../../src/modules/shipments/shipments.service.read.js) — `getShipmentById`, `getShipmentByTrackingId`, `getShipmentViewById`, `listShipments`, `loadShipmentRoutingRefs`, `resolvePartnerIdForDisplay`, plus city-name attachment and routing-ref loaders.
- [`shipments.service.labels.js`](../../src/modules/shipments/shipments.service.labels.js) — label generation pipeline (storage, retry, HTML extraction, builders).

### 3.4 Events folder (Slice 7A)

- [`events/shipments.events.model.js`](../../src/modules/shipments/events/shipments.events.model.js) — Mongoose schema for `shipment_events` (collection name preserved). Used by the repository, the projection, and the event-boundary validation.
- [`events/shipments.events.repository.js`](../../src/modules/shipments/events/shipments.events.repository.js) — `createShipmentEvent`, `findByShipmentId`, `getNextSequenceNo`, `findRecentDriverCompletedShipmentIds`. DB-only — no projection, no command logic.
- [`events/shipments.events.projection.js`](../../src/modules/shipments/events/shipments.events.projection.js) — pure `projectShipment({shipment, events})`. `HANDLERS` map, `PRESERVE_ON_TRANSFERRED` set, `applyAccountResponsibility`, per-event handlers (`applyCreated`, `applyPickedUp`, `applyTransferred`, `applyOutForDelivery`, `applyDelivered`). No I/O.

### 3.5 Route-chain custody (Slice 7B)

- [`route_chain/shipments.route_chain.custody.js`](../../src/modules/shipments/route_chain/shipments.route_chain.custody.js) — exports `hasShipmentStanding`, `isExpectedRouteReceiver`, `getExpectedRouteReceiverAccountId`, `isCurrentControllingAccount`, `hasUnconfirmedInboundReceipt`, `hasAcceptedCustodyHistory`, `findHopForAccount`, `findActiveHopForAccount`, `findReportHandoverDownstreamTarget`, `hasAnyActiveHop`, `hasActiveUnresolvedHop`, `isCollectionLocationState`, `isFinalAccountReceiverByRouteChain`, and the route-chain advance helpers `applyTransferToAccountAdvance`, `applyReceiveFromAccountAdvance`, `applyReportHandoverAdvance`, `applyOriginReclaimRouteChain`. This module is custody / current-control / standing truth.

### 3.6 Route-plan rules (Slice 7B)

- [`route_plan/shipments.route_plan.rules.js`](../../src/modules/shipments/route_plan/shipments.route_plan.rules.js) — exports `normalizeRoutePlanHops`, `validatePersistedRoutePlanHops`, `compileServiceRouteTemplateHops`, `hasDownstreamPendingHop`, `getExpectedLocationReceiver`, `getExpectedPartnerReceiverId`, `isRouteExhausted`, `advanceTransferToLocation`, `advanceTransferToPartner`, plus the constants `SHIPMENT_ROUTE_CHAIN_MAX_HOPS`, `SHIPMENT_ROUTE_CHAIN_HOP_STATUSES`, the hop-type constants. Route-position truth.

### 3.7 Lifecycle modules (Slices 4 → 6B + 4.5 + 6A reviewer fix)

- [`lifecycle/shipments.lifecycle.constants.js`](../../src/modules/shipments/lifecycle/shipments.lifecycle.constants.js) — canonical vocabulary: `SHIPMENT_STATUSES`, `SHIPMENT_EVENT_TYPES`, `CONFIRMATION_STATES`, `HOLDER_TYPES`, `SHIPMENT_ROUTE_CHAIN_HOP_STATUSES`, `SHIPMENT_ROUTE_CHAIN_MAX_HOPS`. (Renamed from `shipment_lifecycle.constants.js` in Slice 4.5.)
- [`lifecycle/shipments.service.lifecycle.eligibility.js`](../../src/modules/shipments/lifecycle/shipments.service.lifecycle.eligibility.js) — every `is*Eligible*` predicate, `hasActiveDriverRoleInAccount`, `isDriverSelfHolder`, `resolvePickupFromSenderControllingAccount`, `isDispatchPickupHolderState`, `isDriverPickupForDeliveryShape`, `resolveDriverPickupLabelKey`, `hasNonCancelledPartnerHop`, `isPartnerHolderBackedByActiveRouteHop`, `isStartDeliveryRunShipmentEligible`, `isDriverHeldPreRunConfirmDeliveryShape`, and the `START_DELIVERY_RUN_SKIP_REASONS` enum.
- [`lifecycle/shipments.service.lifecycle.next_action.js`](../../src/modules/shipments/lifecycle/shipments.service.lifecycle.next_action.js) — `resolveShipmentNextAction`, `_resolveShipmentNextAction` (the detail-view cascade), every `resolve*NextAction`, and `withAvailabilityDefaults`.
- [`lifecycle/shipments.service.lifecycle.scanner.js`](../../src/modules/shipments/lifecycle/shipments.service.lifecycle.scanner.js) — `resolveScannerAction` (status-disjoint dispatcher) and every `resolveScanner*Action`.
- [`lifecycle/shipments.service.lifecycle.actions.js`](../../src/modules/shipments/lifecycle/shipments.service.lifecycle.actions.js) — 12 `perform*Action` orchestrators (pickup, receive_from_account, transfer_to_account/partner/location, report_delivered/handover, dispatch_to_driver, take_over_delivery, origin_last_mile_handoff, confirm_delivery, confirm_collection), plus `buildHolderSnapshotOrThrow`, `rejectIfActionPayloadHasFields`, `readMembershipDefaultLocationId`. **Renamed from `submit.js` to `actions.js` in the Slice 6A reviewer fix.**
- [`lifecycle/shipments.service.lifecycle.delivery_runs.js`](../../src/modules/shipments/lifecycle/shipments.service.lifecycle.delivery_runs.js) — `isLiveDeliveryRun`, `loadDriverConfirmDeliveryRunGate`, `ensureActiveDeliveryRun`, `formatDeliveryRunEnvelope`, `performStartDeliveryRunAction`.
- [`lifecycle/shipments.service.lifecycle.workspace.js`](../../src/modules/shipments/lifecycle/shipments.service.lifecycle.workspace.js) — `getDriverWorkspace` (single export); the 9 internal helpers (`classifyDriverWorkspaceTask`, `buildWorkspaceTaskDescriptor`, `buildCustomerDisplay`, `buildDestinationCityDisplay`, `normalizeCityIdField`, `buildDropOffTargetDisplay`, `formatDriverWorkspaceShipment`, `collectDriverWorkspaceCompletedBucket`, `formatDriverWorkspaceCompletedShipment`) stay module-private.
- [`lifecycle/shipments.service.lifecycle.events.js`](../../src/modules/shipments/lifecycle/shipments.service.lifecycle.events.js) — `recordShipmentEvent`, `defensiveValidateHolder`, `buildHolderSnapshot`, `hasAccountStanding` (wrapper over route_chain custody's `hasShipmentStanding`), `actorMatchesHolder`, `activeActorIsReceivingSide`, `deriveConfirmationState`, plus event-vocabulary allow-sets (`SHIPMENT_EVENT_TYPES_SET`, `SHIPMENT_EVENT_CONFIRMATION_STATES_SET`, `SHIPMENT_EVENT_HOLDER_TYPES_SET`, etc.) and `MAX_EVENT_SEQUENCE_RETRIES`. The single command boundary that turns an accepted action into a persisted `(event row + projection)` tuple inside one Mongo session.

### 3.8 Label rendering subsystem

- [`label/`](../../src/modules/shipments/label/) — HTML/CSS templates, fonts, builders, renderers, storage adapters, barcode/QR helpers, label-lock model + repository. Unchanged by the split.

### 3.9 Spy-seam invariant (current truth)

Every action/delivery-run module calls `recordShipmentEvent` through
the public facade via lazy `require('../shipments.service')` inside
each handler. The facade re-exports `recordShipmentEvent` from
`events.js`'s binding. Tests `jest.spyOn(shipmentsService, 'recordShipmentEvent')`
continue to intercept every write. Verified by:
`rg "shipmentsService\.recordShipmentEvent" src/modules/shipments/lifecycle`
→ 14 call sites in `actions.js` + 1 in `delivery_runs.js`; zero
`module.exports.recordShipmentEvent` references anywhere in `src`.

## 4. Stale Anchor Inventory In `shipment-lifecycle-architecture.md`

Counts produced from grep over the current canonical doc
(3,348 lines). Every count below was verified line-by-line.

### 4.1 `shipments.service.js` anchors — 17 hits

Lines: **310, 392, 502, 713, 753, 768, 900, 957, 1066, 1487, 1699, 1815, 1960, 1980, 2233, 2544, 2922.**

In every case the cited code has moved. The doc claim is structurally
correct (the function still exists, still has the same name) but the
path is wrong. Concrete remapping (by line + cited symbol → new file):

- **310, 392** — `hasShipmentStanding` / standing predicates → `route_chain/shipments.route_chain.custody.js`.
- **502, 713, 753, 768** — `deriveConfirmationState` / `recordShipmentEvent` → `lifecycle/shipments.service.lifecycle.events.js`.
- **900, 957, 1066, 2922** — `createShipment` / `resolveCustomerOriginLocationContext` → `shipments.service.create.js`.
- **1487** — `performTakeOverDeliveryAction` → `lifecycle/shipments.service.lifecycle.actions.js`.
- **1699, 1815, 1960, 1980** — `_resolveShipmentNextAction` / per-action `resolve*NextAction` / cascade-disjointness anchors → `lifecycle/shipments.service.lifecycle.next_action.js`.
- **2233** — `resolveScannerAction` / `resolveScanner*Action` → `lifecycle/shipments.service.lifecycle.scanner.js`.
- **2544** — Delivery Run subsystem (`isLiveDeliveryRun`, `loadDriverConfirmDeliveryRunGate`, `ensureActiveDeliveryRun`, `performStartDeliveryRunAction`) → `lifecycle/shipments.service.lifecycle.delivery_runs.js`.

### 4.2 `shipment_events.model.js` anchors — 5 hits

Lines: **133, 170, 201, 308, 2847, 2999.** New path: `events/shipments.events.model.js`.

### 4.3 `shipment_events.projection.js` anchors — 9 hits

Lines: **52, 457, 551, 586, 604, 638–646 (table body), 679, 924, 2506, 2827.** New path: `events/shipments.events.projection.js`.

### 4.4 `shipment_route_chain.helpers.js` anchors — 10 hits

Lines: **235, 346, 377, 411, 447, 836, 837, 1549, 1785, 2374.** New path: `route_chain/shipments.route_chain.custody.js`. Same export names — only the path string changes.

### 4.5 `shipment_lifecycle.constants.js` anchors — 8 hits

Lines: **72, 80, 115, 149, 175, 215, 246, 2817.** New path: `lifecycle/shipments.lifecycle.constants.js`. Same export names.

### 4.6 `shipment_events.repository.js` anchor — 1 hit

Line **2765**: `Backed by shipment_events.repository.findRecentDriverCompletedShipmentIds:` → `events/shipments.events.repository.js`.

### 4.7 Planning-vocab residue in active text — 1 must-fix, 1 leave-as-is

- **Line 771** — `confirmation_state derivation (Phase 2A1 receiving-side rule)` cites a test describe block whose title is `'confirmation_state derivation (Phase 2A1 receiving-side rule)'` at [`tests/shipments.event-command.service.test.js:806`](../../tests/shipments.event-command.service.test.js#L806). The doc citation is **accurate against the current test name**. The Phase 2A1 vocab lives in a test title, not in production code. The fold should preserve the citation verbatim (don't lie about the test title). A separate hygiene pass can rename the test describe; that's out of scope here.
- **Line 2013** — `ShipmentDetailView — next_action card (Phase 2)`. Same shape: this is the literal title of a test/section; the doc cites it accurately. Leave as-is for the fold.
- **Lines 3193–3198, 3224–3225, 3333** — appear only in the *Older Lifecycle Doc Disposition* table and the *Change Log*. These are historical names of archived docs and the historical record of past slice work. Correct and must stay.

### 4.8 `shipment-lifecycle-architecture.md` references to the split plan

Zero. The canonical doc does not cross-link to
`shipments-service-ownership-split-plan.md` from any section. Whatever
goes into the canonical doc as "ownership rules" comes in as durable
content, not as a link to a doc that will be deleted.

### 4.9 Markdown link integrity

Every stale anchor above is rendered as a relative-path link to
`../../src/modules/shipments/<old-name>.js`. After Slices 7A/7B, those
paths return 404 in any tool that resolves markdown links (GitHub Web,
VS Code preview, etc.). Fold must update both the visible filename
mention AND the link target.

## 5. Split Plan Classification — Keep vs. Discard

Source: [`docs/architecture/shipments-service-ownership-split-plan.md`](shipments-service-ownership-split-plan.md) (371 lines).

### 5.1 Durable content to fold into canonical doc

| Split-plan section | Lines | Folds into canonical doc as |
|---|---|---|
| § 1 Goal — "smaller, navigable service layer where … each live in boringly named files" | 3–16 | One paragraph in a new **§ Service Ownership Model** introducing the layout, no architecture invention. |
| § 2 Final File Layout (post-7B truth) | 17–40 | A canonical file-tree block. **Must replace the plan's stale layout with the post-Slice-7B tree**: rename `submit.js` → `actions.js`; add the `events/`, `route_chain/`, `route_plan/` subfolders; keep the no-name list ("Do not create files named `rules`, `engine`, `context`, `manager`, `processor`, `flow`, `policy`, `v2`, `legacy`, or `helpers`"). |
| § 3 Dependency Rules | 42–53 | A short canonical rule list. **Must update `submit` → `actions`** in the verbiage. Keep these rules verbatim: eligibility ← {next_action, scanner, workspace, delivery_runs, actions}; eligibility must not import from those; actions calls `recordShipmentEvent` through the facade; projection logic stays in projection; route-plan truth stays in route_plan; tests must not need edits in a mechanical slice. |
| § 5 Final State | 308–321 | Already true post-Slice-7B. Restate as the **§ Service Ownership Model** intro paragraph. **Must update**: "Route-plan, route-chain helper, projection, controller, repository, validation, and constants ownership stays unchanged" — this is no longer literally true because 7A/7B renamed those files; the *ownership* is unchanged, the file *paths* are not. Reword to "Route-plan, route-chain, projection, controller, repository, validation, and constants ownership did not change, only their filenames did." |
| § 6 Global Stop Conditions | 323–336 | The recordShipmentEvent spy-seam invariant ("`recordShipmentEvent` spy interception breaks") belongs in **§ How To Update This Document** as a permanent must-respect rule. The other stop conditions are slice-time process and belong in the prompting guide, not in canonical lifecycle architecture. |
| § 8 What Not To Build | 357–371 | A short "What Not To Build" subsection inside the new **§ Service Ownership Model**. Keeps the no-central-resolver / no-facts-object / no-state-machine / no-rules-engine / no-per-action-modules / no-`rule_id` / no-new-disabled-reasons / no-frontend-adapters / no-shims list. This is durable architectural guidance. |

### 5.2 Process scaffolding to discard with the split plan

| Split-plan section | Lines | Disposition |
|---|---|---|
| § 4 Slices (Slice 0 through Slice 6B) | 55–306 | Discard. Per-slice allowed/forbidden files, risk labels, acceptance criteria, and verification commands are scaffolding for the split work. The work is complete; the scaffolding has no permanent value. Archived doc entry can point at the commit range (`76e1237` … `<7B HEAD>`) for posterity. |
| § 7 Required Verification Per Slice | 338–355 | Discard. The four-command preamble (`git status` / `git diff --name-only` / `git ls-files --others` / `git diff --check`) belongs in the prompting guide. Translation Ownership Law verification belongs in §6 of implementation-laws.md (it already does). |

### 5.3 Already-folded content (no action needed)

`shipments-service-ownership-split-plan.md` does not duplicate any
lifecycle behavior the canonical doc owns. There is no projection
matrix, no event-recording matrix, no cascade table, no scanner
contract restatement to remove. The split plan is purely
ownership/structure scaffolding — exactly what makes it a clean fold.

## 6. Implementation-Ready Edit Map

For the next slice (Slice 7C-B). Each edit names a canonical-doc
section, the line(s) currently anchoring the change, the new content,
the code evidence, and a fix-class.

### 6.1 Must-fix anchor refresh

| Canonical-doc section | Line(s) | Change | Code evidence | Class |
|---|---|---|---|---|
| § How To Update This Document | 52 | `(in shipment_events.projection.js)` → `(in events/shipments.events.projection.js)` | [`events/shipments.events.projection.js`](../../src/modules/shipments/events/shipments.events.projection.js) exists; old path absent. | must-fix |
| § Vocabulary | 72, 80, 115, 149, 175, 215, 246, 2817 | `shipment_lifecycle.constants.js` → `lifecycle/shipments.lifecycle.constants.js` (8 occurrences) | [`lifecycle/shipments.lifecycle.constants.js`](../../src/modules/shipments/lifecycle/shipments.lifecycle.constants.js); Slice 4.5 commit moved it. | must-fix |
| § Data Shape → Shipment Event Record | 133, 170, 201, 308, 2847, 2999 | `shipment_events.model.js` → `events/shipments.events.model.js`; line 310 anchor (`shipments.service.js`) → `events/shipments.events.repository.js` (the cited symbol is the persistence boundary, not service.js) | [`events/shipments.events.model.js`](../../src/modules/shipments/events/shipments.events.model.js); Slice 7A. | must-fix |
| § Data Shape → Route Chain | 235, 346 (intro), 411, 447, 1549 | `shipment_route_chain.helpers.js` → `route_chain/shipments.route_chain.custody.js` | [`route_chain/shipments.route_chain.custody.js`](../../src/modules/shipments/route_chain/shipments.route_chain.custody.js); Slice 7B. | must-fix |
| § Authority Model | 392, 502 | `(in shipments.service.js)` for `hasShipmentStanding` / `isCurrentControllingAccount` → `route_chain/shipments.route_chain.custody.js` (these were the route-chain helpers all along; the original doc citation was already imprecise). | `grep -n "function hasShipmentStanding\|function isCurrentControllingAccount" src/modules/shipments/route_chain/shipments.route_chain.custody.js` returns lines 150, 198. | must-fix |
| § Event Projection Matrix | 457, 551, 586, 604, 638–646, 679, 924, 2506, 2827 | `shipment_events.projection.js` → `events/shipments.events.projection.js`; table-body cells too | [`events/shipments.events.projection.js`](../../src/modules/shipments/events/shipments.events.projection.js); Slice 7A. | must-fix |
| § Confirmation State Derivation | 713 | `(in shipments.service.js)` → `lifecycle/shipments.service.lifecycle.events.js` for `deriveConfirmationState`, `actorMatchesHolder`, `activeActorIsReceivingSide`, `recordShipmentEvent` | [`lifecycle/shipments.service.lifecycle.events.js`](../../src/modules/shipments/lifecycle/shipments.service.lifecycle.events.js); Slice 6B. | must-fix |
| § Confirmation State Derivation → Derivation Matrix | 753, 768 | Replace `in shipments.service.js` mentions with `in lifecycle/shipments.service.lifecycle.events.js` | Same as above. | must-fix |
| § Routing Modes → Route Mode Matrix | 836, 837 | `shipment_route_chain.helpers.js` cell mentions → `route_chain/shipments.route_chain.custody.js` | Same as 4.4. | must-fix |
| § Lifecycle Flows (every flow) | 900, 957, 1066, 1487 | Replace `(anchor: createShipment in shipments.service.js)` with `… in shipments.service.create.js`; same for `performTakeOverDeliveryAction` → `lifecycle/shipments.service.lifecycle.actions.js` | [`shipments.service.create.js`](../../src/modules/shipments/shipments.service.create.js); [`lifecycle/shipments.service.lifecycle.actions.js`](../../src/modules/shipments/lifecycle/shipments.service.lifecycle.actions.js). | must-fix |
| § Lifecycle Flows → origin_last_mile_handoff | 1564, 1569 | `shipment_route_chain.helpers.js` mention → `route_chain/shipments.route_chain.custody.js` for `applyOriginReclaimRouteChain` | [`route_chain/shipments.route_chain.custody.js`](../../src/modules/shipments/route_chain/shipments.route_chain.custody.js) line numbers verified by grep. | must-fix |
| § API Surface | 1699 | `Raw Event Command — POST /shipments/:id/events` intro `(in shipments.service.js)` → `(orchestrated by lifecycle/shipments.service.lifecycle.events.js; exposed via the facade)` | [`shipments.service.js:189`](../../src/modules/shipments/shipments.service.js#L189) re-exports `recordShipmentEvent`. | must-fix |
| § API Surface → Action Endpoints table | 1771–1785 | Table row anchors for each action's eligibility + orchestrator should point to `lifecycle/shipments.service.lifecycle.eligibility.js` and `lifecycle/shipments.service.lifecycle.actions.js` (currently silent on file paths inside the table). Only `origin_last_mile_handoff` row mentions `shipment_route_chain.helpers.js` (line 1785) — needs new path. | Code paths verified by grep. | must-fix |
| § Next Action Cascade | 1815, 1960, 1980 | Cascade orchestrator `_resolveShipmentNextAction` and per-step predicates anchor `in shipments.service.js` → `lifecycle/shipments.service.lifecycle.next_action.js` (cascade) and `lifecycle/shipments.service.lifecycle.eligibility.js` (predicates). | [`lifecycle/shipments.service.lifecycle.next_action.js`](../../src/modules/shipments/lifecycle/shipments.service.lifecycle.next_action.js) defines `_resolveShipmentNextAction`. Predicates in eligibility module. | must-fix |
| § Scanner Contract | 2233 | `(in shipments.service.js)` → `lifecycle/shipments.service.lifecycle.scanner.js` for `resolveScannerAction`. | [`lifecycle/shipments.service.lifecycle.scanner.js`](../../src/modules/shipments/lifecycle/shipments.service.lifecycle.scanner.js) defines `resolveScannerAction`. | must-fix |
| § Scanner Contract → Supported Scanner Actions table | 2363–2374 | Table row anchors that cite `shipment_route_chain.helpers.js` (origin_last_mile_handoff row, line 2374) → `route_chain/shipments.route_chain.custody.js`. | Same. | must-fix |
| § Delivery Run Subsystem | 2544 | `(anchored in shipments.service.js)` → `lifecycle/shipments.service.lifecycle.delivery_runs.js` for the 5 functions listed in 3.7. | [`lifecycle/shipments.service.lifecycle.delivery_runs.js`](../../src/modules/shipments/lifecycle/shipments.service.lifecycle.delivery_runs.js); Slice 5A. | must-fix |
| § Mobile Action Surface → Driver Workspace Buckets | 2765 | `Backed by shipment_events.repository.findRecentDriverCompletedShipmentIds` → `Backed by events/shipments.events.repository.js's findRecentDriverCompletedShipmentIds`; also workspace authority `(anchor in shipments.service.js)` → `lifecycle/shipments.service.lifecycle.workspace.js`. | [`events/shipments.events.repository.js`](../../src/modules/shipments/events/shipments.events.repository.js); [`lifecycle/shipments.service.lifecycle.workspace.js`](../../src/modules/shipments/lifecycle/shipments.service.lifecycle.workspace.js); Slices 7A + 5B. | must-fix |
| § Reserved / Deferred → Deferred Correction / Dispute Layer | 2847 | `shipment_events.corrects_event_id (in shipment_events.model.js)` → `(in events/shipments.events.model.js)` | Same. | must-fix |
| § Reserved / Deferred → Customer-Account Lifecycle | 2922 | `resolveCustomerOriginLocationContext in shipments.service.js` → `in shipments.service.create.js` | [`shipments.service.create.js`](../../src/modules/shipments/shipments.service.create.js) — function defined there. | must-fix |
| § Compatibility Boundaries → Event Log Compatibility | 2999 | `shipment_events.model.js` → `events/shipments.events.model.js`. | Same. | must-fix |

### 6.2 Should-fix additions

| Section | Change | Why | Class |
|---|---|---|---|
| New **§ Service Ownership Model** (between § Vocabulary and § Data Shape, *or* between § Authority Model and § Event Projection Matrix; either placement reads cleanly) | Insert ~40 lines: file-layout block (post-7B), dependency-direction rules, `recordShipmentEvent` spy-seam invariant, "What Not To Build" list. | The canonical doc has no section that names where lifecycle code lives. After the fold, the answer must be in canonical, not in a separate doc that's about to be deleted. | should-fix |
| **§ Older Lifecycle Doc Disposition** (lines 3187+) | Add one row: `[shipments-service-ownership-split-plan.md](../archived/shipment-lifecycle/shipments-service-ownership-split-plan.md)` `\|` `Service ownership split plan; superseded by § Service Ownership Model` `\|` yes | The split plan moves to archive after the fold. The disposition table is the canonical place to point that out. | should-fix |
| **§ Change Log** | Append one entry describing the fold: file path refreshes for Slices 7A/7B; new § Service Ownership Model; split plan archived. | The doc's existing Change Log already records every prior shape change; the fold is the next entry in line. | should-fix |

### 6.3 Optional cleanup (do not bundle with the fold)

- The test describe titles `'confirmation_state derivation (Phase 2A1 receiving-side rule)'` ([`tests/shipments.event-command.service.test.js:806`](../../tests/shipments.event-command.service.test.js#L806)) and `'shipments.events.projection.projectShipment — V3 Phase 2B'` ([`tests/shipments.projection.test.js:64`](../../tests/shipments.projection.test.js#L64)) carry planning vocab. The canonical doc cites them accurately. A separate hygiene pass can rename the describes; that pass also needs to refresh the doc citations. Out of scope for the fold.
- Line 3333 change-log entry mentioning `Slice 1 / Slice 3` describes historical change-log content. Leave; it's history.

## 7. Code Evidence — Commands Run

```bash
# Preflight
git status --short --branch                          # tree clean on feature/shipments-service-labels-split
git diff --name-only                                  # empty
git ls-files --others --exclude-standard              # empty

# Code inventory
find src/modules/shipments -maxdepth 3 -type f | sort

# Doc-vs-code cross-grep
rg -n "shipment_events\.|shipment_route_chain\.helpers|shipment_route_plan\.rules|shipments\.service\.lifecycle\.submit|shipments\.service\.lifecycle\.actions|shipments\.events|route_chain|route_plan" \
   docs/architecture/shipment-lifecycle-architecture.md \
   docs/architecture/shipments-service-ownership-split-plan.md \
   src/modules/shipments tests

# Targeted stale-anchor counts
grep -cE "shipment_route_chain\.helpers" docs/architecture/shipment-lifecycle-architecture.md   # 10
grep -cE "shipment_lifecycle\.constants"  docs/architecture/shipment-lifecycle-architecture.md   # 8
grep -cE "shipment_events\."              docs/architecture/shipment-lifecycle-architecture.md   # 16
grep -cE "shipments\.service\.js"         docs/architecture/shipment-lifecycle-architecture.md   # 17

# Confirm no canonical-doc reference to any new filename
grep -n "shipments\.service\.lifecycle\.\|shipments\.events\|shipments\.route_chain\|shipments\.route_plan\|shipments\.lifecycle\.constants\|shipments\.service\.create\|shipments\.service\.read\|shipments\.service\.labels" \
   docs/architecture/shipment-lifecycle-architecture.md
# → zero hits
```

The "zero hits" result for new filenames + the four positive counts for
old paths is the audit's central finding: **the canonical doc has not
been updated since the split started, and every file anchor is stale.**

## 8. Fold Plan Summary

### 8.1 Moves into the canonical doc

1. **Anchor refresh.** ~50 line edits across the 17 sections listed in §6.1. Pure path/filename find-replace at the markdown anchor level (visible text + link target).
2. **New § Service Ownership Model.** ~40 lines folding the post-7B file layout, dependency-direction rules, spy-seam invariant, and "What Not To Build" list from the split plan.
3. **Disposition table row.** One row added to *Older Lifecycle Doc Disposition* pointing at the archived split plan.
4. **Change-log entry.** One paragraph recording Slices 7A/7B path moves and Slice 7C-B fold.

### 8.2 Deleted with the split plan

After the fold, [`shipments-service-ownership-split-plan.md`](shipments-service-ownership-split-plan.md) moves to `docs/archived/shipment-lifecycle/` (or is deleted outright — the canonical doc already records every durable rule). What disappears with it:

- § 4 Slices 0–6B per-slice allowed/forbidden file lists, risk labels, acceptance criteria, verification commands.
- § 7 Required Verification Per Slice (process; belongs in prompting guide).
- § 6 Global Stop Conditions (slice-time gates; only the `recordShipmentEvent` spy-seam stays — it moves into § How To Update This Document).
- The bookkeeping sections (§ 1 Goal, § 5 Final State as standalone) are absorbed into the new § Service Ownership Model intro.

No durable architectural content is lost.

## 9. Safety Check

- No runtime code edited.
- No tests edited.
- No edits to `docs/architecture/shipment-lifecycle-architecture.md`.
- No edits to `docs/architecture/shipments-service-ownership-split-plan.md`.
- No edits to archived docs.
- No commit; no push.
- Only a new file created: `docs/architecture/shipment-lifecycle-architecture-fold-audit.md` (this file).
- `git diff --check` clean.
