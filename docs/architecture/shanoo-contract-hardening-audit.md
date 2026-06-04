# Shanoo Contract Hardening Audit

- **Type:** read-only audit. No runtime code, tests, docs (other than this file), staging, commits, or pushes were modified.
- **Date:** 2026-05-16.
- **Scope:** shanoo-api, shanoo-mobile, shanoo-portal.
- **Method:** foundational docs (`implementation-laws.md`, `ai-development-prompting-guide.md`) read first as audit lens only; six parallel code/test deep-dives; highest-severity claims re-verified directly against source. Code and tests are treated as authoritative; docs as context only.

## 0. One-paragraph answer to the core question

Shanoo's **inbound** walls are already strong: every state-mutating route except one has an express-validator chain, and every Mongoose schema is closed (`strict:true` default, no `Mixed`, no `strict:false`, typed refs, enums, good unique/partial indexes). The contract walls that are **missing or porous** are all on the **outbound and cross-surface** side: (1) there is no outgoing response validation anywhere and response shaping is hand-duplicated per controller; (2) the _same_ lifecycle truth is emitted in _different shapes_ on different surfaces (detail emits `{key,label}` DisplayValues, the shipments list and driver workspace emit raw enum strings), which has already forced the portal into a translation-ownership violation; (3) lifecycle "hard-truth" custody fields are mutated by blind `_id`-only `$set` with no compare-and-swap or document version, so two concurrent eligible writers can corrupt custody/route state with no DB backstop; (4) contract vocabulary is duplicated without drift guards and has already silently drifted (portal ships status values that do not exist in the API). The recommendation is **incremental hardening of the existing JS/Mongo boundaries**, not a rewrite and not a new SQL service — with one narrowly-scoped exception called out in §6.

---

## 1. Findings First (severity ordered)

### F1 — [CRITICAL] Lifecycle hard-truth fields are written by blind `_id`-only `$set` with no compare-and-swap or document version

`src/modules/shipments/shipments.repository.js:234` (`updateShipmentCustodyTransfer`), `:264` (`updateShipmentProjection`), `:293` (`updateShipmentCurrentAccountId`), `:313` (`updateShipmentRouteChain`) all call `findByIdAndUpdate(id, { $set: ... }, { runValidators: true })` keyed on `_id` only. `src/modules/shipments/shipments.model.js` declares only `timestamps` (`:473`) — no `optimisticConcurrency`, no `versionKey` guard (verified: `rg optimisticConcurrency|versionKey` returns nothing). The shipment baseline that feeds eligibility/projection is read _before_ the event transaction, not re-read with `{ session }` inside it (`src/modules/shipments/lifecycle/shipments.service.lifecycle.events.js:421`).

- **Owner:** JS service-layer eligibility checks only. **DB-enforced:** no.
- **Why it matters:** `current_status`, `current_holder`, `current_account_id`, `route_chain.hops` are the system's custody truth. Two concurrent actions that both pass eligibility (read at different times) both write; last-writer-wins silently. The unique `{shipment_id, sequence_no}` event index serializes the _event append_ but not the eligibility read that drove it.
- **Concrete failure:** simultaneous `transfer_to_account` and `dispatch_to_driver` on one shipment — both read `in_transit`, both succeed; custody points at one target while `route_chain` reflects the other, permanently inconsistent, with no error surfaced.
- **Hardening suggested:** conditional update (expected-state predicate in the filter) and/or Mongoose `optimisticConcurrency` on the shipments schema; re-read the baseline with `{ session }` inside the transaction. This is the one place where mutable-document flexibility is provably _dangerous_ (see §6) and is addressable incrementally — no new service required.

### F2 — [HIGH] The same lifecycle truth is emitted in inconsistent contract shapes across surfaces; this has already produced a translation-ownership violation in the portal

The detail endpoint emits status/holder/delivery_type as DisplayValue `{key,label}` (`src/modules/shipments/shipments.controller.js:797-858`). The **shipments list** endpoint emits the same fields raw: `current_status: shipment.current_status || null` (`src/modules/shipments/shipments.controller.js:1414`, also `:69-70`, `:1532`). The **driver workspace** rows also emit raw `current_status`/`current_holder`/`delivery_type` (`src/modules/shipments/lifecycle/shipments.service.lifecycle.workspace.js:202-225`), while the **logistics workspace** correctly DisplayValue-wraps them (`src/modules/shipments/workspace/shipments.workspace.logistics.js:95-97`).

Because the list ships a bare enum, the portal is forced to re-localize it locally: `shanoo-portal/src/features/shipments/components/ShipmentsListView.tsx:517` does `t(`shipments_ui.status.${row.current_status}`)`, and `shanoo-portal/src/messages/en.json:144` relabels `created` → `"Ready for Pickup"` (also `tab_created` `:126`). The detail page renders the backend label verbatim (correct). **Result: the same shipment's status can read differently on the list vs the detail page**, and the portal owns a parallel copy of backend lifecycle vocabulary — a direct violation of `implementation-laws.md` §2.1–§2.3 ("Backend-owned lifecycle concepts must not be translated in portal or mobile"; "must be emitted as a DisplayValue").

- **Owner today:** split — detail/logistics-workspace = backend DisplayValue; list/driver-workspace = raw enum + client relabel.
- **Hardening suggested:** make every surface that emits a lifecycle enum emit the canonical DisplayValue (a backend-owned response-contract module for the shipment summary shape), then delete the portal `shipments_ui.status.*` catalogue and the relabel.

### F3 — [HIGH] Three non-polymorphic action descriptor contracts make cross-surface consistency fragile

There is no single action-descriptor builder. Detail `next_action` (`src/modules/shipments/lifecycle/shipments.service.lifecycle.next_action.js:44-208`) emits `{key,label,endpoint,method,requires,enabled,disabled_reason}`. The logistics workspace correctly reuses it (`shipments.workspace.logistics.js:299-321`). But the **scanner** resolver (`src/modules/shipments/lifecycle/shipments.service.lifecycle.scanner.js:130-137`) is a separate cascade emitting `{key,label,screen,endpoint,method}` with `requires/enabled/disabled_reason` back-filled only later in the controller envelope (`shipments.controller.js:619-654`); parity with detail is asserted by prose comments only (`scanner.js:171-173`). The **driver workspace** builds a _third_ descriptor (`shipments.service.lifecycle.workspace.js:71-128`) using `type` (not `key`), with no `endpoint`/`method`/`requires`.

- **Concrete fragility:** for a driver-held `in_transit` to-address shipment, detail/scanner emit `{key:'confirm_delivery', endpoint, method, …}` while the driver workspace emits `{type:'deliver', enabled:false}` with no endpoint to call. That may be intentional workspace UX, but it means clients cannot treat workspace `task` and detail `next_action` polymorphically. Any refactor toward one resolver risks silent breakage because no cross-surface test pins equivalent meaning across the descriptor shapes (only the scan↔track parity contract test does, `tests/shipments.scan-track-action-parity.contract.test.js:244-302`).
- **Hardening suggested:** one canonical descriptor builder consumed by all three surfaces; a cross-surface contract test pinning equivalence for the same shipment+actor.

### F4 — [HIGH] `POST /auth/verify-code` has zero request validation on an unauthenticated, token-issuing, state-mutating endpoint

`src/modules/auth/auth.routes.js:97`: `router.post('/verify-code', authController.verifyCode)` — no validator chain, no `validateRequest`. `auth.validation.js` exports only `requestCodeValidation` (`:12`); no `verifyCodeValidation` exists. The sibling `request-code` route (`auth.routes.js:43`) is fully validated. The controller blindly destructures `{phone_number, purpose, code}`.

- **Why it matters:** this is the highest-value unauthenticated state-mutating endpoint in the system (OTP verification + session/token issuance) and is the _only_ state-mutating route with no wire-layer contract. Malformed/typed-wrong/missing input (`code` as object/array, missing `purpose`) enters the OTP+session path with shape enforcement left entirely to downstream code.
- **Hardening suggested:** add the missing express-validator chain to match the established per-route pattern. Smallest, highest-certainty fix in this audit.

### F5 — [HIGH] No outgoing response validation anywhere; response shaping is hand-duplicated per controller

Verified: no `validateResponse`/Joi/Zod/Ajv on any outbound path in shanoo-api. Each resource has its own hand-written whitelist serializer (`formatShipment` `shipments.controller.js:38-77`, `formatContact` `contacts.controller.js:51-71`, `formatPartner` `partners.controller.js:52-70`, inline literals in `package_types.controller.js`, etc.). Today the whitelists hold — no raw `res.json(doc)` / `data: doc.toObject()` leak was found — but the safety is **convention-only with no guardrail**. Any future `data: serviceResult` edit leaks `_id`/`__v`/internal `account_id`/`user_id`/`route_chain` internals and nothing would catch it. The portal does **zero** response validation (zod is used in exactly one file, `MemberFormModal.tsx`, for form input only — every API response is `as`/`normalize` cast); mobile validates its four primary read models strictly but its auth/bootstrap path is fully `any` (F7).

- **Hardening suggested:** an API-owned response-contract module per resource, asserted in dev/test (outgoing validation) — the single highest-leverage move (see §7).

### F6 — [HIGH] Duplicate contract vocabulary without drift guards; one client copy has already silently drifted to non-existent values

Canonical lifecycle vocabulary lives in `src/modules/shipments/lifecycle/shipments.lifecycle.constants.js` (frozen `SHIPMENT_STATUSES`, `HOLDER_TYPES`, etc.) and is correctly imported by the model and validation layers, and pinned by `tests/shipments.lifecycle-constants.test.js`. But:

- `shipments.controller.js` — the layer the client actually consumes — does **not** import the canonical constants and re-declares the holder enum twice with no drift guard: `HOLDER_TYPE_KEYS` (`:812-819`) and `V3_HOLDER_TYPES` Set (`:874-881`). Contrast `route_chain/shipments.route_chain.custody.js:67-73`, which keeps a local copy _but throws on drift_. If canonical `HOLDER_TYPES` changes, the detail holder block silently drifts/omits instead of failing loudly.
- Status/event literals are re-declared ad-hoc across `shipments.service.timeline.js:14-32`, `events/shipments.events.projection.js:40-52`, `lifecycle/shipments.service.lifecycle.events.js:36-50`, with no guards; two separately-named terminal-status sets exist (`shipments.service.js:49` `TERMINAL_ASSIGNMENT_STATUSES` vs `shipments.controller.js:795` `COMPLETED_STATUSES`) — the `HOP_TYPE_*` vs `ROUTE_HOP_TYPE_*` smell from `implementation-laws.md` §5.
- **Already drifted:** `shanoo-portal/src/features/shipments/lib/shipment-ui.ts:81,84` ships status options `picked_up` and `failed` — **neither exists in canonical `SHIPMENT_STATUSES`** (`picked_up` is an event type; the real status is `delivery_failed`). The client status filter contract is already wrong.
- **Hardening suggested:** import canonical constants in the controller (or add a drift-guard like `custody.js:67-73`); make status/holder vocabulary backend-emitted as DisplayValue so clients stop hardcoding it (ties to F2).

### F7 — [HIGH] Mobile auth/bootstrap path is fully unvalidated `any`, and the driver-vs-logistics workspace seam reimplements backend authority client-side

`shanoo-mobile/src/lib/bootstrap/sessionBootstrap.ts:43` (`validateIdentity(): Promise<any>`), `:69` (`validateAccountContext(meResponse: any)`) reach into `data.accounts[].account_type`/`is_active` with no validator. On top of that, `shanoo-mobile/src/features/shipments/workspace/lib/resolveWorkspaceKind.ts:8-24` hardcodes `LOGISTICS_ACCOUNT_TYPE="logistics"` and `LOGISTICS_ROLES={admin,operations}` and **drops the `shipments.view` capability check** the backend uses (per the recorded logistics-workspace auth seam). The branch policy is a parallel copy of backend route authority fed by unvalidated data.

- **Concrete failure:** backend adds a logistics role (e.g. `dispatcher`) or changes the capability gate → mobile routes that user to the wrong workspace endpoint and the backend 403s/empties, with no contract signal. Mobile and API silently disagree because the rule lives in two places.
- **Note (positive):** mobile's four primary read-model validators (scanner, shipment view, driver/logistics workspace) are strict exact-key allowlists that throw typed errors — strong drift defense; the exposure is concentrated in the un-allowlisted auth/bootstrap path.
- **Hardening suggested:** runtime-validate the bootstrap/account-context responses; make driver-vs-logistics authority a backend-emitted contract field rather than a client reimplementation.

### F8 — [MEDIUM] Mobile re-translates backend `message_key` against a mobile-owned catalogue and discards the server-localized `message`

`shanoo-mobile/src/lib/i18n/messageResolver.ts:23-48`: uses only `message_key`, snake→camelCases it, looks it up in mobile's i18n catalogue, and returns generic `error.generic` if absent — the backend's already-localized `message` is never shown. Several mobile feature catalogues (e.g. `en.ts:229` `scanner.lookup.shipment_not_found`) are mobile-authored copies of backend error/lifecycle vocabulary. Plus a local enum→label table for `account_type`/`role` (`en.ts:253-261`, consumed by `AccountScreen.tsx:79-92`). This is the `implementation-laws.md` §2.5 concern ("Clients must not transform backend `message_key` values").

- **Concrete failure:** backend adds/renames an error key → mobile shows "Something went wrong" instead of the real reason the backend already localized and sent.

### F9 — [MEDIUM] Endpoint contract tests are mostly happy-path `toMatchObject`; only the logistics-workspace surface is leak-proof

`tests/shipments.logistics-workspace.service.test.js:520-555` is the gold standard (exact `Object.keys`, broad `not.toHaveProperty`, raw-id substring checks). Almost everything else is weaker: `tests/shipments.detail.endpoint-spec.test.js:163-187` uses non-strict `toMatchObject`; detail-view, event-command, scanner-result, and create endpoint specs rely on `objectContaining` plus hand-maintained `.toBeUndefined()` denylists. There are zero snapshot tests. Consequence: (a) a newly leaked internal field, (b) a dropped/renamed DisplayValue `label`, and (d) a request validator silently widening to accept a new field would all pass on most surfaces. Enum changes are caught only at the canonical constants module, not at the controller/timeline/portal duplicates (F6).

### F10 — [MEDIUM] Mongoose route_chain structural invariants are validator-only and depend on every call site remembering `runValidators:true`

`shipments.model.js:212-287` (per-hop type/shape, max hops, single active hop, contiguous indexes) and the sender/recipient authority-field guards are path `.validate()` functions that do not run on `$set` unless `runValidators:true` is passed. It currently is passed at all four repo writers, but this is per-call-site convention; `bulkWrite`/`updateMany` or a new writer that omits it bypasses every route_chain invariant with no DB-level backstop. Related: `operator_settings` preferred-partner ref (`operator_settings.model.js`) and `partners.city_id` (`partners.model.js:25-28`, untyped ObjectId, no `ref` — contrast `contacts.city_id`) are loose foreign keys enforced only in JS.

### F11 — [LOW] Strict mobile allowlists make backend descriptors non-extensible without a coordinated mobile release

`shanoo-mobile/.../scannerResult.types.ts:159-161` and `shipmentView.types.ts:333-335` reject _any_ extra key. An additive, backward-compatible backend field addition causes mobile to hard-fail the whole scan/track flow. Deliberate and documented, but it means the action descriptor contract is effectively "exact shape," which constrains how F2/F3 hardening can roll out (clients must be released in lockstep, or the contract must carry an explicit version/extension policy).

### F12 — [LOW] Uncontracted error fallback leaks raw internal error strings

Unmapped service errors fall through to `res.status(400).json({message: error.message})` (e.g. `package_types.controller.js:25-27`, `auth.controller.js:100-102`, `contacts.controller.js:46-48`) — no stack/DB internals, but a raw internal string instead of a `message_key`. Low severity, but it is an uncontracted path outside the otherwise-consistent backend-owned error envelope.

---

## 2. Current Dirty State

Post-merge cleanup state: all three repos are on `main...origin/main`. `shanoo-mobile` and `shanoo-portal` are clean. `shanoo-api` has no tracked runtime/test diffs; the only dirty item is this untracked audit document.

| Repo          | Branch                    |
| ------------- | ------------------------- |
| shanoo-api    | `main` (`...origin/main`) |
| shanoo-mobile | `main` (`...origin/main`) |
| shanoo-portal | `main` (`...origin/main`) |

The audit reflects the current committed `main` baseline across API, mobile, and portal. **Dirty-state caveat:** `docs/architecture/shanoo-contract-hardening-audit.md` itself is untracked until committed.

---

## 3. Contract Boundary Map (discovered owners)

- **Inbound request shape** — owned by per-module `*.validation.js` express-validator chains + `src/middleware/validateRequest.js`. Strong and near-universal; one hole (F4). No schema engine; hand-built `body()/param()/custom()`. Shipment write surface is the strongest contract in the codebase (forbidden/legacy field rejection, person-snapshot whitelist, per-holder-type ref whitelist).
- **Persisted shape** — owned by Mongoose schemas. Strong: all closed, typed refs, enums, good unique/partial indexes (`tracking_id`, `{shipment_id,sequence_no}`, account-scoped uniques). Weak spot: lifecycle _transition integrity_ (F1) and validator-only structural invariants (F10).
- **Outbound response shape** — owned by scattered per-controller `formatX` whitelists + backend read-model builders (timeline, scanner, workspace). No central module, no runtime validation (F5). Two coexisting styles: rich DisplayValue (detail/logistics-workspace/timeline/scanner) vs raw enum (list/driver-workspace) (F2).
- **Lifecycle action descriptor** — _three_ owners (detail/next_action, scanner, driver-workspace), only two aligned (F3).
- **Lifecycle vocabulary** — canonically owned by `shipments.lifecycle.constants.js`, but re-declared without guards in the controller and read/projection path, and re-declared (already drifted) in the portal (F6).
- **Backend-owned labels / message_key** — owned by `messageKeys.shared.json` + `mapReadableMessage`; honored by API read models and portal detail view; violated by portal list view and mobile message resolver (F2, F8).
- **Client-side API contract** — mobile: strict runtime validators for read models (good) but `any` auth/bootstrap (F7); portal: no runtime validation at all, hand-maintained types with internal duplicates (F5). No shared/generated client in any repo.

---

## 4. Highest-Risk Contract Gaps (ranked by impact × likelihood)

1. **F1 — lifecycle lost-update corruption.** Impact: silent permanent custody/route inconsistency. Likelihood: any concurrent action on a hot shipment. No DB backstop. Highest risk.
2. **F2 — list/detail status divergence + portal relabel.** Impact: users see contradictory status; translation-ownership law violated. Likelihood: present today (`en.json:144` relabels `created`→"Ready for Pickup"; list re-translates raw key).
3. **F6 — portal already ships non-existent statuses** (`picked_up`, `failed`). Impact: status filter silently wrong/empty. Likelihood: present today.
4. **F3 — three action-descriptor shapes.** Impact: clients special-case per surface; refactor breakage. Likelihood: high on any lifecycle change; not cross-surface tested.
5. **F4 — unvalidated `verify-code`.** Impact: malformed input into token issuance. Likelihood: trivially reachable (unauthenticated).
6. **F5/F9 — no outbound validation + happy-path tests.** Impact: a future leak/DisplayValue-drop ships undetected. Likelihood: medium, compounding over time.
7. **F7 — mobile workspace authority reimplementation on `any` data.** Impact: wrong-workspace 403/empty. Likelihood: on any backend role/capability change.

---

## 5. Areas To Keep Flexible (do not over-harden)

- **Mongoose schemas generally.** They are already closed and well-indexed; adding a heavyweight schema/validation layer on top would be redundant. The flexibility of mutable documents is _useful_ everywhere except the lifecycle transition (F1).
- **`service_routes.templateHopSchema`** — intentionally permissive, per-type rules in `validateRouteTemplate`. Admin-authored, low-frequency; documented. Leave as-is.
- **The "smart timeline" projection-derived milestones** (`shipments.service.timeline.js`) — deliberately derives milestones from projection state, not only events. This is a product decision still evolving; hardening it into a strict event-only contract would slow timeline product discovery. Flag the divergence (timeline can assert a milestone the event log lacks) but do not freeze it.
- **Request validators as hand-built chains** — the per-module express-validator pattern is consistent and readable. Do not migrate to a schema engine just for uniformity; close the one gap (F4) instead.
- **Product copy / tab bucketing** that is genuinely frontend chrome (navigation, empty states) — keep frontend-owned. Only the _lifecycle status label_ is backend-owned; the tab grouping policy is a legitimate open product question (§8).
- **Runtime comment hygiene cleanup.** Existing runtime files still contain some planning/staging vocabulary in comments (`Phase`, old slice notes, proof-oriented wording). Treat this as a cleanup risk under `implementation-laws.md`, but not as the core contract-wall priority unless the affected file is already being edited.

---

## 6. Hardening Options (neutral, evidence-tied)

Each option separates the **contract problem** from the **tooling choice**.

**Option A — API-owned response-contract modules + outgoing validation in dev/test.**

- _Contract problem it fixes:_ F5, F2, F9 (scattered shaping, raw-enum leak, weak tests).
- _Tooling choice (open):_ plain hand-written assert functions reused by controllers and tests; OR a runtime schema lib (Joi/Zod/Ajv) — none currently in the API. The contract problem does not require a specific lib; it requires _one owned shape per resource, asserted before send in dev/test_. Evidence: F5 (no outbound validation), F2 (`shipments.controller.js:1414` vs `:797`).

**Option B — canonical DisplayValue everywhere a lifecycle enum is emitted.**

- _Fixes:_ F2, F6, partially F8. Make list/driver-workspace emit `{key,label}` like detail; then delete portal `shipments_ui.status.*` (`en.json:143-155`) and the relabel. Evidence: `ShipmentsListView.tsx:517`, `shipment-ui.ts:81,84`.

**Option C — single action-descriptor builder + cross-surface parity test.**

- _Fixes:_ F3. One builder consumed by detail/scanner/driver-workspace; a test pinning equivalence for the same shipment+actor. Evidence: three builders at `next_action.js:44`, `scanner.js:130`, `workspace.js:71`.

**Option D — lifecycle transition integrity.**

- _Fixes:_ F1, F10. Add a compare-and-swap predicate (or Mongoose `optimisticConcurrency`) to the four lifecycle writers; re-read baseline with `{ session }` inside the transaction; consider a DB-enforced invariant for single-active-hop. _This is the only domain where evidence shows mutable-document flexibility is dangerous._ It is fixable **incrementally inside Mongo** — the evidence does **not** support a separate SQL "hard-truth" service; the corruption window is a missing optimistic-concurrency guard, not a fundamental document-model failure. A separate service would be a disproportionate response to F1.

**Option E — shared vocabulary source of truth + drift guards.**

- _Fixes:_ F6. Import `shipments.lifecycle.constants.js` in the controller or add `custody.js:67-73`-style throw-on-drift; longer term, emit vocabulary as DisplayValue so clients stop hardcoding (subsumed by Option B).

**Option F — client runtime validation at the porous seams.**

- _Fixes:_ F7, F8. Runtime-validate mobile bootstrap/account-context; make driver-vs-logistics a backend contract field. Portal: introduce response validation (zod already a portal dependency) at least for the lifecycle/list/detail surfaces.

**Option G — TypeScript at selected API boundaries.**

- _Status:_ not supported by current evidence as a priority. The proven gaps are _runtime_ (concurrency, leaks, drift, vocabulary), not type-safety; mobile and portal already have TS and still drift because nothing validates at runtime. TS at the API boundary would help long-term maintainability but would not, by itself, fix F1–F9. Defer until a runtime contract exists to generate types _from_.

---

## 7. Suggested First Moves (smallest, highest-leverage)

These are ordered by leverage-to-effort, not as a mandated long sequence. Each is small enough to be a single builder prompt.

1. **F4 — add `verifyCodeValidation`** to `auth.validation.js` and wire it on `auth.routes.js:97`, matching the existing `requestCodeValidation` pattern. Smallest possible change, closes an unauthenticated-input hole, no contract design needed.
2. **F1 — add a compare-and-swap / `optimisticConcurrency` guard** to the four lifecycle writers in `shipments.repository.js` and re-read the baseline inside the event transaction. Highest _impact_; isolated to the repository + model + targeted concurrency tests.
3. **F2 — make the shipments list (and driver-workspace) emit the canonical status/holder DisplayValue** the detail endpoint already produces, then remove the portal `shipments_ui.status.*` catalogue + `created`→"Ready for Pickup" relabel and the drifted `shipment-ui.ts` status options. Resolves a live user-visible inconsistency and a translation-ownership law violation in one cut.
4. **F6 — import canonical constants (or add a throw-on-drift guard) in `shipments.controller.js`** for the holder vocabulary (`:812`, `:874`). Cheap; prevents the next silent controller drift.

Moves 1 and 4 are mechanical and individually specific enough for a builder prompt today. Moves 2 and 3 each need one product decision resolved first (§8) before they are builder-ready: move 2 has none (pure concurrency correctness) and is builder-ready; move 3 depends on the status-label ownership decision (D1) and the response-contract tooling decision (D3).

---

## 8. Open Decisions (cannot be answered from code)

- **D1 — Status label ownership for the list.** The portal currently relabels `created` → "Ready for Pickup" (`en.json:144`). Is "Ready for Pickup" the _product-correct_ label for the `created` status that the **backend** should own and emit, or is "created" correct and the portal relabel a bug? Code cannot answer; it determines whether F2's fix is "backend adopts the better label" or "portal stops lying."
- **D2 — Tab→status bucketing ownership.** `TAB_STATUS_MAP` (`shipment-ui.ts:113`) groups statuses into product tabs client-side. Is the tab taxonomy backend-owned lifecycle policy or frontend chrome? Determines whether it must move behind the API.
- **D3 — Response-contract tooling.** No runtime schema lib exists in the API. Plain assert functions vs Joi/Zod/Ajv is a team choice; the audit proves the _need_ (F5) but not the _tool_.
- **D4 — Descriptor extension policy.** Given mobile's strict exact-key allowlists (F11), how are additive backend contract changes rolled out — versioned descriptor, explicit extension field, or lockstep client release? Required before F3's unified builder can evolve.
- **D5 — Driver-vs-logistics authority contract.** Should the workspace discriminator be a backend-emitted field (removing the mobile reimplementation, F7) or remain client policy? Architecture decision.

---

## 9. Evidence Commands

Git preflight (all clean): `git -C <repo> status --short --branch`, `git diff --name-only`, `git ls-files --others --exclude-standard` for shanoo-api, shanoo-mobile, shanoo-portal.

Dependency inspection: `package.json` for all three repos. Key results: API = express 5 / express-validator 7 / mongoose 9 / jest, **no zod/TS/OpenAPI/SQL**; mobile = TS + axios + vitest, **no zod**; portal = TS + zod 4 + react-query + axios + next-intl.

Required searches run (per the audit brief), targeted at:

- `is.*Response|DisplayValue|message_key|mapReadableMessage|apiClient|axios|zod|openapi|swagger|express-validator` across `src tests docs`.
- `next_action|resolveShipmentNextAction|resolveScannerAction|workspace|timeline|route_chain|current_holder|package_type|collection_location|partner_id`.
- `package_type_id|account_id|user_id|route_chain|current_holder|origin_account_id|current_account_id`.

Direct verification reads (highest-severity claims confirmed against source):

- `src/modules/auth/auth.routes.js:97` + `auth.validation.js:12` (F4 confirmed: only `requestCodeValidation` exported, verify-code unguarded).
- `src/modules/shipments/shipments.controller.js:812-819,874-881,1414` (F6 holder dup + F2 raw list status confirmed).
- `src/modules/shipments/shipments.repository.js:234,264,293,313` + `shipments.model.js` (no `optimisticConcurrency`/`versionKey`; only `timestamps`) (F1 confirmed).
- `shanoo-portal/src/features/shipments/components/ShipmentsListView.tsx:517`, `src/messages/en.json:126,144`, `src/features/shipments/lib/shipment-ui.ts:81,84` (F2/F6 confirmed: local re-translate, `created`→"Ready for Pickup", non-existent `picked_up`/`failed`).
- `shanoo-mobile/src/features/shipments/workspace/lib/resolveWorkspaceKind.ts:8-24`, `src/lib/bootstrap/sessionBootstrap.ts:43,69,80-83` (F7 confirmed: hardcoded role set, no capability check, `any` bootstrap).

Representative boundary inspections: shipment create/read/action endpoints + mobile/portal consumers; logistics & driver workspace; scanner-result; detail `next_action`; timeline; auth `getMe`. Test inventory under `tests/`, `test/` with assertion-strength review (`toMatchObject`/`objectContaining`/`toEqual`/`Object.keys`/`not.toHaveProperty`; zero `toMatchSnapshot`).

---

## Final Statement

The audit recommends **incremental hardening of the existing JS/Mongo/API boundaries — not a rewrite, and not a separate SQL hard-truth service.** The evidence shows the persistence and inbound-validation walls are already strong; the failures are concentrated in (a) one missing concurrency guard on lifecycle writes (F1, fixable inside Mongo), (b) inconsistent outbound shapes for the same truth and the resulting translation-ownership violation (F2/F3/F6), (c) no outbound validation and happy-path-only tests (F5/F9), and (d) one unvalidated auth endpoint (F4). A separate SQL service would be a disproportionate response to a missing optimistic-concurrency predicate. Incremental TypeScript at the API boundary is **not yet** justified by evidence — the proven gaps are runtime, and the TS-equipped clients already drift because nothing validates at runtime; revisit TS once a runtime response contract exists to derive types from.

First move F4 (add `verifyCodeValidation`) and first move F6's controller import/drift-guard are specific enough to hand to a builder now. F1 is builder-ready as a concurrency-correctness task. F2/F3 are blocked only on the product/tooling decisions in §8 (D1, D3, D4), not on further investigation.
