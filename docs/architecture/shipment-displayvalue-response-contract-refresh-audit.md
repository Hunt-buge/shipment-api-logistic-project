# Shipment DisplayValue Response-Contract Refresh Audit (Stage C)

- **Type:** read-only audit. No runtime/test/package/client edits. One doc artifact only.
- **Date:** 2026-05-17.
- **cwd:** `/Users/Faris/shanoo/shanoo-api`.
- **Repo states (preflight):** API `main` clean; portal `main` clean; mobile `main` clean (no diff/staged/untracked anywhere).
- **Stage A present on API main:** yes — `419b409 feat: use awaiting pickup as first-mile shipment status`; verified in code (`shipments.service.create.js:1109` writes `awaiting_pickup`, `eligibility.js:101` `isAwaitingPickupStatus`).
- **Stage B present on API main:** yes — `fe0732c` / merge `be799b6 rename collection status to ready for collection`; verified in code (`shipments.lifecycle.constants.js:28` = `ready_for_collection`; projection writers `events.projection.js:252,280` emit `ready_for_collection`; no `ready_for_pickup` in runtime).
- **Authority:** current code/tests are truth. Old F2 audit content treated as historical only; every claim below re-verified against current code line anchors. The canonicalization plan was consulted only as a background checklist after code inspection.
- **Laws in scope:** Universal Runtime Hygiene (no duplicate contract vocabulary/shape, no compatibility shim/dual shape, no display ownership in renderers) and Translation Ownership (backend-owned lifecycle text must come from backend message keys/`mapReadableMessage` and be emitted as DisplayValues; clients render `.label` verbatim, may use `key` only for branching/icons/tests).

---

## 1. Findings First

### F-C1 — [HIGH · user-facing now] Portal list translates the backend lifecycle status enum in a portal-owned catalogue

- **Anchors:** `shanoo-portal/src/features/shipments/components/ShipmentsListView.tsx:530-532` renders `{row.current_status ? t(\`shipments_ui.status.${row.current_status}\`) : t('shipments_ui.status.unknown')}`. Catalogue: `shanoo-portal/src/messages/en.json:143-153` (`shipments_ui.status.{created,awaiting_pickup,in_transit,out_for_delivery,delivered,unknown}`) and the `ar.json` mirror. `normalizeRow` (`ShipmentsListView.tsx:89`) types `current_status` as raw `string | null`.
- **Current behavior:** the portal maps the backend lifecycle enum key to a label from its own i18n catalogue.
- **Why it violates:** direct Translation Ownership violation — a backend-owned lifecycle status is translated in the portal from a duplicated catalogue rather than rendered from a backend DisplayValue `.label`.
- **Aggravating drift:** the catalogue is already stale vs Stage B canonical statuses — it has **no `ready_for_collection`** entry (Stage B's persisted last-mile status), no `delivery_failed`/`returning`/`returned`/`cancelled`, and relabels `created` → `"Ready for Pickup"`. A `ready_for_collection` shipment in the list renders a missing-key/`unknown` label today. So this is both a law violation and a live correctness bug.
- **Required direction:** API list must emit `current_status` as a backend DisplayValue; portal must render `.label` verbatim and the `shipments_ui.status.*` catalogue must be deleted (not extended).

### F-C2 — [HIGH · root cause] API shipment list emits raw lifecycle enums, not DisplayValues

- **Anchors:** `src/modules/shipments/shipments.controller.js:1405` `current_status: shipment.current_status || null`; `:1406-1414` `current_holder` emitted as `flattenHolderRefs(...) + display_name` (raw holder_type + ids + a resolved name, **no localized DisplayValue**); the list row has **no `delivery_type`/`handover_method`**.
- **Current behavior:** `listShipments` returns the raw persisted enum for `current_status` and a raw/flattened `current_holder`. Contrast the detail/tracking/scanner path which already emits DisplayValues via `formatShipmentStatus`/`formatCurrentHolder` (`shipments.controller.js:662,692,776,970,1061`).
- **Why it violates:** same lifecycle concept has two contract shapes across surfaces (DisplayValue in detail/scanner, raw in list) — duplicate/inconsistent contract vocabulary (Hygiene) and it forces the portal translation in F-C1 (Translation Ownership). This is the root cause; F-C1 is the downstream symptom.
- **User-facing now:** yes (via the portal list).
- **Required direction:** list `current_status` → DisplayValue using the existing `formatShipmentStatus`; decide the canonical list `current_holder` shape (see §3).

### F-C3 — [MEDIUM · machine-only risk] API driver workspace emits raw `current_status` / `current_holder` / `delivery_type`

- **Anchors:** `src/modules/shipments/lifecycle/shipments.service.lifecycle.workspace.js:200-204` (`formatDriverWorkspaceShipment`) and `:225-229` (`formatDriverWorkspaceCompletedShipment`) emit raw `current_status`, `current_holder`, `delivery_type` alongside the canonical DisplayValue `task` and the data-owned `display` block.
- **Current behavior:** raw lifecycle enums are in the response contract. Mobile validates them as raw (`shanoo-mobile/src/features/shipments/workspace/lib/driverWorkspace.types.ts:53-57`) but **does not render them** — `WorkspaceShipmentCard.tsx` / `WorkspaceCompletedShipmentCard.tsx` render only `task.label` and `display.*.label`; grep found no mobile non-test/non-type read of `.current_status`/`.current_holder`/`.delivery_type` for rendering or branching.
- **Why it risks:** not a live Translation Ownership violation (not rendered), but it is raw lifecycle vocabulary duplicated into a client-facing contract that nothing consumes — a hygiene/contract-rot risk and a future trap (any client that starts rendering it would re-introduce F-C1).
- **User-facing now:** no (machine-only / unused passthrough).
- **Required direction:** decision needed — either canonicalize to DisplayValue (parity with detail) or remove the raw fields from the driver-workspace contract. Do not leave undocumented raw lifecycle passthrough.

### F-C4 — [LOW · machine-only, acceptable] API `formatShipment` raw lifecycle fields on create/assign/unassign/GET-by-id

- **Anchors:** `src/modules/shipments/shipments.controller.js:42` `formatShipment` emits raw `delivery_type:54`, `handover_method:55`, `current_status:73`, `current_holder:74`; callers `:283` (create 201), `:334` (assign), `:355` (unassign), `:436` (`GET /shipments/:id`).
- **Current behavior:** a raw machine-shaped shipment record. No evidence any client renders these as lifecycle labels (portal detail uses the DisplayValue detail view `ShipmentDetailView.tsx:100,347` `current_status.{key,label}`; portal list uses the list endpoint; mobile uses the DisplayValue shipment-view/scanner contracts).
- **Why it is acceptable:** this is the machine/echo record after a write and a raw fetch; raw enums for machine branching are not automatically violations (interpretation rule). It becomes a violation only if a client renders it.
- **User-facing now:** no (no client renders it as a label per current code).
- **Required direction:** explicitly **exclude from Stage C** as a documented machine-only contract — but record the decision; do not silently leave it ambiguous.

### F-C5 — [INFO · not a violation] Portal tab labels and tab→status filter tokens are UI chrome / query policy

- **Anchors:** `shanoo-portal/src/features/shipments/lib/shipment-ui.ts:113-122` `TAB_STATUS_MAP` / `backendStatusesForTab`; sent as the `current_status` query param in `ShipmentsListView.tsx:224-232`. Tab labels `en.json:126-130` `tab_*` (`tab_created: "Ready for Pickup"`, etc.).
- **Current behavior:** tabs group canonical backend status tokens into product tabs; the joined tokens are sent as a backend query filter, validated server-side (`tests/shipments.list.endpoint-spec.test.js:242-245` rejects unknown values).
- **Why it is fine:** the filter values are backend query tokens, not user-facing labels (interpretation rule: filter tokens may stay raw enum). The `tab_*` strings are frontend navigation chrome (interpretation rule: tab labels may be UI chrome) and stay frontend-owned.
- **Required direction:** leave as-is. Do NOT delete `tab_*` chrome keys; do NOT conflate `TAB_STATUS_MAP` tokens with display labels. (Only caveat: the tokens already correctly include Stage B `ready_for_collection` at `shipment-ui.ts:115` — consistent.)

### F-C6 — [INFO] Detail / tracking / scanner / logistics-workspace already DisplayValue-correct

- **Anchors (API):** `formatShipmentStatus` (`shipments.controller.js:776`) → `{key,label}` via `SHIPMENT_STATUS_KEYS` + `mapReadableMessage`; consumed by `buildBaseShipmentView` (`:970`), detail context (`:1061-1073` holder/handover/delivery_type DisplayValues), scanner shipment (`buildScannerActionShipment`). Logistics workspace (`workspace/shipments.workspace.logistics.js:308-340`) emits `bucket`/`queue_state`/`attention` DisplayValues, canonical `task`, and `display.current_holder` = `{kind_key,label}` (kind_key for icon/branching + resolved data name); **no raw `current_status`/`delivery_type` leak**.
- **Anchors (clients):** portal detail `ShipmentDetailView.tsx:100,347-349,394,471,475` renders `current_status.label`/holder/delivery_type/handover_method `.label` verbatim. Mobile shipment view `shipmentView.types.ts:56,63,70-71` and scanner `scannerResult.types.ts:34,38,48-49` validate DisplayValues and render `.label`.
- **Status:** compliant. No Stage C change required here. Backend status message keys exist for every canonical status incl. `ready_for_collection` (`messageKeys.shared.json:370-379`, `responseMessages.js:19-28` AR / `:459-468` EN).

---

## 2. Current Surface Map

| Surface | Field(s) | Current shape | Rendered to user? | Display-text owner | Stage C action |
|---|---|---|---|---|---|
| API shipment list (`controller.js:1400-1438`) | `current_status` | raw enum string | yes (portal list) | none (portal translates) | **change** → DisplayValue |
| API shipment list | `current_holder` | flattened refs + `display_name` | yes (portal list shows holder name) | data name OK; type raw | **change/decision** (holder shape, §3) |
| API shipment list | `delivery_type`/`handover_method` | absent | n/a | n/a | leave (add only if a client needs it — decision) |
| API `formatShipment` create/assign/unassign/GET `:id` (`:42`,`:283`,`:334`,`:355`,`:436`) | `current_status`,`current_holder`,`delivery_type`,`handover_method` | raw | no (machine/echo) | n/a | **leave** — document as machine-only |
| API detail/tracking (`buildBaseShipmentView`) | `current_status`,`current_holder`,`delivery_type`,`handover_method` | DisplayValue | yes | backend | leave (compliant) |
| API scanner (`buildScannerActionShipment`) | status/holder/delivery_type | DisplayValue | yes | backend | leave (compliant) |
| API driver workspace (`workspace.js:200-204,225-229`) | `current_status`,`current_holder`,`delivery_type` | raw | no (mobile validates, never renders) | n/a | **decision** → canonicalize or remove |
| API driver workspace | `task`, `display.*` | DisplayValue / data | yes | backend / data | leave (compliant) |
| API logistics workspace (`workspace.logistics.js:308-340`) | `bucket`,`queue_state`,`attention`,`task`,`display.current_holder` | DisplayValue / `{kind_key,label}` / data | yes | backend / data | leave (compliant) |
| Portal shipment list (`ShipmentsListView.tsx:530-532`) | `current_status` | `t('shipments_ui.status.'+key)` | yes | **portal catalogue (violation)** | **change** → render backend `.label` |
| Portal shipment detail (`ShipmentDetailView.tsx:100,347`) | `current_status` etc. | `{key,label}` `.label` | yes | backend | leave (compliant) |
| Mobile shipment view (`shipmentView.types.ts`) | `current_status` etc. | DisplayValue | yes | backend | leave (compliant) |
| Mobile scanner (`scannerResult.types.ts`) | status/holder/delivery_type | DisplayValue | yes | backend | leave (compliant) |
| Mobile driver workspace (`driverWorkspace.types.ts:53-57`) | `current_status`,`current_holder`,`delivery_type` | raw (validated, not rendered) | no | n/a | **decision** — follows F-C3 |
| Mobile logistics workspace (`LogisticsWorkspaceShipmentCard.tsx:51`) | `display.current_holder.label` | DisplayValue/data | yes | backend/data | leave (compliant) |

---

## 3. API Contract Recommendation

- **Shipment list `current_status`:** emit the existing DisplayValue `{ key, label }` produced by `formatShipmentStatus(shipment.current_status, locale)` (already used by detail/scanner). No new vocabulary, no new message keys (all exist). This is the one unambiguous, code-justified change.
- **Shipment list `current_holder`:** **decision needed.** Detail uses `formatCurrentHolder` → `{ type: {key,label}, display_name }`; logistics workspace uses `{ kind_key, label }`; the list currently emits flattened raw refs + `display_name`. Recommended target: reuse the detail `formatCurrentHolder` shape (`{ type: DisplayValue, display_name }`) so the holder *type* is a backend DisplayValue and the name stays data-owned — but confirm the portal list only needs holder *name* + type label (it currently shows `current_holder.display_name`). Do not invent; if the portal only renders the name, the minimal compliant shape is `{ type: {key,label}, display_name }`. **Mark as decision: confirm portal list holder rendering need before fixing the shape.**
- **Shipment list `delivery_type`/`handover_method`:** currently absent and no client requests them on the list. Recommendation: do not add. If a list consumer needs them later, add as DisplayValue (never raw). No action this stage.
- **Raw `formatShipment` (create/assign/unassign/GET `:id`):** keep raw; **explicitly document as a machine/echo contract excluded from Stage C** (no client renders it as lifecycle text). Add a contract comment, not a shape change.
- **Driver workspace raw lifecycle fields:** **decision needed.** No client renders or branches on them (mobile validates-only). Options: (a) remove `current_status`/`current_holder`/`delivery_type` from the driver-workspace contract (preferred if truly unused — eliminates the trap), or (b) canonicalize to DisplayValue for parity. Cannot pick from code alone because removal is a client-contract change requiring confirmation that no unreleased client work depends on them.
- **Logistics workspace holder shape:** leave `{ kind_key, label }` (kind_key is a branching/icon key; label is a resolved data name). Compliant; do not churn for cosmetic parity with detail unless a single holder contract is separately decided.

---

## 4. Client Lockstep Impact

**Portal (lockstep required with the list API change):**
- `src/features/shipments/components/ShipmentsListView.tsx`: `normalizeRow` (`:89`) `current_status` type `string | null` → DisplayValue `{key,label}`; render site `:530-532` → render `row.current_status?.label` verbatim; the `unknown` fallback becomes the backend `shipment.status.unavailable` label or a neutral non-lifecycle UI string.
- `src/messages/en.json` + `ar.json`: **delete** the `shipments_ui.status.*` block (`en.json:143-153` + ar mirror) — backend-owned lifecycle labels duplicated in the client.
- **Keep** `shipments_ui.tab_*` (UI chrome) and `shipments_ui.col_status` (column header chrome) and `TAB_STATUS_MAP` (query tokens).
- Tests: `ShipmentsListView` list tests asserting `t('shipments_ui.status.*')` / raw `current_status` must change to assert the rendered backend `.label`; `shipment-ui.test.ts` tab/filter tests stay (filter tokens unchanged).

**Mobile (lockstep only if F-C3 decision changes the driver-workspace contract):**
- If driver-workspace raw fields are removed or DisplayValue-ized: `src/features/shipments/workspace/lib/driverWorkspace.types.ts:53-57` validators change; `WorkspaceShipmentCard`/`WorkspaceCompletedShipmentCard` need no render change (they don't render these); validator/render tests for driver workspace update.
- If F-C3 decision is "leave + document": **no mobile change**.
- Mobile shipment view / scanner / logistics workspace: **no change** (already DisplayValue).

**Frontend translation keys to delete:** portal `shipments_ui.status.*` (en+ar).
**UI chrome keys that stay:** portal `shipments_ui.tab_*`, `shipments_ui.col_status`, holder/empty placeholders that are not backend lifecycle labels.

---

## 5. No-Fuckery / Forbidden Approaches

Explicitly rejected for Stage C:
- Portal/mobile translating backend lifecycle enum keys (the F-C1 pattern) — must be deleted, not relocated.
- Client title-casing / de-snaking / prettifying backend keys into labels.
- API returning **both** raw `current_status` and a DisplayValue on the same surface as a migration shim.
- `string | DisplayValue` union validators/types on any client.
- Hidden fallback labels that mask a missing backend label (e.g. client `unknown` catalogue standing in for a backend status).
- Keeping the portal `shipments_ui.status.*` catalogue "just in case" after the list renders backend `.label`.
- Changing `TAB_STATUS_MAP`/tab tokens or `tab_*` labels as part of Stage C — they are query policy / UI chrome, out of scope; do not conflate with display labels.
- Inventing a list `current_holder` shape or adding list `delivery_type` without confirming a real client need.

---

## 6. Suggested Implementation Slices

Recommended: **two slices, list first; driver-workspace is a separate decision-gated slice.**

- **Slice C1 — List status DisplayValue (API + portal lockstep). Builder-ready.**
  - API: `shipments.controller.js:1405` → `current_status: formatShipmentStatus(shipment.current_status, locale)` (reuse existing formatter; ensure list handler has request locale, same as detail). No new keys/vocabulary.
  - Portal: render `row.current_status.label`; delete `shipments_ui.status.*` (en+ar); update list tests.
  - Why one lockstep slice: the raw→DisplayValue change is a breaking response-shape change for the one portal consumer; must ship together (no dual shape).

- **Slice C2 — List `current_holder` shape (API + portal lockstep). Decision-gated.**
  - Blocked on the §3 holder decision (confirm exactly what the portal list renders for holder). Then align list holder to the chosen backend-owned shape and update portal `normalizeRow`/tests.
  - Kept separate from C1 so the unambiguous status fix is not blocked by the holder decision.

- **Slice C3 — Driver-workspace raw lifecycle fields. Decision-gated, not builder-ready.**
  - Blocked on the F-C3 decision (remove vs canonicalize). Mobile lockstep only if the contract changes. No portal impact.

- **Out of scope / no slice:** `formatShipment` raw machine record (document-only), logistics workspace, detail/tracking/scanner, mobile shipment view/scanner (all compliant).

---

## 7. Tests Required

- **API list endpoint** (`tests/shipments.list.endpoint-spec.test.js:138-139,187-192`): change assertions from raw `current_status: 'in_transit'` / raw `current_holder` to the DisplayValue shape; add a case asserting `current_status.key` is the canonical token and `.label` comes from the dictionary (EN+AR); keep the filter-validation cases (`:216-245`) unchanged (query tokens stay raw).
- **API list scoping** (`tests/shipments.list-scoping*.test.js`): adjust any shape assertions touching `current_status`/`current_holder`.
- **API controller formatter**: add/extend a focused test that the list builder uses `formatShipmentStatus` (parity with detail: same `key` for the same status).
- **Portal list** (`ShipmentsListView` tests): assert the badge renders the backend `.label` verbatim and that **no** `shipments_ui.status.*` key is resolved; assert the catalogue deletion via an i18n/grep guard.
- **Portal grep guard:** CI/test grep proving no `t('shipments_ui.status.` (or `shipments_ui\.status\.`) usage remains.
- **Mobile:** only if F-C3 changes the contract — update `driverWorkspace.types.ts` validator tests; otherwise none.
- **No broad suites needed for the audit itself.** Do not weaken existing tests; update them to the new canonical DisplayValue shape.

---

## 8. Readiness

**Not ready — product/API contract decision needed.**

- **Slice C1 (list `current_status` → DisplayValue) is builder-ready now** and is the highest-value, unambiguous, law-compliant fix (closes the live F-C1 violation + the `ready_for_collection` rendering bug).
- The overall Stage C is **not** fully builder-ready because two decisions must be made before C2/C3:
  1. **List `current_holder` target shape** — confirm exactly what the portal list renders for holder (name only? type label?) so the backend-owned shape is chosen without inventing contract (F-C2/§3, Slice C2).
  2. **Driver-workspace raw lifecycle fields** — decide remove vs canonicalize-to-DisplayValue, since nothing renders them today and removal is a client-contract change (F-C3, Slice C3).

Recommended path: ship Slice C1 as a standalone API+portal lockstep builder prompt immediately; gate C2 and C3 on the two decisions above.

---

## Evidence / Checks

- Preflight: `git status --short --branch` / `git diff --name-only` / `--cached` / `ls-files --others` for all three repos → all `## main...origin/main`, no changes.
- `git log --oneline` (API) → Stage A `419b409`, Stage B `fe0732c`/`be799b6` present; verified in code.
- `git diff --check` → clean.
- `npm run --silent deployment:notes` → two pending migration entries (awaiting-pickup, ready-for-collection); these are deployment handoff only and do **not** affect Stage C response contracts (excluded per interpretation rules).
- API searches: `rg current_status|current_holder|delivery_type|handover_method|formatShipment|formatShipmentStatus|SHIPMENT_STATUS_KEYS|PACKAGE_STATUS_KEYS|mapReadableMessage|DisplayValue src/modules/shipments tests`; `rg shipment.status.|statusReady|awaiting_pickup|ready_for_collection|ready_for_pickup src tests docs/deployment package.json scripts` (no `ready_for_pickup` in runtime — Stage B confirmed).
- Portal searches: `rg current_status|shipments_ui\.status|backendStatusesForTab|TAB_STATUS_MAP|ready_for_collection|.label|DisplayValue` over `src/features/shipments`, `src/messages`.
- Mobile searches: `rg current_status|DisplayValue|ready_for_collection|awaiting_pickup` over `src` — driver-workspace raw fields validated but not rendered; shipment-view/scanner/logistics are DisplayValue.
- Key line anchors read directly: `shipments.controller.js:42-82,283,334,355,436,662,692,776,970,1061-1073,1386-1442`; `workspace.js:185-243`; `workspace.logistics.js:95,159-197,229-340`; `messageKeys.shared.json:366-379`; `responseMessages.js:18-28,455-468`; portal `ShipmentsListView.tsx:50,76-89,224-232,402,527-532`, `shipment-ui.ts:88-122`, `en.json:124-153`, `ShipmentDetailView.tsx:100,347-475`; mobile `driverWorkspace.types.ts:53-58`, `shipmentView.types.ts:13-74`, `scannerResult.types.ts:34-49,83-175`, `WorkspaceShipmentCard.tsx:42-58`, `LogisticsWorkspaceShipmentCard.tsx:51`.

---

## Final Report

- **cwd:** `/Users/Faris/shanoo/shanoo-api`
- **API branch/status:** `main` (`...origin/main`), clean.
- **Portal branch/status:** `main` (`...origin/main`), clean.
- **Mobile branch/status:** `main` (`...origin/main`), clean.
- **Stage A present:** yes (`419b409`, verified in code). **Stage B present:** yes (`fe0732c`/`be799b6`, verified in code).
- **audit doc path:** `docs/architecture/shipment-displayvalue-response-contract-refresh-audit.md`
- **files changed:** this audit doc only.
- **checks/searches run:** preflight git (×3 repos), `git diff --check` (clean), `deployment:notes` (informational, not Stage C), the required API/portal/mobile rg sweeps, targeted line-anchor reads. No test suites run (read-only audit; claims verified by code inspection).
- **no runtime/test/package/client changes:** confirmed.
- **no commit / no push:** confirmed.
- **Readiness:** Not ready — product/API contract decision needed (holder shape + driver-workspace raw fields). Slice C1 (list `current_status` → DisplayValue) is independently builder-ready.
