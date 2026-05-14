# Lifecycle Business Logic Refactor Plan

Status: Draft, non-canonical until the audit gate validates or replaces this direction.

## Why This Exists

Shipment lifecycle behavior is currently too hard to reason about because business rules are spread across many service-level predicates and consumer-specific descriptor builders. A lifecycle fix can touch custody rules, detail next-action behavior, scanner behavior, driver workspace classification, and action submit guards at the same time.

That is a smell. The rules are not necessarily wrong because they live in multiple files, but the current shape makes it too easy to patch one surface while another surface keeps a different interpretation of the same shipment state.

The goal is not to build a clever rules engine. The goal is to make normal business rules easy to read, edit, test, and reuse without turning the shipment lifecycle into a generic framework nobody trusts.

## Core Problem

Today, lifecycle decisions are mixed across concerns:

- Route-plan truth lives in route-plan helpers.
- Action eligibility lives in shipment service predicates.
- Detail next-action descriptors compose some predicates directly.
- Scanner descriptors compose similar predicates directly.
- Driver workspace task classification has its own vocabulary decisions.
- Action submit paths perform their own safety checks before writing events.
- Labels and disabled reasons are built near descriptors.

This makes the system fragile in exactly the place that needs to be boring and explicit: custody and next action rules.

## Design Direction To Challenge

The proposed direction is a small lifecycle rule layer, not a generic engine.

The shape to evaluate:

- `route_plan/*` remains the authority for route-chain mechanics.
- A small shipment action context module exposes read-only business questions about the current shipment and actor.
- A small action rules module owns ordered business rules for visible next actions and action intent.
- Descriptor builders for detail, scanner, and workspace consume the same canonical action decision.
- Submit handlers re-check the same rule authority, then perform the write.
- `shipments.service.js` remains the orchestration layer for repositories, events, and persistence, not the long-term home for every lifecycle rule.

A decision should look conceptually like this:

```js
{
  key: 'dispatch_to_driver',
  intent: 'pickup_for_dropoff',
  enabled: true,
  disabled_reason: null,
  requires: [],
  rule_id: 'driver_pickup_from_account_for_downstream_handoff'
}
```

The exact wire shape does not need to change. `rule_id` can remain internal/test-only unless a product/debug decision says otherwise.

## What This Must Not Become

This refactor must not introduce:

- A JSON/YAML rules DSL.
- A generic npm rules engine.
- A giant facts projection that becomes another stale model.
- A rewrite of shipment events, schemas, or route-chain persistence.
- New lifecycle actions just because the refactor exists.
- UI-specific policy in Portal or Mobile.
- Hidden compatibility shims for old routing truth.
- Broad behavior changes bundled with extraction.

If the simplest correct answer is smaller than the proposed action-rule layer, the audit should say so and shrink the plan.

## Audit Gate Required First

Before implementation, run a focused architecture audit. The audit is not a rubber stamp. It must challenge this plan and decide whether this is actually the best design.

The audit must answer:

- Is the current pain caused by bad architecture, or by a few badly placed predicates?
- Is a central action resolver the right level of abstraction, or is a smaller consolidation enough?
- Which rules are truly shared across detail, scanner, workspace, and submit paths?
- Which rules must remain action-specific because they perform write-side safety checks?
- Where is route-plan authority already correct, and where is service code duplicating it?
- Are there existing tests that bless broken behavior rather than business truth?
- Does `shipment-lifecycle-architecture.md` match the current code, or is it stale?
- Can we preserve current behavior first, then fix behavior in separate slices?
- What is the smallest architecture that makes future lifecycle edits easy to review?

The audit must compare at least these options:

- Keep current structure and only rename/extract a few predicates.
- Extract scanner/detail parity only.
- Introduce a canonical action resolver used by detail, scanner, and workspace.
- Build a full lifecycle state machine.

The expected bias is against overengineering. A full state machine is probably too large unless the audit proves the current lifecycle cannot be made reliable otherwise.

Audit output must include:

- A current-truth map of lifecycle decision points.
- A verdict: proceed, refine, or stop.
- The recommended target architecture.
- Risks and tradeoffs.
- A detailed slice plan with exact files, tests, and stop conditions.

## Proposed Target Shape

### Route-Plan Authority

Route-plan helpers should answer route-chain questions only:

- What is the first pending hop?
- Is there a downstream pending hop?
- Is the route exhausted for audit purposes?
- What receiver is expected for account, location, or partner handoff?
- How should a route hop advance after a valid action?

They should not know about UI labels, scanner screens, workspace tasks, or user roles beyond what route-chain mechanics require.

### Shipment Action Context

A shipment action context should be a thin read-only lens over shipment plus actor.

It should answer questions like:

- Who is the actor?
- What account does the actor stand for?
- Is the actor a driver, admin, operator, customer, or partner context?
- Who currently holds the shipment?
- Does the actor have standing over the current holder?
- Is the shipment recipient-delivery, recipient-collection, partner-held, location-held, or account-held?
- What route-plan signals are relevant?

This module must not become a cached projection or second shipment model. It should compute from current shipment data and canonical helpers.

### Action Rules

Action rules should be plain JavaScript functions with boring names.

Rules should be readable as business statements, for example:

- `canAdminConfirmReceiptFromAccount`
- `canDriverPickupForDownstreamDropoff`
- `canDriverPickupForFinalDelivery`
- `canDriverTransferToAccount`
- `canCurrentControllerReportDelivered`
- `canConfirmCollection`

Rules should return enough information to explain the decision, but not perform writes.

### Canonical Resolver

The resolver should decide the visible next action for a surface and actor.

It should own ordering. It should make the cascade visible instead of burying priority across scattered `if` chains.

The resolver should not localize labels or write events. It should return a canonical decision that descriptor builders can format.

### Descriptor Builders

Detail, scanner, and workspace should format decisions, not re-decide lifecycle truth.

They can differ in wire shape and screen metadata, but the action key and business intent should come from the same resolver wherever the business concept is the same.

### Submit Guards

Submit handlers must still protect writes.

The refactor should not assume that a button being visible means the submit path is safe. Submit paths should re-check the same canonical rule or a write-specific guard that composes the same context and route-plan authority.

## Draft Slice Plan To Be Tightened By Audit

These slices are not final. The audit must revise them before implementation.

### Slice 0: Architecture Audit And Current-Truth Map

Scope:

- Read code and tests only.
- Map all lifecycle decision points in API.
- Identify shared rules vs action-specific write guards.
- Compare architecture options.
- Produce final slice plan.

Stop condition:

- No implementation until the audit produces a proceed/refine/stop verdict.

### Slice 1: Behavior-Preserving Extraction

Scope:

- Extract read-only action context helpers.
- Extract current next-action cascade without changing output.
- Keep existing labels, keys, endpoints, and eligibility behavior unchanged.

Goal:

- Prove the architecture can reduce scattering before changing business behavior.

Stop condition:

- Focused scanner/detail/workspace/action tests pass with identical behavior.

### Slice 2: Canonical Detail And Scanner Resolution

Scope:

- Make detail next-action and scanner action descriptors consume the same canonical action decision where they represent the same business action.
- Keep scanner-specific envelope fields in scanner formatting only.

Goal:

- Stop detail/scanner parity bugs from being fixed twice.

Stop condition:

- Parity tests prove same shipment/actor state yields the same action key and intent across detail and scanner.

### Slice 3: Workspace Classification Alignment

Scope:

- Make driver workspace task classification consume canonical action intent for deliver vs dropoff vocabulary.
- Keep workspace-specific disabled reasons and task format in workspace formatting only.

Goal:

- Stop workspace from inventing a different lifecycle interpretation.

Stop condition:

- Workspace tests cover final-mile, downstream handoff, collection-location, partner-held, and location-held states.

### Slice 4: Submit Guard Alignment

Scope:

- Align submit handlers with canonical eligibility/write guards.
- Keep repository/event writes in service orchestration.
- Do not move persistence into the rules layer.

Goal:

- Ensure visible actions and submit permissions do not drift.

Stop condition:

- Each action submit path has at least one test proving stale/invalid state is rejected by the same business rule family used for visibility.

### Slice 5: Cleanup And Dead Predicate Removal

Scope:

- Remove duplicate predicates made obsolete by the resolver.
- Remove stale comments and misleading lifecycle wording.
- Keep public API shapes unchanged unless explicitly approved.

Goal:

- Leave the codebase smaller and easier to read, not just more layered.

Stop condition:

- Grep confirms old duplicate rule paths are gone or intentionally retained with a documented reason.

## Open Questions For The Audit

The audit should not dodge these:

- Should admin scanner support exist, or are admin next actions only Portal/API detail concepts?
- Which action concepts are shared across scanner/detail/workspace, and which are surface-specific?
- Should driver pickup intent be modeled as one action with intent, or separate action keys?
- Where should action ordering live so adding a rule does not surprise another role?
- What minimum debug trace do we need to explain why an action was chosen?
- Can we add rule IDs in tests without exposing them over the public API?

## Success Criteria

This refactor is successful only if:

- A future lifecycle rule change usually touches one rule module plus focused tests.
- Detail, scanner, and workspace cannot disagree accidentally about the same business action.
- Submit paths still protect writes independently of UI visibility.
- Route-plan mechanics stay in the route-plan layer.
- Labels remain backend-owned and dictionary-backed.
- Portal and Mobile remain thin consumers.
- The final code is easier for a human to read than the current service predicate sprawl.

