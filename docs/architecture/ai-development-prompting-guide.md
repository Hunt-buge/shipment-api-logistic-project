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

Return:
1. Findings first, ordered by severity, with file references.
2. Open questions or blockers.
3. Missing tests.
4. Scope violations.
5. Whether the next phase can start or fixes are required first.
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
