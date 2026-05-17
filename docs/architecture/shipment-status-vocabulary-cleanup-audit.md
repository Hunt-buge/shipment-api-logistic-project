# Shipment Status Vocabulary Cleanup Audit

- **Type:** read-only audit. No runtime code, tests, package files, configs, or client code modified. Only this doc was written.
- **Date:** 2026-05-17.
- **Scope:** shanoo-api (authoritative); shanoo-portal, shanoo-mobile (read-only consumer impact).
- **Question audited:** should the lifecycle vocabulary become `created` = record/timeline fact, `awaiting_pickup` = first-mile operational status, `ready_for_collection` = last-mile collection status, with `ready_for_pickup` retired/renamed?
- **Preflight note (declared, not a stop):** the only untracked file in shanoo-api before this audit was `docs/architecture/shipment-status-display-contract-audit.md` — the F2 audit doc created earlier in this same session. It is a documentation artifact, not a runtime/test/config change; `git diff --name-only` is empty and `git diff --check` is clean. Audit proceeded on a clean runtime baseline.
- **Docs read first:** `implementation-laws.md` (read in the prior F2 task this session), `shipment-lifecycle-architecture.md` (relevant sections), `shipment-status-display-contract-audit.md`.

---

## 1. Findings First

### V-1 — [HIGH] `ready_for_pickup` is the persisted status but its name contradicts its meaning everywhere it is displayed

- **Severity:** HIGH (vocabulary/contract clarity; compounds F2 display cleanup).
- **File/line:** persisted value `shipments.lifecycle.constants.js:28`; written by `events/shipments.events.projection.js` `applyTransferred` (~`:252` final account-hop branch, ~`:280` location-holder branch); displayed as **"Ready for Collection"** in `src/utils/responseMessages.js:461` (EN) / `:21` (AR `جاهز للاستلام`); timeline renders it through the *different* key `ready_for_collection` (`shipments.service.timeline.js:32,400,422`); logistics workspace maps it to queue-state `ready_for_collection` (`workspace/shipments.workspace.logistics.js:64,162` + queue logic ~`:179`).
- **Exact current behavior:** the projection writes the persisted token `ready_for_pickup`; three independent display layers (status DisplayValue label, timeline milestone key, workspace queue-state key) re-express that one truth as "Ready for Collection" / `ready_for_collection`. The persisted name says "pickup"; every user-facing surface says "collection".
- **Why confusing / contract-risky:** the canonical persisted vocabulary does not describe current behavior (Implementation Law: "names/constants must describe current behavior, not history") and the same concept carries two spellings across modules (`ready_for_pickup` persisted vs `ready_for_collection` timeline/workspace) — the duplicate-vocabulary-for-one-concept smell (Hygiene Law 9).
- **Classification:** runtime behavior + response-shape/vocabulary drift.

### V-2 — [HIGH] Portal list mislabels `ready_for_pickup` as "Ready for Pickup", directly contradicting the backend "Ready for Collection"

- **Severity:** HIGH (user-visible contradiction + the F2-1 translation-ownership violation).
- **File/line:** `shanoo-portal/src/messages/en.json:147` `"ready_for_pickup": "Ready for Pickup"`, `ar.json:147` `"ready_for_pickup": "جاهز للاستلام"`; consumed by the local relabel at `ShipmentsListView.tsx:530-532` (per the F2 audit).
- **Exact current behavior:** because the API list emits `current_status` raw (F2-2), the portal locally translates `ready_for_pickup` to "Ready for Pickup" — while the API detail/scanner/timeline render the *same* shipment as "Ready for Collection". A single collection-location shipment reads "Ready for Pickup" on the portal list and "Ready for Collection" on its detail page.
- **Why confusing / contract-risky:** violates Translation Ownership Laws 1–3 and produces a concrete cross-screen contradiction the misleading status name actively encourages.
- **Classification:** client drift (downstream of V-1 + F2-2). Pinned by portal tests (`ShipmentsListView.test.tsx:295`).

### V-3 — [MEDIUM] `awaiting_pickup` is modeled, validated, displayable, and tested — but never produced

- **Severity:** MEDIUM (dead vocabulary that nonetheless shapes contracts and product expectations).
- **File/line:** defined `shipments.lifecycle.constants.js:26`; in the Mongoose enum (pinned `tests/shipments.model.v3-contract.test.js:523-529`); accepted as a list filter value (`shipments.validation.js:328-342` validates against `SHIPMENT_STATUSES`); has display labels (`responseMessages.js:460`/`:20`, `messageKeys.shared.json:371`, `shipments.controller.js:763`); used in tests only as a filter token (`tests/shipments.list-scoping.test.js:79-81`, `tests/shipments.list.endpoint-spec.test.js:216-226`) and as a negative-eligibility sample (`tests/shipments.actions.account-custody.service.test.js:929-935`).
- **Exact current behavior:** `createShipment` always writes `current_status: 'created'` (`shipments.service.create.js:1104`); no create path, projection branch, action, migration, or seed produces `awaiting_pickup`. The architecture doc states this explicitly: "no code path produces `awaiting_pickup` today … reserved status for a future intake-state" (`shipment-lifecycle-architecture.md:3084-3091`, also `:1104-1107`).
- **Why confusing / contract-risky:** a reserved-but-unused operational status that clients already filter on (portal `created` tab = `['created','awaiting_pickup']`) creates the illusion of an intake state that does not exist; it is the natural home for the intended "first-mile operational status" but is currently inert.
- **Classification:** dead vocabulary (modeled-but-unused), confirmed by code + architecture doc + absence of any producing test.

### V-4 — [MEDIUM] `created` is overloaded: it is both the timeline birth fact and the first operational/pickup-source status

- **Severity:** MEDIUM.
- **File/line:** create writes `current_status: 'created'` and also appends an `event_type: 'created'` row (`shipments.service.create.js:1104,1129`); pickup eligibility/source predicates key on `current_status === 'created'`: `shipments.service.lifecycle.eligibility.js:119` (request_pickup exception) and `:151` (`resolvePickupFromSenderActionEligibility`), `shipments.service.lifecycle.next_action.js:181`, `shipments.service.lifecycle.scanner.js:112`.
- **Exact current behavior:** `created` simultaneously means "record was born" (event/timeline) and "operational: waiting for first pickup" (the only state from which `pickup` is eligible). The intended model wants these split: `created` = timeline fact, `awaiting_pickup` = operational pre-pickup status.
- **Why confusing / contract-risky:** the overload is why F2 display cleanup is hard — the portal must relabel `created`→"Ready for Pickup" (F2 audit D1) precisely because `created` is doing operational duty it should not.
- **Classification:** runtime behavior (predicate coupling) + the root of the F2 D1 product question.

### V-5 — [LOW] `ready_for_collection` already exists as display vocabulary for the same truth `ready_for_pickup` persists

- **Severity:** LOW (informational; defines the dedup constraint for any rename).
- **File/line:** timeline milestone key `ready_for_collection` (`shipments.service.timeline.js:400,422`; `messageKeys.shared.json:396` `timelineReadyForCollection`; `responseMessages.js:530`/`:93`); logistics workspace queue-state key `ready_for_collection` (`workspace/shipments.workspace.logistics.js:64`; `messageKeys.shared.json:440` `stateReadyForCollection`; `responseMessages.js:520`/`:83`). It is **not** in `SHIPMENT_STATUSES`.
- **Why it matters:** a rename of the persisted status to `ready_for_collection` must reuse/deduplicate against these existing display keys, not introduce a third copy (Hygiene Law 9).
- **Classification:** existing display vocabulary; constrains the rename design.

---

## 2. Current Vocabulary Map

| Term | Persisted status? | Event type? | Timeline key? | Workspace queue key? | Frontend tab key? | Who writes it | Who reads it | User-facing label today |
|---|---|---|---|---|---|---|---|---|
| `created` | **Yes** (`constants.js:25`) — written at create | **Yes** (`SHIPMENT_EVENT_TYPES`, row written by `createShipment:1129`) | **Yes** (`created` milestone, `evidenceCreated`) | No | **Yes** (portal `created` tab includes it) | create (`service.create.js:1104`); pickup predicates (`eligibility.js:119,151`, `next_action.js:181`, `scanner.js:112`); `applyCreated` preserves it | Detail/scanner DisplayValue (`controller.js:762`), timeline, list (raw, F2) | EN "Created" family (`responseMessages.js`); portal list relabels to "Ready for Pickup" (F2-1 / D1) |
| `awaiting_pickup` | **Yes (enum) but NEVER written** | No | No | No | **Yes** (portal `created` tab = `['created','awaiting_pickup']`, `shipment-ui.ts:114`) | **Nobody** — no create/projection/action/migration/seed path | list filter only; enum-membership tests; negative-guard test | EN "Awaiting Pickup" (`responseMessages.js:460`); never reaches a user as a real status |
| `ready_for_pickup` | **Yes** — actively written | No | Rendered via the **different** key `ready_for_collection` | Yes → queue-state `ready_for_collection` | **Yes** (portal `in_transit` tab = `['in_transit','ready_for_pickup']`, `shipment-ui.ts:115`) | `applyTransferred` two branches (`projection.js:~252,~280`) | `confirm_collection`/`receive_from_account` Path A/`report_delivered` Path A predicates; workspace `classifyBucket:162`; timeline `PROJECTION_READY_FOR_COLLECTION_REACHED:32`; detail/scanner DisplayValue; list (raw, F2) | Backend **"Ready for Collection"** (`responseMessages.js:461`); portal list **"Ready for Pickup"** (`en.json:147`) — contradiction (V-2) |
| `ready_for_collection` | **No** — display vocabulary only | No | **Yes** (`timeline.js:400,422`) | **Yes** (`workspace.logistics.js:64`) | No | timeline + logistics workspace builders | clients render the DisplayValue label | "Ready for Collection" (timeline + workspace message keys) |

---

## 3. Action / Projection Dependency Map

**`created`**
- Projection: `applyCreated` preserves baseline `current_status` (does not invent) — `events/shipments.events.projection.js` (architecture `:836`, comment block ~`:180-200`).
- Predicates: `resolvePickupFromSenderActionEligibility` requires `=== 'created'` (`eligibility.js:151`); request_pickup read exception requires `=== 'created'` (`eligibility.js:119`); `next_action.js:181` and `scanner.js:112` pickup resolvers return null unless `=== 'created'`.

**`awaiting_pickup`**
- **No** projection branch, **no** predicate, **no** action depends on it. Pure enum/filter membership. (Confirmed: zero producing or branching code paths.)

**`ready_for_pickup`**
- Projection writers: `applyTransferred` — collection_location final account-hop branch and location-holder branch set `nextStatus = 'ready_for_pickup'` (`projection.js:~252,~280`; architecture `:840-841`).
- Predicates/actions: `isConfirmCollectionEligible` requires `current_status === 'ready_for_pickup'` (`eligibility.js:552`); `RECEIVE_PATH_A_STATUSES` includes it (`eligibility.js:179`, gates `receive_from_account` Path A); `REPORT_DELIVERED_ELIGIBLE_STATUSES` includes it (`eligibility.js:223`, gates `report_delivered` Path A); cascade ranking notes in `lifecycle.actions.js:1674-1748`.
- Read overlays: workspace `classifyBucket` → `LAST_MILE` and queue-state `ready_for_collection` (`workspace.logistics.js:162`, queue ~`:179`); timeline `PROJECTION_READY_FOR_COLLECTION_REACHED` (`timeline.js:32`).

**`ready_for_collection`**
- No projection/action dependency. Read-only display derivation from `ready_for_pickup` (timeline milestone + workspace queue-state).

---

## 4. Client Impact Map

**Portal**
- Filters/tabs: `shipment-ui.ts:114` `created: ['created','awaiting_pickup']`; `:115` `in_transit: ['in_transit','ready_for_pickup']` (sent as `current_status` comma filter; server validates each against `SHIPMENT_STATUSES`).
- Local translation: `messages/en.json:145,147` + `ar.json:145,147` carry `awaiting_pickup` and `ready_for_pickup` in the `shipments_ui.status.*` catalogue; `ready_for_pickup` mislabeled "Ready for Pickup" (V-2). This is the F2-1 violation catalogue.
- Tests pinning old vocabulary: `shipment-ui.test.ts:86` (`backendStatusesForTab('created')` = `['created','awaiting_pickup']`), `:90` (`'in_transit'` = `['in_transit','ready_for_pickup']`); `ShipmentsListView.test.tsx:295` (`params.current_status` = `'in_transit,ready_for_pickup'`).

**Mobile**
- **Zero references** to `awaiting_pickup`, `ready_for_pickup`, or `ready_for_collection` anywhere in `shanoo-mobile/src` (grep clean). Driver workspace types treat `current_status` as `string` (per F2 audit), not an enum, and the card does not render it. **No mobile validator, filter, tab, translation, or branch depends on these tokens** → mobile needs no change for the rename itself.

**API tests pinning old vocabulary (must be updated by a future builder, not now):**
- `tests/shipments.lifecycle-constants.test.js:14` (enum list incl. `awaiting_pickup`); `tests/shipments.model.v3-contract.test.js:523-529` (Mongoose enum incl. `awaiting_pickup`).
- `tests/shipments.list-scoping.test.js:79-81`, `tests/shipments.list.endpoint-spec.test.js:216-226` (`created,awaiting_pickup` filter mapping).
- `ready_for_pickup` projection/action behavior pinned across: `tests/shipments.projection.test.js`, `tests/shipments.actions.confirm-collection.service.test.js`, `tests/shipments.actions.transfer-to-location.{service,endpoint-spec}.test.js`, `tests/shipments.actions.report-delivered.service.test.js`, `tests/shipments.actions.account-custody.service.test.js`, `tests/shipments.logistics-workspace.service.test.js`, `tests/shipments.scanner-result.slice-4.test.js`, `tests/shipments.detail-view.next-action.integration.test.js`, `tests/flows/shipments.flows.logistics-to-logistics.test.js`, `tests/shipments.actions.dispatch-to-driver.service.test.js`, `tests/shipments.actions.confirm-delivery.service.test.js`.

---

## 5. Migration Risk

- **Database migration needed?** For **Stage B (rename `ready_for_pickup` → `ready_for_collection`): YES.** `applyTransferred` actively writes `ready_for_pickup` at runtime, so production shipments currently sit at `current_status: 'ready_for_pickup'`. Renaming the persisted token without touching existing rows would orphan them (predicates, workspace bucketing, and the enum would no longer match). For **Stage A (create → `awaiting_pickup`): NO backfill of historical rows is required** — `applyCreated` preserves baseline status, the `created` event row already exists for the timeline, and old `created` rows remain valid history; but the pickup predicates must accept the new starting status (see below).
- **Can old `ready_for_pickup` rows exist in production?** Yes — certainly, since the projection writes it on every collection-location final-hop/location-holder transition.
- **If yes, what must happen?** Two options for Stage B: **(a)** a one-shot data-migration script that rewrites `current_status: 'ready_for_pickup'` → `'ready_for_collection'` for existing rows (precedent pattern exists: `scripts/rename-pickup-locations-collection.js`, though that script targets locations, not status — it is a *pattern* reference only, not reusable as-is); or **(b)** a deterministic projection recompute over event history (the architecture doc states `applyCreated`/the projection is recompute-safe and a rebuild matches stored projection — `:1127-1131`, `:836`). Option (b) is preferred where feasible because it avoids hand-editing persisted custody truth; option (a) is acceptable as a bounded, audited one-shot. The choice is a migration decision, not a code fact.
- **Lockstep without a dual-read shim?** Yes, and it is preferred. Per the hard rules, a dual-read `ready_for_pickup | ready_for_collection` accept-both shim is a **risky migration option, explicitly flagged, not the default**: it would mask the rename (Hygiene Law 4) and keep the confusing token alive. The safe path is a single coordinated API release (constants + projection + predicates + display + workspace + timeline + tests) plus the data migration, with portal tab-map/test updates shipped in the same window. Mobile needs no lockstep (no references). A *time-boxed, deliberately-named* transitional dual-accept is tolerable **only** if the migration of existing rows cannot be made atomic with the deploy — and it must be removed by a committed follow-up, never left as a hidden default.
- **Tests that must fail red before implementation:** (Stage A) any test asserting `pickup` eligibility/next-action/scanner from `current_status === 'created'`, and create-response tests asserting `current_status: 'created'`; (Stage B) `tests/shipments.projection.test.js` collection_location auto-transition cases, `confirm-collection`/`transfer-to-location`/`report-delivered`/`account-custody` action tests, `logistics-workspace.service` and `scanner-result` tests, `lifecycle-constants`/`model.v3-contract` enum tests; (clients) portal `shipment-ui.test.ts:86,90` and `ShipmentsListView.test.tsx:295`. A builder must see these red first, then make them green against the new vocabulary — not weaken them.

---

## 6. Recommended Staged Plan (evidence-ordered; do not implement)

Order chosen from the code evidence: Stage A and Stage B are **independent** (different statuses, different code paths) and can ship in either order or together; B carries the only data-migration cost; the portal cleanup must follow whichever API stage changes the emitted value. F2 display work (raw→DisplayValue) is a **separate audit** and is a prerequisite for fully deleting the portal status catalogue.

- **Stage 0 — Product/migration decisions (blocking).** Confirm: (i) `created` becomes timeline/event-only and `awaiting_pickup` becomes the first-mile operational status (V-3/V-4); (ii) the persisted last-mile status is renamed `ready_for_pickup`→`ready_for_collection`, reusing the existing display key family, not a third copy (V-1/V-5); (iii) migration mechanism for existing `ready_for_pickup` rows (recompute vs one-shot script). These are product/architecture decisions; code cannot decide them.

- **Stage A — Create projects `awaiting_pickup`; `created` stays timeline/event truth.** Change `createShipment` to write `current_status: 'awaiting_pickup'` while still appending the `created` event (already present, `service.create.js:1129`) so `evidenceCreated` keeps the "Created" milestone. Update the four pickup-source predicates (`eligibility.js:119,151`, `next_action.js:181`, `scanner.js:112`) to key on `awaiting_pickup`. No historical backfill required (old `created` rows remain valid; the `pickup` predicates may accept both **only** as a deliberate, time-boxed transition if old pre-pickup rows must remain actionable — flagged, not hidden). Update API tests red→green.

- **Stage B — Rename persisted `ready_for_pickup` → `ready_for_collection`.** Update `SHIPMENT_STATUSES`/model enum, both `applyTransferred` projection branches, the three eligibility sets/predicates (`confirm_collection`, `receive` Path A, `report_delivered` Path A), workspace `classifyBucket`/queue mapping, timeline `PROJECTION_READY_FOR_COLLECTION_REACHED`, and the status DisplayValue/message key — reusing the existing `ready_for_collection` message family (dedupe per Hygiene 9). Run the chosen data migration for existing rows in the same release. This is the only stage with a DB-migration cost.

- **Stage C — API response DisplayValues alignment.** Fold into the F2 cleanup: ensure list/driver-workspace/`formatShipment` emit `current_status` as DisplayValue (separate F2 audit) so no client ever sees the raw token. This removes the substrate for V-2.

- **Stage D — Portal cleanup (lockstep with whichever API stage changes the emitted value).** Update `TAB_STATUS_MAP` (`created` tab → `['awaiting_pickup']` or `['created','awaiting_pickup']` per Stage 0; `in_transit`/last-mile tab → `ready_for_collection`); update portal tests (`shipment-ui.test.ts:86,90`, `ShipmentsListView.test.tsx:295`); delete the `shipments_ui.status.*` relabels once C lands. **Mobile: no change required** (no references).

- **Stage E — Delete dead vocabulary.** Only after A–D are green: remove any now-unused labels/options and the F2-5 dead `shipmentStatusOptions()` in portal. Do not delete `awaiting_pickup` (now in use) and do not leave a renamed-away `ready_for_pickup` alias behind.

---

## 7. Non-Goals

- No implementation, no persisted-status rename in code, no test edits, no client edits during this audit.
- No frontend translation/prettifying proposed as the fix (forbidden).
- No collapsing of first-mile pickup and last-mile collection into one word — `awaiting_pickup` (first-mile) and `ready_for_collection` (last-mile) stay distinct.
- No action-descriptor contract changes (F3), no F2 response-shape implementation (separate audit), no Bird/OTP/integrations, no package-type, no eligibility/semantic changes beyond the predicate token swaps the rename strictly requires.
- No production DB content assertions — migration necessity is reasoned from the fact that the projection writes `ready_for_pickup` at runtime, not from a DB read.

---

## 8. Evidence

**Commands run:** `git status --short --branch`, `git diff --name-only`, `git ls-files --others --exclude-standard`, `git diff --check` (shanoo-api — clean except the prior F2 audit doc); `git -C …/shanoo-portal status --short --branch` and `…/shanoo-mobile` (both `## main...origin/main`, clean); recursive greps for `awaiting_pickup|ready_for_pickup|ready_for_collection` across `src/`, `tests/`, portal `src`, mobile `src`; `scripts/`/`migrations/` inspection.

**Key files / line anchors inspected:**
- `src/modules/shipments/lifecycle/shipments.lifecycle.constants.js:24-34` (`SHIPMENT_STATUSES`), comment `:10`.
- `src/modules/shipments/shipments.service.create.js:1104` (`current_status: 'created'`), `:1129` (`event_type: 'created'`).
- `src/modules/shipments/events/shipments.events.projection.js` `applyCreated` (~`:180-200`), `applyTransferred` `ready_for_pickup` writers (~`:252`, `~:280`).
- `src/modules/shipments/lifecycle/shipments.service.lifecycle.eligibility.js:119,151` (pickup `created`), `:179` (`RECEIVE_PATH_A_STATUSES`), `:223` (`REPORT_DELIVERED_ELIGIBLE_STATUSES`), `:552` (`confirm_collection`).
- `src/modules/shipments/lifecycle/shipments.service.lifecycle.next_action.js:181`, `…scanner.js:112` (pickup gated on `created`).
- `src/modules/shipments/shipments.service.timeline.js:14-32` (`PROJECTION_*` sets), `:400,422` (`ready_for_collection` milestone).
- `src/modules/shipments/workspace/shipments.workspace.logistics.js:64` (`READY_FOR_COLLECTION`), `:162` (`classifyBucket`), queue logic ~`:179`.
- `src/modules/shipments/shipments.controller.js:763-764` (`SHIPMENT_STATUS_KEYS`), `:1000` (`PACKAGE_STATUS_KEYS`).
- `src/modules/shipments/shipments.validation.js:328-342` (`listShipmentsValidation` validates against `SHIPMENT_STATUSES`).
- `src/config/messageKeys.shared.json:371,372,396,440`; `src/utils/responseMessages.js:20,21,83,93,460,461,520,530`.
- Architecture: `shipment-lifecycle-architecture.md:80-112` (vocabulary), `:836-841` (projection matrix), `:1100-1131` (create flow), `:2073-2084,2573,2624` (action cascade), `:3084-3091` (`awaiting_pickup` reserved/unused).
- Portal: `src/features/shipments/lib/shipment-ui.ts:113-119`, `messages/en.json:145-147`, `ar.json:145-147`, `shipment-ui.test.ts:85-90`, `ShipmentsListView.test.tsx:295`.
- Mobile: grep clean (no occurrences).

**Tests inspected (pin current behavior):** `tests/shipments.lifecycle-constants.test.js:14`, `tests/shipments.model.v3-contract.test.js:523-529`, `tests/shipments.list-scoping.test.js:79-81`, `tests/shipments.list.endpoint-spec.test.js:216-226`, `tests/shipments.event-command.service.test.js:749`, `tests/shipments.actions.account-custody.service.test.js:929-935`; `ready_for_pickup` pinned across the ~13 suites listed in §4.

**Checks:** `git diff --check` → clean (no whitespace/conflict markers; only the two untracked audit docs).

---

## Final Report

- **cwd:** `/Users/Faris/shanoo/shanoo-api`
- **branch:** `main` (`...origin/main`); portal `main`, mobile `main` — all clean (no runtime/test diffs).
- **files changed:** `docs/architecture/shipment-status-vocabulary-cleanup-audit.md` (this file) only. (Pre-existing untracked: `docs/architecture/shipment-status-display-contract-audit.md` from the prior F2 task this session — not modified here.)
- **audit doc:** created.
- **final `git status --short --branch` (shanoo-api):** `## main...origin/main`; untracked: `docs/architecture/shipment-status-display-contract-audit.md`, `docs/architecture/shipment-status-vocabulary-cleanup-audit.md`.
- **readiness:** **Needs product/migration decision first.** The code facts are fully established (A and B are independent; B needs a data migration; mobile needs no change; portal/API tests pin the old vocabulary). But Stage 0 decisions — adopt `awaiting_pickup` as the first-mile status, rename `ready_for_pickup`→`ready_for_collection`, and choose the migration mechanism (recompute vs one-shot script) — are product/architecture calls that must be made before a builder prompt. Stage A is the most builder-ready slice once Stage 0 (i) is decided; Stage B is blocked on the migration-mechanism decision.
