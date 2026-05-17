# Shipment `ready_for_collection` Status Rename Audit (Stage B)

- **Type:** read-only implementation audit. No runtime/test/package changes. One doc artifact only.
- **Date:** 2026-05-17.
- **cwd:** `/Users/Faris/shanoo/shanoo-api`.
- **Branch / worktree:** `main`, **clean** (no dirty, staged, or untracked files). Audited on clean `main`, not a Stage A working tree.
- **Stage A baseline:** **present and committed on `main`** (`419b409 feat: use awaiting pickup as first-mile shipment status`). `createShipment` persists `awaiting_pickup` and `isAwaitingPickupStatus` is the single pickup-status predicate. This audit covers Stage B (last-mile `ready_for_pickup` → `ready_for_collection`) layered on Stage-A-inclusive `main`.
- **Authority:** current code/tests are authoritative; docs are planning inputs. Disagreements with docs are called out in §10.
- **Laws in scope:** Universal Runtime Hygiene (no shims, no hidden fallback, no duplicate vocabulary, no responsibility drift) and Translation Ownership (this touches backend-owned status/timeline/workspace labels and client-visible status vocabulary).

---

## 0. Findings First

1. **`ready_for_pickup` is a single persisted status with a misleading name.** It is written only by the projection's two collection-location auto-transition branches, read by exactly three eligibility predicates and the workspace/timeline read models, and is universally displayed as **"Ready for Collection"**. The persisted token contradicts every user-facing surface (Hygiene Law 1 / Law 6).
2. **`ready_for_collection` already exists — as display-only vocabulary** (timeline milestone key + workspace queue-state key + their message keys). The Stage B rename collides with this existing vocabulary; the dedup decision is mandatory (Hygiene Law 9), but the status, timeline-milestone, and workspace-queue-state are three legitimately distinct concepts and should remain three distinct message keys.
3. **No deterministic-recompute migration path exists in code.** `projectShipment` is pure/deterministic, but there is no bulk replay runner, and a shipment parked at `ready_for_pickup` awaiting `confirm_collection` emits no further event — so "recompute on next event" would strand existing rows exactly like the Stage A `created` problem. A bounded one-shot migration script (the Stage A pattern, already proven) is the supported mechanism.
4. **Portal is hard-coupled and must ship in the same release window.** `shipment-ui.ts` sends `ready_for_pickup` as a backend `current_status` filter value; after the rename, `listShipmentsValidation` (validates against `SHIPMENT_STATUSES`) will 400 that filter. Portal also carries a frontend-owned status-label catalogue that already mislabels this status "Ready for Pickup" (pre-existing Translation Ownership drift).
5. **Mobile requires no token change** — grep confirms zero `ready_for_pickup`/`ready_for_collection` references; mobile consumes `current_status` only as a generic `{key,label}` DisplayValue.

---

## 1. Current Truth Map

### 1a. Where `ready_for_pickup` is defined
- `src/modules/shipments/lifecycle/shipments.lifecycle.constants.js:28` — member of frozen `SHIPMENT_STATUSES`.
- `src/modules/shipments/shipments.model.js:439-441` — `current_status` Mongoose `enum: SHIPMENT_STATUSES` (no separate literal; inherits from the constant).
- `src/modules/shipments/shipments.validation.js:332-340` — `listShipmentsValidation` `current_status` query filter validates each comma part against `SHIPMENT_STATUSES` (so `ready_for_pickup` is currently an accepted client filter value).

### 1b. Where it is written (the only producers)
- `src/modules/shipments/events/shipments.events.projection.js:252` — `applyTransferred`, collection-location **final account-hop** branch: `nextStatus = 'ready_for_pickup'`.
- `src/modules/shipments/events/shipments.events.projection.js:280` — `applyTransferred`, collection-location **location-holder** branch (`to_holder.location_id === shipment.collection_location_id`): `nextStatus = 'ready_for_pickup'`.
- No other writer. `createShipment` does not write it; no action handler sets it directly.

### 1c. Where it is read for eligibility/actions
- `src/modules/shipments/lifecycle/shipments.service.lifecycle.eligibility.js:562` — `isConfirmCollectionEligible`: `if (shipment.current_status !== 'ready_for_pickup') return false;` (the terminal `confirm_collection` gate).
- `src/modules/shipments/lifecycle/shipments.service.lifecycle.eligibility.js:189` — `RECEIVE_PATH_A_STATUSES = new Set(['in_transit','delivered','ready_for_pickup'])` (gates `receive_from_account` Path A; comment anchors `:180`, `:187`).
- `src/modules/shipments/lifecycle/shipments.service.lifecycle.eligibility.js:233` — `REPORT_DELIVERED_ELIGIBLE_STATUSES = new Set(['in_transit','ready_for_pickup'])` (gates `report_delivered` Path A; comment anchors `:230`, `:237`).
- Read for workspace bucketing: `src/modules/shipments/workspace/shipments.workspace.logistics.js:162` (`classifyBucket` → `BUCKET.LAST_MILE`) and `:181` (`resolveQueueStateKey` → `QUEUE_STATE.READY_FOR_COLLECTION` when not `out_for_delivery`).
- Read for timeline state: `src/modules/shipments/shipments.service.timeline.js:16` (`PROJECTION_PICKED_UP_REACHED` set includes it) and `:32` (`PROJECTION_READY_FOR_COLLECTION_REACHED = new Set(['ready_for_pickup'])`, consumed at `:222` by `evidenceReadyForCollection`).
- `src/modules/shipments/lifecycle/shipments.service.lifecycle.actions.js:1675,1684,1729,1749` — **comments only** (describe the OFD-vs-`ready_for_pickup` cascade disjointness and the auto-transition holder note); no runtime branch on the literal here. Comments must be reworded for accuracy but carry no behavior.
- `src/modules/shipments/route_chain/shipments.route_chain.custody.js:709` — **comment only**.

### 1d. Where `ready_for_pickup` is transformed into `ready_for_collection` display vocabulary
Three independent display surfaces all render the persisted `ready_for_pickup` as "Ready for Collection":
- **Status DisplayValue:** `src/modules/shipments/shipments.controller.js:764` `SHIPMENT_STATUS_KEYS.ready_for_pickup → { key:'shipment.status.ready_for_pickup', messageKey: statusReadyForPickup }`; also `:1000` `PACKAGE_STATUS_KEYS.ready_for_pickup → statusReadyForPickup`. Message key `messageKeys.shared.json:372` `statusReadyForPickup: 'shipment.status.ready_for_pickup'`; labels `responseMessages.js:461` EN `'Ready for Collection'`, `:21` AR `'جاهز للاستلام'`.
- **Timeline milestone:** `shipments.service.timeline.js:400` pushes `{ key:'ready_for_collection', messageKey: timelineReadyForCollection }`; `:422` `case 'ready_for_collection'` → `evidenceReadyForCollection`. Message key `messageKeys.shared.json:396` `timelineReadyForCollection: 'shipment.timeline.ready_for_collection'`; labels `responseMessages.js:530` EN `'Ready for Collection'`, `:93` AR `'جاهزة للاستلام'`.
- **Workspace queue state:** `shipments.workspace.logistics.js:64` `QUEUE_STATE.READY_FOR_COLLECTION = 'ready_for_collection'`; `:87` mapped to `stateReadyForCollection`. Message key `messageKeys.shared.json:440` `stateReadyForCollection: 'shipment.workspace.state.ready_for_collection'`; labels `responseMessages.js:520` EN `'Ready for Collection'`, `:83` AR `'جاهز للاستلام من الموقع'`.

### 1e. Where `ready_for_collection` exists today (display-only)
Only as the timeline milestone key (`timeline.js:400,422`) and the workspace queue-state key (`workspace.logistics.js:64,87,181`) plus their two message keys. **It is not in `SHIPMENT_STATUSES`, not in the model enum, never persisted, never an eligibility input.** Stage B promotes this token to the persisted status value.

---

## 2. Required Runtime Cutover

Exact files/functions that must change `ready_for_pickup` → `ready_for_collection` (persisted-status semantics):

1. `lifecycle/shipments.lifecycle.constants.js:28` — replace `'ready_for_pickup'` with `'ready_for_collection'` in `SHIPMENT_STATUSES`. **`ready_for_pickup` must be removed** from `SHIPMENT_STATUSES` (no alias retained — Hygiene Law 4/9; the prompt forbids an alias). This single change propagates to the model enum (`shipments.model.js:441`) and the list filter validator (`shipments.validation.js:340`) with no further edits there.
2. `events/shipments.events.projection.js:252` and `:280` — both `nextStatus = 'ready_for_pickup'` → `'ready_for_collection'`. Reword the surrounding comments (`:227`, `:232`, `:237`, `:263`) to describe the current token.
3. `lifecycle/shipments.service.lifecycle.eligibility.js:562` — `isConfirmCollectionEligible`: compare against `'ready_for_collection'`.
4. `lifecycle/shipments.service.lifecycle.eligibility.js:189` — `RECEIVE_PATH_A_STATUSES`: `'ready_for_pickup'` → `'ready_for_collection'` (and reword comments `:180`, `:187`).
5. `lifecycle/shipments.service.lifecycle.eligibility.js:233` — `REPORT_DELIVERED_ELIGIBLE_STATUSES`: `'ready_for_pickup'` → `'ready_for_collection'` (reword comment `:230`, `:237`).
6. `workspace/shipments.workspace.logistics.js:162` — `classifyBucket`: `status === 'ready_for_pickup'` → `'ready_for_collection'`. (`:64`, `:87`, `:181` already use the `ready_for_collection` display token and need no change — see §0.2.)
7. `shipments.service.timeline.js:16` — remove/replace `'ready_for_pickup'` in `PROJECTION_PICKED_UP_REACHED`; `:32` — `PROJECTION_READY_FOR_COLLECTION_REACHED` becomes `new Set(['ready_for_collection'])`. The milestone key/`evidenceReadyForCollection` (`:400`,`:422`) already use `ready_for_collection` and stay.
8. `shipments.controller.js:764` — `SHIPMENT_STATUS_KEYS`: rename the map key and DisplayValue `key` to `shipment.status.ready_for_collection` (see message-key decision below). `:1000` `PACKAGE_STATUS_KEYS` likewise.
9. `shipments.routes.js:614,701,712` — **Swagger/JSDoc comments only**; reword to `ready_for_collection` for accuracy (no runtime behavior).
10. `lifecycle/shipments.service.lifecycle.actions.js:1675,1684,1729,1749` and `route_chain/shipments.route_chain.custody.js:709` — **comments only**; reword for accuracy.

### Message-key decision (Translation Ownership Law 2, Hygiene Law 9)
- The status DisplayValue must become **`shipment.status.ready_for_collection`**. Rename the message key `statusReadyForPickup` → `statusReadyForCollection` in `src/config/messageKeys.shared.json:372` and rename its two label entries in `src/utils/responseMessages.js:21` (AR) and `:461` (EN), value `'shipment.status.ready_for_collection'`. **Rename, do not add a parallel key** (no duplicate vocabulary).
- **Do not reuse** `timelineReadyForCollection` or `stateReadyForCollection` for the status label. Status, timeline-milestone, and workspace-queue-state are three distinct backend-owned concepts that legitimately keep three keys even though all three currently render the English string "Ready for Collection". Collapsing them would couple unrelated surfaces (responsibility drift). This is a dedupe-by-concept, not dedupe-by-string, decision.
- Net message-key state after Stage B: `statusReadyForCollection` (`shipment.status.ready_for_collection`), `timelineReadyForCollection` (`shipment.timeline.ready_for_collection`), `stateReadyForCollection` (`shipment.workspace.state.ready_for_collection`) — all three retained, none aliased to `ready_for_pickup`.

---

## 3. Migration Decision

### Option A — Deterministic projection recompute
- **Feasibility (from code):** `projectShipment` (`events.projection.js:65`) is pure and deterministic and the comments (`:5`,`:141`,`:184-185`) assert recompute-safety. **But** recompute is only invoked per-event (post-event recompute in `lifecycle.events.js` / `shipments.repository.js:251`); there is **no bulk replay runner** over all shipments. A shipment sitting at `ready_for_pickup` awaiting `confirm_collection` produces no further event, so it would never be recomputed and would be stranded under runtime that only recognizes `ready_for_collection` (the same failure class Stage A's migration exists to fix).
- **Risk:** high if relied on passively (stranded terminal-stage shipments, broken `confirm_collection`/workspace/timeline for them). Building a bulk replay tool is itself a migration script with *more* surface than a targeted status update.
- **Test requirements:** would need a replay-equivalence suite proving recompute over historical events yields `ready_for_collection`.
- **Deployment:** still needs a runbook + per-environment execution.
- **Avoids runtime compatibility:** yes, but only if a bulk runner exists — which it does not.

### Option B — Bounded one-shot migration script (recommended)
- **Feasibility:** direct analog of the already-shipped, tested Stage A script `scripts/migrate-created-shipments-to-awaiting-pickup.js` (+ `tests/shipments.migrate-created-to-awaiting-pickup.test.js`). Filter `{ current_status: 'ready_for_pickup' }`, update `{ $set: { current_status: 'ready_for_collection' } }`, `{ timestamps: false }`. Idempotent; pure runner unit-testable with an injected model.
- **Risk:** low and bounded — single-field, single-value, exact-filter update; does not touch events, `created_at`, `updated_at`, `last_event_at`.
- **Test requirements:** dry-run does not write; execute updates only `{current_status:'ready_for_pickup'}` → set only `current_status:'ready_for_collection'`; fail-closed without confirmation; idempotent/no-match safe; never references `ready_for_pickup` in the update document.
- **Deployment:** dry-run / execute (with explicit confirm env) / verify, mirrored on the Stage A runbook + `pending-actions.md` mechanism.
- **Avoids runtime compatibility:** yes — migration + lockstep, zero runtime dual-read.

**Recommendation: Option B (bounded one-shot script).** Code evidence is decisive: no bulk replay entrypoint exists and terminal-stage `ready_for_pickup` rows emit no triggering event, so deterministic recompute cannot safely converge passively, and building a bulk replayer is a larger, riskier artifact than a targeted one-shot. The Stage A precedent is proven and tested.

---

## 4. No-Compatibility Strategy

- **Rejected:** any normal runtime path accepting both `ready_for_pickup` and `ready_for_collection` (e.g. `status === 'ready_for_pickup' || status === 'ready_for_collection'`, a `READY_FOR_COLLECTION_STATUSES` set containing both, or a default-to-new fallback). This is an explicit Hygiene Law 4 violation and is forbidden by the prompt. No `ready_for_pickup` alias may be retained in `SHIPMENT_STATUSES`.
- **Where a builder will be tempted to add a dual-read shim:**
  - `isConfirmCollectionEligible` (`eligibility.js:562`) — tempting to accept both so old rows still confirm. Forbidden; migration converts them instead.
  - `RECEIVE_PATH_A_STATUSES` / `REPORT_DELIVERED_ELIGIBLE_STATUSES` (`eligibility.js:189`,`:233`) — tempting to add `ready_for_pickup` "for safety". Forbidden.
  - `classifyBucket` / `PROJECTION_READY_FOR_COLLECTION_REACHED` — tempting to keep `ready_for_pickup` in the read-model sets so dashboards don't blank out pre-migration. Forbidden.
  - The migration script is the **only** place allowed to read the old `ready_for_pickup` token, and only to convert it.
- **How to avoid it:** ship the runtime cutover + the one-shot migration + the lockstep portal change in a single release window; run the migration per environment immediately after deploy (runbook), so no runtime ever needs to recognize the old token.

---

## 5. API Test Impact

These suites assert the persisted literal and will fail red after the cutover. They must be updated to assert `ready_for_collection` as the new persisted truth — **not weakened** (no `toMatchObject` loosening, no removal of status assertions):

| Suite | What it pins now | What it must prove after Stage B |
|---|---|---|
| `tests/shipments.lifecycle-constants.test.js:16` | `SHIPMENT_STATUSES` contains `ready_for_pickup` | `SHIPMENT_STATUSES` contains `ready_for_collection` and **not** `ready_for_pickup` |
| `tests/shipments.model.v3-contract.test.js` | model enum membership of `ready_for_pickup` | enum contains `ready_for_collection`, excludes `ready_for_pickup` |
| `tests/shipments.projection.test.js` (≈21 hits incl. `:510`,`:543`) | `expect(projection.current_status).toBe('ready_for_pickup')` for both auto-transition branches | both branches now project `'ready_for_collection'` |
| `tests/shipments.actions.confirm-collection.service.test.js` (`:90`,`:154`,`:471`) + `…endpoint-spec.test.js` | `confirm_collection` eligible only from `ready_for_pickup` | eligible only from `ready_for_collection`; not from other states |
| `tests/shipments.actions.transfer-to-location.{service,endpoint-spec}.test.js` | post-transfer status `ready_for_pickup` | post-transfer status `ready_for_collection` |
| `tests/shipments.actions.report-delivered.service.test.js` | Path A eligibility includes `ready_for_pickup` | Path A eligibility includes `ready_for_collection` |
| `tests/shipments.actions.account-custody.service.test.js` (≈18 hits) | receive Path A / cascade behavior at `ready_for_pickup` | same semantics at `ready_for_collection`; old token absent |
| `tests/shipments.logistics-workspace.service.test.js` (`:132`,`:146`,`:288`) | `ready_for_pickup` → `last_mile` bucket / `ready_for_collection` queue state | `ready_for_collection` status → `last_mile` bucket / `ready_for_collection` queue state |
| `tests/shipments.scanner-result.slice-4.test.js` | scanner shape at `ready_for_pickup` | same at `ready_for_collection` |
| `tests/shipments.detail-view.next-action.integration.test.js` (≈15 hits) | detail next_action + status DisplayValue at `ready_for_pickup` (key `shipment.status.ready_for_pickup`, label "Ready for Collection") | DisplayValue key `shipment.status.ready_for_collection`, label unchanged; next_action unchanged |
| `tests/shipments.timeline.service-spec.test.js` | timeline milestone evidence from `ready_for_pickup` projection | milestone evidence from `ready_for_collection` projection |
| `tests/flows/shipments.flows.logistics-to-logistics.test.js` (≈5 hits) | end-to-end collection-location flow asserts `ready_for_pickup` | end-to-end asserts `ready_for_collection`; `created`/`awaiting_pickup`/timeline unaffected |

Also add a focused migration suite mirroring `tests/shipments.migrate-created-to-awaiting-pickup.test.js`.

---

## 6. Portal Impact

Sibling repo `/Users/Faris/shanoo/shanoo-portal` is available. References found:
- `src/features/shipments/lib/shipment-ui.ts:115` — `in_transit: ['in_transit', 'ready_for_pickup']` in the tab→status filter map. This is sent as the backend `current_status` query value; after the rename, `listShipmentsValidation` (validates against `SHIPMENT_STATUSES`) will **reject `ready_for_pickup`** → the In-Transit tab filter breaks. Must change to `'ready_for_collection'`.
- `src/features/shipments/lib/shipment-ui.test.ts:89-90` and `src/features/shipments/components/ShipmentsListView.test.tsx:295` — pin `['in_transit','ready_for_pickup']` / `'in_transit,ready_for_pickup'`; must be updated in lockstep (not weakened).
- `src/messages/en.json:147` `"ready_for_pickup": "Ready for Pickup"` and `ar.json:147` `"جاهز للاستلام"` — **frontend-owned lifecycle status label catalogue**. This is pre-existing Translation Ownership drift (Law 1/2): the portal locally relabels a backend-owned status, and mislabels it "Ready for Pickup" while the backend emits the "Ready for Collection" DisplayValue. **Do not retranslate this to a new key.** The correct direction is to consume the backend DisplayValue `.label`; at minimum the stale `ready_for_pickup` catalogue entry must be removed in the same window so it cannot mislabel the renamed status. Full removal of the client status catalogue is F2/Stage-C territory but the dead/contradictory entry must not survive Stage B.

**Portal must change in the same release window** (hard coupling via the filter value). This is a lockstep release, not an independent deploy.

---

## 7. Mobile Impact

Sibling repo `/Users/Faris/shanoo/shanoo-mobile` is available. `rg "ready_for_pickup|ready_for_collection"` over `shanoo-mobile/src` → **zero matches**. Mobile consumes `current_status` only as a generic `DisplayValue {key,label}` (`shipmentView.types.ts:121,353`, `shipmentView.format.ts:161`) and never branches on the status key value. **No mobile change required for the token rename** (grep-confirmed). The mobile view validator checks DisplayValue shape, not enum key values, so the renamed `key` does not break it.

---

## 8. Deployment Handoff

- **Stage B needs a migration runbook:** yes — a bounded one-shot status conversion against each environment's shipment data, mirroring `docs/deployment/runbooks/shipment-awaiting-pickup-status.md`.
- **`docs/deployment/pending-actions.md` must be updated:** yes — add an Active entry for the `ready_for_pickup → ready_for_collection` migration pointing at the new runbook, so `npm run deployment:notes` surfaces it post-pull (same mechanism as Stage A).
- **Handoff shape (dry-run / execute / verify):**
  - Dry-run (default, no writes): report counts of `ready_for_pickup` and `ready_for_collection` and the matched count.
  - Execute: gated behind both an explicit `--execute` flag and an explicit confirmation env var; converts `{current_status:'ready_for_pickup'}` → `{$set:{current_status:'ready_for_collection'}}`, no event insert, no timestamp rewrite.
  - Verify: re-run dry-run; a converted environment shows `ready_for_pickup` count `0` and matched `0`.
  - Per-environment checklist (local/dev, staging, production) with PENDING placeholders; instructions, not a completion log.
- The exact migration command is intentionally **not specified here** beyond the recommended mechanism; the script name/`package.json` entry are defined when the Stage B builder creates the script (analogous to Stage A's `migrate:created-to-awaiting-pickup`).

---

## 9. Stage B Builder Readiness

**Ready for builder prompt.**

Code evidence fully determines the cutover, the migration mechanism, the message-key decision, and the client lockstep; no product or mechanism decision is outstanding (Option B is code-justified by the absence of a bulk replay path and the stranded-terminal-row risk).

**Recommended implementation slice boundary (single lockstep release; TDD red-first):**

- **Slice B1 — API runtime cutover:** `constants.js:28`; `events.projection.js:252,280`; `eligibility.js:189,233,562`; `workspace.logistics.js:162`; `timeline.js:16,32`; `controller.js:764,1000`; message-key rename `statusReadyForPickup → statusReadyForCollection` in `messageKeys.shared.json:372` + `responseMessages.js:21,461`; comment-only rewords in `actions.js`/`routes.js`/`route_chain.custody.js`. Update all red API suites in §5 to the new token (no weakening).
- **Slice B2 — Migration script + tests:** new `scripts/migrate-ready-for-pickup-to-ready-for-collection.js` + focused test, modeled exactly on the Stage A pair; idempotent; fail-closed; no event/timestamp writes.
- **Slice B3 — Deployment handoff:** new runbook under `docs/deployment/runbooks/`; add Active entry to `docs/deployment/pending-actions.md`.
- **Slice B4 — Portal lockstep:** `shipment-ui.ts:115` filter value; update `shipment-ui.test.ts`/`ShipmentsListView.test.tsx` pins; remove the stale `ready_for_pickup` entry from `messages/en.json:147` + `ar.json:147` (do not introduce a replacement frontend status-label key).

Slices B1–B4 must ship together (filter-value coupling). Mobile: no change (grep-confirmed). The migration is run per environment immediately after deploy via the runbook.

---

## 10. Doc vs Code Disagreements

- The prior `shipment-status-vocabulary-cleanup-audit.md` treated `awaiting_pickup` as modeled-but-unused; current code shows Stage A landed (`createShipment` writes `awaiting_pickup`, `isAwaitingPickupStatus` predicate). Audited against current code, not that doc.
- `shipment-status-canonicalization-plan.md` Stage B presumes "deterministic projection recompute, preferred if feasible." Current code shows **no bulk replay entrypoint** and a stranded-terminal-row hazard, so recompute is **not** passively feasible; this audit recommends the bounded one-shot script instead, with the disagreement stated explicitly per the prompt.
- `shipment-lifecycle-architecture.md` still describes `ready_for_pickup` as the live persisted collection status (it is, today). It is **not** updated in Stage B — the architecture fold-in is Stage E after runtime/tests are final (plan §3 Stage E). No doc edit beyond this audit artifact.

---

## Evidence / Checks

- `git status --short --branch` → `## main...origin/main` (clean); `git diff --name-only`, `git diff --cached --name-only`, `git ls-files --others --exclude-standard` → all empty.
- `git log --oneline` → Stage A present at `419b409`.
- `git diff --check` → clean.
- `rg -n "ready_for_pickup|ready_for_collection|statusReadyForPickup|timelineReadyForCollection|stateReadyForCollection|PROJECTION_READY_FOR_COLLECTION_REACHED|READY_FOR_COLLECTION|SHIPMENT_STATUSES" src tests docs package.json scripts` — all anchors enumerated above; line numbers verified by direct read of each runtime section (`constants.js:24-34`, `projection.js:222-285`, `eligibility.js:538-565`/`180-237`, `timeline.js:10-35/215-225/395-425`, `workspace.logistics.js:60-90/155-185`, `controller.js:760-768/996-1004`, `messageKeys.shared.json:372/396/440`, `responseMessages.js:21/83/93/461/520/530`).
- Portal grep: `/Users/Faris/shanoo/shanoo-portal/src` — 6 hits (enumerated §6). Mobile grep: `/Users/Faris/shanoo/shanoo-mobile/src` — 0 `ready_for_*` hits (§7).

---

## Final Report

- **cwd:** `/Users/Faris/shanoo/shanoo-api`
- **branch:** `main` (`...origin/main`)
- **Stage A present in audited worktree:** yes — committed on `main` (`419b409`); worktree clean (audited on clean `main`, not a Stage A working tree).
- **files changed:** `docs/architecture/shipment-ready-for-collection-status-rename-audit.md` (this file) only.
- **audit doc path:** `docs/architecture/shipment-ready-for-collection-status-rename-audit.md`
- **checks run/results:** `git diff --check` → clean; token sweeps over `src tests docs package.json scripts` and portal/mobile `src` → completed, results in §1–§7; no existing audit doc to overwrite.
- **no runtime/test/package changes:** confirmed — no edits to `src/`, `tests/`, `package.json`, `scripts/`; no migration script created; no migration run.
- **no commit / no push:** confirmed.
- **readiness:** **Ready for builder prompt** (recommended slice boundary B1–B4 in §9).
