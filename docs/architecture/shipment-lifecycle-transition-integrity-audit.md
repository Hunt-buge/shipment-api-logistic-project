
# Shipment Lifecycle Transition Integrity Audit (F1)

- **Type:** audit / design only. No runtime or test code was edited. Nothing staged, committed, or pushed.
- **Scope:** F1 only — concurrency integrity of shipment lifecycle hard-truth writes. Not response contracts, not vocabulary, not clients.
- **Method:** read `implementation-laws.md`, the F1 section of `shanoo-contract-hardening-audit.md`, then the lifecycle event/action/projection/route-chain code and its tests. Code is authoritative; the prior F1 paragraph is treated as a claim to verify, and is corrected below where the code disagrees.

## 1. Summary

**F1 is confirmed, with one correction and one mitigation the original paragraph missed.** Every shipment lifecycle action decides eligibility and computes its mutation (projection inputs, `route_chain.hops`, `current_account_id`) from a **non-transactional baseline read taken before the transaction and never re-read** (`shipments.service.lifecycle.events.js:340`), and the four lifecycle writers are unconditional `findByIdAndUpdate(_id, {$set})` with **no expected-state predicate and no optimistic version** (`shipments.repository.js:235/264/293/313`; `shipments.model.js` has no `optimisticConcurrency`). Two concurrent actions on the same shipment can both pass stale pre-transaction eligibility and both commit. **Correction:** `updateShipmentCustodyTransfer` (cited at `:234` in the prior audit) is **dead code with zero production callers** — the live projection/route-chain/account writes all run *inside* `recordShipmentEvent`'s `session.withTransaction`, so this is not "no transaction at all." **Mitigation the prior text missed:** the unique `(shipment_id, sequence_no)` index plus MongoDB document-level write-write conflict provide a *partial, environment-dependent* backstop. The genuine, provable defect is **stale-baseline decision-making (eligibility + hop math + projection origin-routing) that is never re-validated in-transaction and is reused verbatim across sequence-conflict retries**, combined with **wholesale unconditional `$set` writes that lose a concurrent advance** and a **retry filter that only catches sequence collisions, not write conflicts**.

## 2. Findings (severity-ordered)

### TI-1 — [HIGH] Eligibility and mutation are computed from a stale pre-transaction snapshot that is never re-read, including across retries

`recordShipmentEvent` reads the baseline once, outside the transaction, with no session:
`shipments.service.lifecycle.events.js:340` — `const shipment = await shipmentsRepository.findById(shipmentId);` (`findById`, `shipments.repository.js:8-10`, has no `.session()`). The `withTransaction` opens later at `events.js:388`. Inside, `projectShipment({ shipment, events: allEvents })` (`events.js:421`) uses that **same closed-over `shipment`** for origin-routing `current_account_id` derivation. On a sequence-conflict retry (`events.js:386` loop, `:463 continue`) the transaction body re-runs but `shipment` is **not re-read** — projection is recomputed from a baseline that now predates a committed concurrent event.

Every action handler does the same: it loads the shipment via `findById` (no session) *before* calling `recordShipmentEvent`, checks `is<Action>Eligible(shipment, …)` on that snapshot (all `eligibility.js` predicates are pure functions over the passed object — e.g. `isOriginLastMileHandoffEligible` `eligibility.js:590`), and pre-computes `route_chain.hops` from `shipment.route_chain` via a pure `custody.js` helper, all before the transaction exists. Representative pre-transaction read → eligibility → write chains (file:line): `transfer_to_account` `actions.js:450 → 459 → 501 → 519`; `receive_from_account` `actions.js:329 → 338 → 371 → 389`; `transfer_to_partner` `568 → 577 → 621 → 638`; `transfer_to_location` `710 → 719 → 800 → 818`; `report_handover` `976 → 985 → 1021 → 1037`; `origin_last_mile_handoff` `1381 → 1390 → 1420 → 1441/1447`; `dispatch_to_driver` accepted-custody re-check `1112/1121/1132 → 1194`; `pickup` `159/167 → 242`.

**Failure mode:** the action that wins the event-sequence race may have decided "eligible" and computed its hop array against a shipment state that a concurrent committed action already moved past. Eligibility is never re-evaluated against in-transaction truth.

### TI-2 — [HIGH] Lifecycle writers are unconditional last-writer-wins with no expected-state guard or optimistic version

`updateShipmentProjection` (`shipments.repository.js:264`), `updateShipmentCurrentAccountId` (`:293`), `updateShipmentRouteChain` (`:313`) — and the dead `updateShipmentCustodyTransfer` (`:235`) — are all `ShipmentsModel.findByIdAndUpdate(id, { $set: … }, { runValidators:true, session })`. The filter is `_id` only; there is no `current_status`/`current_holder`/route-chain-shape predicate and no version check. `shipments.model.js` declares only `timestamps` — no `optimisticConcurrency`, so Mongoose's `__v` is not enforced on these `findByIdAndUpdate` paths. `updateShipmentRouteChain` replaces the **entire** `route_chain.hops` array (`$set: { 'route_chain.hops': hops }`) from the stale pre-transaction computation — a concurrent route-chain advance is overwritten wholesale, not merged.

**Failure mode:** when two transactions are *not* serialized by the sequence index or a Mongo write conflict (see TI-4), the later commit silently overwrites projection / route_chain with values derived from a divergent baseline.

### TI-3 — [MEDIUM] The sequence-conflict retry reuses the stale baseline and does not re-derive the decision

The retry loop (`events.js:386-467`) only `continue`s on E11000 whose `keyPattern` contains `sequence_no` (`:453-457`); it resets `recordedEvent`/`projection` but **never re-reads `shipment` (`:340`) or re-runs eligibility**. So the very mechanism that protects the event log against same-sequence races simultaneously *guarantees* the projection/route-chain recompute on attempt N+1 is built from a baseline known to be stale (a competing event just committed at that sequence). The event-derived half is fresh (`findByShipmentId({session})` `:417`); the `shipment` baseline half (origin routing, action hop math) is not.

### TI-4 — [MEDIUM] Write-write conflicts are not retried; the partial Mongo backstop degrades to a generic failure

Concurrent transactions both `$set` the same shipment `_id`. On a transaction-capable MongoDB this produces a `WriteConflict` / `TransientTransactionError` for one committer — a real (but environment-dependent: requires replica set / transactions enabled; not guaranteed in all dev/test setups) backstop against silent corruption. But that error is **not** in the retry filter (`events.js:453-457` matches only `sequence_no` E11000); it is rethrown at `:465`. So the natural concurrency guard, when it does fire, surfaces as an unmapped generic error (poor UX / 500-class) instead of a clean retry or a stable `shipment_event_sequence_conflict` 409. The system neither cleanly serializes nor cleanly rejects the loser.

### TI-5 — [LOW] `updateShipmentCustodyTransfer` is dead code (hygiene, not concurrency)

`rg updateShipmentCustodyTransfer src --type js` → only the definition (`:234`) and export (`:401`); tests assert it is **not** called (`tests/shipments.event-command.service.test.js:191-197`). Per `implementation-laws.md` §1 (names/behavior describe current reality; no vestigial authority paths), an unguarded lifecycle writer that nothing calls is a latent footgun: a future caller would inherit a session-less, expected-state-less custody writer. Not part of the F1 fix, but should be removed or explicitly quarantined alongside it. **This corrects the prior F1 paragraph, which listed `:234` as a live writer.**

### TI-6 — [LOW] Fanouts are multi-transaction by design (documented, not a per-shipment integrity defect)

`pickup` fanout (`actions.js:282`), `dispatch_to_driver` fanout (`actions.js:1236`), and `start_delivery_run` (`delivery_runs.js:350`) call `recordShipmentEvent` once per parcel — each parcel is its own transaction; a multi-parcel run is not atomic across parcels. This is acceptable lifecycle semantics (per-shipment is the integrity unit) but is recorded so the F1 fix is not mis-scoped to "make fanouts atomic." Fanout re-reads (`actions.js:252`, `:1208`) are still non-transactional and individually subject to TI-1.

## 3. Lifecycle Write Map

| Writer function | File:line | Fields written | Caller / action path | Transaction / session? | Update filter | Expected-state guard? | Risk |
|---|---|---|---|---|---|---|---|
| `updateShipmentProjection` | `shipments.repository.js:264` | `current_status`, `current_holder`, `current_account_id`, `last_event_at` | Sole caller `events.js:422`, every `recordShipmentEvent` (all actions + raw event command) | Yes — inside `events.js:388` `withTransaction`; `{session}` passed | `_id` only | No | TI-2/TI-3: last-writer-wins from stale baseline; recomputed on retry from stale `shipment` |
| `updateShipmentRouteChain` | `shipments.repository.js:313` | `route_chain.hops` (whole array) | 6 sites via `afterProjectionWrite`: `receive_from_account` `actions.js:389`, `transfer_to_account` `:519`, `transfer_to_partner` `:638`, `transfer_to_location` `:818`, `report_handover` `:1037`, `origin_last_mile_handoff` `:1441` | Yes — runs in the hook at `events.js:436`, inside the same tx; `{session}` passed | `_id` only | No | TI-2: wholesale array replace from pre-tx `shipment.route_chain`; concurrent advance clobbered |
| `updateShipmentCurrentAccountId` | `shipments.repository.js:293` | `current_account_id` | `origin_last_mile_handoff` `actions.js:1447` via `afterProjectionWrite` | Yes — hook at `events.js:436`; `{session}` passed | `_id` only | No | TI-2: value from stale `shipment.origin_account_id` (immutable → low data risk; the *gating* decision is stale) |
| `updateShipmentCustodyTransfer` | `shipments.repository.js:235` | `current_status`, `current_holder`, `last_event_at` | **None (dead code)** | No session param at all | `_id` only | No | TI-5: latent — unguarded, session-less, no callers |

Baseline reads that feed all of the above: `events.js:340` (`recordShipmentEvent`, non-transactional, never re-read) and the per-action `findById` before each handler calls `recordShipmentEvent` (e.g. `actions.js:329/450/568/710/976/1112/1290/1381/1525/1630`).

## 4. Event Recording / Projection Flow

Exact order in `shipments.service.lifecycle.events.js` `recordShipmentEvent` (`:290`):

1. **Payload/standing validation** `:301-347` — field allowlist, event-type/confirmation validation, `defensiveValidateHolder`, `account` presence.
2. **Baseline read (pre-transaction, no session)** `:340` `findById(shipmentId)`; `hasAccountStanding(shipment, account._id)` `:345` (this is the only standing gate for the raw event command, which has no action-eligibility layer — `shipments.controller.js:2387` → `shipments.service.js:181` → here).
3. **Confirmation-state derivation** `:366-379` (pre-transaction; `deriveConfirmationState` may read locations).
4. **Session start** `:381`; **retry loop** `:386`; **`withTransaction`** `:388-443`:
   a. `getNextSequenceNo(shipment._id, {session})` `:389` — `findOne().sort({sequence_no:-1}).session(...) + 1` (`events.repository.js:20-28`): read-modify-write, snapshot-isolated, **not serializable**; relies on the unique index.
   b. `createShipmentEvent({…sequence_no…}, {session})` `:394` — unique `(shipment_id, sequence_no)` insert.
   c. `findByShipmentId(shipment._id, {session})` `:417` — full ordered history (fresh, in-tx).
   d. `projectShipment({ shipment, events: allEvents })` `:421` — pure; **`shipment` is the stale `:340` object**, `events` is fresh.
   e. `updateShipmentProjection(shipment._id, projection, {session})` `:422`.
   f. `afterProjectionWrite({session, shipment, projection, event})` `:436` — action handlers extend the same tx here with `updateShipmentRouteChain` / `updateShipmentCurrentAccountId`, using hops pre-computed (pre-tx) from the stale `shipment.route_chain`.
5. **Catch** `:445` — only `sequence_no` E11000 → reset + `continue` `:461-463`; everything else (incl. WriteConflict/TransientTransactionError) rethrown `:465`.
6. `endSession` `:469`; if no `recordedEvent` → `shipment_event_sequence_conflict` `:472-473`.

Eligibility is **never** invoked inside `withTransaction`; it is always a pure check on the pre-transaction snapshot in the action handler before `recordShipmentEvent` is called.

## 5. Concurrency Failure Scenarios

- **`transfer_to_account` vs `dispatch_to_driver` (same shipment).** Both `findById` at `in_transit` (pre-tx, `actions.js:450` / `:1112`), both pass pre-tx eligibility, both call `recordShipmentEvent`. Sequence index serializes the *event inserts* (one gets seq N, the other N+1 after a retry). The N+1 retry re-runs the tx body but with the **stale `shipment` (`:340`)**: its `afterProjectionWrite` writes `route_chain.hops` / projection computed against the *pre-transfer* chain, overwriting the first action's advance (TI-2). If instead Mongo raises a WriteConflict on the shipment doc, the loser is rethrown un-retried (TI-4). Either way the outcome is non-deterministic: clobber or generic error, not a clean "not your turn."
- **`receive_from_account` vs prior-holder report action.** Prior holder's `report_handover` (`actions.js:1037`) and receiver's `receive_from_account` (`actions.js:389`) both advance `route_chain.hops` via wholesale `$set` from their own stale `shipment.route_chain`. Last committer wins the whole array; the other's hop-status transition is lost — exactly the §1.8 invariant-bypass risk (an earlier unresolved hop can be left behind).
- **`confirm_delivery` / `confirm_collection` vs admin `report_delivered`.** All route through `recordShipmentEvent` → `updateShipmentProjection`. Eligibility (`isConfirmDeliveryEligible` `actions.js:1534`, `report_delivered` `actions.js:908-910`) is pre-tx. Two terminal-ish events racing both recompute projection from `:340` baseline; the projected `current_status`/`current_holder` of the last committer wins, and on a sequence retry it is recomputed from a baseline predating the other's committed event.
- **Route-chain hop advancement vs projection recompute.** These are already co-transactional (hook inside the same tx), so they do not tear *relative to each other within one command*. The defect is *across* commands: command A's `(projection, hops)` and command B's `(projection, hops)` are each internally consistent but mutually computed from the same stale baseline; whichever commits last defines both, with no merge.
- **Event-sequence uniqueness vs shipment projection consistency.** The unique index guarantees a total order of *events*. It does **not** guarantee the *projection/route_chain* reflects that order, because the recompute input (`shipment` baseline) is frozen at `:340` and the loser of a write-write race is not cleanly retried (TI-3/TI-4).

## 6. Guard Options

| Option | What it fixes | What it does NOT fix |
|---|---|---|
| **Mongoose `optimisticConcurrency` (versioned `__v` on save)** | Adds a version check so a concurrent overwrite of the shipment doc is rejected instead of silently applied. | These writers use `findByIdAndUpdate`, not `.save()` — `optimisticConcurrency` would not engage without restructuring the writes (or manually adding `__v` to the filter). Does not re-validate eligibility; does not re-read the stale baseline; turns lost-update into an error that still must be retried/mapped. Insufficient alone. |
| **Conditional repository update filter / compare-and-swap** (add expected `current_status` / `current_holder` / prior-`route_chain` shape — or a `lifecycle_version` counter — to the `findByIdAndUpdate` filter, fail if 0 docs matched) | Directly kills TI-2 last-writer-wins: a write whose expected pre-state no longer holds matches nothing and the command fails closed. Smallest change that makes the writers fail instead of clobber. | Does not by itself re-derive eligibility or refresh the stale baseline (TI-1/TI-3) — it converts a silent clobber into a clean conflict the caller must surface (acceptable: a 409 "state changed, retry"). Needs a stable expected-state key; raw whole-`route_chain.hops` equality is brittle, so a monotonic `lifecycle_version` is the robust CAS token. |
| **Transaction-scoped re-read + in-transaction eligibility re-check** (re-`findById` with `{session}` at the top of the `withTransaction` body and on every retry; recompute eligibility + hop math from that, not from the `:340` object) | Fixes the root cause TI-1/TI-3: every committed decision is made against in-transaction truth, and retries re-derive correctly. | More invasive (action handlers currently compute hops before calling `recordShipmentEvent`; they would need to compute inside the hook from the re-read doc). Does not, alone, prevent two transactions from both reading the same in-tx snapshot under snapshot isolation — still needs the CAS/write-conflict layer to reject the loser. Strongest correctness, highest blast radius. |
| **Event-sequence uniqueness only (current state)** | Guarantees a total, gap-handled order of event rows; serializes same-sequence races via bounded retry. | Does not protect projection/route_chain/current_account_id (separate `$set`s), does not re-read the baseline on retry, does not cover write-write conflicts (rethrown un-retried). This is the status quo and is insufficient — it is exactly what TI-1..TI-4 exploit. |

## 7. Recommended Minimal Fix Shape

Smallest change that makes the system **fail closed instead of clobber**, without changing action semantics, without moving eligibility into repositories, and without a re-architecture:

1. **Add a monotonic lifecycle CAS token to the shipment.** A single integer (e.g. `lifecycle_version`) bumped on every projection write. Owned by the projection write path, not by actions.
2. **Make the three live writers conditional.** `updateShipmentProjection` / `updateShipmentRouteChain` / `updateShipmentCurrentAccountId` add the expected `lifecycle_version` (captured from the baseline used to compute the mutation) to the `findByIdAndUpdate` filter and `$inc` it in the update; if the update matches 0 documents, throw a stable `shipment_lifecycle_conflict`. This is pure CAS; no eligibility logic enters the repository.
3. **Re-read the baseline inside the transaction and on each retry, and carry its version.** In `recordShipmentEvent`, re-`findById(shipmentId, {session})` at the top of the `withTransaction` body; pass that fresh doc (and its `lifecycle_version`) to `projectShipment` and to `afterProjectionWrite`. Action handlers compute `route_chain.hops` from the hook's fresh `shipment` instead of the pre-call snapshot.
4. **Re-validate action eligibility in-transaction.** Where an action passed a pre-tx eligibility predicate, re-invoke the same pure predicate against the re-read in-tx shipment inside `afterProjectionWrite` (or immediately before the hook write); fail the transaction on mismatch. No new policy — reuse existing `eligibility.js` predicates.
5. **Extend the retry filter** to also cleanly map `WriteConflict` / `TransientTransactionError` and the new `shipment_lifecycle_conflict` to the existing bounded-retry/`409` path (`events.js:453-465`), so the loser of a race gets a deterministic conflict, not a generic 500.
6. **Quarantine/remove dead `updateShipmentCustodyTransfer`** (TI-5) so the CAS contract has no unguarded bypass.

Likely files touched (fix, not this audit): `shipments.repository.js` (conditional writers + version), `shipments.model.js` (add `lifecycle_version` field), `shipments.service.lifecycle.events.js` (in-tx re-read, retry-filter extension, version threading), the six `afterProjectionWrite` action sites in `shipments.service.lifecycle.actions.js` (compute hops from re-read doc; in-tx eligibility re-check), `shipments.service.lifecycle.delivery_runs.js` (fanout per-parcel re-read).

Tests needed (new, focused — concurrency regression): two interleaved `recordShipmentEvent` calls on one shipment asserting the loser fails with the stable conflict and the surviving projection/route_chain is internally consistent; `transfer_to_account` vs `dispatch_to_driver` race asserting no clobbered hop and no lost active-hop; sequence-conflict-retry test asserting the post-retry projection is computed from the refreshed baseline (not the stale one); a test asserting a stale `lifecycle_version` write matches 0 docs and raises `shipment_lifecycle_conflict`; a regression test that dead `updateShipmentCustodyTransfer` stays uncalled (or is removed).

## 8. Non-Goals

- No SQL, no separate hard-truth microservice, no event-store/state-machine rewrite.
- No change to action semantics, eligibility rules, projection rules, or route-chain ordering/active-hop invariants.
- No moving eligibility/policy into repositories — the CAS filter is mechanical state, not policy.
- No making fanouts cross-parcel atomic (TI-6 is by-design).
- No response-contract, vocabulary, DisplayValue, or client work (out of F1 scope).
- No relaxing the existing unique `(shipment_id, sequence_no)` guard or the bounded-retry behavior — only extending what it cleanly handles.

## 9. Open Decisions (not answerable from code)

- **D-TI-1 — Conflict UX.** When the loser of a concurrent lifecycle action is rejected, is the contract a `409` "state changed, re-fetch and retry," and may the client auto-retry, or must it surface to the operator? Affects the error-mapping in step 5.
- **D-TI-2 — CAS token shape.** A dedicated `lifecycle_version` integer vs reusing `last_event_at`/event count as the expected-state token. Both work mechanically; the choice is a durability/observability preference, not derivable from code.
- **D-TI-3 — Retry budget for write-conflicts.** Whether `WriteConflict`/`TransientTransactionError` should consume the same `MAX_EVENT_SEQUENCE_RETRIES=5` budget or a separate one. Product/SRE call.

## 10. Evidence Commands

- `git status --short --branch` → `## main...origin/main`; `git diff --name-only` → empty; `git ls-files --others --exclude-standard` → empty (clean baseline; `docs/architecture/integrations-architecture.md` not present and explicitly out of scope; this audit doc is the only new file).
- `rg -n "findByIdAndUpdate|updateOne\(|\.save\(|recordShipmentEvent|afterProjectionWrite|updateShipmentProjection|updateShipmentRouteChain|updateShipmentCurrentAccountId|updateShipmentCustodyTransfer" src/modules/shipments` — write-path inventory.
- `rg -n "updateShipmentCustodyTransfer" src --type js` — confirmed **0 production callers** (definition + export only) → TI-5 correction.
- `rg -n "optimisticConcurrency|versionKey|__v" src/modules/shipments/shipments.model.js` → none → no version guard on the write paths.
- `rg -n "startSession|withTransaction|session|sequence_no|last_event_at|current_holder|route_chain\.hops" src/modules/shipments` — transaction-boundary trace.
- Targeted reads: `shipments.repository.js:1-40,225-326`; `shipments.service.lifecycle.events.js:283-487` (full orchestrator + retry filter); `events/shipments.events.repository.js:18-30` (`getNextSequenceNo` read-modify-write); plus a traced caller/transaction map across `shipments.service.lifecycle.actions.js`, `…eligibility.js`, `route_chain/shipments.route_chain.custody.js`, `…delivery_runs.js` (every `updateShipmentRouteChain`/`updateShipmentCurrentAccountId`/`updateShipmentProjection` call site, its action path, its pre-transaction baseline read line, and its eligibility-check line).
- Test cross-checks: `tests/shipments.event-command.service.test.js:191-197` (asserts `updateShipmentCustodyTransfer` not called) confirming TI-5; `MAX_EVENT_SEQUENCE_RETRIES = 5` at `shipments.service.lifecycle.events.js:54`.

---

### Final note

**F1 confirmed** (with TI-5 correction: the cited `:234` writer is dead code; live writes are transactional). **Top 3 risks:** (1) TI-1 stale pre-transaction baseline drives eligibility + mutation and is never re-read, even across retries; (2) TI-2 unconditional `$set` writers lose a concurrent advance with no CAS/version; (3) TI-4 the only natural backstop (Mongo write-conflict) is rethrown un-retried as a generic error rather than a clean conflict. **Recommended minimal fix:** add a monotonic `lifecycle_version` CAS token + conditional writers, re-read the baseline and re-check eligibility inside the transaction (and on retry), and extend the retry/error mapping to handle write-conflicts cleanly — all inside the existing Mongo/lifecycle architecture, no SQL/service/rewrite. **Files only read, none changed.** No runtime or test edits, no staging, no commit, no push.
