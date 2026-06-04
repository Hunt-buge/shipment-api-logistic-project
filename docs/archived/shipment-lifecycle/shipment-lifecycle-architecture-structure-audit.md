# Shipment Lifecycle Architecture Structure Audit

> **Historical note.** This document is source material. For current shipment lifecycle truth, use [`shipment-lifecycle-architecture.md`](../../architecture/shipment-lifecycle-architecture.md); code and tests remain authoritative.

Date: 2026-05-06

## Purpose

This audit designs the **future** canonical
`shipment-lifecycle-architecture.md`. It does NOT write that document.
It catalogs every relevant code file, test, and doc; maps current truth
against the existing surface; calls out drift; and proposes a structure

- assertion model the canonical doc should adopt.

Out of scope for this audit:

- writing the canonical doc itself
- editing implementation, tests, or any existing doc
- archiving or deleting any doc
- silently resolving contradictions between docs (every contradiction is
  reported, never patched)

The canonical doc, when written from this audit, must distinguish
"current truth backed by code/tests" from "historical/planning baseline."
Where docs disagree with code or tests, code/tests win.

## Source Inventory

### Code files (current truth, authoritative)

| Path                                                                                                                 | Role                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| -------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| [src/modules/shipments/shipment_lifecycle.constants.js](../../src/modules/shipments/shipment_lifecycle.constants.js) | Canonical vocabulary: `SHIPMENT_STATUSES`, `SHIPMENT_EVENT_TYPES`, `CONFIRMATION_STATES`, `HOLDER_TYPES`, `SHIPMENT_ROUTE_CHAIN_HOP_STATUSES`, `SHIPMENT_ROUTE_CHAIN_MAX_HOPS = 4`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| [src/modules/shipments/shipments.model.js](../../src/modules/shipments/shipments.model.js)                           | Mongoose schema: `origin_account_id`, `current_account_id`, `route_chain.hops`, `partner_id`, `pickup_location_id`, `delivery_type`, `current_status`, `current_holder`, `last_event_at`. Schema-level invariants on `route_chain.hops` (max 4, single-active, stable contiguous indexes, etc.).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| [src/modules/shipments/shipment_events.model.js](../../src/modules/shipments/shipment_events.model.js)               | `shipment_events` rows. Holder snapshot validator forbids `account_id`/`location_id`/`partner_id` on sender/recipient holders. `corrects_event_id` only on `corrected` rows. Unique `(shipment_id, sequence_no)` index.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| [src/modules/shipments/shipment_events.projection.js](../../src/modules/shipments/shipment_events.projection.js)     | `projectShipment({ shipment, events })`. Pure function. Handlers: `applyCreated`, `applyPickedUp`, `applyTransferred`, `applyOutForDelivery`, `applyDelivered`. `PRESERVE_ON_TRANSFERRED = { 'out_for_delivery', 'delivered' }`. `ADVANCING_CONFIRMATION_STATES = { 'reported', 'confirmed' }`. Pickup-location auto-transition to `ready_for_pickup` for both account-final-hop and location-holder shapes.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| [src/modules/shipments/shipment_route_chain.helpers.js](../../src/modules/shipments/shipment_route_chain.helpers.js) | Standing/control helpers: `hasShipmentStanding`, `hasRouteChainStanding`, `hasShipmentCurrentControl`, `isCurrentControllingAccount`, `isExpectedRouteReceiver`, `getExpectedRouteReceiverAccountId`, `findActiveHopForAccount`, `hasUnconfirmedInboundReceipt`, `hasAcceptedCustodyHistory`, `isFinalAccountReceiverByRouteChain`, `isPickupLocationCollectionState`, `findReportHandoverDownstreamTarget`, `applyTransferToAccountAdvance`, `applyReceiveFromAccountAdvance`, `applyReportHandoverAdvance`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| [src/modules/shipments/shipments.service.js](../../src/modules/shipments/shipments.service.js)                       | Action orchestrators: `performPickupAction` ([:3122](../../src/modules/shipments/shipments.service.js#L3122)), `performTransferToAccountAction` ([:3276](../../src/modules/shipments/shipments.service.js#L3276)), `performReceiveFromAccountAction` ([:3367](../../src/modules/shipments/shipments.service.js#L3367)), `performReportDeliveredAction` ([:3509](../../src/modules/shipments/shipments.service.js#L3509)), `performReportHandoverAction` ([:3583](../../src/modules/shipments/shipments.service.js#L3583)), `performTransferToPartnerAction` ([:3691](../../src/modules/shipments/shipments.service.js#L3691)), `performDispatchToDriverAction` ([:3786](../../src/modules/shipments/shipments.service.js#L3786)), `performConfirmDeliveryAction` ([:3911](../../src/modules/shipments/shipments.service.js#L3911)), `performConfirmCollectionAction` ([:4000](../../src/modules/shipments/shipments.service.js#L4000)), `performTransferToLocationAction` ([:4142](../../src/modules/shipments/shipments.service.js#L4142)). Resolvers: `resolveShipmentNextAction` ([:2205](../../src/modules/shipments/shipments.service.js#L2205)), `resolveScannerAction` ([:2044](../../src/modules/shipments/shipments.service.js#L2044)). Predicate (Slice 1, regular partner outcome branch): `isRegularPartnerOutcomeReportEligible` ([:2565](../../src/modules/shipments/shipments.service.js#L2565)). Confirmation derivation: `deriveConfirmationState` ([:4498](../../src/modules/shipments/shipments.service.js#L4498)). Event recording: `recordShipmentEvent` ([:4520](../../src/modules/shipments/shipments.service.js#L4520)). |
| [src/modules/shipments/shipments.routes.js](../../src/modules/shipments/shipments.routes.js)                         | Routes: `POST /shipments/:id/events`, `POST /shipments/:id/actions/{pickup,transfer-to-account,receive-from-account,report-delivered,report-handover,transfer-to-partner,dispatch-to-driver,transfer-to-location,confirm-delivery,confirm-collection}`, `GET /shipments/by-tracking/:tracking_id/scanner-result`, `GET /shipments/by-tracking/:tracking_id`, `GET /shipments/:id/view`, `GET /shipments/:id`, `GET /shipments`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| [src/modules/shipments/shipments.controller.js](../../src/modules/shipments/shipments.controller.js)                 | `getShipmentDetailView` ([:438](../../src/modules/shipments/shipments.controller.js#L438)) wires `next_action` via `resolveShipmentNextAction`. `getShipmentScannerResultByTrackingId` ([:468](../../src/modules/shipments/shipments.controller.js#L468)) wires the action-vs-`shipment_view` envelope via `resolveScannerAction`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |

### Tests (current-truth anchors)

| Path                                                                                                                                           | Coverage                                                                                                                                                                                                                                                      |
| ---------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [tests/shipments.projection.test.js](../../tests/shipments.projection.test.js)                                                                 | 51 tests across `created`, `picked_up`, `transferred`, `out_for_delivery`, `delivered`, pickup_location auto-transition (account-final-hop AND location-holder), determinism, confirmation-state advancement filter, `acquired_at` stamping.                  |
| [tests/shipments.event-command.service.test.js](../../tests/shipments.event-command.service.test.js)                                           | `recordShipmentEvent` happy path; Phase 2B projection wiring; standing checks; sequence allocation; payload guard; confirmation-state derivation including server-side location resolution.                                                                   |
| [tests/shipments.shipment-events.model.test.js](../../tests/shipments.shipment-events.model.test.js)                                           | Schema enforcement on `shipment_events` rows.                                                                                                                                                                                                                 |
| [tests/shipments.route-chain.validation.test.js](../../tests/shipments.route-chain.validation.test.js)                                         | Route-chain shape validation: max hops, single-active, stable indexes, status enum.                                                                                                                                                                           |
| [tests/shipments.standing.helper.test.js](../../tests/shipments.standing.helper.test.js)                                                       | `hasShipmentStanding`, `hasRouteChainStanding`, `hasShipmentCurrentControl`, expected route receiver.                                                                                                                                                         |
| [tests/shipments.create.routing.service.test.js](../../tests/shipments.create.routing.service.test.js)                                         | Create-time routing for customer-created and logistics-created shipments; `partner_id` + `route_chain` coexistence rule.                                                                                                                                      |
| [tests/shipments.create.pickup-location.service.test.js](../../tests/shipments.create.pickup-location.service.test.js)                         | Pickup-location create-time rules.                                                                                                                                                                                                                            |
| [tests/shipments.actions.account-custody.service.test.js](../../tests/shipments.actions.account-custody.service.test.js)                       | `transfer_to_account` and `receive_from_account` end-to-end (Path A and Path B receive).                                                                                                                                                                      |
| [tests/shipments.actions.transfer-to-partner.service.test.js](../../tests/shipments.actions.transfer-to-partner.service.test.js)               | 27 tests: eligibility, role labels (`Report Handover` admin/ops; `Confirm Handover` current driver), orchestrator behavior, and post-handoff cascade now surfacing `report_delivered`.                                                                        |
| [tests/shipments.actions.report-delivered.service.test.js](../../tests/shipments.actions.report-delivered.service.test.js)                     | 44 tests: Path A (V1 escape hatch) AND Path B (regular partner outcome — Slice 1). Resolver labels for both `delivery_type`s; standing-but-not-current denial; all-cancelled hops blocking Path B; shared `shipment_report_delivered_not_eligible` error key. |
| [tests/shipments.actions.report-handover.service.test.js](../../tests/shipments.actions.report-handover.service.test.js)                       | 21 tests: prior-custodian advances past stuck receiver; `applyReportHandoverAdvance` invariants (active-unresolved → completed with `received_at: null`; next pending → active).                                                                              |
| [tests/shipments.actions.dispatch-to-driver.service.test.js](../../tests/shipments.actions.dispatch-to-driver.service.test.js)                 | 33 tests: admin/ops vs driver no-reliance custody rule; pickup-location collection-state defensive guard; partner-handoff blocking.                                                                                                                           |
| [tests/shipments.actions.transfer-to-location.endpoint-spec.test.js](../../tests/shipments.actions.transfer-to-location.endpoint-spec.test.js) | Endpoint wiring; empty-body validator; server-derived location target.                                                                                                                                                                                        |
| [tests/shipments.actions.confirm-delivery.service.test.js](../../tests/shipments.actions.confirm-delivery.service.test.js)                     | Own-network to_address terminal action.                                                                                                                                                                                                                       |
| [tests/shipments.actions.confirm-collection.service.test.js](../../tests/shipments.actions.confirm-collection.service.test.js)                 | Own-network pickup_location terminal action.                                                                                                                                                                                                                  |
| [tests/shipments.detail-view.next-action.integration.test.js](../../tests/shipments.detail-view.next-action.integration.test.js)               | 49 tests: end-to-end `next_action` cascade including post-`transfer_to_partner` `Report Delivered` / `Report Collected` and post-outcome-report null.                                                                                                         |
| [tests/shipments.scanner-result.pickup.test.js](../../tests/shipments.scanner-result.pickup.test.js)                                           | 10 tests: scanner pickup envelope.                                                                                                                                                                                                                            |
| [tests/shipments.scanner-result.slice-4.test.js](../../tests/shipments.scanner-result.slice-4.test.js)                                         | 19 tests: scanner `transfer_to_location` and `confirm_delivery`; partner-handoff and post-handoff still return read-only `shipment_view`.                                                                                                                     |

### Portal/mobile anchors

Cross-repo files use plain code paths because relative Markdown links from `shanoo-api/docs/architecture/` to sibling repositories are awkward (the rendered links would depend on the reader's checkout layout). Resolve each path inside its own repository.

- `shanoo-portal/src/features/shipments/components/ShipmentDetailView.tsx` — `NextActionKey` union (full backend contract — pickup, receive_from_account, report_handover, report_delivered, transfer_to_account, transfer_to_partner, dispatch_to_driver, transfer_to_location, confirm_delivery, confirm_collection), `ShipmentActionCard` thin renderer, mutation submits `{}` or `{ driver_user_id }`.
- `shanoo-portal/src/features/shipments/components/ShipmentDetailView.test.tsx` — 45 tests covering every backend descriptor shape including post-handoff outcome labels.
- `shanoo-mobile/src/features/scanner/lib/scannerResult.types.ts` — `ScannerAction.key` is an arbitrary backend-supplied string (NOT a closed enum). The exact-key allowlist applies to the action OBJECT FIELDS (`endpoint`, `key`, `label`, `method`, `screen`); any extra/legacy field on the object invalidates the descriptor. `ScannerResultResponse = ScannerActionResult | ScannerShipmentViewResult`.
- `shanoo-mobile/src/features/scanner/lib/getScannerResult.api.ts` — single GET against `/shipments/by-tracking/:tracking_id/scanner-result`.
- `shanoo-mobile/src/features/scanner/screens/ScannerScreen.tsx` — `action.screen === 'confirm'` dispatch; unknown `screen` values render an explicit safe unsupported state, never a silent fallback or implicit submit.

### Docs (classified)

> **No doc is authoritative over code or tests.** The classifications
> below describe a doc's _role_ — what kind of source it is and how the
> canonical doc should treat it — not whether its content is currently
> correct. "Candidate source to absorb" means "a strong candidate for
> the canonical doc to absorb after a code/test verification pass," NOT
> "approved current truth." When code/tests disagree with a doc,
> code/tests win and the doc is updated, not the other way around.
>
> Class definitions used in the table:
>
> - `candidate source to absorb` — strong starting point; the canonical
>   doc should mine this for content but only after re-verifying every
>   claim against current code/tests.
> - `active reference` — useful operational reference, but NOT
>   authoritative without code/test confirmation; the canonical doc
>   should link to it rather than absorb it verbatim.
> - `slice-specific plan` — narrow plan tied to one implementation slice;
>   reference for traceability.
> - `audit baseline` — pre-implementation snapshot; do NOT use as
>   current truth.
> - `prompt/control doc` — builder/reviewer prompt; never current truth.
> - `historical/archive` — superseded; do not propagate.

| Path                                                                                                                                        | Class                             | Notes                                                                                                                                                                                                              |
| ------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| [docs/architecture/shipment-lifecycle-v3.md](shipment-lifecycle-v3.md)                                                                      | candidate source to absorb        | Foundational v3 conceptual model. Largely aligned with current code; some routing detail delegates to `shipment-routing-plan.md`. Re-verify every claim before absorbing.                                          |
| [docs/architecture/shipment-lifecycle-v3-event-recording-contract.md](shipment-lifecycle-v3-event-recording-contract.md)                    | active reference                  | Phase 2A event-recording rules, dated 2026-05-02. Not authoritative without code confirmation.                                                                                                                     |
| [docs/architecture/shipment-lifecycle-v3-projection-matrix.md](shipment-lifecycle-v3-projection-matrix.md)                                  | candidate source to absorb        | Projection rules in matrix form, dated 2026-05-02. Pickup-location auto-transition rule has TWO branches in code (account-final-hop AND location-holder); confirm matrix covers both before absorbing.             |
| [docs/architecture/shipment-lifecycle-v3-phase-2a-event-command-matrix.md](shipment-lifecycle-v3-phase-2a-event-command-matrix.md)          | active reference                  | Phase 2A review checklist for `POST /shipments/:id/events`.                                                                                                                                                        |
| [docs/architecture/shipment-lifecycle-v3-phase-2a-event-command-plan.md](shipment-lifecycle-v3-phase-2a-event-command-plan.md)              | active reference                  | Phase 2A scope. Companion to the matrix.                                                                                                                                                                           |
| [docs/architecture/shipment-lifecycle-v3-implementation-plan.md](shipment-lifecycle-v3-implementation-plan.md)                              | active reference                  | V3 migration strategy, dated 2026-05-01. Engineering-facing migration record, not the conceptual model.                                                                                                            |
| [docs/architecture/shipment-lifecycle-v3-phase-1-builder-prompt.md](shipment-lifecycle-v3-phase-1-builder-prompt.md)                        | prompt/control doc                | V3 Phase 1 builder prompt. Historical control.                                                                                                                                                                     |
| [docs/architecture/shipment-routing-plan.md](shipment-routing-plan.md)                                                                      | candidate source to absorb        | Plan-of-record for `route_chain` vs `partner_id`, including the Slice 3 regular partner outcome report follow-up event. Verify against code (especially `isRegularPartnerOutcomeReportEligible`) before absorbing. |
| [docs/architecture/shipment-actions-button-plan.md](shipment-actions-button-plan.md)                                                        | candidate source to absorb        | Plan-of-record for the `next_action` cascade including the disjoint Path A / Path B `report_delivered` branches. Updated through Slice 3. Re-verify cascade order against `resolveShipmentNextAction`.             |
| [docs/architecture/shipment-view-architecture.md](shipment-view-architecture.md)                                                            | active reference                  | Detail-view visibility contract.                                                                                                                                                                                   |
| [docs/architecture/shipment-v3-current-response-shapes.md](shipment-v3-current-response-shapes.md)                                          | active reference                  | Snapshot of v3 response shapes; the doc itself flags "Later V3 phases may change." Do NOT absorb verbatim — derive shapes from code/test fixtures.                                                                 |
| [docs/architecture/shipment-routechain-builder-prompts.md](shipment-routechain-builder-prompts.md)                                          | prompt/control doc                | References a deleted `audit-for-routechain.md` — broken cross-link not propagated.                                                                                                                                 |
| [docs/architecture/own-network-terminal-actions-plan.md](own-network-terminal-actions-plan.md)                                              | slice-specific plan               | Includes a "superseded after implementation" note. Useful as historical context once the canonical doc lands.                                                                                                      |
| [docs/architecture/regular-partner-360-completion-plan.md](regular-partner-360-completion-plan.md)                                          | slice-specific plan               | Slice 1/2/3 ground truth for regular-partner flow; Slice 1 + 2 marked implemented. Slice 3 docs sweep just landed.                                                                                                 |
| [docs/architecture/regular-partner-360-phase-0-audit.md](regular-partner-360-phase-0-audit.md)                                              | audit baseline                    | Pre-Slice-1 baseline with a top-of-file "Post-Slice-1/2 update" callout pointing readers to the merged contract.                                                                                                   |
| [docs/architecture/report-delivered-action-plan.md](report-delivered-action-plan.md)                                                        | active reference                  | Path A escape-hatch design + the May-5 multi-hop bug fix + Path B receive cleanup. Predates Slice 1 Path B (regular partner outcome).                                                                              |
| [docs/architecture/slice-1-own-network-action-prompt.md](slice-1-own-network-action-prompt.md)                                              | prompt/control doc                | Implementation control for Slice 1 of own-network actions.                                                                                                                                                         |
| [docs/architecture/slice-2-own-network-collection-prompt.md](slice-2-own-network-collection-prompt.md)                                      | prompt/control doc                | Implementation control for Slice 2 of own-network actions.                                                                                                                                                         |
| [docs/architecture/slice-3-own-location-custody-prompt.md](slice-3-own-location-custody-prompt.md)                                          | prompt/control doc                | Implementation control for Slice 3 of own-network actions; includes a post-implementation contract addendum.                                                                                                       |
| [docs/architecture/audit-logistic-happy-path.md](audit-logistic-happy-path.md)                                                              | audit baseline                    | Pre-implementation own-network audit, marked superseded.                                                                                                                                                           |
| [docs/architecture/shipment-lifecycle-implementation-plan.md](shipment-lifecycle-implementation-plan.md)                                    | historical/archive                | V1 plan, written when the event store was named `shipment_transfer_logs`.                                                                                                                                          |
| [docs/architecture/shipment-lifecycle-phase-1-acceptance-checklist.md](shipment-lifecycle-phase-1-acceptance-checklist.md)                  | audit baseline                    | V1 acceptance checklist with v3 supplements. Dual-mode doc — flag for caution.                                                                                                                                     |
| [docs/architecture/shipment-v1.md](shipment-v1.md)                                                                                          | historical/archive                | V1 data model.                                                                                                                                                                                                     |
| [docs/architecture/smart-timeline-plan.md](smart-timeline-plan.md)                                                                          | active reference (planning-stage) | Future timeline product/architecture plan; not implemented. Out of scope for the canonical lifecycle doc except as a forward-pointer.                                                                              |
| [docs/architecture/partners.md](partners.md)                                                                                                | active reference (adjacent)       | Partner model. Tangential — referenced by lifecycle for `partner_id`. Re-verify before any cross-quote.                                                                                                            |
| [docs/architecture/conventions.md](conventions.md)                                                                                          | active reference (adjacent)       | Repo conventions. Tangential.                                                                                                                                                                                      |
| [docs/architecture/identity.md](identity.md) / [auth.md](auth.md) / [contacts.md](contacts.md) / [capability-model.md](capability-model.md) | active reference (adjacent)       | Identity/auth/contacts/capability foundations. Out of lifecycle's primary scope except for sender/recipient holder snapshots and standing rules.                                                                   |
| `docs/architecture/archived/`                                                                                                               | n/a                               | The directory does not exist (verified by inventory).                                                                                                                                                              |

## Current Truth Map

> **The Current Truth Map is a draft map — not canonical content.**
> This section is a structure-audit snapshot of what the code and tests
> look like at audit time. It is **not** the canonical lifecycle doc
> and must **not** be copied verbatim into
> `shipment-lifecycle-architecture.md`. Before any claim below is absorbed
> into the canonical doc:
>
> - Re-verify the claim directly against current code and tests; **code/tests
>   remain authoritative** when they disagree with this map.
> - Re-confirm every anchor — line numbers in the anchors below may already
>   have drifted since the audit was written.
> - Prefer **function/type/test names** as long-lived anchors over line
>   numbers; use line numbers only for small stable constants or precise
>   evidence of a specific clause.
>
> Treat this map as a starting checklist for the canonical doc, not as the
> final source of truth.

Code-and-test-backed summaries. Every claim lists the primary anchor.

### Lifecycle statuses (10)

`created`, `awaiting_pickup`, `in_transit`, `ready_for_pickup`,
`out_for_delivery`, `delivery_failed`, `delivered`, `returning`,
`returned`, `cancelled`. Anchor: [shipment_lifecycle.constants.js](../../src/modules/shipments/shipment_lifecycle.constants.js#L24-L35).

### Event types (11)

`created`, `picked_up`, `transferred`, `out_for_delivery`,
`delivery_attempted`, `delivered`, `delivery_failed`, `return_started`,
`returned`, `corrected`, `disputed`. Anchor: [shipment_lifecycle.constants.js](../../src/modules/shipments/shipment_lifecycle.constants.js#L37-L49).

### Holder types (6)

`account`, `driver`, `location`, `partner`, `sender`, `recipient`.
Sender/recipient holders MUST NOT carry `account_id`/`location_id`/`partner_id`. Anchors: [shipment_lifecycle.constants.js](../../src/modules/shipments/shipment_lifecycle.constants.js#L59-L66), [shipment_events.model.js:57-65](../../src/modules/shipments/shipment_events.model.js#L57-L65), [shipments.model.js:118-127](../../src/modules/shipments/shipments.model.js#L118-L127).

### Confirmation states (5)

`reported`, `confirmed`, `rejected`, `disputed`, `corrected`. Anchor:
[shipment_lifecycle.constants.js](../../src/modules/shipments/shipment_lifecycle.constants.js#L51-L57).

### Route-chain hop statuses (4)

`pending`, `active`, `completed`, `cancelled`. Bounded by
`SHIPMENT_ROUTE_CHAIN_MAX_HOPS = 4` (backend product constant; never
returned in responses). Standing-bearing statuses:
`{ pending, active, completed }`. Anchors:
[shipment_lifecycle.constants.js](../../src/modules/shipments/shipment_lifecycle.constants.js#L76-L86),
[shipment_route_chain.helpers.js:46-49](../../src/modules/shipments/shipment_route_chain.helpers.js#L46-L49).

### `current_status` projection rules

Computed in `projectShipment` from ordered events:

- `created`: preserves baseline status (create flow seeded `created` /
  `awaiting_pickup`).
- `picked_up`: → `in_transit`.
- `transferred`: preserves `out_for_delivery` and `delivered`
  (`PRESERVE_ON_TRANSFERRED`); otherwise → `in_transit`. Pickup-location
  auto-transition: when `delivery_type === 'pickup_location'` AND the
  `to_holder` is the final non-cancelled account hop, status →
  `ready_for_pickup`. Same final state when the `to_holder` is the
  shipment's `pickup_location_id` location.
- `out_for_delivery`: → `out_for_delivery`.
- `delivered`: → `delivered`.

Only events with `confirmation_state ∈ { reported, confirmed }` advance
projection; `rejected/corrected/disputed` are appended but do NOT move
the read model. Anchor: [shipment_events.projection.js](../../src/modules/shipments/shipment_events.projection.js).

### `current_holder` projection rules

`current_holder = projectedHolderFromEvent(event, prev)`. Holder
includes `acquired_at` from `event.created_at`. `delivered` writes
`current_holder = recipient` regardless of from-side. Person holders
(sender/recipient) never carry account/location/partner refs. Anchor:
[shipment_events.projection.js:159-178](../../src/modules/shipments/shipment_events.projection.js#L159-L178).

### `current_account_id` projection rules

`applyAccountResponsibility` moves `current_account_id` ONLY when
`event.to_holder.holder_type === 'account'`. Driver/location/partner/
recipient/sender to_holders never move it. Anchor:
[shipment_events.projection.js:126-131](../../src/modules/shipments/shipment_events.projection.js#L126-L131).

### `confirmation_state` derivation

`deriveConfirmationState`:

- `delivered` → always `'reported'` (no recipient-side proof).
- `picked_up`/`transferred`/`out_for_delivery` → `'confirmed'` when the
  active actor matches the receiving side; otherwise `'reported'`.
  Receiving-side mapping is server-resolved, including server-side
  location lookups for `transfer_to_location`.

Clients cannot smuggle deferred values (`rejected/corrected/disputed`) —
those are blocked at the validation/recording boundary. Anchor:
[shipments.service.js:4498](../../src/modules/shipments/shipments.service.js#L4498), [tests/shipments.event-command.service.test.js:1044-1170](../../tests/shipments.event-command.service.test.js#L1044-L1170).

### Standing

`hasShipmentStanding(shipment, accountId)` is true iff `accountId`
matches `origin_account_id`, `current_account_id`, or any non-cancelled
`route_chain.hops[]` entry. Cancelled hops grant no standing.
`partner_id` grants no standing of its own. Anchor:
[shipment_route_chain.helpers.js:126-138](../../src/modules/shipments/shipment_route_chain.helpers.js#L126-L138).

### Current control

`isCurrentControllingAccount(shipment, accountId) === (current_account_id === accountId)`.
Anchor: [shipment_route_chain.helpers.js:505-507](../../src/modules/shipments/shipment_route_chain.helpers.js#L505-L507).

### `partner_id` semantics

Top-level shipment field. References a local/off-platform partner.
NEVER grants standing. Coexistence with `route_chain` permitted only
when `partner.linked_account_id` matches a hop (linked-partner
traceability). Anchors: [shipments.service.js:406-453](../../src/modules/shipments/shipments.service.js#L406-L453), [shipment-routing-plan.md § Partner Linking Rule](shipment-routing-plan.md).

### Account-backed network partner route flow

- `transfer_to_account`: current controller hands off to first pending
  hop. Records `transferred` event, advances `route_chain` (receiver
  pending → active, prior active → completed), `current_account_id`
  moves through projection.
- `receive_from_account`: Path A (active hop with `received_at: null`,
  status `{in_transit, delivered, ready_for_pickup}`) confirms accepted
  custody and stamps `received_at`. Path B (first pending hop with no
  active hop, status `{created, in_transit}`) is the no-reliance accept.
- `report_handover`: prior accepted custodian advances past stuck
  receiver. Active-unresolved hop → `completed` with `received_at: null`
  (audit evidence preserved); next pending hop → `active`. Status stays
  `in_transit`.
- `report_delivered` Path A: prior accepted custodian's final-only
  escape hatch. No `route_chain` mutation; `received_at` not stamped.
  Status → `delivered`.

### Regular/off-platform partner flow

- `transfer_to_partner`: current controller hands off to local partner.
  Records `transferred` event with `to_holder = { partner, partner_id }`.
  `route_chain` not mutated; `current_account_id` not moved (partner
  holder is non-account → `applyAccountResponsibility` no-ops). Labels:
  `Report Handover` (admin/ops), `Confirm Handover` (current driver).
- `report_delivered` Path B (Slice 1, regular partner outcome report):
  current controller reports off-platform partner outcome. Records
  `delivered` event with `from_holder = { partner, partner_id }`,
  `to_holder = { recipient }`. `route_chain`, `current_account_id`, and
  `partner_id` all unchanged. Labels: `Report Delivered` for
  `to_address`, `Report Collected` for `pickup_location`. Drivers
  ineligible after partner handoff.
- Path A and Path B share the same key, endpoint, and not-eligible
  error key (`shipment_report_delivered_not_eligible`); they are
  structurally disjoint on `isCurrentControllingAccount`.

### Own-network flow

- `dispatch_to_driver`: current controller dispatches a driver for
  to-address last-mile. Records `out_for_delivery` event with
  `to_holder = { driver, user_id }`. No `route_chain` mutation. Admin
  custody rule: active hop's `received_at` MUST be set; driver
  no-reliance rule: driver bypasses that custody check.
- `transfer_to_location`: own-location custody. Records `transferred`
  event whose `to_holder` is the shipment's `pickup_location_id`
  location. Empty body; server derives target. Confirmation rule:
  driver actor → `reported`; admin/ops with
  `activeMembership.default_location_id === pickup_location_id` →
  `confirmed`; else `reported`.
- `confirm_delivery`: status `out_for_delivery` + `delivery_type ===
'to_address'` + current controller. Records `delivered` event with
  `to_holder = { recipient }`. Driver gate: must be current holder.
- `confirm_collection`: status `ready_for_pickup` +
  `delivery_type === 'pickup_location'` + current controller.
  Admin/ops only in current slice.

### Pickup-location behavior

Two paths reach `ready_for_pickup`:

1. Account-final-hop receive: any `transferred` event whose
   `to_holder.holder_type === 'account'` AND `to_holder.account_id`
   matches the final non-cancelled hop AND status is not in
   `PRESERVE_ON_TRANSFERRED`.
2. Location-holder close-out: `to_holder.holder_type === 'location'`
   AND `to_holder.location_id` matches `shipment.pickup_location_id`.

Both rules live in `applyTransferred` ([shipment_events.projection.js:219-279](../../src/modules/shipments/shipment_events.projection.js#L219-L279)).

### Scanner-result behavior

`resolveScannerAction` is a status-disjoint dispatch:

- `created` → pickup
- `in_transit` → `transfer_to_location` (driver-only; current holder
  must be the auth user; backend derives target)
- `out_for_delivery` → `confirm_delivery` (driver-only; current holder
  must be the auth user)

Every other state, including `transfer_to_partner` eligible shapes and
post-partner-handoff, returns `{ result_type: 'shipment_view' }`. No
admin/ops scanner actions in any state. Anchor: [shipments.service.js:2044-2075](../../src/modules/shipments/shipments.service.js#L2044-L2075), [tests/shipments.scanner-result.slice-4.test.js](../../tests/shipments.scanner-result.slice-4.test.js).

### Detail `next_action` cascade

`resolveShipmentNextAction` cascade order: `pickup → receive_from_account
→ report_handover → report_delivered (Path A then Path B disjunctively)
→ transfer_to_account → transfer_to_partner → transfer_to_location →
dispatch_to_driver → confirm_delivery → confirm_collection`. Only one
descriptor emitted; standing precondition at the top. Anchor:
[shipments.service.js:2205-2336](../../src/modules/shipments/shipments.service.js#L2205-L2336).

### Portal action-button rendering

Thin renderer; reads `endpoint`/`method`/`label`/`requires` from the
backend descriptor. Two branches: `requires: []` → no-input button;
`driver_select` requires → split dropdown that submits
`{ driver_user_id }`. Inner Confirm button copy comes from
`nextAction.label` (Slice 2 — no longer pickup-specific). No frontend
eligibility logic, no `available_actions` matrix.

### Mobile scanner / detail boundary

`ScannerAction` is type `{ key: string, label: string, screen:
'confirm'|'form'|'scan_followup'|string, method: 'POST', endpoint:
string }`. Two distinct rules apply:

- `ScannerAction.key` is an arbitrary backend-supplied string (NOT a
  closed enum); the mobile client does not switch on its value.
- The exact allowlist applies to the action OBJECT FIELDS only
  (`endpoint`, `key`, `label`, `method`, `screen`). Extra or legacy
  fields (e.g., `type`, `confirmation`, `confirmation_type`) invalidate
  the descriptor.
- Unknown `screen` values render an explicit safe unsupported state
  rather than silently submitting; this is the only branching the
  mobile client performs on the descriptor.

Read-only shipment view uses the same `/shipments/:id/view` contract as
the portal.

## Drift And Duplication Map

| Doc                                                                                                              | Topic                                                 | Drift risk vs code/tests                                                                                                                                              | Build-time use before archival                                                                                                      |
| ---------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| [shipment-lifecycle-v3.md](shipment-lifecycle-v3.md)                                                             | conceptual lifecycle                                  | Low. Conceptual only; routing/actions delegate elsewhere.                                                                                                             | Use as source material; absorb verified concepts, then archive.                                                                     |
| [shipment-lifecycle-v3-projection-matrix.md](shipment-lifecycle-v3-projection-matrix.md)                         | projection rules                                      | Mostly aligned. Pickup-location auto-transition rule lives in code today; verify the matrix's wording covers BOTH the account-final-hop and location-holder branches. | Use as source material; absorb verified projection matrix content, then archive.                                                    |
| [shipment-lifecycle-v3-event-recording-contract.md](shipment-lifecycle-v3-event-recording-contract.md)           | event-recording rules                                 | Aligned with `recordShipmentEvent`/Phase 2A validators.                                                                                                               | Use as source material; absorb verified event-recording rules, then archive.                                                        |
| [shipment-lifecycle-v3-phase-2a-event-command-matrix.md](shipment-lifecycle-v3-phase-2a-event-command-matrix.md) | Phase 2A review checklist                             | Aligned, narrowly scoped.                                                                                                                                             | Archive historical after canonical doc review.                                                                                      |
| [shipment-lifecycle-v3-phase-2a-event-command-plan.md](shipment-lifecycle-v3-phase-2a-event-command-plan.md)     | Phase 2A scope                                        | Implementation-complete.                                                                                                                                              | Archive historical after canonical doc review.                                                                                      |
| [shipment-lifecycle-v3-implementation-plan.md](shipment-lifecycle-v3-implementation-plan.md)                     | v3 migration strategy                                 | Engineer-facing, partly historical (refers to retiring `planned_account_id` etc.).                                                                                    | Archive historical after canonical doc review.                                                                                      |
| [shipment-routing-plan.md](shipment-routing-plan.md)                                                             | routing + outcome report                              | Current truth (Slice 3 update lands here).                                                                                                                            | Use as source material; absorb verified routing matrix/content, then archive.                                                       |
| [shipment-actions-button-plan.md](shipment-actions-button-plan.md)                                               | next_action contract + cascade                        | Current truth (Slice 3 split into Path A/Path B).                                                                                                                     | Use as source material; absorb verified cascade and per-action content, then archive.                                               |
| [shipment-view-architecture.md](shipment-view-architecture.md)                                                   | detail-view visibility                                | Aligned with controller.                                                                                                                                              | Use as source material; absorb verified visibility table, then archive.                                                             |
| [shipment-v3-current-response-shapes.md](shipment-v3-current-response-shapes.md)                                 | response shapes                                       | Snapshot doc, marked likely-to-drift.                                                                                                                                 | Archive historical; do NOT absorb verbatim. The canonical doc should derive shapes from code/test fixtures, not from this snapshot. |
| [shipment-routechain-builder-prompts.md](shipment-routechain-builder-prompts.md)                                 | route-chain builder                                   | Prompt/control. References a deleted `audit-for-routechain.md` (broken cross-link).                                                                                   | Mark historical/prompt; do not absorb.                                                                                              |
| [own-network-terminal-actions-plan.md](own-network-terminal-actions-plan.md)                                     | own-network slices                                    | Marked superseded.                                                                                                                                                    | Archive historical; rewrite current own-network behavior from code/tests instead of absorbing the superseded plan.                  |
| [regular-partner-360-completion-plan.md](regular-partner-360-completion-plan.md)                                 | regular partner flow                                  | Current truth post-Slice-3.                                                                                                                                           | Use as source material; absorb verified regular-partner sections, then archive.                                                     |
| [regular-partner-360-phase-0-audit.md](regular-partner-360-phase-0-audit.md)                                     | pre-Slice-1 baseline                                  | Audit baseline; top-of-file callout points readers to merged contract.                                                                                                | Mark audit baseline; do not absorb the matrix verbatim into canonical doc.                                                          |
| [report-delivered-action-plan.md](report-delivered-action-plan.md)                                               | Path A escape hatch + multi-hop fix + receive cleanup | Aligned with `report_delivered`/`report_handover`/`receive_from_account` Path A. Slice 1 added a Path B that this doc predates and does not cover.                    | Use as source material; absorb verified Path A content and add current Path B from code/tests, then archive.                        |
| [slice-1-own-network-action-prompt.md](slice-1-own-network-action-prompt.md) / slice-2 / slice-3                 | own-network builder prompts                           | Implementation-complete.                                                                                                                                              | Mark historical/prompt.                                                                                                             |
| [audit-logistic-happy-path.md](audit-logistic-happy-path.md)                                                     | own-network pre-impl audit                            | Marked superseded.                                                                                                                                                    | Mark audit baseline.                                                                                                                |
| [shipment-lifecycle-implementation-plan.md](shipment-lifecycle-implementation-plan.md)                           | V1 plan                                               | Historical (collection rename pre-v3).                                                                                                                                | Mark historical.                                                                                                                    |
| [shipment-lifecycle-phase-1-acceptance-checklist.md](shipment-lifecycle-phase-1-acceptance-checklist.md)         | V1 checklist + v3 supplement                          | Dual-mode doc; risk of misreading the V1 section as current.                                                                                                          | Mark audit baseline; canonical doc should not absorb the V1 portion.                                                                |
| [shipment-v1.md](shipment-v1.md)                                                                                 | V1 model                                              | Historical.                                                                                                                                                           | Mark historical.                                                                                                                    |
| [smart-timeline-plan.md](smart-timeline-plan.md)                                                                 | future timeline                                       | Planning-stage; not implemented.                                                                                                                                      | Forward-pointer only.                                                                                                               |

Cross-link risk: `shipment-routechain-builder-prompts.md` references
`audit-for-routechain.md`, which was deleted after Phase 4 of route-chain
work. The canonical doc should not propagate that link.

V1↔v3 dual-mode risk: `shipment-lifecycle-phase-1-acceptance-checklist.md`
and `shipment-lifecycle-implementation-plan.md` keep V1 prose alongside
v3 supplements. Readers who skim only the V1 sections may
misinterpret current behavior.

## Recommended Canonical Document Structure

`shanoo-api/docs/architecture/shipment-lifecycle-architecture.md` should
be organized for **fast lookup, not narrative**. Proposed table of
contents:

```
1. Purpose and Scope
   1.1 What this doc owns (current truth)
   1.2 What it links to (planning, audit, prompts)
   1.3 How to update (require code/test anchor)

2. Vocabulary
   2.1 Statuses
   2.2 Event types
   2.3 Confirmation states
   2.4 Holder types
   2.5 Route-chain hop statuses
   2.6 Backend product constants (e.g. SHIPMENT_ROUTE_CHAIN_MAX_HOPS)

3. Data Shape
   3.1 Shipment record (top-level fields)
   3.2 shipment_events row
   3.3 route_chain.hops invariants

4. Authority Model
   4.1 Standing (origin / current / non-cancelled hop)
   4.2 Current control (current_account_id only)
   4.3 partner_id is not standing
   4.4 Roles (admin / operations / driver) and what each gates

5. Event → Projection Matrix
   5.1 created
   5.2 picked_up
   5.3 transferred (incl. PRESERVE_ON_TRANSFERRED + pickup_location auto-transitions)
   5.4 out_for_delivery
   5.5 delivered
   5.6 Confirmation-state filter (only reported/confirmed advance)

6. Confirmation State Derivation

7. Routing Modes
   7.1 Own-network (no hops, no partner_id)
   7.2 Account-backed network partner (route_chain hops)
   7.3 Multi-hop network partner
   7.4 Regular/off-platform partner (partner_id, no hops)
   7.5 Linked-partner traceability (coexistence rule)

8. Lifecycle Flows (one subsection per flow family)
   8.1 Customer / account create
   8.2 Own-network to_address
   8.3 Own-network pickup_location
   8.4 Account-backed single-hop handoff
   8.5 Account-backed multi-hop handoff
   8.6 Prior-custodian report_handover (stuck receiver, multi-hop)
   8.7 Prior-custodian report_delivered Path A (final-only)
   8.8 Regular partner handoff (transfer_to_partner)
   8.9 Regular partner outcome report (report_delivered Path B)
   8.10 dispatch_to_driver
   8.11 transfer_to_location (own-location custody)
   8.12 confirm_delivery
   8.13 confirm_collection
   Each subsection: actors, eligibility, request body, recorded event,
   projection result, post-state.

9. API Surface
   9.1 Action endpoints (one row per route)
   9.2 POST /shipments/:id/events (operator-admin recording surface)
   9.3 GET /shipments/:id/view (next_action emission)
   9.4 GET /shipments/by-tracking/:tracking_id/scanner-result

10. next_action Cascade (single emission)
    10.1 Cascade order
    10.2 Per-action eligibility predicate
    10.3 Disjoint Path A / Path B for report_delivered
    10.4 Role-aware and delivery_type-aware labels

11. Portal Action Card Contract
    11.1 Thin renderer rule
    11.2 No-input branch
    11.3 driver_select branch
    11.4 Error / refetch behavior

12. Scanner Contract
    12.1 Status-disjoint dispatch
    12.2 Driver-only scope
    12.3 Read-only fallthrough states

13. Pickup-Location Subsystem
    13.1 Auto-transition triggers (account-final-hop, location-holder)
    13.2 Display label "Ready for Collection"
    13.3 Closing actions (confirm_collection, report_delivered)

14. Reserved / Deferred
    14.1 confirm_delivery driver lenient catch-up
    14.2 deliver / receive-side proof
    14.3 corrections, disputes, returns, cancellations
    14.4 confirm_collection driver branch

15. Compatibility Boundaries
    15.1 No new event types without code change
    15.2 No new endpoint without explicit slice
    15.3 No available_actions matrix
    15.4 No partner standing leakage

16. Historical Notes
    Minimal links to old lifecycle plans/audits/prompts, marked
    historical and not required for current behavior.

17. Change Log
    Append-only; reference slice + commit/PR.
```

## Required Matrices

The canonical doc should carry every matrix below. Proposed columns:

### Event → Projection

`event_type | confirmation_state | shipment context | current_status | current_holder | current_account_id | route_chain mutation | last_event_at | notes`

### Shipment Shape → Holder/Status/Current Account

`shape (own-network / account-route / multi-hop / regular partner / pickup_location) | required fields | post-create holder | post-create status | post-create current_account_id`

### Actor/Role → Eligible next_action

`status | shape | actor role | acted-account is current controller? | acted-account has accepted-custody history? | active route receiver? | next_action.key | label | requires | endpoint`

### Route Type → Lifecycle Path

`route type | created | pickup | mid-route handoffs | terminal action | event sequence | final status | invariants on route_chain/current_account_id/partner_id`

### API Action → Event Recorded → Projection Result

`action endpoint | role gate | request body | recorded event_type | from_holder | to_holder | confirmation_state derivation | route_chain effect | current_account_id effect | partner_id effect | next_action after`

### Scanner State → Action Envelope vs shipment_view

`current_status | shape | active membership role | current_holder.user_id matches auth user? | resolveScannerAction returns | envelope`

### Portal Action Surface → Payload/Refetch Behavior

`next_action.key | requires shape | rendered control | submitted body | success behavior | error behavior`

## Assertion Verification Model

Every claim in the canonical doc should carry a typed anchor. Recommended
assertion categories and example rows:

| Type                        | Description                                             | Example row                                                                                                                                                                                                                       |
| --------------------------- | ------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `code`                      | Direct file:line in production code                     | "Status `delivered` always derives `'reported'` — [shipments.service.js:4498-4404](../../src/modules/shipments/shipments.service.js#L4498)"                                                                                       |
| `test`                      | A test that pins the behavior                           | "Path B regular partner outcome report records partner→recipient delivered — [tests/shipments.actions.report-delivered.service.test.js](../../tests/shipments.actions.report-delivered.service.test.js) (Slice 1 describe block)" |
| `doc`                       | Cross-reference to another canonical or active doc      | "Routing modes — [shipment-routing-plan.md](shipment-routing-plan.md)"                                                                                                                                                            |
| `manual-smoke`              | Required before a claim is final                        | "Regular partner pickup_location end-to-end — manual run pending"                                                                                                                                                                 |
| `unknown / needs follow-up` | Code or doc gap; canonical doc must not assert silently | "Behavior of `delivery_failed` event — projection skips silently; no test, no doc"                                                                                                                                                |

The canonical doc's per-claim layout should look like:

```
- Claim: <one-line current truth>
  - Code: <path#Lstart-Lend> [or n/a]
  - Test: <path::describe::it> [or n/a]
  - Doc:  <linked active doc> [or n/a]
  - Manual smoke: <required? ran? evidence>
```

Claims that have no `code` or `test` anchor MUST be flagged as
`unknown / needs follow-up`, never asserted as truth.

### Anchor Stability Guidance (line-anchor drift)

Line numbers drift the moment any code edit lands. Treat them as
informational, not load-bearing.

- **Prefer stable identifiers.** Anchor canonical-doc claims to function
  names, type names, exported constants, or test `describe`/`it` titles
  whenever possible. These survive refactors and bulk edits.
- **Use line ranges sparingly.** Line numbers are appropriate only for
  small stable constants (e.g., `SHIPMENT_STATUSES` enum at the top of
  `shipment_lifecycle.constants.js`) or when pointing at a precise
  multi-line clause that is unique inside the file. Any other use
  should fall back to a function/type/test anchor.
- **Treat every line anchor as drift-prone.** Reviewers updating the
  canonical doc should re-verify each line anchor against current code
  before relying on it. A failing line anchor must be corrected by
  re-finding the symbol, not by removing the claim.
- **Compound anchors are fine.** A claim may carry both a function
  anchor (stable) and a line anchor (precise) — e.g., `projectShipment`
  in `shipment_events.projection.js` (currently around lines 65–106).
  The canonical doc reader resolves the function name first; line
  numbers are a hint.

## Target End-State For Existing Lifecycle Docs

The desired end-state — once `shipment-lifecycle-architecture.md` is
written and reviewed — is **explicitly different** from a "reference
hub" doc that depends on its predecessors:

- The canonical `shipment-lifecycle-architecture.md` becomes
  **self-contained current truth** for shipment lifecycle behavior.
  Every current-truth claim lives directly in the canonical doc, not in
  a referenced predecessor.
- A reader **does not need any old lifecycle plan, audit, or prompt**
  to understand current shipment lifecycle behavior. Reading the
  canonical doc plus the code is sufficient.
- Existing lifecycle docs are **source material during construction**,
  not permanent required references. The canonical doc may quote or
  paraphrase them, but only after re-verifying against current code and
  tests.
- After the canonical doc has been built and reviewed, lifecycle-
  specific old docs **move to `docs/architecture/archived/`** in a
  later cleanup slice. The `archived/` directory does not exist today
  and must not be created in this slice.
- **No deletion** at any point — only archive. Historical evidence is
  preserved.
- Non-lifecycle adjacent docs (auth, capability, contacts, partners,
  conventions) and active future-roadmap docs (smart timeline) stay
  where they are; they are not lifecycle predecessors.
- **This audit slice does NOT archive anything** and does not create
  the canonical doc. The disposition labels below describe what should
  happen _after_ the canonical doc lands and passes review, not
  immediately.

## Existing Docs Disposition

Disposition labels (defined for the eventual cleanup slice):

- `absorb, then archive` — content should be re-verified, distilled
  into the canonical doc, then the original moves to `archived/` after
  the canonical doc passes review.
- `archive historical` — V1 / migration / superseded plan; content is
  not absorbed (the canonical doc rewrites the relevant material from
  current code), original moves to `archived/`.
- `archive prompt/control` — builder/reviewer prompt; never current
  truth, original moves to `archived/`.
- `archive audit baseline` — pre-implementation snapshot or post-impl
  audit baseline; original moves to `archived/`.
- `keep active adjacent reference` — non-lifecycle foundation doc
  (auth/contacts/partners/conventions/etc.); the canonical lifecycle
  doc may link to it as a peer reference but does not depend on it for
  lifecycle truth. Stays in `docs/architecture/`.
- `keep active future roadmap` — planning-stage doc for not-yet-
  implemented work (e.g., smart timeline); stays in
  `docs/architecture/` as a forward-pointer; the canonical lifecycle
  doc treats it as out-of-scope future material.

| Doc                                                                                                                       | Disposition                                                                                              |
| ------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------- |
| [shipment-lifecycle-v3.md](shipment-lifecycle-v3.md)                                                                      | absorb, then archive                                                                                     |
| [shipment-lifecycle-v3-projection-matrix.md](shipment-lifecycle-v3-projection-matrix.md)                                  | absorb, then archive (verify both pickup-location auto-transition branches against code first)           |
| [shipment-lifecycle-v3-event-recording-contract.md](shipment-lifecycle-v3-event-recording-contract.md)                    | absorb, then archive                                                                                     |
| [shipment-lifecycle-v3-phase-2a-event-command-matrix.md](shipment-lifecycle-v3-phase-2a-event-command-matrix.md)          | archive historical                                                                                       |
| [shipment-lifecycle-v3-phase-2a-event-command-plan.md](shipment-lifecycle-v3-phase-2a-event-command-plan.md)              | archive historical                                                                                       |
| [shipment-lifecycle-v3-implementation-plan.md](shipment-lifecycle-v3-implementation-plan.md)                              | archive historical                                                                                       |
| [shipment-lifecycle-v3-phase-1-builder-prompt.md](shipment-lifecycle-v3-phase-1-builder-prompt.md)                        | archive prompt/control                                                                                   |
| [shipment-routing-plan.md](shipment-routing-plan.md)                                                                      | absorb, then archive                                                                                     |
| [shipment-actions-button-plan.md](shipment-actions-button-plan.md)                                                        | absorb, then archive                                                                                     |
| [shipment-view-architecture.md](shipment-view-architecture.md)                                                            | absorb, then archive (visibility table only)                                                             |
| [shipment-v3-current-response-shapes.md](shipment-v3-current-response-shapes.md)                                          | archive historical (do NOT absorb verbatim — canonical doc derives shapes from code/test fixtures)       |
| [shipment-routechain-builder-prompts.md](shipment-routechain-builder-prompts.md)                                          | archive prompt/control (broken cross-link to deleted audit doc — leave alone, do not propagate)          |
| [own-network-terminal-actions-plan.md](own-network-terminal-actions-plan.md)                                              | archive historical (rewrite current own-network behavior from code/tests, not from this superseded plan) |
| [regular-partner-360-completion-plan.md](regular-partner-360-completion-plan.md)                                          | absorb, then archive                                                                                     |
| [regular-partner-360-phase-0-audit.md](regular-partner-360-phase-0-audit.md)                                              | archive audit baseline                                                                                   |
| [report-delivered-action-plan.md](report-delivered-action-plan.md)                                                        | absorb, then archive (canonical doc must augment with Slice 1 Path B)                                    |
| [slice-1-own-network-action-prompt.md](slice-1-own-network-action-prompt.md)                                              | archive prompt/control                                                                                   |
| [slice-2-own-network-collection-prompt.md](slice-2-own-network-collection-prompt.md)                                      | archive prompt/control                                                                                   |
| [slice-3-own-location-custody-prompt.md](slice-3-own-location-custody-prompt.md)                                          | archive prompt/control                                                                                   |
| [audit-logistic-happy-path.md](audit-logistic-happy-path.md)                                                              | archive audit baseline                                                                                   |
| [shipment-lifecycle-implementation-plan.md](shipment-lifecycle-implementation-plan.md)                                    | archive historical                                                                                       |
| [shipment-lifecycle-phase-1-acceptance-checklist.md](shipment-lifecycle-phase-1-acceptance-checklist.md)                  | archive audit baseline                                                                                   |
| [shipment-v1.md](shipment-v1.md)                                                                                          | archive historical                                                                                       |
| [smart-timeline-plan.md](smart-timeline-plan.md)                                                                          | keep active future roadmap                                                                               |
| [partners.md](partners.md)                                                                                                | keep active adjacent reference                                                                           |
| [conventions.md](conventions.md)                                                                                          | keep active adjacent reference                                                                           |
| [identity.md](identity.md) / [auth.md](auth.md) / [contacts.md](contacts.md) / [capability-model.md](capability-model.md) | keep active adjacent reference                                                                           |

This audit slice recommends only **labels**. No deletions, archives, or
rewrites of any of the docs above are performed here. The actual move
to `archived/` happens in a later cleanup slice **after** the canonical
doc is written and reviewed.

## Gaps And Unknowns

Real gaps where code/tests/docs are unclear or contradict each other,
or where a manual-smoke run is the only proof:

1. **Pickup-location auto-transition rule wording.** Code at
   [shipment_events.projection.js:243-279](../../src/modules/shipments/shipment_events.projection.js#L243-L279) implements both an account-final-hop branch
   and a location-holder branch. Verify
   `shipment-lifecycle-v3-projection-matrix.md` covers BOTH; if it only
   covers one, that is doc drift the canonical doc must reconcile.
2. **`delivery_attempted`, `delivery_failed`, `return_started`,
   `returned`, `corrected`, `disputed` events** are in the
   `SHIPMENT_EVENT_TYPES` enum but `projectShipment`'s `HANDLERS` map
   only includes the five happy-path types. Behavior for these event
   types is "skip silently — projection unchanged." The canonical doc
   must mark this explicitly under § Reserved / Deferred — currently no
   doc does.
3. **`current_account_id` default at create time.** Schema allows
   `default: null`. Create-time service decides the default. Code is
   the truth; verify whether `shipment-routing-plan.md` and
   `shipment-v3-current-response-shapes.md` both quote the same default
   rule (logistics-self-handling defaults to creator) or contradict.
4. **Linked-partner coexistence and Path B.**
   `isRegularPartnerOutcomeReportEligible` requires `route_chain.hops.length === 0`
   ([shipments.service.js:2570-2574](../../src/modules/shipments/shipments.service.js#L2570-L2574)). Linked-partner traceability that
   keeps a hop alongside `partner_id` therefore blocks Path B even
   when the partner reference is just for traceability. The
   canonical doc must call out this asymmetry (transfer_to_partner and
   the outcome report both use `hops.length === 0`).
5. **`confirm_collection` driver branch.** Currently admin/ops only
   ([shipments.service.js:3023-3033](../../src/modules/shipments/shipments.service.js#L3023-L3033)). A future driver branch would change scanner
   scope; canonical doc should note as Reserved / Deferred.
6. **Operator `POST /shipments/:id/events`** is still the operator-admin
   event recording surface ([shipments.routes.js:118-127](../../src/modules/shipments/shipments.routes.js#L118-L127)).
   The canonical doc must explicitly document this is NOT a
   client-facing action endpoint.
7. **Manual smoke** for the regular partner round-trip (create →
   pickup → handoff → outcome → delivered, both `to_address` and
   `pickup_location`) has not been run end-to-end in any committed
   evidence; coverage is via unit + integration tests only.
8. **Cross-link to deleted `audit-for-routechain.md`** in
   `shipment-routechain-builder-prompts.md`. Canonical doc should not
   propagate.

## Build the canonical doc in slices

The canonical `shipment-lifecycle-architecture.md` must NOT be written
in one giant pass. One pass produces a wall of prose where mistakes
compound and the reviewer can no longer fit the change in their head.
Build it in narrow slices, each with its own builder → reviewer → fix
→ verification loop.

Proposed slice sequence (each slice is a separate prompt, separate
review, and separate verify):

1. **Slice 1 — skeleton + vocabulary + data model + authority model.**
   Establish the table of contents, the vocabulary section, the data
   shape section, and the authority model (standing / current control
   / role gates). No flows yet.
2. **Slice 2 — event/projection matrices.** Add the event → projection
   matrix and confirmation-state derivation, including
   `PRESERVE_ON_TRANSFERRED`, both pickup-location auto-transition
   branches, and the `ADVANCING_CONFIRMATION_STATES` filter.
3. **Slice 3 — route modes and lifecycle flows.** Add the route-mode
   matrix and one subsection per lifecycle flow family (own-network
   to_address / pickup_location, account-backed single/multi-hop,
   prior-custodian `report_handover` / `report_delivered` Path A,
   regular partner handoff and outcome report Path B,
   `dispatch_to_driver`, `transfer_to_location`, `confirm_delivery`,
   `confirm_collection`).
4. **Slice 4 — action endpoints + `next_action` cascade.** Add the API
   action surface and the cascade with eligibility predicates per
   action. Pin the disjoint Path A / Path B `report_delivered` rule.
5. **Slice 5 — portal + mobile scanner contracts.** Add the portal
   action card contract (thin renderer; no-input vs `driver_select`
   branches) and the mobile scanner contract (status-disjoint
   dispatch; `ScannerAction.key` arbitrary; exact-key allowlist on
   object fields; unknown `screen` is safe state).
6. **Slice 6 — cross-reference / disposition sweep + final
   verification.** Replace any historical cross-links with explicit
   "(historical)" markers, run the verification grep set, and (only
   in this slice) move lifecycle docs marked `archive *` to
   `docs/architecture/archived/`. No deletions.

Each slice MUST go through builder → reviewer → fix → verification.
Skipping the loop is how mistakes hide in a long doc.

## Verification Run

Commands run during the audit/fix pass and their result. Re-run after
any future edit to this audit doc.

| #   | Command                                                                                                                  | Result                                                                                                                                                                            |
| --- | ------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | `git status --short --branch`                                                                                            | **PASS** — `## feature/shipment-lifecycle-architecture-audit`; only the audit file untracked.                                                                                     |
| 2   | `test -f docs/architecture/shipment-lifecycle-architecture-structure-audit.md`                                           | **PASS** — file present.                                                                                                                                                          |
| 3   | `grep -n "src/modules/shipments" docs/architecture/shipment-lifecycle-architecture-structure-audit.md \| head -20`       | **Informational** — every match is the corrected `../../src/modules/shipments` form (the substring appears inside the corrected paths). No uncorrected link to that path remains. |
| 4   | `grep -n "../../src/modules/shipments" docs/architecture/shipment-lifecycle-architecture-structure-audit.md \| head -20` | **PASS** — 29 matches; relative links resolve correctly from `docs/architecture/`.                                                                                                |
| 5   | `grep -n "ScannerAction.key" docs/architecture/shipment-lifecycle-architecture-structure-audit.md`                       | **PASS** — 3 matches: source-inventory bullet, mobile-boundary section, and Slice 5 prompt outline; all describe `ScannerAction.key` as an arbitrary backend string.              |
| 6   | `grep -n "Current Truth Map is a draft" docs/architecture/shipment-lifecycle-architecture-structure-audit.md`            | **PASS** — 1 match in the draft-map warning.                                                                                                                                      |
| 7   | `grep -n "Build the canonical doc in slices" docs/architecture/shipment-lifecycle-architecture-structure-audit.md`       | **PASS** — 1 match (the slicing-recommendation section heading).                                                                                                                  |
| 8   | `git diff --check`                                                                                                       | **PASS** — exit 0; no whitespace issues.                                                                                                                                          |

Read-only checks performed against sibling repositories:

| Repo          | Command                       | Result                                        |
| ------------- | ----------------------------- | --------------------------------------------- |
| shanoo-portal | `git status --short --branch` | **PASS** — `## main...origin/main`; no edits. |
| shanoo-mobile | `git status --short --branch` | **PASS** — `## main...origin/main`; no edits. |

No application code, tests, or other docs were modified.

## Recommended Next Prompt

Below is a surgical builder-prompt outline for **Slice 1** of the
canonical doc. Do NOT execute it yet, and do NOT pre-write later
slices into the same prompt — every slice has its own builder →
reviewer → fix → verification cycle (see § Build the canonical doc in
slices).

```
You are starting Slice 1 of shanoo-api/docs/architecture/shipment-lifecycle-architecture.md.

Goal:
Create the canonical doc with skeleton (table of contents from the
structure audit § Recommended Canonical Document Structure), vocabulary
section, data shape section, and authority model section. No flows,
no matrices, no action surface yet — those land in later slices.

Self-contained end-state rule:
- The canonical doc is the SINGLE source of truth for current shipment
  lifecycle behavior. Every current-truth claim must live directly in
  the canonical doc.
- Treat existing lifecycle plans/audits/prompts as SOURCE MATERIAL,
  not as required references. The reader of the canonical doc must
  not be expected to read any other lifecycle doc to understand
  current behavior.
- Cross-links to old lifecycle docs should be MINIMAL and explicitly
  marked as historical (e.g., "for the original Slice 1 plan see
  X (historical)"). Do not depend on those docs for current truth.
- Final cleanup — moving the lifecycle docs marked `archive *` in
  the structure audit into `docs/architecture/archived/` — happens
  in a later slice (Slice 6), NOT this slice.

Source order (authoritative, in priority):
1. Live code under shanoo-api/src/modules/shipments/.
2. Live tests under shanoo-api/tests/.
3. The structure audit at
   shanoo-api/docs/architecture/shipment-lifecycle-architecture-structure-audit.md.
4. Existing lifecycle docs as source material only — verify every
   claim against code/tests before quoting or paraphrasing. The audit
   doc's "Docs (classified)" + "Existing Docs Disposition" tables
   identify which docs are candidate sources to absorb.

Hard rules:
- Every claim must have a code or test anchor (or be flagged
  unknown / needs follow-up).
- Prefer function/type/test name anchors over line numbers (line
  anchors drift; see structure audit § Anchor Stability Guidance).
- Do not invent simplified rules where code has exceptions
  (e.g. PRESERVE_ON_TRANSFERRED, pickup-location auto-transition's
  two paths, report_delivered's Path A/B disjunction).
- Do not collapse account-backed and regular partner flows.
- Do not imply partner_id grants standing or that
  current_account_id moves to the partner.
- Avoid "terminal report" / "final report" wording for the regular
  partner outcome report. Use "regular partner outcome report".
- Do not edit or archive any existing doc in this slice.

Out of scope (this slice):
- Event/projection matrices (Slice 2).
- Route modes and lifecycle flows (Slice 3).
- Action endpoints and next_action cascade (Slice 4).
- Portal + mobile contracts (Slice 5).
- Disposition sweep and archival (Slice 6).
- Implementing or testing application behavior.
- Manual smoke automation.
- Any change to portal/mobile code.

Verification (for this slice):
- grep canonical doc for "terminal report" / "final report" → must
  be empty.
- grep canonical doc for "available_actions" → must be empty in any
  prescriptive sentence.
- For every claim row: confirm the code/test anchor symbol resolves
  (function/type/test name first, line number only as hint).
- The structure audit's verification grep set must still pass.
- API and portal test suites listed in this audit must still pass.
```
