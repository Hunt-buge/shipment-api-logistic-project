# Shipment Routechain Builder Prompts

> **Historical note.** This document is source material. For current shipment lifecycle truth, use [`shipment-lifecycle-architecture.md`](../../architecture/shipment-lifecycle-architecture.md); code and tests remain authoritative.

Date: May 3, 2026

Use these prompts to take the route-chain implementation all the way through without compatibility drift. These prompts are intentionally phased, but the implementation is a clean coordinated cut: do not ship a partial state that preserves `planned_account_id` beside `route_chain`.

Authoritative docs:

1. [shipment-routing-plan.md](shipment-routing-plan.md)
2. [shipment-lifecycle-v3.md](shipment-lifecycle-v3.md)
3. [shipment-actions-button-plan.md](shipment-actions-button-plan.md)

(The temporary `audit-for-routechain.md` was deleted at the end of Phase 4 once the route-chain implementation landed.)

Global rule for every phase: no compatibility shims, no dual-field reads, no planned-account fallback, no hidden operator-default routing.

Global git workflow rule: before editing implementation files, verify the current branch/status with `git status`, run `git fetch`, create a named feature branch from up-to-date `main` such as `feature/shipment-routechain-phase-1`, and do not commit or push unless explicitly requested.

## Phase 0 Prompt: Preflight Audit

Use this prompt before editing implementation files.

```text
You are auditing shanoo-api before the route-chain implementation.

Read:
- docs/architecture/shipment-routing-plan.md
- docs/architecture/audit-for-routechain.md
- docs/architecture/shipment-lifecycle-v3.md

Do not edit files.

Find every `planned_account_id` usage in src, tests, docs, and src/requests. Categorize each hit as schema, validation, create flow, operator default, repository visibility, response formatter, standing/event authority, next action, label/example, fixture/test assertion, or doc/comment.

Also confirm:
- where active account context for event commands is derived
- whether selectable routing partners are exposed to create clients
- whether shipment records already have top-level `partner_id`
- whether current projection code touches route planning

Return a concise implementation map with file/function names, replacement rule, and risk notes. Do not propose compatibility preservation.
```

## Phase 1 Prompt: Foundation Cut

Use this prompt to implement constants, helpers, schema, validation, and message keys.

```text
You are implementing Phase 1 of the clean route-chain cut in shanoo-api.

Before editing, verify branch/status, fetch, and create a named feature branch from up-to-date main if you are not already on the correct feature branch.

Read:
- docs/architecture/shipment-routing-plan.md
- docs/architecture/audit-for-routechain.md

Implement only the foundation:
- Add route-chain constants, including SHIPMENT_ROUTE_CHAIN_MAX_HOPS = 4 and hop statuses pending/active/completed/cancelled.
- Add pure helper coverage for hasShipmentStanding and current-control/action eligibility. Standing is origin/current/non-cancelled route-chain hop. Completed hops keep standing but never current-control actions.
- Delete planned_account_id from the shipment schema and its indexes.
- Add route_chain.hops[] and top-level partner_id to the shipment schema and indexes.
- Delete planned_account_id validators and error keys.
- Add route_chain and partner_id validation, including hop count, status enum, ordered indexes, single active hop, valid account-backed hops, and partner coexistence rules.
- Keep pickup_location_id concrete and optional; allow null for local/off-platform partner pickup.

Do not implement service create-flow rewrites yet except where needed to keep tests compiling. Do not add compatibility reads or fallbacks. Update or add focused unit/contract tests for schema, validation, and helpers.

Run focused tests for changed helpers/schema/validation and report any failures.
```

## Phase 2 Prompt: Create, Repository, Response Cut

Use this prompt after Phase 1 foundation exists.

```text
You are implementing Phase 2 of the clean route-chain cut in shanoo-api.

Before editing, verify branch/status, fetch, and create a named feature branch from up-to-date main if you are not already on the correct feature branch.

Read:
- docs/architecture/shipment-routing-plan.md
- docs/architecture/audit-for-routechain.md
- docs/architecture/shipment-routechain-builder-prompts.md

Implement service, repository, and response changes:
- Delete networkFulfillmentProviderResolver.js and all mocks/callers.
- Delete resolveOperatorAccountForNetworkRequestPickup and hidden operator-default routing.
- Rewrite resolveCreateShipmentContext to require explicit account-backed route_chain or local/off-platform partner_id when routing is needed.
- Validate route-chain hop accounts and partner_id during create.
- Persist route_chain and partner_id.
- Replace list visibility origin/current/planned with origin/current/non-cancelled route-chain hop.
- Remove planned-account list filters or replace them with route-chain hop filters only if an existing product filter requires it.
- Remove planned_account_id from every shipment response formatter.
- Return route_chain and partner_id where shipment routing belongs in response shape.
- Replace controller/service inline standing checks with centralized helpers.
- Replace reported_by_account_id planned fallback with active account context.

Do not implement post-pickup action expansion beyond replacing planned standing/gating with route-chain-aware helpers. Do not preserve compatibility.

Run focused create/list/detail/event authority tests and report any failures.
```

## Phase 3 Prompt: Tests, Examples, And Docs Sweep

Use this prompt after Phase 2 behavior exists.

```text
You are implementing Phase 3 of the clean route-chain cut in shanoo-api.

Before editing, verify branch/status, fetch, and create a named feature branch from up-to-date main if you are not already on the correct feature branch.

Read:
- docs/architecture/audit-for-routechain.md
- docs/architecture/shipment-routing-plan.md

Complete the sweep:
- Rewrite every test fixture and assertion that uses planned_account_id.
- Add standing helper tests covering origin/current/pending/active/completed/cancelled and current-control differences.
- Add route-chain validation tests.
- Add create routing service and endpoint tests for explicit routing required, route-chain flow, partner flow, and no operator default.
- Add list visibility tests for non-cancelled hop visibility and cancelled-hop exclusion.
- Add response-shape assertions that planned_account_id is absent.
- Add projection contract coverage that generic event projection does not infer route_chain.
- Rewrite src/requests/*.http examples.
- Sweep active docs/comments for stale planned-account language.

Run the full backend test suite. Also run grep checks proving no planned_account_id remains in src, tests, or src/requests. Keep docs current and remove obsolete mocks.
```

## Phase 4 Prompt: Completion And Cleanup

Use this prompt only after implementation and tests pass.

```text
You are doing final cleanup for the route-chain cut.

Before editing, verify branch/status, fetch, and create a named feature branch from up-to-date main if you are not already on the correct feature branch.

Verify:
- no planned_account_id in src, tests, or src/requests
- no planned_account_id in active API responses
- route_chain hop limit is not stored or returned as max_hops
- no networkFulfillmentProviderResolver file or mocks remain
- list/detail/event/action authority uses centralized standing/current-control helpers
- route-chain and partner_id docs match implementation
- full backend tests pass

Then delete docs/architecture/audit-for-routechain.md because it was temporary. Keep shipment-routing-plan.md and this prompt doc only if still useful for future maintenance; otherwise archive or delete the prompt doc too.

Do not delete the audit doc before implementation is complete.
```

## Recommended Execution

Run Phase 0 first. Before any editing phase, create a named feature branch from up-to-date `main`. Then implement Phases 1 and 2 in close succession because schema, validation, create, repository, and response shapes are tightly coupled. Phase 3 is the safety net that proves no planned-account behavior survived. Phase 4 is only cleanup after green tests.
