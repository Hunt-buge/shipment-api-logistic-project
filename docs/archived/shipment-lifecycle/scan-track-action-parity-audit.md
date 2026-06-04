# Scan / Track Action Parity Audit

> **Historical note — background only.** This is the pre-implementation audit that produced the Scan / Track Action Parity Implementation Plan (now also archived). Current truth lives in [`shipment-lifecycle-architecture.md`](../../architecture/shipment-lifecycle-architecture.md). This document is preserved as background evidence; do not treat its truth tables, drift findings, or CTA recommendations as the active contract. Code and tests remain authoritative.

## Status

- **Type:** read-only flow-contract audit + one doc artifact. No
  source files in `shanoo-api` or `shanoo-mobile` were modified.
- **Scope:** the two driver entry points to a shipment's
  per-shipment action surface — Scan tab (camera / manual entry →
  scanner result) and Track tab (driver workspace → tap →
  shipment view). Specifically: do both paths, for the same user
  and the same shipment state, produce the same actionable
  outcome? With particular attention to `confirm_delivery`.
- **Authoritative sources read:**
  - [`shanoo-api/src/modules/shipments/shipments.service.js`](../../src/modules/shipments/shipments.service.js)
    (`resolveScannerAction`,
    `resolveScannerConfirmDeliveryAction`,
    `resolveScannerPickupAction`,
    `resolveScannerTransferToLocationAction`,
    `resolveScannerTakeOverDeliveryAction`,
    `resolveScannerOriginLastMileHandoffAction`,
    `resolveShipmentNextAction`,
    `resolveConfirmDeliveryNextAction`,
    `isConfirmDeliveryEligible`,
    `classifyDriverWorkspaceTask`,
    `buildWorkspaceTaskDescriptor`,
    `performConfirmDeliveryAction`)
  - [`shanoo-api/src/modules/shipments/shipments.controller.js`](../../src/modules/shipments/shipments.controller.js)
    (`getShipmentDetailView`,
    `getShipmentScannerResultByTrackingId`,
    `formatShipmentDetailView`)
  - [`shanoo-mobile/src/features/scanner/screens/ScannerScreen.tsx`](../../../shanoo-mobile/src/features/scanner/screens/ScannerScreen.tsx)
  - [`shanoo-mobile/src/features/scanner/components/ScannerActionConfirmScreen.tsx`](../../../shanoo-mobile/src/features/scanner/components/ScannerActionConfirmScreen.tsx)
  - [`shanoo-mobile/src/features/shell/screens/TrackScreen.tsx`](../../../shanoo-mobile/src/features/shell/screens/TrackScreen.tsx)
  - [`shanoo-mobile/src/features/shipments/view/screens/ShipmentViewScreen.tsx`](../../../shanoo-mobile/src/features/shipments/view/screens/ShipmentViewScreen.tsx)
  - [`shanoo-mobile/src/features/shipments/view/lib/shipmentView.types.ts`](../../../shanoo-mobile/src/features/shipments/view/lib/shipmentView.types.ts)
  - [`shanoo-mobile/src/features/shipments/workspace/components/WorkspaceShipmentCard.tsx`](../../../shanoo-mobile/src/features/shipments/workspace/components/WorkspaceShipmentCard.tsx)
  - [`shanoo-mobile/src/features/shipments/workspace/lib/driverWorkspace.types.ts`](../../../shanoo-mobile/src/features/shipments/workspace/lib/driverWorkspace.types.ts)
  - [`shanoo-mobile/src/features/shipments/workspace/lib/getShipmentViewById.api.ts`](../../../shanoo-mobile/src/features/shipments/workspace/lib/getShipmentViewById.api.ts)
- **Out of scope:** portal flows, the new manifest concept, and
  any non-driver actor on Track (Track is driver-only by virtue
  of `getDriverWorkspace`). Items the audit could not verify are
  marked **unverified**.
- **Method:** map current flows from code; build truth tables
  parameterized over status × role × holder × standing × active
  run × eligibility; identify rows where Scan and Track diverge
  for the same circumstance; recommend a parity contract that
  closes the gaps without inventing frontend eligibility.

## 1. Executive Summary

The two paths share the backend's authority logic, but they do
**not** share the response shape that drives the actionable UI.
The result is a high-severity parity drift on the most important
single action in the product:

- **Scan path** for `out_for_delivery` + driver + holder=self gets
  a scanner action envelope and renders an actionable
  `HoldToConfirmButton`.
- **Track-tap path** for the same shipment gets the detail view's
  `next_action` descriptor on the wire, but mobile **ignores
  `next_action` entirely** in `ShipmentViewScreen`. It instead
  renders the workspace endpoint's `task` field — a static chip
  plus a `disabled_reason` text.

Same user, same shipment, same backend authority. **Scan can
confirm delivery; Track cannot.** The backend is consistent. The
mobile renderer is the gap.

A second-tier finding: even when the action descriptor is shown
to the driver via Scan, the per-shipment scanner resolver
(`resolveScannerConfirmDeliveryAction`) does **not** check the
active delivery-run state. The orchestrator does. So drivers may
hold a Confirm Delivery surface that fails on submit with
`shipment_confirm_delivery_run_required` /
`shipment_confirm_delivery_run_expired`. The Track workspace task,
in contrast, **is** run-aware and pre-disables the chip. The two
visibility rules disagree about whether the run is a precondition
for showing the action.

This audit recommends:

- Make `getShipmentDetailView` the single contract for "what
  actions are available on this shipment for this actor", and
  have mobile honor `next_action` on the Track-tap path the same
  way it honors `action` on the Scan path.
- Have `ShipmentViewScreen` accept and render the backend
  `next_action` descriptor as an actionable surface (mirroring
  the portal action card) — not the workspace `task` chip.
- Treat the workspace `task` as a list-row affordance only (icon
  / chip / accent on the workspace card, not the detail card).
- Decide one consistent rule for active-run visibility: either
  the resolver checks the run (recommended), or the workspace
  task stops checking it. The two should not disagree.

The full migration is broken into four slices in § 6.

## 2. Current-Flow Map

### 2.1 Scan path

Wire flow:

```text
ScanScreen
  → camera / manual entry
  → tracking_id
  → GET /shipments/by-tracking/:tracking_id/scanner-result
       handler:    shipments.controller.js: getShipmentScannerResultByTrackingId
       resolver:   shipments.service.js: resolveScannerAction
       envelope:   { result_type: 'action' | 'shipment_view', ... }
```

Backend resolver
([`shipments.service.js: resolveScannerAction`, ~line 2285](../../src/modules/shipments/shipments.service.js)):

- Driver-only at the route gate. Resolver re-checks
  `activeMembership?.role === 'driver'` and short-circuits to
  `null` for admin/operations.
- Status-disjoint dispatch:
  - `created` → `resolveScannerPickupAction` (pickup descriptor)
  - `in_transit` → `resolveScannerTransferToLocationAction` first;
    fallback to `resolveScannerOriginLastMileHandoffAction`
  - `out_for_delivery` → `resolveScannerConfirmDeliveryAction`
    (current-holder driver) → `resolveScannerTakeOverDeliveryAction`
    (different driver, same controlling account) →
    `resolveScannerOriginLastMileHandoffAction` (origin reclaim)
  - everything else → `null`
- On `null`, the controller returns
  `{ result_type: 'shipment_view', shipment_view: ... }` (the same
  payload as the public tracking view).

Mobile entry behavior
([`ScannerScreen.tsx:291-355`](../../../shanoo-mobile/src/features/scanner/screens/ScannerScreen.tsx)):

```text
if (lookupState === 'success' && scannerResult) {
    if (scannerResult.result_type === 'shipment_view') {
        return <ShipmentViewScreen
            shipment={scannerResult.shipment_view}
            onScanAnother={handleScanAnother}
            ... />;
    }
    if (scannerResult.result_type === 'action') {
        if (action.screen === 'confirm') {
            return <ScannerActionConfirmScreen
                action={action}
                shipment={shipment}
                currentUserId={currentUserId}
                onConfirmed={handleScanAnother}
                onCancel={handleScanAnother} />;
        }
        // Unsupported action.screen → unsupportedTitle / unsupportedBody
    }
}
```

Confirm screen
([`ScannerActionConfirmScreen.tsx`](../../../shanoo-mobile/src/features/scanner/components/ScannerActionConfirmScreen.tsx)):

- Renders a `ShipmentCard` with `statusLabel={action.label}` (line 121).
- Renders `HoldToConfirmButton` with `title={action.label}`
  (line 157). The button calls `confirmScannerAction(action,
body)` on hold-complete.
- Body is `{}` for every key except
  `'shipment.pickup_from_sender'` (legacy branch).
- On success, replaces the hold button with a `PrimaryButton`
  titled `t('scanner.action.scanAnother')` that calls
  `onConfirmed → handleScanAnother`.
- On error, displays an `errorMessage` string under the body.

### 2.2 Track path

Wire flow:

```text
TrackScreen
  → useEffect: GET /shipments/workspace            (driver workspace endpoint)
       payload: { active_run, buckets: { in_custody, on_route }, ... }
  → user taps a WorkspaceShipmentCard
  → handleCardTap(shipment):
       GET /shipments/:id/view
         handler: shipments.controller.js: getShipmentDetailView
         body:    formatShipmentDetailView(...)
                  → calls resolveShipmentNextAction
                  → assigns response.next_action (or null)
  → setDetailState({ phase: 'ready', shipment, task: workspace_card.task })
  → render <ShipmentViewScreen shipment={...} workspaceTask={...} />
```

Backend detail view emits `next_action`
([`shipments.controller.js:1051-1057`](../../src/modules/shipments/shipments.controller.js)):

```text
response.next_action = shipmentsService.resolveShipmentNextAction({
    shipment, account, user, userRoles, activeMembership,
});
```

The detail-view resolver `resolveShipmentNextAction` is the same
single-emission cascade documented in
[`shipment-lifecycle-architecture.md`](shipment-lifecycle-architecture.md).
For an `out_for_delivery` driver-held to-address shipment, it
emits a descriptor of shape:

```jsonc
{
  "key": "confirm_delivery",
  "label": "Confirm Delivery",
  "endpoint": "/shipments/<id>/actions/confirm-delivery",
  "method": "POST",
  "requires": [],
}
```

Mobile detail consumer
([`getShipmentViewById.api.ts:29-39`](../../../shanoo-mobile/src/features/shipments/workspace/lib/getShipmentViewById.api.ts)):

```text
const response = await apiClient.get(`/shipments/${id}/view`);
const data = response.data?.data;
if (!isShipmentViewResponse(data)) {
    throw new InvalidShipmentViewByIdError();
}
return data;
```

Mobile type
([`shipmentView.types.ts:67-89`](../../../shanoo-mobile/src/features/shipments/view/lib/shipmentView.types.ts)):

```ts
// Optional; backend may return this in the future.
next_action?: ShipmentViewNextAction;

export type ShipmentViewNextAction = {
    type: string;
    label: string;
    enabled: boolean;
    disabled_reason?: string | null;
};
```

This shape is the **workspace `task` shape**, not the backend's
`next_action` descriptor shape. The validator
`isShipmentViewResponse` does not validate `next_action`, so the
backend's actual `{key,label,endpoint,method,requires}`
descriptor passes through silently — mistyped — and **is never
consumed by the renderer**.

Track-tap renderer
([`ShipmentViewScreen.tsx:30-160`](../../../shanoo-mobile/src/features/shipments/view/screens/ShipmentViewScreen.tsx)):

```text
{workspaceTask ? (
    <YStack ...>
        <XStack ...>
            <YStack ... backgroundColor={workspaceTask.enabled ? "$primary" : "$surfaceMuted"}>
                <AppText ... color={...}>{workspaceTask.label}</AppText>
            </YStack>
            {!workspaceTask.enabled && workspaceTask.disabled_reason ? (
                <AppText ...>{workspaceTask.disabled_reason}</AppText>
            ) : null}
        </XStack>
    </YStack>
) : null}

{onScanAnother ? (
    <YStack paddingTop="$2">
        <PrimaryButton title={t("shipmentView.scanAnotherShipment")} onPress={onScanAnother} />
    </YStack>
) : null}
```

Findings:

- The renderer reads only `workspaceTask` (a prop set by
  TrackScreen from the workspace card's `task` field) and
  `onScanAnother` (set only by Scanner). It never reads
  `shipment.next_action`.
- The `workspaceTask` chip is a label + tone (filled if enabled,
  muted if not) plus disabled_reason text. There is **no
  actionable confirm surface** on this screen.
- The "Scan Another Shipment" button is gated on `onScanAnother`.
  TrackScreen does not pass it; ScannerScreen does. This means
  the awkward "Scan Another Shipment in non-scan context" risk
  flagged by the prompt is not currently triggered from the
  Track entry — but the absence of any explicit "Back to Track"
  CTA leaves only the AppHeader back button as the navigation
  affordance.

### 2.3 Workspace task vs detail-view next_action — distinct backend objects

Both objects exist on the backend, but they answer different
questions and have different shapes:

| Object           | Source                                      | Shape                                                                         | Run-aware?                                                                        | Anchor                                                                                                             |
| ---------------- | ------------------------------------------- | ----------------------------------------------------------------------------- | --------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------ |
| Workspace `task` | driver workspace endpoint, per shipment row | `{ type: 'deliver'\|'drop_off'\|'unknown', label, enabled, disabled_reason }` | yes — `enabled` flips off when `active_run === null` (and per-shipment status)    | `shipments.service.js:5140-5188 (buildWorkspaceTaskDescriptor)`                                                    |
| `next_action`    | detail view (`GET /shipments/:id/view`)     | `{ key, label, endpoint, method, requires }`                                  | no — `isConfirmDeliveryEligible` does not check active run; orchestrator enforces | `shipments.service.js:3477-3513 (resolveConfirmDeliveryNextAction)` and `5356-5430 (performConfirmDeliveryAction)` |
| Scanner `action` | scanner-result endpoint                     | `{ key, label, screen, method, endpoint }`                                    | no — same as detail                                                               | `shipments.service.js:2383-2412 (resolveScannerConfirmDeliveryAction)`                                             |

The workspace `task` is intentionally a **list-row affordance**:
it tells the driver, on the workspace home, whether this row is a
deliver-shape or drop_off-shape and whether they need to start a
run before tapping. The detail-view `next_action` is the
**single canonical action surface** that the lifecycle architecture
pins as the source of truth for "what action is available right
now". Today, mobile uses the workspace `task` in two places (the
list row, correctly; and the detail body, incorrectly).

### 2.4 Delivery action authority (backend, normative)

For Confirm Delivery, the authoritative gates are:

- **Role gate (route layer):** `requireAccountRoles(['admin',
'operations', 'driver'])` on
  `POST /shipments/:id/actions/confirm-delivery`. Anchor:
  `shipments.routes.js`.
- **Standing:** `hasAccountStanding(shipment, account._id)` —
  re-checked by `performConfirmDeliveryAction`.
- **Status:** `current_status === 'out_for_delivery'`.
- **Delivery type:** `delivery_type === 'to_address'`.
- **Current control:** `isCurrentControllingAccount(shipment,
account._id)`.
- **Route shape:** `getExpectedRouteReceiverAccountId(shipment) === null`.
- **Driver-branch holder match:** if `role === 'driver'`, the
  authenticated user's `user_id` must equal
  `current_holder.user_id`. Re-checked at the orchestrator
  ([line ~5370 hint](../../src/modules/shipments/shipments.service.js)).
- **Driver-branch active-run gate:** the orchestrator (NOT the
  resolvers) requires a non-ended, non-expired delivery run
  scoped to (active account, driver). Failures emit
  `shipment_confirm_delivery_run_required` (no run) or
  `shipment_confirm_delivery_run_expired` (run is past
  `expires_at`).

This means the backend's authority logic is correct and
self-consistent. The only authority-relevant inconsistency is that
**the resolver visibility predicate omits the run gate** that the
orchestrator enforces. This is intentional per the lifecycle
architecture's "scanner pre-flight is informational" rule, but
it produces UX surprises (§ 4 D-Run-1).

## 3. Truth Tables

The tables below name circumstances by axis. Every row maps a
circumstance to: backend resolver decision, what mobile renders,
and whether Scan/Track diverge.

Notation:

- _Standing_: `hasAccountStanding(shipment, account._id)`.
- _Eligibility (CD)_: `isConfirmDeliveryEligible(shipment,
account._id)` — pure status/delivery_type/current-control/route
  predicate; does not check holder-self or active-run.
- _Holder match_: `current_holder.user_id === user.user_id`.
- _Active run_: a non-ended delivery_runs row scoped to (active
  account, driver), `expires_at > now`.

Track is driver-only because the workspace endpoint
(`getDriverWorkspace`) is only invoked from a driver context (it
imports `delivery_runs` and gates on `activeMembership.role`,
**unverified** at the source line but inferable from
TrackScreen's call site and the workspace contract); admin/ops
rows are marked "n/a" for Track.

### Table 1 — Scan path outcome by circumstance

| #   | Status                                         | Role      |                Holder match                | Standing | Eligibility (CD) | Active run | Resolver decision                                                               | Mobile UI                                                                                                 |
| --- | ---------------------------------------------- | --------- | :----------------------------------------: | :------: | :--------------: | :--------: | ------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------- |
| S1  | `created`                                      | driver    |             — (sender holder)              |   yes    |       n/a        |    n/a     | `resolveScannerPickupAction` → action `pickup`                                  | `ScannerActionConfirmScreen` — `Confirm Pickup` (HoldToConfirm actionable)                                |
| S2  | `created`                                      | admin/ops |                     —                      |   yes    |       n/a        |    n/a     | `resolveScannerAction` returns `null` (driver-only)                             | `ShipmentViewScreen` + `Scan Another Shipment`                                                            |
| S3  | `in_transit`                                   | driver    |       self, has `pickup_location_id`       |   yes    |       n/a        |    n/a     | `resolveScannerTransferToLocationAction` → action `transfer_to_location`        | `ScannerActionConfirmScreen` — `Drop at Location`                                                         |
| S4  | `in_transit`                                   | driver    |       self, no `pickup_location_id`        |   yes    |       n/a        |    n/a     | falls through; if origin reclaim eligible → action; else `null`                 | confirm screen if action; else `ShipmentViewScreen` + `Scan Another Shipment`                             |
| S5  | `in_transit`                                   | driver    |                  not self                  |   yes    |       n/a        |    n/a     | `null` (or origin reclaim)                                                      | `ShipmentViewScreen` + `Scan Another Shipment`                                                            |
| S6  | `out_for_delivery`                             | driver    |                    self                    |   yes    |       yes        |    yes     | `resolveScannerConfirmDeliveryAction` → action `confirm_delivery`               | `ScannerActionConfirmScreen` — `Confirm Delivery` (HoldToConfirm actionable)                              |
| S7  | `out_for_delivery`                             | driver    |                    self                    |   yes    |       yes        |   **no**   | same — resolver does not check run                                              | `ScannerActionConfirmScreen` — actionable; **submit fails** with `shipment_confirm_delivery_run_required` |
| S8  | `out_for_delivery`                             | driver    |                    self                    |   yes    |       yes        |  expired   | same — resolver does not check expiry                                           | submit fails with `shipment_confirm_delivery_run_expired`                                                 |
| S9  | `out_for_delivery`                             | driver    | not self (different driver, same account)  |   yes    |       yes        |    n/a     | `resolveScannerTakeOverDeliveryAction` → action `take_over_delivery`            | `ScannerActionConfirmScreen` — `Take Over Delivery`                                                       |
| S10 | `out_for_delivery`                             | driver    | not self, foreign account, origin = active |   yes    |       n/a        |    n/a     | `resolveScannerOriginLastMileHandoffAction` → action `origin_last_mile_handoff` | `ScannerActionConfirmScreen` — `Accept Last-Mile Handoff`                                                 |
| S11 | `out_for_delivery`                             | admin/ops |                    n/a                     |   yes    |       yes        |    n/a     | `null` (driver-only)                                                            | `ShipmentViewScreen` + `Scan Another Shipment`                                                            |
| S12 | any                                            | driver    |                    n/a                     |  **no**  |       n/a        |    n/a     | per-resolver `hasAccountStanding` returns false → `null`                        | `ShipmentViewScreen` + `Scan Another Shipment`                                                            |
| S13 | `delivered` / `cancelled` / `ready_for_pickup` | any       |                    n/a                     |   n/a    |       n/a        |    n/a     | out-of-scope status → `null`                                                    | `ShipmentViewScreen` + `Scan Another Shipment`                                                            |

### Table 2 — Track-tap path outcome for the same circumstance

(Driver-only surface; admin/ops cells omitted.)

| #   | Status                    |            Holder match             | Standing | Eligibility (CD) | Active run | Workspace `task`                                                            | Detail-view `next_action`                                                                                                                                   | Mobile UI                                                                                                  |
| --- | ------------------------- | :---------------------------------: | :------: | :--------------: | :--------: | --------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| T1  | `created`                 |            sender holder            |   yes    |       n/a        |    n/a     | not in workspace (driver doesn't yet hold)                                  | `null` for driver (sender holder); pickup descriptor surfaces only after driver-self-custody                                                                | shipment not visible in Track                                                                              |
| T2  | `in_transit`              | self, has `pickup_location_id`, run |   yes    |       n/a        |    yes     | `drop_off`, enabled                                                         | `transfer_to_location` driver branch (label `Drop at Location`) **unverified** that `pickup_location` shape lands here as opposed to driver-branch dispatch | `ShipmentViewScreen` + `Drop Off` chip enabled; **no actionable button**                                   |
| T3  | `in_transit`              | self, no `pickup_location_id`, run  |   yes    |       n/a        |    yes     | `deliver` disabled (per-shipment "delivery has not started" gate)           | resolver returns `null` (status not OFD)                                                                                                                    | chip muted with reason "Delivery has not started for this shipment yet"; no button                         |
| T4  | `out_for_delivery`        |                self                 |   yes    |       yes        |  **yes**   | `deliver`, enabled                                                          | `confirm_delivery` (`{key, label, endpoint, method, requires:[]}`)                                                                                          | **chip "Deliver" filled; no actionable button** — `next_action` is on the wire but ignored by the renderer |
| T5  | `out_for_delivery`        |                self                 |   yes    |       yes        |   **no**   | `deliver`, disabled, reason "You must start delivery run to confirm"        | `confirm_delivery` (resolver does not check run)                                                                                                            | chip muted + reason text; no button                                                                        |
| T6  | `out_for_delivery`        |              not self               |   n/a    |       yes        |    n/a     | shipment not in driver's workspace (filtered out by holder, **unverified**) | for the actor: `null`                                                                                                                                       | not visible in Track                                                                                       |
| T7  | `delivered` / `cancelled` |                self                 |   yes    |       n/a        |    n/a     | task absent or shipment filtered out (**unverified**)                       | `null`                                                                                                                                                      | not visible in Track                                                                                       |

### Table 3 — Delivery `next_action` expected vs actual

Compares "what should be visible/actionable in each path" with
"what the user actually gets". Bold cells flag drift.

| #   | Circumstance                                                         | Expected (parity contract)                                             | Backend actually emits                                                                                                                                                                                                                   | Scan UI                                                                  | Track UI                                                                                                           | Drift?                                                                                                                                                                                                                                                                                     |
| --- | -------------------------------------------------------------------- | ---------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| C1  | OFD + driver + self + active run                                     | actionable Confirm Delivery on both paths                              | scan: `action=confirm_delivery`; detail: `next_action=confirm_delivery`                                                                                                                                                                  | actionable `HoldToConfirmButton`                                         | **chip-only "Deliver"**, no button                                                                                 | **YES — D-Track-1 (high)**                                                                                                                                                                                                                                                                 |
| C2  | OFD + driver + self, NO active run                                   | not actionable on either path; same explanation copy                   | scan: `action=confirm_delivery`; detail: `next_action=confirm_delivery`; workspace task: `disabled_reason='You must start delivery run to confirm'`                                                                                      | actionable button → submit fails with `_run_required`                    | muted chip with reason text                                                                                        | **YES — D-Run-1 (medium)** (resolvers omit run gate; workspace task includes it)                                                                                                                                                                                                           |
| C3  | OFD + driver + self, **expired** run                                 | not actionable; explanation copy                                       | scan: action; detail: descriptor; workspace task disabled (likely; run is non-ended but expired — workspace flips on `active_run` = repository row; **unverified** that expired runs return `null` from `findCurrentRunByDriverAccount`) | actionable button → submit fails with `_run_expired`                     | UI depends on workspace shape — if expired returns row: enabled, then submit fails; if returns null: disabled chip | **partial**                                                                                                                                                                                                                                                                                |
| C4  | OFD + admin/ops + current controller                                 | actionable Confirm Delivery via Scan and via portal/detail card        | scan: `null` (driver-only resolver); detail: descriptor, admin branch, requires=[]                                                                                                                                                       | `ShipmentViewScreen` + Scan Another (no action)                          | n/a (Track is driver-only)                                                                                         | **YES — D-Scan-Admin-1 (medium)**: admin/ops scans get no actionable affordance even when the same admin/ops user could confirm the delivery via the portal. (Mobile has no admin/ops detail surface today; acceptable if admin/ops are mobile-disallowed by product, but **unverified**.) |
| C5  | OFD + driver + not self, same account                                | take_over_delivery offered via Scan                                    | scan: `action=take_over_delivery`; detail: `next_action=null` for the non-holder driver                                                                                                                                                  | actionable Take Over Delivery                                            | not visible in workspace (filtered out)                                                                            | ok — by design                                                                                                                                                                                                                                                                             |
| C6  | OFD + driver + not self, foreign account, origin = active            | origin_last_mile_handoff via Scan                                      | scan: action; detail: descriptor for the origin actor; workspace **unverified**                                                                                                                                                          | actionable Accept Last-Mile Handoff                                      | n/a (workspace is current-account scoped)                                                                          | ok                                                                                                                                                                                                                                                                                         |
| C7  | in_transit + driver + self + active run + per-shipment "not started" | not actionable; explanation copy                                       | scan: ineligible for confirm_delivery (status guard) → next resolver may surface (transfer_to_location, etc.); detail: similarly                                                                                                         | scanner result: action if any other resolver matches, else shipment_view | chip muted with reason "Delivery has not started for this shipment yet"                                            | ok (no false-positive)                                                                                                                                                                                                                                                                     |
| C8  | ready_for_pickup + driver + self                                     | not driver-actionable on mobile; admin/ops detail-view path            | scan: `null` (collection not exposed via scanner); detail: `null` for driver branch (no driver branch for `confirm_collection`)                                                                                                          | shipment_view + Scan Another                                             | not visible in workspace (driver-only delivery surfaces)                                                           | ok — by design                                                                                                                                                                                                                                                                             |
| C9  | OFD + driver + self, but `delivery_type=pickup_location` (synthetic) | impossible status by lifecycle (pickup_location uses ready_for_pickup) | both resolvers' `delivery_type === 'to_address'` guard → `null`                                                                                                                                                                          | shipment_view + Scan Another                                             | n/a                                                                                                                | ok — guarded                                                                                                                                                                                                                                                                               |
| C10 | non-driver actor in mobile (admin/operator launched Track somehow)   | not visible                                                            | workspace endpoint role-gates **unverified at the line**                                                                                                                                                                                 | n/a                                                                      | empty workspace / error                                                                                            | ok if gated; otherwise privilege drift                                                                                                                                                                                                                                                     |

## 4. Drift Findings

Severity:

- **High** — observable user-visible failure (action available
  but unreachable, or shown when it should not be).
- **Medium** — visibility rule disagreement between paths or
  fail-late submission UX.
- **Low** — cosmetic / wording / structural duplication.

### D-Track-1 [HIGH] — Track-tap path ignores backend `next_action`; renders chip-only pseudo-action

**Where:** any user with `out_for_delivery` + driver + holder=self

- active run who reaches the shipment from the Track tab.

**Backend evidence:**

- `getShipmentDetailView` assigns `response.next_action =
resolveShipmentNextAction(...)`
  ([`shipments.controller.js:1051`](../../src/modules/shipments/shipments.controller.js)).
- For the circumstance, the resolver returns
  `{ key: 'confirm_delivery', label: 'Confirm Delivery',
endpoint: '/shipments/<id>/actions/confirm-delivery', method:
'POST', requires: [] }`
  ([`shipments.service.js:3503-3509`](../../src/modules/shipments/shipments.service.js)).

**Mobile evidence:**

- Mobile types declare `ShipmentViewNextAction = { type, label,
enabled, disabled_reason }`
  ([`shipmentView.types.ts:67-72`](../../../shanoo-mobile/src/features/shipments/view/lib/shipmentView.types.ts)).
  This is the workspace `task` shape, not the backend's
  descriptor shape.
- `isShipmentViewResponse` does not validate `next_action`
  ([same file, ~line 177](../../../shanoo-mobile/src/features/shipments/view/lib/shipmentView.types.ts)).
- `ShipmentViewScreen` reads only `workspaceTask` (a prop set by
  TrackScreen) and renders it as a chip + disabled_reason
  ([`ShipmentViewScreen.tsx:116-148`](../../../shanoo-mobile/src/features/shipments/view/screens/ShipmentViewScreen.tsx)).
  It never reads `shipment.next_action`.
- TrackScreen passes `workspaceTask={detailState.task}` (line
  146-148 of `TrackScreen.tsx`) — that is the workspace card's
  task, not the detail view's `next_action`.

**Effect:** the same driver, on the same shipment that they could
confirm via Scan, reaches the Track tap path and finds a chip
labeled "Deliver" with **no button to act on**. They must
navigate away (back to Track or over to Scan) and re-acquire the
shipment via the camera or manual entry to confirm delivery. This
is the highest-impact drift in the audit.

**Severity:** HIGH.

### D-Run-1 [MEDIUM] — Resolver visibility omits the active-run gate that the orchestrator enforces

**Where:** Scan path for `out_for_delivery` + driver + holder=self

- no active run (or expired run).

**Backend evidence:**

- `isConfirmDeliveryEligible` checks status, delivery_type,
  current control, and pending hop only — not the run state
  ([`shipments.service.js:3468-3475`](../../src/modules/shipments/shipments.service.js)).
- `resolveScannerConfirmDeliveryAction` calls
  `isConfirmDeliveryEligible` plus a holder-self check, with no
  run query
  ([`shipments.service.js:2383-2412`](../../src/modules/shipments/shipments.service.js)).
- `resolveConfirmDeliveryNextAction` does the same
  ([`shipments.service.js:3477-3513`](../../src/modules/shipments/shipments.service.js)).
- `performConfirmDeliveryAction` enforces the active-run gate at
  submit time, throwing `shipment_confirm_delivery_run_required`
  or `shipment_confirm_delivery_run_expired`
  ([`shipments.service.js:5410-5430`](../../src/modules/shipments/shipments.service.js)).
- The workspace task builder DOES check `active_run` and
  pre-disables the chip
  ([`shipments.service.js:5142-5158`](../../src/modules/shipments/shipments.service.js)).

**Effect:** in Scan, a driver without an active run sees an
actionable Confirm Delivery surface, holds to confirm, and the
submit fails with a key the user can't always parse (mobile's
resolver may further degrade to the generic error per
`shanoo-mobile/src/lib/i18n/messageResolver.ts`'s
`snakeToCamelCase` shim, see the translation-ownership audit
D6). In Track, the same driver sees a muted chip with explicit
reason text. The two surfaces disagree on whether the active run
is part of visibility.

**Severity:** MEDIUM.

### D-Scan-Admin [MEDIUM] — Scan never offers admin/operations a confirm-delivery surface

**Where:** an admin/operations actor uses the Scan tab on an
`out_for_delivery` shipment they control.

**Backend evidence:**

- `resolveScannerAction` short-circuits with
  `if (activeMembership?.role !== 'driver') return null`
  ([`shipments.service.js:2295`](../../src/modules/shipments/shipments.service.js)).
- The detail-view next_action cascade emits a
  `confirm_delivery` admin branch
  ([`shipments.service.js:3482-3490`](../../src/modules/shipments/shipments.service.js)).

**Effect:** an admin/ops actor scanning an OFD shipment falls
through to `shipment_view` and a "Scan Another Shipment" CTA,
even though the same actor could confirm delivery via portal
detail. Whether this matters on mobile depends on whether
admin/ops are expected to use mobile at all — **unverified** by
product. It is recorded as a parity gap because the lifecycle
architecture says action availability is per-actor.

**Severity:** MEDIUM (admin/ops on mobile is an unverified
product surface; demote to LOW if mobile is driver-only by
policy).

### D-Track-No-CTA [MEDIUM] — Track-tap shipment view has no explicit return CTA

**Where:** a driver enters Track-tap and reaches the shipment
view with no `workspaceTask` actionable state and no
`onScanAnother`.

**Mobile evidence:**

- `ShipmentViewScreen` only renders the bottom "Scan Another
  Shipment" button when `onScanAnother` is set; TrackScreen does
  not set it
  ([`ShipmentViewScreen.tsx:150-157`](../../../shanoo-mobile/src/features/shipments/view/screens/ShipmentViewScreen.tsx)).
- TrackScreen passes `onBack={handleBackFromDetail}` so the
  AppHeader back arrow navigates back to the workspace.

**Effect:** the screen has a back arrow but no bottom-anchored
return CTA. Users on small screens or after long content
sections may not notice the AppHeader back. There is no
"awkward" cross-context CTA today (the prompt's "Scan Another
Shipment in non-scan context" risk is not currently triggered),
but the absence of an explicit "Back to Track" affordance is a
UX gap that becomes a parity issue once the actionable button
ships (§ 5).

**Severity:** MEDIUM (becomes HIGH once actionable detail
surface ships, because users will expect a post-confirm CTA
matching the entry context).

### D-Workspace-Task-Shape [MEDIUM] — Workspace `task` has the wrong field name on mobile

**Where:** mobile types declare `next_action?:
ShipmentViewNextAction` shaped like the workspace `task` —
likely a leftover from an earlier iteration where the team
considered piping the workspace task into the detail view.

**Evidence:**

- `ShipmentViewNextAction = { type, label, enabled,
disabled_reason }`
  ([`shipmentView.types.ts:67-72`](../../../shanoo-mobile/src/features/shipments/view/lib/shipmentView.types.ts))
- The same shape is the official workspace `WorkspaceTask`
  ([`driverWorkspace.types.ts:3-8`](../../../shanoo-mobile/src/features/shipments/workspace/lib/driverWorkspace.types.ts)).

**Effect:** the type name is misleading. A future mobile dev
reading `shipment.next_action?.type` will think they are reading
the backend's action descriptor (which has `key`, not `type`).
The validator silently lets the mistype through. This is the
type-system manifestation of D-Track-1.

**Severity:** MEDIUM.

### D-Scan-CTA-Hardcoded [LOW] — Post-confirm and no-action CTAs are hardcoded to scan-context copy

**Where:** any post-confirm success state on Scan, and any
shipment_view fallback from Scan.

**Evidence:**

- `ScannerActionConfirmScreen` on `state === 'success'` renders
  `<PrimaryButton title={t("scanner.action.scanAnother")} />`
  ([`ScannerActionConfirmScreen.tsx:151-153`](../../../shanoo-mobile/src/features/scanner/components/ScannerActionConfirmScreen.tsx)).
- `ShipmentViewScreen` accepts only an `onScanAnother` prop;
  there is no `onBackToTrack` prop or equivalent.

**Effect:** post-confirm success and scan-fallback CTAs assume
the entry was Scan. When Track gets an actionable surface (per
§ 5), the same component family will need to present
"Back to Track" / "Continue to next shipment in run" instead of
"Scan Another Shipment". Today this is a low-priority concern
because Track has no actionable confirm.

**Severity:** LOW (becomes MEDIUM at the same time D-Track-1 is
fixed).

### D-Run-Visibility-Disagreement [LOW] — Workspace task disables but resolvers do not

**Same as D-Run-1 from the workspace side.** The workspace
endpoint provides a run-aware `task`; the resolver does not.
Once D-Track-1 is fixed by piping `next_action` to the detail
surface, this disagreement becomes the user-facing bug from
D-Run-1: a "Confirm Delivery" descriptor will appear when the
run is missing, and submit will fail late. The fix decision is
in § 5 (recommended: the resolver checks the run; the workspace
keeps the same gate; both surfaces agree).

**Severity:** LOW today, MEDIUM after D-Track-1 fix lands.

## 5. Normative Parity Contract (Recommended)

The following rules are normative for both Scan and Track, with
file/identifier anchors so reviewers can apply them in PRs.

### 5.1 Same actionable surface from both entry points

When the backend emits an action descriptor for the active
actor, both entry points must render the **same** actionable
surface for that descriptor. The component shape is:

```text
<ConfirmActionScreen
    action={descriptor}
    shipment={summary}
    currentUserId={authUserId}
    onConfirmed={...}
    onCancel={...}
    contextCta={...}             // see § 5.3
/>
```

Where `descriptor` is one of:

- The scanner-result `action` envelope's `action` field
  (Scan path).
- The detail-view response's `next_action` field
  (Track-tap path).

Both are required to follow the same wire shape:
`{ key, label, endpoint, method, requires }`. Today, the scanner
envelope omits `requires` (it is not part of
`buildScannerActionEnvelope`,
[`shipments.controller.js:531-545`](../../src/modules/shipments/shipments.controller.js)).
Per the parity contract, `requires` should be added to the
scanner envelope OR the detail-view descriptor and the scanner
envelope should converge on a shared type.

The actionable surface MUST:

- Render `descriptor.label` verbatim (no client translation).
- Submit `POST descriptor.endpoint` with body `{}` for any
  `requires` is empty; submit only the listed fields when
  `requires` is non-empty.
- Re-fetch / clear local state on success.
- Show a single primary error string built from the response's
  `message_key` / `message`.

### 5.2 Same no-action surface from both entry points

When the backend does NOT emit an action descriptor (or returns
`null` / `result_type: 'shipment_view'`), both entry points must
render a **navigation-only** `ShipmentViewScreen` with no
pseudo-action affordance. The current chip-only render of
`workspaceTask` becomes a workspace **list-row** decoration only;
it must NOT appear on the detail screen.

The detail screen MUST:

- Show the read-only shipment view (status, route, timeline,
  context, restrictions).
- Show a single context-aware CTA (§ 5.3).
- NOT show a chip with a `disabled_reason` text on the detail
  screen — that information belongs in the no-action explanation
  copy if and only if the backend emits it as part of the
  `next_action` payload (e.g., a future `next_action.unavailable
= { code, message_key, message }` field; out of scope for this
  audit).

### 5.3 Post-confirm and fallback CTAs by entry point

The CTA must reflect the entry context, not be hardcoded:

| Entry     | Post-confirm success CTA                                                          | No-action fallback CTA  |
| --------- | --------------------------------------------------------------------------------- | ----------------------- |
| Scan      | "Scan Another Shipment"                                                           | "Scan Another Shipment" |
| Track-tap | "Back to Track" (and, if applicable, "Confirm next shipment in run" — design TBD) | "Back to Track"         |

Implementation shape: `ShipmentViewScreen` accepts a
`postCompletionCta` prop with the shape
`{ label, onPress, testID }` (or a variant union); both entry
points construct the appropriate CTA before mounting the screen.
The `onScanAnother` prop is replaced by the more general
`postCompletionCta`.

### 5.4 Single contract for active-run visibility

To resolve D-Run-1 / D-Run-Visibility-Disagreement, all three
visibility surfaces (resolver, scanner resolver, workspace task)
must agree on whether the active run is part of visibility for
`confirm_delivery`.

Recommendation: **the resolver checks the run** (matches the
workspace task's behavior). Concretely, extend
`isConfirmDeliveryEligible` (driver-branch only) to optionally
accept the active-run state and gate visibility on it; have
`resolveConfirmDeliveryNextAction` and
`resolveScannerConfirmDeliveryAction` query the run via
`deliveryRunsRepository.findCurrentRunByDriverAccount` and
suppress the descriptor when no non-expired run exists.

Trade-off note: the lifecycle architecture currently states
"scanner pre-flight is informational; the action endpoints
revalidate every check on submit". The recommended change does
not break that rule (the orchestrator continues to enforce); it
just stops over-promising visibility. If the cost of the extra
DB read per detail/scanner request is unacceptable, the
alternative is to keep the resolver run-blind and instead surface
the disabled state to the client as a `next_action.disabled = {
key: 'run_required', message_key, message }` shape — but this
introduces a new contract field. The recommendation is to add
the run check.

### 5.5 No frontend eligibility inference

Both Scan and Track entries follow the lifecycle architecture's
"thin renderer" rule. Frontends:

- MUST NOT infer eligibility from `current_status`,
  `current_holder`, `delivery_type`, `route_chain`, role, or
  account context.
- MUST render whatever action descriptor the backend emits.
- MUST NOT switch on `descriptor.key` to alter labels or
  behavior; mobile may use `key` only for branching that does
  not change action semantics (e.g., icon selection, analytics
  events, test fixtures).

This rule applies on every entry surface. The current
ScannerScreen + ScannerActionConfirmScreen path follows it.
ShipmentViewScreen needs to begin following it (D-Track-1).

## 6. Delivery Correctness Contract

For `confirm_delivery` specifically, the gates and where they
are enforced:

| Gate                                    | Where (today)                                                             | Where (recommended)                                                                   |
| --------------------------------------- | ------------------------------------------------------------------------- | ------------------------------------------------------------------------------------- |
| Role gate                               | route layer (`requireAccountRoles`) and orchestrator re-check             | unchanged                                                                             |
| Standing                                | resolver and orchestrator                                                 | unchanged                                                                             |
| Status `out_for_delivery`               | `isConfirmDeliveryEligible`; orchestrator                                 | unchanged                                                                             |
| Delivery type `to_address`              | `isConfirmDeliveryEligible`; orchestrator                                 | unchanged                                                                             |
| Current control                         | `isConfirmDeliveryEligible`; orchestrator                                 | unchanged                                                                             |
| No pending downstream hop               | `isConfirmDeliveryEligible`; orchestrator                                 | unchanged                                                                             |
| Driver-branch holder match              | `resolveConfirmDeliveryNextAction` (driver branch); orchestrator re-check | unchanged                                                                             |
| Active, non-expired run (driver branch) | orchestrator only; workspace `task` (informational)                       | resolver + scanner resolver query the run; orchestrator continues to re-check (§ 5.4) |

Frontend rendering rules:

- **Scan path.** `ScannerScreen` reads `result_type` and
  branches: action envelope → `ScannerActionConfirmScreen`;
  shipment_view → `ShipmentViewScreen`.
- **Track-tap path.** `TrackScreen` calls
  `getShipmentViewById`. The mobile validator must validate
  `next_action` as the backend descriptor shape. If `next_action
!== null`, `ShipmentViewScreen` mounts a `ConfirmActionScreen`
  (the same component used by Scan, factored from
  `ScannerActionConfirmScreen`). If `next_action === null`, the
  read-only view renders with the navigation CTA from § 5.3.
- **No frontend eligibility inference.** Drivers do not check
  status, holder, run, or account themselves; they render the
  descriptor.

Mobile validator rules:

- `isShipmentViewResponse` must validate `next_action` when
  present, asserting fields `key, label, endpoint, method,
requires`. The current type
  `ShipmentViewNextAction = { type, label, enabled,
disabled_reason }` is removed.
- The workspace `task` continues to live on the workspace
  endpoint and is consumed by `WorkspaceShipmentCard` only
  (list-row affordance); it does not flow into
  `ShipmentViewScreen`.

## 7. Implementation Slices

These are read-only suggestions. None of them is implemented in
this audit.

### Slice A — Contract / response shape (backend; scanner ↔ detail parity)

Goal: align scanner envelope and detail `next_action` on the
same shape; add active-run visibility (decision in § 5.4).

Concrete moves:

- Add `requires: []` (or the appropriate non-empty list) to
  `buildScannerActionEnvelope`
  ([`shipments.controller.js:531-545`](../../src/modules/shipments/shipments.controller.js))
  for every action key emitted via scanner-result.
- Per § 5.4, extend `isConfirmDeliveryEligible` (or add a
  parallel `isConfirmDeliveryVisibleForDriver`) that includes
  the run check, and have the two resolvers
  (`resolveConfirmDeliveryNextAction` driver branch and
  `resolveScannerConfirmDeliveryAction`) call it.
- Document the parity contract in
  `shipment-lifecycle-architecture.md → § Scanner Contract` so
  that the scanner action descriptor and the detail
  `next_action` descriptor share a single typed shape.
- Add per-resolver tests:
  - `resolveScannerConfirmDeliveryAction` returns `null` when no
    active run.
  - `resolveScannerConfirmDeliveryAction` returns descriptor
    when run is active and not expired.
  - `resolveConfirmDeliveryNextAction` driver branch matches.
- Backwards compatibility: clients reading `next_action.requires`
  default to `[]` if missing — no breaking change.

### Slice B — Mobile flow unification

Goal: factor the actionable confirm surface into a shared
component used by both Scan and Track-tap; pipe `next_action` to
the detail view.

Concrete moves:

- Rename `ScannerActionConfirmScreen` → `ShipmentActionConfirmScreen`
  (or extract its body into a `ShipmentActionConfirm` component)
  so it accepts a generic action descriptor. Move it out of
  `src/features/scanner/components/` to
  `src/features/shipments/actions/components/`.
- Remove `ShipmentViewNextAction` from
  `shanoo-mobile/src/features/shipments/view/lib/shipmentView.types.ts`.
  Import `ScannerAction` (or a new `ShipmentNextAction` shared
  type) and validate it in `isShipmentViewResponse`.
- In `ShipmentViewScreen`, branch on
  `shipment.next_action`:
  - non-null → render `ShipmentActionConfirm` over the read-only
    body (or replace the body with the confirm screen, mirroring
    Scan's choice);
  - null → render the read-only view with the context-aware CTA
    (§ 5.3, Slice C).
- In `TrackScreen`, no longer pass `workspaceTask`. The
  workspace task remains on the list row only.
- Update tests: `ShipmentViewScreen.test.tsx` adds cases for
  "renders Confirm Delivery from `next_action`" and
  "renders no action when `next_action === null`".

### Slice C — CTA copy + navigation policy

Goal: replace `onScanAnother` with a context-aware CTA prop;
align post-confirm and fallback CTAs by entry.

Concrete moves:

- Replace `ShipmentViewScreen`'s `onScanAnother?: () => void`
  with `postCompletionCta?: { label: string; onPress: () =>
void; testID?: string }` (or a variant).
- ScannerScreen constructs `{ label:
t('scanner.action.scanAnother'), onPress: handleScanAnother
}`.
- TrackScreen constructs `{ label: t('track.backToTrack'),
onPress: handleBackFromDetail }`. Add `track.backToTrack` to
  mobile i18n.
- Decide post-confirm CTA in Track context: "Back to Track"
  (default) or "Confirm next shipment in run" (workspace-aware,
  optional). The audit recommends starting with "Back to Track"
  and revisiting with product after Slice B ships.
- Remove the hardcoded `t('scanner.action.scanAnother')` button
  from `ScannerActionConfirmScreen`'s success state; route it
  through the same `postCompletionCta` prop on the shared
  component.

### Slice D — Tests

Goal: parity tests on both ends.

Concrete moves:

- Backend: add a parity matrix test
  (`shanoo-api/tests/shipments.scan-track-parity.test.js`,
  **unverified** that the test path is preferred) that, for each
  row of Tables 1 + 2 in this audit, fixtures the same shipment
  and asserts:
  - Scanner-result envelope's `action.key` (when present) equals
    the detail-view `next_action.key` (when present), or the
    documented disagreement explained (e.g., role=admin/ops where
    scanner is null).
  - For `confirm_delivery` driver-branch + run states (yes / no /
    expired), all three surfaces (scanner, detail, workspace
    task) agree on visibility.
- Mobile: add a `ShipmentViewScreen.test.tsx` block:
  - Track-tap fixture with `next_action.key === 'confirm_delivery'`
    renders the actionable confirm surface.
  - Track-tap fixture with `next_action === null` renders the
    read-only view + "Back to Track" CTA only (no chip).
  - Scanner fixture with the same `next_action` produces the
    same actionable confirm surface.
- Snapshot test the rendered confirm screen for both entry
  contexts; assert the only allowed difference is the CTA label.

## 8. Open Decisions

These items the audit could not resolve from code/tests and
require a product or architectural decision before slices ship.

1. **Active-run visibility location.** Resolver-level check
   (recommended) vs. orchestrator-only with a structured
   "disabled" hint to the client (alternative § 5.4). Pick one.
2. **Admin/operations on mobile.** Is admin/ops expected to use
   the mobile app at all? If yes, design a Track-equivalent
   surface for them (workspace endpoint is driver-only); if no,
   formally document Scan's null-for-admin behavior in
   `shipment-lifecycle-architecture.md`. **Unverified** by
   product today.
3. **Post-confirm CTA in Track.** "Back to Track" only vs.
   "Continue to next shipment in run" vs. nothing
   (auto-navigate). The audit's default is "Back to Track".
4. **Workspace expired-run visibility.** Verify whether
   `findCurrentRunByDriverAccount` returns null for expired runs
   or returns the row (the code at
   `shipments.service.js:5419-5430` distinguishes "no row" from
   "row with `expires_at <= now`" at submit time, but
   `getDriverWorkspace`'s `active_run` may already filter
   expired runs out — **unverified**). The decision affects
   T4/T5 in Table 2.
5. **`requires[*]` parity in scanner envelope.** Currently the
   scanner envelope omits `requires`. Adding it is additive and
   safe; confirm whether any caller would be confused.

## 9. Appendix

### 9.1 Verification commands run

```text
cd /Users/Faris/shanoo/shanoo-api
git status --short --branch
git diff --name-only
git diff --check

cd /Users/Faris/shanoo/shanoo-mobile
git status --short --branch

# Backend resolvers and predicates
grep -n "resolveScannerAction\|resolveScannerPickup\|resolveScannerConfirmDelivery\|resolveScannerTransferToLocation\|resolveScannerTakeOver\|resolveScannerOriginLastMile" \
  shanoo-api/src/modules/shipments/shipments.service.js
grep -n "isConfirmDeliveryEligible\|resolveConfirmDeliveryNextAction\|performConfirmDeliveryAction" \
  shanoo-api/src/modules/shipments/shipments.service.js
grep -n "formatShipmentDetailView\|response.next_action\|resolveShipmentNextAction" \
  shanoo-api/src/modules/shipments/shipments.controller.js
grep -n "buildWorkspaceTaskDescriptor\|classifyDriverWorkspaceTask\|active_run\|delivery_runs" \
  shanoo-api/src/modules/shipments/shipments.service.js

# Mobile entry points
sed -n '1,640p' shanoo-mobile/src/features/scanner/screens/ScannerScreen.tsx
sed -n '1,180p' shanoo-mobile/src/features/scanner/components/ScannerActionConfirmScreen.tsx
sed -n '1,346p' shanoo-mobile/src/features/shell/screens/TrackScreen.tsx
sed -n '1,162p' shanoo-mobile/src/features/shipments/view/screens/ShipmentViewScreen.tsx
sed -n '1,200p' shanoo-mobile/src/features/shipments/view/lib/shipmentView.types.ts
sed -n '1,170p' shanoo-mobile/src/features/shipments/workspace/components/WorkspaceShipmentCard.tsx
sed -n '1,175p' shanoo-mobile/src/features/shipments/workspace/lib/driverWorkspace.types.ts
sed -n '1,40p'  shanoo-mobile/src/features/shipments/workspace/lib/getShipmentViewById.api.ts
```

### 9.2 Anchor list

Backend:

```text
shanoo-api/src/modules/shipments/shipments.controller.js
   455      getShipmentDetailView
   485      getShipmentScannerResultByTrackingId
   505-514  scanner result envelope branching (action vs shipment_view)
   531-545  buildScannerActionEnvelope (omits `requires`)
  1007      formatShipmentDetailView
  1051      response.next_action = resolveShipmentNextAction(...)
shanoo-api/src/modules/shipments/shipments.service.js
   2285     resolveScannerAction (driver-only short-circuit at 2295)
   2308-2340 status-disjoint dispatch within scanner resolver
   2344-2375 resolveScannerPickupAction
   2383-2412 resolveScannerConfirmDeliveryAction (no run check)
   2421     resolveScannerTransferToLocationAction
   3468-3475 isConfirmDeliveryEligible (no run check)
   3477-3513 resolveConfirmDeliveryNextAction (driver-branch holder check; no run)
   4434     resolveScannerTakeOverDeliveryAction
   4640     resolveScannerOriginLastMileHandoffAction
   5126-5138 classifyDriverWorkspaceTask
   5140-5188 buildWorkspaceTaskDescriptor (run-aware; D-Run-1 source of disagreement)
   5356-5430 performConfirmDeliveryAction (orchestrator; run gate at 5419-5430)
shanoo-api/src/modules/shipments/shipments.routes.js
   POST /shipments/:id/actions/confirm-delivery (admin, operations, driver)
   GET  /shipments/:id/view (line ~809)
   GET  /shipments/by-tracking/:tracking_id/scanner-result
```

Mobile:

```text
shanoo-mobile/src/features/scanner/screens/ScannerScreen.tsx
   291-355  branch on lookupState success
   292-301  shipment_view → <ShipmentViewScreen onScanAnother=...>
   303-329  action 'confirm' → <ScannerActionConfirmScreen>
   331-353  unsupported screen fallback
shanoo-mobile/src/features/scanner/components/ScannerActionConfirmScreen.tsx
    33-56   buildActionPayload (only branches on 'shipment.pickup_from_sender')
   121      <ShipmentCard statusLabel={action.label}>
   151-167  success → "Scan Another Shipment"; idle/error → HoldToConfirm
shanoo-mobile/src/features/shell/screens/TrackScreen.tsx
    93-103  handleCardTap → getShipmentViewById → setDetailState({ task })
   141-150  detailState.phase==='ready' → <ShipmentViewScreen workspaceTask={task}>
shanoo-mobile/src/features/shipments/view/screens/ShipmentViewScreen.tsx
   116-148  workspaceTask chip + disabled_reason render (D-Track-1)
   150-157  onScanAnother CTA (gated; absent on Track entry)
shanoo-mobile/src/features/shipments/view/lib/shipmentView.types.ts
    67-72   ShipmentViewNextAction = { type, label, enabled, disabled_reason }   ← wrong shape (D-Workspace-Task-Shape)
    74-91   ShipmentViewResponse — declares next_action? but type is wrong
   177-198  isShipmentViewResponse — does not validate next_action
shanoo-mobile/src/features/shipments/workspace/lib/driverWorkspace.types.ts
     1-8    WorkspaceTask shape — same as above; this is the shape mobile actually renders
shanoo-mobile/src/features/shipments/workspace/lib/getShipmentViewById.api.ts
    29-39   GET /shipments/:id/view, validate, return data
shanoo-mobile/src/features/shipments/workspace/components/WorkspaceShipmentCard.tsx
    32      taskLabel = task.label  (renders task on the list row only — correct)
```

### 9.3 Glossary

- **Scanner action envelope** — `{ result_type: 'action', action:
{key,label,screen,method,endpoint}, shipment }` returned by
  `GET /shipments/by-tracking/:trackingId/scanner-result`.
- **Detail-view `next_action`** — `{key,label,endpoint,method,requires}`
  emitted at the top level of `GET /shipments/:id/view`.
- **Workspace `task`** — `{type,label,enabled,disabled_reason}`
  emitted per shipment by the driver workspace endpoint;
  rendered on the workspace list row.
- **Active run** — a non-ended `delivery_runs` row scoped to
  (active account, driver) with `expires_at > now`.
- **Holder match** — `current_holder.user_id === user.user_id`.
- **Standing** — `hasAccountStanding(shipment, account._id)`.
- **Eligibility (CD)** — `isConfirmDeliveryEligible(shipment,
accountId)` — pure status/delivery_type/current-control/route
  predicate.

### 9.4 Out of scope

- Portal flows for Confirm Delivery (covered by the
  shipment-lifecycle architecture and the
  translation-ownership audit).
- Manifest concept and bulk-action surfaces (deferred per
  delivery-run lifecycle correction plan § 9 Non-Goals).
- The full audit of `take_over_delivery` and
  `origin_last_mile_handoff` parity — only their visibility on
  Scan vs Track is covered above (workspace does not include
  these actor cases).
- Performance / DB-read budget for adding a run check to the
  resolver (flagged as a § 8 Open Decision; this audit
  recommends the change but does not measure cost).
