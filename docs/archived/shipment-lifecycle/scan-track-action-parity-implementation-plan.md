# Scan / Track Action Parity Implementation Plan

> **Historical note — superseded.** Slices 1, 2, 4, 6A, and 6B have shipped. Current truth for the shared scanner / detail descriptor shape (`key`, `label`, `endpoint`, `method`, `requires`, `enabled`, `disabled_reason`, scanner-only `screen`), the `workspace.task` / `next_action` / shipment-detail boundary, the driver `confirm_delivery` run gate, the active-run pickup fanout, the driver `transfer_to_partner` / `transfer_to_account` parity, and the shared mobile completion / fallback (`Back` / `Scan`) behavior lives in [`shipment-lifecycle-architecture.md`](../../architecture/shipment-lifecycle-architecture.md). The Slice 5 owner correction (shared `Back` / `Scan` for both Scan and Track) supersedes the earlier § 2 Law 8 wording (`Scan: "Scan Another Shipment" / Track: "Back to Track"`); treat the law text below as historical drafting context, not as the active contract. Code and tests remain authoritative.

## Status

- **Type:** decision and sliced implementation plan.
- **Decision source:** [`scan-track-action-parity-audit.md`](scan-track-action-parity-audit.md).
- **Scope:** driver Scan and Track entry points for per-shipment actions, with
  special focus on `confirm_delivery`.
- **Repos affected by the full plan:** `shanoo-api` and `shanoo-mobile`.

This document is not an audit. It is the execution plan for fixing the Scan vs
Track action mismatch found by the audit.

## 1. Decision

Scan and Track must render the same actionable outcome for the same actor,
shipment, and lifecycle state.

The backend remains the authority for action availability. Mobile must not infer
eligibility from status, holder, route shape, account, or delivery-run state.
Mobile renders the action descriptor the backend returns.

The workspace `task` is a list-row affordance only. It helps the Track list show
"Deliver" or "Drop off" state, but it is not the shipment detail action.

The detail view action source is `GET /shipments/:id/view -> next_action`.

The scan action source is
`GET /shipments/by-tracking/:tracking_id/scanner-result -> action`.

Both action sources must converge on the same descriptor contract:

```json
{
  "key": "confirm_delivery",
  "label": "Confirm Delivery",
  "endpoint": "/shipments/<id>/actions/confirm-delivery",
  "method": "POST",
  "requires": []
}
```

## 2. Parity Laws

These rules are binding for Scan / Track action work.

1. Same actor + same shipment + same state must produce the same actionable
   outcome from Scan and Track.
2. The backend owns action availability.
3. Mobile must not infer action eligibility.
4. `workspace.task` belongs only on workspace cards.
5. Shipment detail must use `shipment.next_action`, not `workspace.task`.
6. Scanner `action` and detail `next_action` must share one descriptor shape.
7. Driver `confirm_delivery` visibility must agree with the active-run rule
   used by the workspace task and the confirm-delivery orchestrator.
8. ~~After an action, the CTA must match entry context: Scan: "Scan Another Shipment"; Track: "Back to Track".~~ **Superseded** by the Slice 5 owner correction (see § 4 Slice 5 below): both Scan and Track expose the same shared `Back` / `Scan` completion / fallback area. Current truth lives in [`shipment-lifecycle-architecture.md`](../../architecture/shipment-lifecycle-architecture.md) § Mobile Action Surface → Completion / Fallback CTAs.

Violation of these laws is a contract failure (subject to the supersession note on Law 8 above).

## 3. Audit Traceability

| Plan area                         | Audit source                                | Why it exists                                                                             |
| --------------------------------- | ------------------------------------------- | ----------------------------------------------------------------------------------------- |
| Shared descriptor shape           | § 5.1, § 7 Slice A                          | Scanner action omits `requires`; detail `next_action` includes it.                        |
| Track detail action rendering     | D-Track-1, Table 3 C1                       | Track receives `next_action` but renders only a chip from `workspace.task`.               |
| Active-run visibility consistency | D-Run-1, § 5.4, Table 3 C2-C3               | Scanner/detail resolvers show confirm delivery without a run; workspace task disables it. |
| Mobile type correction            | D-Workspace-Task-Shape                      | Mobile names the workspace task shape as `ShipmentViewNextAction`.                        |
| Context-aware CTA                 | D-Track-No-CTA, D-Scan-CTA-Hardcoded, § 5.3 | Scan and Track need different completion/fallback CTAs.                                   |
| Test matrix                       | Tables 1-3, § 7 Slice D                     | The fix must prove parity across Scan, Track, run state, and delivery action rows.        |
| Admin/ops scan policy             | D-Scan-Admin, § 8 Open Decisions            | Admin/ops mobile behavior is unresolved and must be documented or explicitly deferred.    |

## 4. Implementation Slices

### Slice 0 — Contract Lock

**Scope:** docs and target tests only.

**Goal:** lock the Scan / Track laws before changing behavior.

**Work:**

1. Land this implementation plan.
2. Add or mark target tests for:
   - scanner action descriptor shape includes `requires`;
   - detail `next_action` shape is validated by mobile;
   - Track detail uses `next_action`, not `workspace.task`;
   - active-run visibility agrees across scanner, detail, and workspace.
3. Add the Scan / Track parity laws to future builder and reviewer prompts.

**Exit criteria:**

1. The plan is committed as the execution source.
2. Builders have explicit parity laws and proof requirements.
3. No runtime behavior changes.

### Slice 1 — Backend Descriptor Shape Parity (implemented)

**Repo:** `shanoo-api`

**Goal:** scanner action and detail `next_action` share one wire shape.

**Files:**

- `src/modules/shipments/shipments.controller.js`
- `docs/architecture/shipment-lifecycle-architecture.md`
- scanner-result endpoint tests
- detail-view endpoint tests

**Work:**

1. Add `requires: []` to `buildScannerActionEnvelope` for scanner action
   descriptors.
2. Confirm every scanner action descriptor has:
   `key`, `label`, `endpoint`, `method`, `requires`.
3. Keep `screen` only if mobile still needs it for routing. If kept, document
   that `screen` is scanner-only metadata and not part of action authority.
4. Add tests proving scanner `confirm_delivery` and detail `confirm_delivery`
   descriptors have the same action fields.
5. Update the canonical scanner contract in
   `shipment-lifecycle-architecture.md` in the same commit. That document is
   current truth and must no longer claim scanner actions have exactly five
   fields or that mobile rejects every extra field once `requires` is added.

**Exit criteria:**

1. Scanner action descriptors can be consumed by the same mobile action
   component as detail `next_action`.
2. No lifecycle mutation behavior changes.
3. The canonical lifecycle architecture doc reflects the new scanner descriptor
   shape.

**Implementation outcome (landed on
`feature/scan-track-action-parity-slice-1-descriptor-shape`):**

- `buildScannerActionEnvelope` defaults `requires` to `[]` when the resolver
  does not advertise required inputs and forwards a resolver-supplied list
  unchanged. `screen` is preserved as scanner routing metadata only.
- `tests/shipments.scanner-result.pickup.test.js` and
  `tests/shipments.scanner-result.slice-4.test.js` were updated to assert
  `requires: []` on every emitted envelope. The pickup test's
  `expect(...).toBeUndefined()` assertion was inverted to
  `expect(...).toEqual([])`.
- `tests/shipments.scan-track-action-parity.contract.test.js` replaces the
  Slice 0 todos for "scanner action descriptor includes …" and
  "detail next_action descriptor uses the same action shape" with real
  integration tests; the remaining eight todos stay pending for Slices 2–6.
- `shipment-lifecycle-architecture.md` § Scanner Action Descriptor,
  § Mobile Validation Boundary, and § Scanner Compatibility now describe
  the six-field shape including `requires` and document the
  mobile-rollout note: Slice 1 widens the backend wire before Slice 3
  widens the mobile allowlist, so current mobile builds reject the new
  envelope as `InvalidScannerResultResponseError`.

**Compatibility note (active until Slice 3 lands):** the mobile
`isValidScannerAction` allowlist still pins
`{ endpoint, key, label, method, screen }`. Until Slice 3 widens it to
include `requires`, mobile clients reject scanner-result envelopes
returned by the upgraded backend. This is the documented consumer step;
it is not a bug to be patched on the backend.

### Slice 2 — Backend Active-Run Visibility Alignment (implemented; corrected)

**Repo:** `shanoo-api`

**Goal:** when the only blocker to driver `confirm_delivery` is a missing or
expired delivery run, emit a backend-owned **disabled descriptor** so mobile
can render Confirm Delivery as visibly disabled with backend-supplied copy.
For any other blocker, emit no descriptor. The orchestrator
(`performConfirmDeliveryAction`) remains the sole authority on submit and
re-checks the run gate.

**Files:**

- `src/modules/shipments/shipments.service.js`
- `src/modules/shipments/shipments.controller.js`
- `docs/architecture/delivery-run-lifecycle-correction-plan.md`
- `docs/architecture/delivery-run-lifecycle-correction-slices.md`
- delivery-run repository usage only for read-only resolver visibility
- scanner / detail / workspace / contract tests

**Work:**

1. Add a small driver confirm-delivery visibility helper that checks:
   - existing confirm-delivery eligibility;
   - driver holder-self match;
   - active delivery run exists;
   - `expires_at > now`.
2. Use it in:
   - `resolveScannerConfirmDeliveryAction`;
   - `resolveConfirmDeliveryNextAction` driver branch.
3. Keep `performConfirmDeliveryAction` re-checking the run gate.
4. Preserve admin/ops confirm-delivery behavior unless product explicitly
   decides otherwise.
5. Do not lazy-end expired runs from resolver paths. Visibility reads only.
6. Update the delivery-run correction docs in the same commit so the
   confirm-delivery resolver visibility rule and scanner pre-flight semantics
   match the new run-aware behavior. The canonical
   `shipment-lifecycle-architecture.md` doc is intentionally **not** updated
   in this slice — delivery-run lifecycle truth is still being prepared in
   the delivery-run correction docs and will be folded in by Slice 8 of the
   delivery-run correction plan.

**Tests:**

1. Driver + OFD + holder-self + active run returns `confirm_delivery`.
2. Driver + OFD + holder-self + no run returns no descriptor.
3. Driver + OFD + holder-self + expired run returns no descriptor.
4. Orchestrator still rejects missing/expired run on direct POST.
5. Workspace task and scanner/detail visibility agree for the same fixtures.

**Exit criteria:**

1. Scan no longer over-promises Confirm Delivery without a run.
2. Track, Scan, and direct POST remain defense-in-depth aligned.
3. The delivery-run correction docs reflect the run-aware visibility rule.

**Descriptor contract (corrected):** every emitted next-action descriptor on
the wire — scanner `action` and detail `next_action` — carries the same
availability fields:

```json
{
  "key": "confirm_delivery",
  "label": "Confirm Delivery",
  "endpoint": "/shipments/<id>/actions/confirm-delivery",
  "method": "POST",
  "requires": [],
  "enabled": true,
  "disabled_reason": null
}
```

- `enabled` and `disabled_reason` are **backend-owned**. Mobile renders them
  verbatim and never re-derives availability from status / holder / run /
  account.
- For actions that are actionable today, the backend returns
  `enabled: true, disabled_reason: null`.
- For driver `confirm_delivery` where every other resolver precondition
  passes but the delivery run is missing or expired, the backend returns
  `enabled: false` with a backend-supplied `disabled_reason` resolved via
  `mapReadableMessage` against the existing dictionary keys:
  - missing run → `messageKeys.validation.shipmentConfirmDeliveryRunRequired`;
  - expired run → `messageKeys.validation.shipmentConfirmDeliveryRunExpired`.
    Both keys also back the `performConfirmDeliveryAction` orchestrator
    errors, so the disabled-descriptor copy stays in sync with the
    POST-rejection copy by construction. Locale is threaded from the
    controllers via `resolveLocale(req)` and consumed by the gate
    helper so Arabic requests receive Arabic copy in the same call.
- For any other blocker (wrong holder, wrong account, terminal status,
  ineligible delivery_type, route-chain shape mismatch, non-driver actor)
  the resolver emits **no descriptor** — there is nothing to render
  disabled because the run is not the only blocker.

**Implementation outcome (landed on
`feature/scan-track-action-parity-slice-2-run-visibility`):**

- Added `isLiveDeliveryRun(run, now)` (pure helper; no I/O) and
  `loadDriverConfirmDeliveryRunGate({ account, user, activeMembership, userRoles, shipment, now })`
  (async, read-only) in `shipments.service.js`. The helper short-circuits to
  `null` for any request shape that cannot produce a driver
  `confirm_delivery` descriptor, **without reading the delivery-run
  repository**. The cheap-check skip set:
  - actor is not a driver;
  - shipment is missing or `current_status !== 'out_for_delivery'`;
  - shipment fails `isConfirmDeliveryEligible`;
  - `current_holder.user_id` does not match the authenticated user;
  - authenticated user does not have an active driver role on the
    active account.
    Only after every cheap check passes does the helper call
    `deliveryRunsRepository.findCurrentRunByDriverAccount` once and
    return one of:
    `{ live: true, missing: false, expired: false, run_id }`,
    `{ live: false, missing: true,  expired: false, disabled_reason }` (no
    row), or
    `{ live: false, missing: false, expired: true,  disabled_reason }`
    (`expires_at <= now`). The non-live results' `disabled_reason` is
    resolved via `mapReadableMessage` against the existing dictionary
    keys `messageKeys.validation.shipmentConfirmDeliveryRunRequired` and
    `…RunExpired`, using the `locale` threaded from the controller. The
    helper never invokes `endRunIfNotEnded`. This narrowing keeps
    unrelated scanner / detail flows (pickup, transfer-to-location,
    take-over-delivery, origin-last-mile-handoff, admin/ops detail,
    non-OFD detail) independent of the delivery-run repository.
- Added a `withAvailabilityDefaults` wrapper at
  `resolveShipmentNextAction`'s exit so every detail-view descriptor
  carries `enabled` and `disabled_reason` (defaulting to `true` /
  `null`). Added the same defaults to `buildScannerActionEnvelope` so
  every scanner envelope carries the fields. Per-action resolvers may
  opt in to the disabled variant; today only the driver branch of
  `resolveConfirmDeliveryNextAction` and `resolveScannerConfirmDeliveryAction`
  do, and only when the gate's `live === false`.
- Refactored `getDriverWorkspace` and `ensureActiveDeliveryRun` to share
  `isLiveDeliveryRun`, so workspace + Start Delivery Run + Slice 2 visibility
  compute liveness identically.
- Threaded `confirmDeliveryDriverRunGate` through
  `resolveShipmentNextAction` → `resolveConfirmDeliveryNextAction` (driver
  branch) and through `resolveScannerAction` → `resolveScannerConfirmDeliveryAction`.
  When the gate is `null`/undefined the descriptor is suppressed
  entirely (the gate could not prove the run is the only blocker). When
  the gate is `live: true`, the descriptor is emitted as
  `enabled: true, disabled_reason: null`. When the gate is
  `live: false`, the descriptor is emitted as `enabled: false` with the
  gate-supplied `disabled_reason`.
- The scanner-result and detail-view controllers pre-fetch the gate via
  `shipmentsService.loadDriverConfirmDeliveryRunGate(...)` and pass it via
  the resolver context. Admin/operations branches ignore the gate; their
  visibility is unchanged.
- `performConfirmDeliveryAction` is unchanged. Direct POST still re-checks
  the run and surfaces the existing distinct
  `shipment_confirm_delivery_run_required` (no row) and
  `shipment_confirm_delivery_run_expired` (`expires_at <= now`) errors.
- New tests cover the live / no-run / expired-run cases on the scanner
  envelope and the detail-view `next_action`, asserting the disabled
  descriptor shape with the gate-supplied `disabled_reason`, plus the
  `endRunIfNotEnded` non-call assertion proving visibility is read-only.
  The contract test file at
  `tests/shipments.scan-track-action-parity.contract.test.js` replaces the
  three Slice 2 todos with real assertions that span scan + detail +
  workspace, and adds a focused negative-cases describe block proving
  the disabled descriptor only fires when the run is the sole blocker
  (wrong holder, terminal status, ineligible delivery_type each
  suppress the descriptor outright).

**Compatibility note:** the wire shape now includes `enabled` and
`disabled_reason` on every scanner envelope and detail `next_action`.
Mobile parsers that strict-validate the action object (e.g.,
`isValidScannerAction` in `shanoo-mobile/src/features/scanner/lib/scannerResult.types.ts`)
will reject envelopes carrying these new keys until Slice 3 widens the
allowlist to include them — same compatibility seam as Slice 1's
`requires` field. This is documented as the consumer-step rollout and
must not be patched on the backend by stripping the fields. Workspace
continues to render the disabled chip via the existing
`task.disabled_reason` mechanism (which Slice 2 left alone). The
Track-tap path still ignores `next_action` until Slice 4 lands; once
it does, mobile renders the disabled descriptor as the visibly
disabled Confirm Delivery button with the backend-supplied copy.

### Slice 3 — Mobile Action Type Correction

**Repo:** `shanoo-mobile`

**Goal:** make mobile understand the backend action descriptor correctly.

**Files:**

- `src/features/shipments/view/lib/shipmentView.types.ts`
- scanner action types if a shared type is extracted
- API client tests for `GET /shipments/:id/view`

**Work:**

1. Remove the mistyped `ShipmentViewNextAction = { type, label, enabled,
disabled_reason }`.
2. Add a shared action descriptor type:
   `{ key, label, endpoint, method, requires }`.
3. Validate `shipment.next_action` when present.
4. Keep `WorkspaceTask` separate and only under workspace types.

**Tests:**

1. Valid backend `next_action` passes validation.
2. Malformed `next_action` fails validation.
3. Workspace task shape is not accepted as `next_action`.

**Exit criteria:**

1. Mobile type names match backend reality.
2. The detail screen can safely render `shipment.next_action`.

### Slice 4 — Mobile Shared Action Surface

**Repo:** `shanoo-mobile`

**Status:** implemented in the mobile Slice 4 branch.

**Goal:** Scan and Track use the same action confirmation UI.

**Files:**

- `src/features/scanner/components/ScannerActionConfirmScreen.tsx`
- new or moved shared shipment action component
- `src/features/shipments/view/screens/ShipmentViewScreen.tsx`
- `src/features/shell/screens/TrackScreen.tsx`
- related tests

**Work:**

1. Extract scanner confirmation UI into a shared shipment action component.
2. Scan path passes `scannerResult.action` into that component.
3. Track detail path passes `shipment.next_action` into that component.
4. `ShipmentViewScreen` renders:
   - actionable surface when `shipment.next_action` exists;
   - read-only shipment view when `shipment.next_action` is null.
5. Stop passing `workspaceTask` into `ShipmentViewScreen`.
6. Keep `workspace.task` rendering on `WorkspaceShipmentCard` only.

**Tests:**

1. Track-tap OFD + driver + holder-self + active run renders Confirm Delivery
   action.
2. Scan OFD + driver + holder-self + active run renders the same Confirm
   Delivery action.
3. Track detail with `next_action === null` renders read-only content and no
   task chip.
4. Workspace card still renders task chip.

**Exit criteria:**

1. The driver can confirm delivery from Track without rescanning.
2. Scan and Track share action behavior instead of parallel implementations.

**Implementation outcome:**

1. Mobile added shared `ShipmentActionConfirmSurface` under
   `src/features/shipments/actions/components/` and shared
   `ShipmentActionDescriptor` under `src/features/shipments/actions/lib/`.
2. Scanner still owns scanner-specific shipment/result layout, but the action
   button, disabled-reason rendering, submit guard, loading/error/success state,
   and success CTA path now go through the shared surface.
3. Track-tap detail now renders `shipment.next_action` through the shared
   surface. It no longer receives or renders `workspace.task` on the shipment
   detail screen.
4. `workspace.task` remains a workspace-list/card affordance only.
5. Disabled backend actions render backend `disabled_reason` verbatim and do
   not submit.
6. Track post-success temporarily auto-returns to the workspace list and
   refetches the workspace. Slice 5 owns replacing that temporary behavior with
   the explicit `Back to Track` context CTA.

**Delivery-run plan impact:**

1. This satisfies the shared scanner/detail action-surface portion of Delivery
   Run Slice 6, including disabled scanner/detail action rendering.
2. It does not implement workspace-list/card rendering of
   `workspace.task.disabled_reason`; the current card remains task-label-only.
3. It does not implement delivery-run per-shipment result summaries.
4. It does not create portal work for Delivery Run Slice 7.
5. Delivery Run Slice 8 must fold the final mobile action-surface boundary into
   `shipment-lifecycle-architecture.md` after Slice 5 finalizes the CTA shape.

### Slice 5 — Back / Scan Completion Actions

**Repo:** `shanoo-mobile`

**Goal:** finish the shared mobile completion/fallback UX and fix the
mobile-side action/fallback boundary.

Owner correction: Scan and Track must not get different one-button outcomes.
Both entry paths use the same two-button completion/fallback area:

- `Back`
- `Scan`

The only allowed difference is what each caller's handlers do. The shared
shipment detail/action surfaces must not hardcode Scan or Track context.

**Files:**

- shared shipment action component
- `ShipmentViewScreen`
- `ScannerScreen`
- `TrackScreen`
- `src/i18n/en.ts`
- `src/i18n/ar.ts`

**Work:**

1. Replace the one-button `postCompletionCta` model with a shared two-action
   shape, for example:
   `{ back: { label, onPress, testID? }, scan: { label, onPress, testID? } }`.
2. The shared action component renders the same `Back` / `Scan` actions after
   successful submit.
3. `ShipmentViewScreen` renders the same `Back` / `Scan` actions when
   `shipment.next_action` is null or missing.
4. If `shipment.next_action` is present, `ShipmentViewScreen` must render the
   action surface and must not render fallback buttons at the same time.
5. Scanner supplies handlers that return/back safely and reset scanning.
6. Track supplies handlers that return to the workspace and enter the scanner
   flow when supported by the shell. If the shell has no tab-switch/navigation
   hook for `Scan`, the builder must stop and report the missing navigation
   affordance instead of faking it.
7. Keep backend `action.label` and `disabled_reason` verbatim.
8. Do not infer action availability from lifecycle fields.

**Tests:**

1. Action success renders both `Back` and `Scan`.
2. Read-only detail fallback renders both `Back` and `Scan`.
3. `next_action` present renders the action surface and no fallback buttons.
4. Scanner `shipment_view` with valid `next_action: confirm_delivery` renders
   the action surface, not only fallback buttons.
5. Track detail with valid `next_action: confirm_delivery` renders the action
   surface, not fallback buttons.
6. Disabled actions still render backend `disabled_reason` and never submit.
7. `Back` and `Scan` handlers are tested for both Scanner and Track callers, or
   a missing Track-to-Scan navigation affordance is reported explicitly.

**Exit criteria:**

1. Scan and Track completion/fallback surfaces expose the same `Back` / `Scan`
   choices.
2. A valid backend `next_action` is never hidden behind fallback buttons.
3. No reusable shipment action/detail component hardcodes Scan or Track
   context.
4. No frontend eligibility inference is introduced.

### Slice 6 — Action Gap Matrix And Parity Tests

**Repos:** `shanoo-api` and `shanoo-mobile`

**Goal:** lock the contract and expose the remaining driver action gaps without
spreading them across Delivery Run planning docs.

This slice is split into two surgical sub-slices:

- **Slice 6A — Active-run pickup fanout (implemented).** Backend-only fix in
  `performPickupAction`. When the actor is a driver who already has a live
  delivery run for `(active account, driver_user_id)` and the just-picked-up
  shipment satisfies `isStartDeliveryRunShipmentEligible`, pickup now records
  `picked_up` then `out_for_delivery` immediately. Closes the bug where a
  shipment created and picked up after `start_delivery_run` previously stayed
  `in_transit` and never exposed `confirm_delivery` from any surface. Same
  predicate, same event payload shape, and same `current_account_id`
  preservation as the Start Delivery Run fanout. No projection hook, no
  shipment-level `delivery_run_id`, no compatibility shim. Admin/operations
  pickups never trigger the fanout because they don't carry their own runs.
  Missing/expired runs preserve the legacy single-event behavior and never
  lazy-end any row. Logistics-driver case is covered by the same code path
  because the active-run lookup is keyed on `(account._id, driver_user_id)`
  and never branches on account type.
- **Slice 6B — Drop-off / handover descriptor parity (implemented).**
  Backend-only fix that closes the audit's Bug B partner-handoff and
  downstream-account-hop rows:
  - **Partner handoff (`transfer_to_partner`).** A new
    `resolveScannerTransferToPartnerAction` mirrors the existing detail
    driver branch verbatim (same `Confirm Handover` label, same endpoint, same
    `screen: "confirm"` scanner-only metadata). No new endpoint and no change
    to `performTransferToPartnerAction` (which already accepted driver since
    Slice 1). Predicate disjointness with `transfer_to_location` is enforced
    by `isTransferToLocationEligible`'s exclusion of
    `isTransferToPartnerEligible`.
  - **Downstream account-hop (`transfer_to_account`).** A new driver branch
    in `resolveTransferToAccountNextAction` emits the descriptor with label
    `Confirm Handover` (mirroring `transfer_to_partner`'s driver vocabulary —
    no new copy variant). A symmetric scanner resolver
    (`resolveScannerTransferToAccountAction`) emits the same descriptor on
    Scan. The route gate at `POST /shipments/:id/actions/transfer-to-account`
    now allows `driver` alongside `admin`/`operations`;
    `performTransferToAccountAction` re-checks current-holder + active-driver-
    role at the service layer (defense in depth, mirroring
    `performTransferToPartnerAction`). Server still derives the receiver
    from `route_chain` and route-chain advancement remains the existing
    `applyTransferToAccountAdvance` path.
  - **Pickup-location drop-off** is the positive control and remains
    unchanged.
  - **Logistics-driver** variants are covered by the parity contract test;
    no account-type branching exists in any role / run / handoff lookup.

This slice is not a broad audit. It covers only the driver Scan/Track action
matrix that affects the current mobile workflow:

- Confirm Delivery from Scan with active run.
- Confirm Delivery from Track with active run.
- Confirm Delivery with missing/expired run.
- Confirm Delivery after active-run pickup (Slice 6A — implemented).
- Drop-off from Scan.
- Drop-off from Track.
- Scanner-only takeover / origin handoff exceptions.

Each row must be classified as one of:

- backend emits correct descriptor and mobile renders it;
- backend emits descriptor but mobile fails to render it;
- backend intentionally emits no descriptor;
- backend action/endpoint contract is missing and must move to Delivery Run
  backend implementation.

**Backend tests:**

1. For audit Table 3 C1, scanner and detail both expose
   `confirm_delivery`.
2. For C2/C3, scanner, detail, and workspace all agree that delivery is not
   actionable when the run is missing or expired.
3. For active-run `confirm_delivery`, scanner-result must not fall back to a
   `shipment_view` with `next_action: null`.
4. If scanner-result falls back to `shipment_view` for any eligible driver
   detail case, that `shipment_view.next_action` must match the direct detail
   view's `next_action`.
5. Drop-off rows must be covered explicitly. If the backend has no driver
   drop-off action descriptor/endpoint yet, the test/report must say that is a
   Delivery Run backend gap, not a mobile inference problem.
6. For takeover and origin handoff rows, scanner-only actions remain documented
   scanner-only.
7. Admin/ops scan behavior is either tested as intentionally null or changed
   by an explicit product decision.

**Mobile tests:**

1. Track detail renders action from `next_action`.
2. Track detail never renders `workspace.task`.
3. Scan and Track confirmation surfaces are the same component behavior.
4. Valid scanner `shipment_view.next_action` renders the shared action surface,
   not fallback buttons.
5. Missing/null `next_action` renders the shared `Back` / `Scan` fallback.
6. Scan and Track completion/fallback choices are the same `Back` / `Scan`
   actions.

**Exit criteria:**

1. Future changes that break Scan / Track parity fail tests.
2. Scanner-only exceptions are explicit and documented.
3. Drop-off action support is either implemented through backend descriptors or
   recorded as an explicit Delivery Run backend gap.
4. The plan has one source of truth for Scan/Track mobile action parity; Delivery
   Run docs refer back here instead of duplicating the same mobile work.

## 5. Open Decisions

These must be resolved before or during the relevant slice.

1. **Admin/ops on mobile:** if mobile is driver-only, document scanner null for
   admin/ops as intentional. If admin/ops use mobile, add a separate product
   plan.
2. **Track-to-Scan navigation:** Slice 5 must either use an existing shell/tab
   navigation hook for the `Scan` button or stop and report that the shell lacks
   the required affordance.
3. **Scanner `screen` field:** keep it as scanner routing metadata for now, or
   migrate to one shared action descriptor without scanner-specific routing.
4. **Run visibility cost:** resolver-level run read is recommended; if the DB
   read cost is rejected, use a structured disabled descriptor instead.

## 6. Definition of Done

This migration is complete when:

1. Scanner action and detail `next_action` share one action descriptor shape.
2. Driver Confirm Delivery visibility agrees across scanner, detail, workspace,
   and POST enforcement.
3. Track-tap shipment detail renders a real action when `next_action` exists.
4. Track-tap shipment detail does not render workspace task chips.
5. Scan and Track action confirmation use one shared mobile component.
6. Completion/fallback CTAs match entry context.
7. Backend and mobile parity tests cover the audit truth-table rows.
8. No frontend eligibility inference is introduced.
