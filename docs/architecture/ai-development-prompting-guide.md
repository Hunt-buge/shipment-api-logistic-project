# AI Development Prompting Guide

Date: May 3, 2026

Purpose: define what every development prompt should include, regardless of task. Use this guide when asking an AI builder, reviewer, or fix agent to work on this repo.

The preferred workflow is:

```text
builder prompt -> reviewer prompt -> fix prompt -> final verification
```

Do not skip the review step for risky work. Builder output is not proof; review uses the diff, tests, and builder report as evidence.

## Universal Prompt Requirements

Every development prompt should include these sections.

### 1. Role And Scope

Say what the agent is doing and what it is not doing.

Include:

- repo or app name
- phase name, if any
- exact goal
- explicit non-goals
- whether the agent may edit files
- whether the agent may commit or push

Example:

```text
You are implementing Phase 1 of the clean route-chain cut in shanoo-api.
This is a surgical foundation pass. Do not broaden scope.
Do not commit or push unless explicitly requested.
```

### 2. Git Workflow

Include branch instructions in every builder and fix prompt, especially when the agent is used outside VS Code.

Required git instructions:

```text
Before editing:
1. Run `git status --short --branch`.
2. Run `git fetch origin`.
3. Confirm whether you are already on the intended feature branch.
4. If not already on the intended branch, create it from up-to-date `main`:
   `git checkout main`
   `git pull --ff-only origin main`
   `git checkout -b feature/<clear-task-name>`
5. Preserve unrelated user/WIP changes.
6. Do not commit or push unless explicitly requested.
```

If a branch already exists, say so:

```text
The branch already exists: feature/shipment-routechain-phase-1.
Use that branch. Do not create a second branch.
```

### 3. Authoritative Inputs

List the files, docs, tickets, builder replies, test output, or diffs the agent must read first.

Rules:

- Put the most authoritative doc first.
- Tell the agent to inspect current repo files, not rely on memory.
- If docs may conflict, state precedence order.

Example:

```text
Read these first, in order:
1. docs/architecture/shipment-lifecycle-architecture.md
2. Current git diff

Archived lifecycle docs are for archaeology only. Do not read them
by default; consult them only when investigating whether a behavior
is current drift, old planning intent, or a copied documentation
error.
```

### 4. Hard Rules

Hard rules prevent the common failure modes.

Include rules such as:

- no compatibility shims
- no dual-field reads
- no fallback behavior
- no unrelated refactors
- no broad rewrites
- no hidden defaults
- no edits outside listed scope
- no committing or pushing unless requested

Write them directly. Do not imply them.

### 5. Implementation Requirements

For builder and fix prompts, list the exact implementation requirements.

Good requirements are:

- file-aware
- testable
- small enough to verify
- tied to existing architecture
- clear about edge cases

Avoid vague commands such as:

```text
Make it better.
Clean this up.
Handle all cases.
```

Prefer:

```text
Add a pure helper named `hasShipmentStanding` or the closest existing local naming pattern.
It must return true for origin/current/non-cancelled route-chain hops and false for local partner_id.
```

### 6. Tests And Verification

Say exactly what evidence the agent must produce.

Include:

- focused tests to add or update
- commands to run
- grep checks
- lint or type checks, if relevant
- what failures are acceptable and why

Do not accept vague claims like "tests pass" without commands.

### 7. Final Response Requirements

Every builder or fix prompt must require a review-ready report.

Use this structure:

```text
Final response requirements:

1. Branch
- Current branch name.
- Whether it was created from up-to-date origin/main.
- Whether anything was committed or pushed.

2. Files Changed
- List every file changed.
- For each file, give one sentence explaining why it changed.

3. Scope Confirmation
- Confirm the task stayed inside scope.
- List anything intentionally deferred.

4. Evidence
- Include grep commands and summaries when removing old behavior.
- Include where core constants/helpers/contracts were added.
- Include proof that forbidden fields or behavior were not added.

5. Tests
- List every command run.
- Mark each command pass/fail.
- For failures, include the failing test names and likely reason.

6. Known Gaps
- List remaining work.
- List assumptions or blockers discovered.

7. Safety Check
- Confirm no compatibility shim, fallback, unrelated refactor, or unauthorized commit/push was introduced.
```

### 8. Project Laws

Some areas of this codebase carry binding cross-cutting rules that no individual prompt should re-derive. When a task touches one of these areas, the prompt MUST include a `Project Laws:` block that quotes the registered law set verbatim. The agent is bound to those laws for the duration of the task.

A violation is a contract failure, not a stylistic preference. Builder, reviewer, and fix prompts all carry the same obligation: builder must not break a law; reviewer must check every law explicitly; fix prompts must not silently relax a law to make a finding go away.

Include a `Project Laws:` block when the task touches any of:

- scan result actions (`GET /shipments/by-tracking/:tracking_id/scanner-result` envelope or its mobile consumer);
- Track detail actions (mobile `ShipmentViewScreen` opened from the driver workspace);
- scanner action descriptors (`buildScannerActionEnvelope` or any resolver returning a scanner action);
- shipment `next_action` (detail-view emission, mobile validation, or rendering);
- `workspace.task` (driver workspace endpoint output, workspace card rendering, or any caller that consumes it);
- per-shipment action completion CTAs (post-confirm or no-action fallback copy on Scan or Track surfaces).

The `Project Laws:` block belongs near the top of the prompt, immediately after the role/scope statement and before the hard rules, so the agent reads it before forming an implementation plan.

#### Registered law sets

##### Scan / Track Action Parity Laws

Source: `docs/architecture/scan-track-action-parity-implementation-plan.md` § 2 — Parity Laws.

1. Same actor + same shipment + same state must produce the same actionable outcome from Scan and Track.
2. The backend owns action availability.
3. Mobile must not infer action eligibility.
4. `workspace.task` belongs only on workspace cards.
5. Shipment detail must use `shipment.next_action`, not `workspace.task`.
6. Scanner `action` and detail `next_action` must share one descriptor shape.
7. Driver `confirm_delivery` visibility must agree with the active-run rule used by the workspace task and the confirm-delivery POST enforcement.
8. After an action, the CTA must match entry context:
   - Scan: "Scan Another Shipment"
   - Track: "Back to Track"

Violation = fail.

## Builder Prompt

Use a builder prompt when implementation is needed.

Builder prompts should include:

- role and scope
- git workflow
- authoritative docs/files
- hard rules
- implementation requirements
- tests to add or update
- verification commands
- final response requirements

Builder prompts should not ask for review-level speculation. The builder should implement the requested slice and produce evidence.

Builder prompt template:

```text
You are implementing <phase/task> in <repo>.

This is a <surgical/focused/broad> task. Do not broaden scope.

Project Laws (include only when the task touches a registered area; quote the
registered law set from docs/architecture/ai-development-prompting-guide.md
§ 8 verbatim):
- <law>
- <law>

Git workflow first:
1. Run `git status --short --branch`.
2. Run `git fetch origin`.
3. Use or create the intended feature branch from up-to-date `main`.
4. Preserve unrelated WIP.
5. Do not commit or push unless explicitly requested.

Read first, in order:
1. <authoritative doc>
2. <audit/plan/current diff>

Hard rules:
- <rule>
- <rule>

Implement only:
- <requirement>
- <requirement>

Do not implement:
- <non-goal>
- <non-goal>

Tests and verification:
- Add/update <tests>.
- Run <commands>.
- Run `git diff --check`.

Final response requirements:
- Use the standard report structure from docs/architecture/ai-development-prompting-guide.md.
```

## Reviewer Prompt

Use a reviewer prompt after the builder responds.

Do not review blind unless there is no alternative. Best review input is:

- builder final response
- current git diff
- test output
- authoritative docs
- grep results for forbidden behavior

Reviewer prompts should ask for findings first, not compliments or summaries.

Reviewer prompt template:

```text
Review <phase/task> in <repo>.

Project Laws (include only when the task touches a registered area; quote the
registered law set from docs/architecture/ai-development-prompting-guide.md
§ 8 verbatim — the reviewer must check every law explicitly):
- <law>
- <law>

Read first:
1. <authoritative docs>
2. Builder final response
3. Current git diff
4. Relevant tests/output

Review stance:
Find bugs, contract drift, compatibility leaks, missing tests, scope creep, and unsafe assumptions.
Do not implement fixes unless explicitly requested.

Check specifically:
- <forbidden behavior>
- <core invariants>
- <test requirements>
- <scope boundaries>
- each Project Law above, with file references for any violation

Return:
1. Findings first, ordered by severity, with file references.
2. Open questions or blockers.
3. Missing tests.
4. Scope violations.
5. Project Law violations, listed separately and quoted verbatim.
6. Whether the next phase can start or fixes are required first.
```

Reviewer output should be actionable. Each finding should explain:

- what is wrong
- why it matters
- where it appears
- what kind of fix is needed

## Fix Prompt

Use a fix prompt after review finds issues.

Fix prompts must be narrower than builder prompts. They should target only accepted review findings.

Fix prompt template:

```text
Fix only the accepted review findings for <phase/task>.

Project Laws (include only when the original task touches a registered area;
quote the registered law set from
docs/architecture/ai-development-prompting-guide.md § 8 verbatim — fixes must
not silently relax a law to make a finding go away):
- <law>
- <law>

Git workflow first:
- Run `git status --short --branch`.
- Stay on the existing feature branch unless told otherwise.
- Preserve unrelated WIP.
- Do not commit or push unless explicitly requested.

Read first:
1. Review findings
2. Current git diff
3. Relevant docs

Accepted findings to fix:
1. <finding>
2. <finding>

Do not fix:
- unrelated issues
- future-phase work
- cosmetic refactors

Verification:
- Run the tests related to the fixed findings.
- Run `git diff --check`.
- Re-run any grep/check that proved the bug.

Final response:
- List findings fixed.
- List files changed.
- List tests run and pass/fail.
- List any remaining review findings not fixed and why.
```

## Reprompting Rules

When an agent drifts, reprompt with the smallest correction that restores the task.

Use:

```text
Do not restart. Continue from the current branch and current diff.
The issue is <specific issue>.
Fix only <specific files/behavior>.
Do not touch <protected files/behavior>.
Return updated test results.
```

Do not send a full new builder prompt unless the work is badly off track. Full restarts increase the chance of losing context or overwriting WIP.

## Completion Criteria

A task is complete only when:

- implementation matches the authoritative docs
- reviewer findings are resolved or explicitly accepted as deferred
- tests and checks are run and reported
- no forbidden compatibility/fallback behavior was introduced
- git status is understood
- the final response contains enough evidence for the next agent to continue safely

For temporary audit/control docs, the final cleanup prompt should explicitly say when to delete them. Do not delete temporary control docs before implementation and review are complete.
