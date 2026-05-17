# Shipment Status Display Contract Audit

- **Type:** read-only audit (F2 of contract hardening). No runtime code, tests, package files, configs, or client code modified. Only this doc was written.
- **Date:** 2026-05-17.
- **Scope:** shanoo-api (authoritative), shanoo-portal, shanoo-mobile (read-only consumers).
- **Focus:** the still-live F2 concern — the same shipment lifecycle truth (`current_status` / `current_holder` / `delivery_type`) emitted in inconsistent shapes across surfaces, and the resulting portal translation-ownership violation. F1/F3/F4/F6 follow-up work is **not** re-reported here except where it changes F2's surface.
- **Method:** git preflight on all three repos; read `implementation-laws.md` + original `shanoo-contract-hardening-audit.md`; verified current `main` source line-by-line; mapped every shipment read/write surface to its actual route and its actual client consumer.
- **F1/F3/F6 status confirmed on current main (so they are not re-reported):** holder vocabulary now imports canonical `HOLDER_TYPES` with a throw-on-drift guard (`shipments.controller.js:806-819`); driver-workspace `task` is now the single canonical descriptor via `resolveDriverWorkspaceTask` (`workspace.js:186-195`) and is rendered verbatim by mobile (`WorkspaceShipmentCard.tsx:44`); a lifecycle version repository test exists (`tests/shipments.lifecycle-version.repository.test.js`). These are treated as done.

---

## 1. Findings First (severity ordered)

### F2-1 — [HIGH] Portal list locally translates a backend lifecycle key and owns a parallel status catalogue (incl. `created → "Ready for Pickup"`)

- **File/line:** `shanoo-portal/src/features/shipments/components/ShipmentsListView.tsx:530-532` (`t(\`shipments_ui.status.${row.current_status}\`)`); catalogue `shanoo-portal/src/messages/en.json:143-155` and `ar.json:143-155`; `en.json:144` `"created": "Ready for Pickup"`, `en.json:126` `"tab_created": "Ready for Pickup"`, `ar.json:144` `"created": "جاهز للاستلام"`.
- **Current behavior:** the list takes the backend raw enum `current_status` and resolves a display string from a portal-owned i18n table that mirrors backend lifecycle vocabulary in EN and AR, and relabels `created` to "Ready for Pickup".
- **Why it violates the laws:** Translation Ownership Laws 1 ("backend-owned lifecycle concepts must not be translated in portal or mobile"), 2 (must come from `messageKeys.shared.json` + `mapReadableMessage`), 3 (must be emitted as DisplayValue). The same shipment's status renders one way on the list (portal table) and another on the detail page (backend label, correct), so a single shipment can read differently across two portal screens.
- **Confidence:** confirmed from code. Pinned by tests `shanoo-portal/.../ShipmentsListView.test.tsx:202,400` (assert `shipments_ui.status.created`).

### F2-2 — [HIGH] API shipments list emits the lifecycle truth raw, forcing F2-1

- **File/line:** `src/modules/shipments/shipments.controller.js:1405` (`current_status: shipment.current_status || null`) and `:1406-1415` (`current_holder` flattened to raw ref ids + a `display_name`, no DisplayValue). No `delivery_type` in the list row at all.
- **Current behavior:** `listShipments` returns the bare enum string and a raw holder object. The product detail view (`buildBaseShipmentView` `:970`), public tracking view, and scanner result (`buildScannerActionShipment` `:635+` → `formatShipmentStatus` `:776`) all emit `{key,label}` for the *same* concept.
- **Why it violates the laws:** Translation Ownership Law 3 (any status/holder value shown to users must be a DisplayValue). Universal Hygiene: the same concept has two contract shapes across modules with no shared owner; the raw shape is what pushes the relabel into the portal (F2-1). This is the root cause; F2-1 is the downstream symptom.
- **Confidence:** confirmed from code. Raw shape pinned by `tests/shipments.list.endpoint-spec.test.js` (`expect(row).toMatchObject({ … current_status: 'in_transit' … })`, ~line 187).

### F2-3 — [MEDIUM] API driver workspace rows emit raw `current_status` / `current_holder` / `delivery_type`

- **File/line:** `src/modules/shipments/lifecycle/shipments.service.lifecycle.workspace.js:200-204` (active rows, `formatDriverWorkspaceShipment`) and `:225-229` (completed rows, `formatDriverWorkspaceCompletedShipment`).
- **Current behavior:** both row builders pass `current_status`, `current_holder`, `delivery_type` through raw. The user-facing copy on these rows comes only from `task` (the now-canonical descriptor, F3 done) and `display.{customer,destination_city,drop_off_target}` (data labels). The raw lifecycle fields are **not rendered as copy** by mobile (`WorkspaceShipmentCard.tsx` renders `task.label` + `display.*.label` only; broad grep of mobile workspace runtime shows no consumption of raw `current_status`/`delivery_type`/`current_holder`).
- **Why it risks the laws:** no live translation violation today (the raw fields are machine-only / unused by the renderer). But it is the last raw lifecycle contract surface on a workspace endpoint, inconsistent with the logistics workspace (which emits no raw status) and with detail/scanner (DisplayValue). Mobile's strict exact-shape validator pins these raw fields (`shanoo-mobile/.../driverWorkspace.types.ts:53-57,79-83`), so the contract cannot move to DisplayValue without a lockstep mobile release (F11 lockstep risk).
- **Confidence:** confirmed from code. Raw input fixtures throughout `tests/shipments.driver-workspace.service.test.js`; mobile validator pins raw `current_status: string`, `delivery_type: string | null`, `current_holder: Record<string,unknown> | null`.

### F2-4 — [MEDIUM] `formatShipment` emits raw lifecycle fields on create/assign/unassign and `GET /shipments/:id`

- **File/line:** `src/modules/shipments/shipments.controller.js:42-81` (`formatShipment`: raw `delivery_type` `:54`, raw `current_status` `:73`, raw `current_holder` `:74`); used by create 201 `:283`, `assignShipment` `:334`, `unassignShipment` `:355`, `getShipmentById` `:436` (route `GET /shipments/:id`, `shipments.routes.js:894`).
- **Current behavior:** the "raw shipment" response shape returns bare enums. No current client renders these as user-facing status copy — portal detail uses `GET /shipments/:id/view` (DisplayValue), nobody calls raw `GET /shipments/:id` for display; create/assign responses are used to seed caches, not to render status.
- **Why it risks the laws:** machine-only today, so not a live translation violation, but it is another raw lifecycle contract surface for the same concept that detail/scanner emit as DisplayValue. Keeping it raw while canonicalizing the others perpetuates the "same truth, different shape" problem and leaves a relabel temptation for any future consumer.
- **Confidence:** confirmed from code; described as "the canonical raw shipment response shape" by `tests/shipments.response-shape.test.js:252-254`.

### F2-5 — [MEDIUM] Portal `shipmentStatusOptions()` still ships non-canonical status vocabulary

- **File/line:** `shanoo-portal/src/features/shipments/lib/shipment-ui.ts:78-86` — options include `picked_up` and `failed`.
- **Current behavior:** canonical `SHIPMENT_STATUSES` (`src/modules/shipments/lifecycle/shipments.lifecycle.constants.js:24-34`) is `created, awaiting_pickup, in_transit, ready_for_pickup, out_for_delivery, delivery_failed, delivered, returning, returned, cancelled`. `picked_up` is an *event type*, not a status; the real failed status is `delivery_failed`. The function appears **unused** (no consumer found in a portal-wide `*.ts/*.tsx` grep; the live filter path uses `backendStatusesForTab`/`TAB_STATUS_MAP`, whose values are all canonical).
- **Why it violates the laws:** duplicate, drifted contract vocabulary owned by the client (Universal Hygiene 9). Lower severity because it is dead code, but it must be **deleted**, not corrected — clients must not own status vocabulary.
- **Confidence:** confirmed from code (drift) and grep (no consumers).

### F2-6 — [MEDIUM] Logistics-workspace holder shape differs from detail holder shape

- **File/line:** `src/modules/shipments/workspace/shipments.workspace.logistics.js:273` (`{ kind_key: <raw holder_type>, label: <dynamic name> }`) vs detail `formatCurrentHolder` `shipments.controller.js:874-889` (`{ type: {key,label}, display_name }`).
- **Current behavior:** logistics workspace emits the holder *type* as a raw enum `kind_key` (for icon/branching) plus a dynamic data name as `label`. Detail emits a localized holder-type DisplayValue plus `display_name`. Both are individually law-respecting (`kind_key` is a key for branching — Law 4; `label`/`display_name` are dynamic data — Law 6), but the **shape of the same concept differs across surfaces**, so a client cannot consume "current holder" polymorphically.
- **Why it risks the laws:** not a translation violation; a cross-surface contract-shape inconsistency that should be resolved when the holder DisplayValue is canonicalized (Universal Hygiene 9, "shape definitions for the same concept").
- **Confidence:** confirmed from code.

---

## 2. Current Surface Map

| Surface | Route / builder | Lifecycle fields emitted/consumed | Shape | User-facing? | Translation owner |
|---|---|---|---|---|---|
| API shipment **detail view** | `GET /shipments/:id/view` → `buildBaseShipmentView` `:970` + `buildContextSection` `:1040` | `current_status` `{key,label}`; `current_holder` `{type:{key,label},display_name}`; `delivery_type`/`handover_method` `{key,label}` | DisplayValue | Yes | **Backend** (correct) |
| API public **tracking view** | `GET /shipments/by-tracking/:tracking_id` → `buildBaseShipmentView` `:1271` | same as detail | DisplayValue | Yes | **Backend** (correct) |
| API **scanner result** | `GET /shipments/by-tracking/:tracking_id/scanner-result` → `buildScannerActionShipment` `:635` | `current_status` `{key,label}`, holder/delivery_type `{key,label}` (shared 661+ path) | DisplayValue | Yes | **Backend** (correct) |
| API **shipments list** | `GET /shipments` → `listShipments` `:1401-1439` | `current_status` raw enum/`null`; `current_holder` raw refs + `display_name`; no `delivery_type` | **Raw enum** | Yes (portal renders it) | **Split / violated** (portal relabels) |
| API **driver workspace active** | `GET /shipments/driver-workspace` → `formatDriverWorkspaceShipment` `:196-218` | raw `current_status`/`current_holder`/`delivery_type`; `task` DisplayValue; `display.*` data labels | **Raw enum** for lifecycle; DisplayValue for `task` | Lifecycle fields: machine-only (not rendered) | Raw fields: none rendered; `task`: backend |
| API **driver workspace completed** | same route → `formatDriverWorkspaceCompletedShipment` `:220-243` | raw `current_status`/`current_holder`/`delivery_type`; `display.*` data labels | **Raw enum** | Machine-only | none rendered |
| API **logistics workspace** | `GET /shipments/workspace/logistics` → `buildWorkspaceRow` `:286-344` | `bucket`/`queue_state`/`attention` `{key,label}`; `current_holder` `{kind_key,label}`; no raw `current_status`/`delivery_type` | DisplayValue (status folded into bucket/queue); holder = raw kind_key + data label | Yes | **Backend** (correct; holder shape differs — F2-6) |
| API **raw shipment** | create 201, assign, unassign, `GET /shipments/:id` → `formatShipment` `:42-81` | raw `current_status`/`current_holder`/`delivery_type` | **Raw enum** | Machine-only (no client renders as copy) | none rendered |
| **Portal** shipments list | `ShipmentsListView.tsx` | consumes raw `current_status`; renders via `t('shipments_ui.status.'+key)` `:530-532` | client-translated raw | Yes | **Portal (violation)** |
| **Portal** shipment detail | `ShipmentDetailView.tsx:100,347-349` | consumes `current_status:{key,label}`; renders `.label` verbatim | DisplayValue | Yes | **Backend** (correct) |
| **Portal** logistics workspace | `LogisticsWorkspaceView.tsx` (`/shipments/workspace/logistics`) | consumes bucket/queue/attention DisplayValues; never re-derives (`ShipmentsListView.tsx:280` comment) | DisplayValue | Yes | **Backend** (correct) |
| **Mobile** driver workspace | `getDriverWorkspace.api.ts` + `WorkspaceShipmentCard.tsx` | validates raw `current_status`/`delivery_type`/`current_holder` (strict types); renders only `task.label` + `display.*.label` | Raw consumed for validation/branching; copy from `task`/`display` | Raw fields: **not** rendered as copy | `task`: backend; raw: machine-only |
| **Mobile** logistics workspace | `getLogisticsWorkspace.api.ts` + `LogisticsWorkspaceShipmentCard.tsx:51` | `display.current_holder.label` etc. | DisplayValue | Yes | **Backend** (correct) |

---

## 3. Confirmed Violations (live on current main)

1. **F2-1 (HIGH, confirmed):** portal owns a parallel `shipments_ui.status.*` EN/AR catalogue and locally translates `row.current_status` (`ShipmentsListView.tsx:530-532`; `en.json:144`/`ar.json:144` `created → Ready for Pickup`). Violates Translation Ownership Laws 1, 2, 3.
2. **F2-2 (HIGH, confirmed):** API list emits raw `current_status`/`current_holder` (`shipments.controller.js:1405-1415`) while detail/tracking/scanner emit DisplayValue for the same concept. Violates Law 3 + Universal Hygiene 9; root cause of F2-1.
3. **F2-5 (MEDIUM, confirmed):** portal `shipmentStatusOptions()` ships non-canonical `picked_up`/`failed` (`shipment-ui.ts:81,84`). Duplicate drifted client-owned vocabulary (Hygiene 9). Dead code; delete, do not correct.

F2-3, F2-4, F2-6 are **contract-shape inconsistencies / lockstep risks**, not live translation violations (the raw fields are machine-only and not rendered as user-facing copy on current main). They are recorded so the canonicalization in §5 does not leave them behind.

No fixed F1/F3/F4/F6 item is reported as open: holder drift guard is present, driver-workspace `task` is canonical and rendered verbatim, and the verify-code/concurrency items are out of F2 scope.

---

## 4. Product Decisions Needed (code cannot answer)

- **D1 — Correct backend label for `created`.** Backend currently maps `created → messageKeys.shipmentView.statusCreated` (`shipments.controller.js:762`), i.e. a literal "Created"-family label. Portal overrides it to "Ready for Pickup"/"جاهز للاستلام" (`en.json:144`/`ar.json:144`) and also labels the *tab* "Ready for Pickup" (`en.json:126`). Required decision: is "Ready for Pickup" the product-correct user-facing label for the `created` status that the **backend** should own and emit (update `responseMessages.js` for `statusCreated`), or is the portal relabel a lie to be deleted? The F2-1/F2-2 fix shape depends on this answer; do **not** invent a new lifecycle label in code.
- **D2 — Tab taxonomy ownership.** `TAB_STATUS_MAP` (`shipment-ui.ts:113-119`) groups canonical statuses into product tabs client-side (e.g. `created` tab = `['created','awaiting_pickup']`), and tab labels live in `en.json` `tab_*`. Decision: is the tab→status grouping frontend chrome (Language Ownership Table row "Navigation/tabs" — keep frontend) or backend-owned lifecycle grouping policy that must move behind the API? Code proves only that the *filter values sent* are canonical and server-validated (see D3); it cannot decide who owns the *grouping*.
- **D3 — Filter value discovery.** The list filter sends `current_status` as a comma list; `listShipmentsValidation` rejects non-canonical values server-side (`tests/shipments.list.endpoint-spec.test.js:245` — `created,not_a_real_status` → 400). Decision: should clients discover allowed status values from a backend-emitted contract (so client status vocabulary can be deleted entirely, resolving F2-5 permanently) rather than hardcoding tab maps? Architecture decision, not a code fact.

---

## 5. Safe Fix Plan (staged, not implemented)

Smallest safe sequence. Each stage is independently shippable; the response-shape stages require lockstep client releases (see Rollout risk).

**Stage 0 — product/architecture decisions (blocking for Stage 2+):** resolve D1 (label for `created`), D2 (tab ownership), D3 (filter discovery). Stage 1 does not need them.

**Stage 1 — API: canonicalize the list + raw shipment lifecycle shape (API-owned, no new vocabulary).**
- Emit `current_status` as the existing `formatShipmentStatus` DisplayValue and `current_holder` as the existing `formatCurrentHolder` DisplayValue (`{type:{key,label},display_name}`) on: `listShipments` (`shipments.controller.js:1401-1439`), `formatShipment` (`:42-81`), and the driver-workspace row builders (`workspace.js:196-243`). Reuse the existing detail formatters — do **not** add a second formatter or a new message key. If D1 says backend should own "Ready for Pickup", change only `responseMessages.js` for the `statusCreated` key; do not add a new key.
- Resolve F2-6 by making logistics-workspace holder use the same `formatCurrentHolder` shape (or explicitly ratify the two shapes as distinct contracts with a comment + test).

**Stage 2 — Portal cleanup (lockstep with Stage 1).**
- Delete the `shipments_ui.status.*` block from `en.json`/`ar.json` (`:143-155`) and the `t('shipments_ui.status.'+key)` call (`ShipmentsListView.tsx:530-532`); render `row.current_status.label` verbatim like the detail view already does.
- Delete `shipmentStatusOptions()` (`shipment-ui.ts:78-86`) — drifted dead code (F2-5). Keep `TAB_STATUS_MAP`/tab labels only if D2 says tabs are frontend chrome; otherwise move grouping behind the API per D2.

**Stage 3 — Mobile cleanup (lockstep with Stage 1 because validators are strict-exact).**
- Update `shanoo-mobile/.../driverWorkspace.types.ts` validators so `current_status`/`current_holder`/`delivery_type` are the DisplayValue shape (or remove them from the validated contract if the card never uses them — broad grep shows the card does not render them). This release must ship in lockstep with Stage 1 or the strict validator hard-fails the workspace (F11).

**Test plan per repo.**
- *shanoo-api:* update `tests/shipments.list.endpoint-spec.test.js` (raw `current_status: 'in_transit'` → DisplayValue) and add an exact-keys leak-proof assertion in the style of `tests/shipments.logistics-workspace.service.test.js:520-555`; update `tests/shipments.driver-workspace.service.test.js` and `tests/shipments.response-shape.test.js` for the new shape; add a cross-surface test asserting list/detail/scanner emit the *same* `current_status.key` for the same shipment.
- *shanoo-portal:* update `ShipmentsListView.test.tsx:202,400` to assert the backend label is rendered verbatim and that no `shipments_ui.status.*` key is resolved; assert the catalogue is gone.
- *shanoo-mobile:* update `getDriverWorkspace.api.test.js` fixtures + `driverWorkspace.types` validator tests to the DisplayValue shape; assert the card still renders only `task.label`/`display.*`.

**Rollout / lockstep risk.** Mobile validators are strict exact-shape (F11) and the portal list test pins the raw string, so Stages 1↔2 and 1↔3 must ship together. Per the hard rules, dual-read (`current_status` as both `string` and `{key,label}`) is **forbidden by default**: it would be a compatibility shim masking a contract change (Universal Hygiene 4) and would leave the relabel temptation alive. A lockstep API+client release is the preferred plan; only deviate with an explicit approved versioning/extension policy (open decision D4 in the original audit).

---

## 6. Non-Goals

- No frontend translation tables, title-casing, or enum-prettifying for backend lifecycle/status/holder/delivery_type labels.
- No new lifecycle labels invented in code; `created → "Ready for Pickup"` is a product decision (D1), not a code change.
- No dual-field `current_status: string | {key,label}` compatibility shim (forbidden by default; lockstep preferred).
- No changes to action-descriptor contracts (F3 done), lifecycle eligibility/action semantics, the concurrency guard (F1), `verify-code` validation (F4), integrations/Bird/OTP, portal layout or mobile UI redesign, or shipment creation.
- City/customer/company/location names remain dynamic data, not message keys.

---

## 7. Evidence

**Commands run:**
- `git -C /Users/Faris/shanoo/shanoo-api status --short --branch` → `## main...origin/main`; `git diff --name-only` → empty; `git ls-files --others --exclude-standard` → empty (clean before this doc).
- `git -C /Users/Faris/shanoo/shanoo-portal status --short --branch` → `## main...origin/main` (clean).
- `git -C /Users/Faris/shanoo/shanoo-mobile status --short --branch` → `## main...origin/main` (clean).
- `git diff --check` (shanoo-api): clean (no whitespace/conflict markers; only this untracked doc).

**Files inspected (read-only):**
- API: `docs/architecture/implementation-laws.md`; `docs/architecture/shanoo-contract-hardening-audit.md`; `src/modules/shipments/shipments.controller.js` (`:42-81`, `:270-360`, `:420-440`, `:635-712`, `:761-936`, `:965-1086`, `:1370-1445`, `:1497-1528`); `src/modules/shipments/lifecycle/shipments.service.lifecycle.workspace.js` (`:183-312`); `src/modules/shipments/workspace/shipments.workspace.logistics.js` (`:225-344`); `src/modules/shipments/lifecycle/shipments.service.lifecycle.scanner.js` (`:72,112,275`); `src/modules/shipments/lifecycle/shipments.lifecycle.constants.js` (`:24-34`); `src/modules/shipments/shipments.routes.js` (GET route map).
- Portal: `src/features/shipments/lib/shipment-ui.ts`; `src/features/shipments/components/ShipmentsListView.tsx`; `src/features/shipments/components/ShipmentDetailView.tsx`; `src/messages/en.json:120-159`; `src/messages/ar.json` (status block).
- Mobile: `src/features/shipments/workspace/lib/driverWorkspace.types.ts`; `src/features/shipments/workspace/components/WorkspaceShipmentCard.tsx`; `getDriverWorkspace.api.ts`; `LogisticsWorkspaceShipmentCard.tsx:51`; API-endpoint grep across `src`.

**Key line anchors:** `shipments.controller.js:1405` (raw list status), `:42-81` (raw `formatShipment`), `:776-786` (`formatShipmentStatus` DisplayValue), `:874-889` (`formatCurrentHolder`), `:970` (detail DisplayValue); `workspace.js:200-204,225-229` (raw driver workspace); `shipments.workspace.logistics.js:273` (`{kind_key,label}`); portal `ShipmentsListView.tsx:530-532`, `shipment-ui.ts:81,84,113-119`, `en.json:126,144`, `ar.json:144`; mobile `driverWorkspace.types.ts:53-57,79-83`.

**Tests inspected (pin current behavior):** `tests/shipments.list.endpoint-spec.test.js` (raw `current_status: 'in_transit'`; `:245` rejects non-canonical filter); `tests/shipments.driver-workspace.service.test.js` (raw fixtures); `tests/shipments.response-shape.test.js:252-254` ("canonical raw shipment response shape"); portal `ShipmentsListView.test.tsx:202,295,313,400` (pins local translation + client tab→status filter). **Tests recommended/missing:** cross-surface `current_status.key` parity test (list vs detail vs scanner); exact-keys leak-proof list assertion modeled on `tests/shipments.logistics-workspace.service.test.js:520-555`; portal assertion that `shipments_ui.status.*` is gone; mobile validator test for the DisplayValue shape. **Focused suites a future builder should run:** API `shipments.list.endpoint-spec`, `shipments.driver-workspace.service`, `shipments.response-shape`, `shipments.logistics-workspace.service`, `shipments.detail.endpoint-spec`; portal `ShipmentsListView.test.tsx`, `ShipmentDetailView.test.tsx`; mobile `getDriverWorkspace.api.test`, `driverWorkspace.types` tests.

---

## Final Report

- **cwd:** `/Users/Faris/shanoo/shanoo-api`
- **branch:** `main` (`...origin/main`); portal `main`, mobile `main` — all clean before this doc.
- **files changed:** `docs/architecture/shipment-status-display-contract-audit.md` (this file) only. No runtime/test/config/client changes.
- **audit doc:** created.
- **final `git status --short --branch` (shanoo-api):** `## main...origin/main` plus `?? docs/architecture/shipment-status-display-contract-audit.md` (the only untracked item).
- **readiness:** **Needs product decision first** — Stage 1 (API canonicalization) is builder-ready, but the full F2 fix (portal label, tab ownership, filter discovery) is blocked on D1/D2/D3 in §4. Hand Stage 1 to a builder now only if D1 is resolved as "reuse existing backend `statusCreated` label unchanged"; otherwise resolve D1 first.
