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

### 0. Prompt Drafting Preflight

Before writing a builder, reviewer, fix, final-verification, or git-steward
prompt:

- read this guide first;
- require every builder, reviewer, fix, and final-verification prompt to include `docs/prompts/implementation-laws.md` as the first always-read contract;
- do not require builders to read this prompting guide unless the task is about prompt-writing, process docs, or this guide itself;
- inspect the Project Laws trigger list in § 8 and state which law sets apply;
- if no law set applies, say so explicitly in your own notes before drafting;
- identify the authoritative source order, especially when docs and code may
  disagree;
- identify whether the prompt is for implementation, review, fix,
  final-verification, or git stewardship;
- do not mix those modes unless the user explicitly asks for a combined task.

Do not rely on memory or prior chat context as proof. Prompts should direct the
agent to verify current files, current diff, and current tests.

### 1. Role And Scope

Say what the agent is doing and what it is not doing.

Include:

- repo or app name
- phase name, if any
- exact goal
- explicit non-goals
- exact allowed file/module scope when the work is parallel with another builder
- whether the agent may edit files
- whether the agent may commit or push

Example:

```text
You are implementing Phase 1 of the clean route-chain cut in shanoo-api.
This is a surgical foundation pass. Do not broaden scope.
Do not commit or push unless explicitly requested.
```

When another builder is working in parallel, prompts must name the allowed scope
and make unrelated edits a stop condition. Do not rely on "be careful" wording.

Example:

```text
Parallel-work scope:
- Allowed: `src/integrations/**`, `tests/integrations/**`, and the listed auth
  wiring files only.
- Not allowed: shipment lifecycle, shipment response-shape, custody, workspace,
  or contract-hardening files.
- If implementation appears to require a file outside the allowed scope, stop and
  report the needed file and reason before editing it.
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

For dirty branches, prompts must require scope inspection with both tracked and
untracked files:

```text
Run:
- `git status --short --branch`
- `git diff --name-only`
- `git ls-files --others --exclude-standard`
```

If extra dirty or untracked files exist outside the approved scope, the agent
must stop and report them unless the prompt explicitly authorizes ignoring them.
Do not infer that a collapsed directory in `git status --short` is approved;
expand it with `git ls-files --others --exclude-standard`.

### 3. Authoritative Inputs

Every builder, reviewer, fix, and final-verification prompt must include [`implementation-laws.md`](implementation-laws.md) in the read-first list before task-specific docs, diffs, or reports. This file is the active implementation contract for universal runtime hygiene and translation ownership. The prompting guide itself is for prompt writers; do not ask builders to read it unless the task is about prompts or process documentation.


List the files, docs, tickets, builder replies, test output, or diffs the agent must read first.

Rules:

- Put the most authoritative doc first.
- Tell the agent to inspect current repo files, not rely on memory.
- If docs may conflict, state precedence order.
- If docs and implementation disagree, code and tests are current truth unless
  the task is explicitly docs-only or the prompt says the doc is the contract to
  implement.
- When docs are stale or intentionally not yet merged into a canonical file,
  name the prep docs that should be updated instead of letting the agent guess.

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
- no edits outside the parallel-work scope when one is provided
- no committing or pushing unless requested

Write them directly. Do not imply them.

### 4.1 Code Quality And Responsibility Hygiene

Prompts must explicitly guard against implementation that passes behavior tests
but puts policy in the wrong layer, leaks planning language into runtime code,
or hides missing decisions behind clever fallbacks.

Include a task-specific "Code Quality / No-Fuckery Gate" whenever the work
adds or changes runtime logic. At minimum, require agents to fail:

- runtime names, comments, or constants that leak planning vocabulary such as
  `Phase 1`, `Phase 2`, `slice`, `temporary`, or `legacy`, unless the file is a
  test, migration note, or historical doc;
- business-policy constants in dumb renderers, serializers, builders, or
  adapters whose job is only to render/serialize/build/adapt decisions already
  made elsewhere;
- named compatibility shims or hidden defaults that mask missing upstream
  decisions instead of making the caller provide explicit data;
- responsibility drift where a low-level helper starts knowing business
  concepts that belong in a service, policy, template-data, or resolver layer;
- invariant drift where a helper searches for a convenient matching record
  instead of enforcing the canonical next/first/active/owner/priority rule it
  exists to protect;
- tests that bless invariant bypasses, such as activating a later matching item
  while an earlier unresolved ordered item remains;
- duplicate contract vocabulary, enum strings, constants, helper names, or shape
  definitions for the same concept instead of importing the owning source of
  truth;
- vague names that describe implementation history instead of current runtime
  behavior.

For review prompts, make this gate findings-worthy. If the code works but the
responsibility boundary is wrong, the reviewer should report it as a real
finding, not a style nit.

Builder and fix prompts for runtime changes must also include a mandatory
`Self-Review Before Final Report` block. The agent must run it after
implementation and before claiming readiness:

```text
Self-Review Before Final Report:
- grep changed runtime files for `Phase|Slice|temporary|legacy|later work|added later|prove|proof|workaround|TODO|FIXME`;
- verify every new backend `mapReadableMessage(...)` call passes locale when request locale exists;
- verify every new route-level auth/account-type/role/capability/ownership gate has service-level fail-closed validation when the service can be called directly;
- verify new tests include negative auth/scope/ownership cases, not only happy paths;
- verify changed runtime code imports owning vocabulary/constants instead of defining duplicate local enum strings for shared contracts.

If any gate fails, fix it before reporting. Do not report "ready" with known gate failures.
```

Prompts must also state whether assumptions are allowed:

```text
Assumptions:
- Do not make product or contract assumptions.
- If a requirement is ambiguous and affects API shape, persisted state,
  lifecycle semantics, permissions, translation ownership, or user-visible copy,
  stop and report the decision needed.
- If you make a low-risk implementation assumption, label it in the final
  report under "Assumptions".
```

### 4.2 Portal shadcn/ui Prompting

Portal prompts that ask an agent to design or implement shadcn/ui pages must
separate **component-system correctness** from **visual-layout inheritance**.
The agent should use the official shadcn tooling and project tokens, but it
must not treat existing weak portal screens as the quality bar.

Include this block, or an equivalent task-specific version, in portal builder,
fix, and reviewer prompts that touch shadcn/ui page design:

```text
Portal shadcn/ui requirements:
- Use the official shadcn skill and shadcn MCP when available.
- Use shadcn/ui primitives, installed project components, Tailwind tokens,
  `components.json`, and the configured icon library as the implementation
  source of truth.
- Inspect existing portal screens for routing, data shape, permissions,
  component imports, and interaction seams only.
- Do not copy existing weak page layouts as the visual standard.
- Do not create generic dashboard/card soup just because nearby pages do.
- Use semantic tokens and existing shadcn/ui composition patterns; do not
  hardcode random colors, spacing systems, or icon libraries.
- Use `lucide-react` when the portal icon system is lucide.
- Use frontend i18n for portal-owned UI chrome.
- Render backend-owned DisplayValue labels verbatim; do not translate,
  title-case, or prettify backend keys in the portal.
- If the intended design needs data the API does not provide, report the API
  contract gap instead of inventing placeholders or frontend policy inference.
```

For review prompts, make this findings-worthy: a page can compile and still
fail if it copies a known-bad layout, invents frontend policy, ignores shadcn
composition, or bypasses the installed shadcn skill/MCP guidance.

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

Every builder and fix prompt must include a `Docs to update:` section.

Use it to say one of:

```text
Docs to update:
- <doc path> — <why>
- <doc path> — <why>
```

or:

```text
Docs to update:
- None. This task is code/test-only; if the agent finds doc drift, report it
  instead of editing docs.
```

When documentation is intentionally deferred, name the deferral target:

```text
Do not update docs/architecture/shipment-lifecycle-architecture.md in this
slice. Update <prep-doc.md> instead; the canonical architecture merge is owned
by <future slice>.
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

Reviewer and final-verification prompts must also require a `Builder Report
Accuracy` section. The reviewer must compare the builder's claims against the
actual diff, tests, grep checks, and docs. If no builder report was provided,
the reviewer must say that and verify directly.

### 8. Project Laws

Some areas of this codebase carry binding cross-cutting rules that no individual prompt should re-derive. When a task touches one of these areas, the prompt MUST include a `Project Laws:` block that quotes the registered law set verbatim. The agent is bound to those laws for the duration of the task.

A violation is a contract failure, not a stylistic preference. Builder, reviewer, and fix prompts all carry the same obligation: builder must not break a law; reviewer must check every law explicitly; fix prompts must not silently relax a law to make a finding go away.

Before drafting a prompt, check this trigger list. Routing differs by area:

**Shipment lifecycle & action surfaces — route to the canonical lifecycle doc.**
Prompts that touch any of the following must instruct the agent to read
[`shipment-lifecycle-architecture.md`](../architecture/shipment-lifecycle-architecture.md)
first and treat it as the contract; do not paste lifecycle-specific laws
into the prompt:

- shipment lifecycle behavior (creation, customer-origin create, holders,
  statuses, projection, confirmation derivation, route-chain advancement);
- action endpoints under `POST /shipments/:id/actions/*` and the
  raw event command `POST /shipments/:id/events`;
- scan result actions (`GET /shipments/by-tracking/:tracking_id/scanner-result`
  envelope or its mobile consumer);
- Track detail actions (mobile `ShipmentViewScreen` opened from the driver
  workspace) and shipment `next_action` (detail-view emission, mobile
  validation, or rendering);
- scanner action descriptors (`buildScannerActionEnvelope` or any resolver
  returning a scanner action) and the shared scanner/detail descriptor
  shape (`key` / `label` / `endpoint` / `method` / `requires` / `enabled`
  / `disabled_reason` / scanner-only `screen`);
- `workspace.task` (driver workspace endpoint output, workspace card
  rendering, or any caller that consumes it);
- per-shipment action completion / fallback CTAs on Scan or Track
  surfaces;
- delivery-run subsystem (`delivery_runs`, `loadDriverConfirmDeliveryRunGate`,
  `ensureActiveDeliveryRun`, `isLiveDeliveryRun`,
  `isStartDeliveryRunShipmentEligible`, active-run pickup fanout).

The canonical lifecycle doc owns these specs; this guide does not
duplicate them. A prompt that touches any of the above must say so
explicitly and require the agent to verify current code/tests against
the canonical doc before changing behavior.

**Translation Ownership Laws — quote in the prompt.** When a task
touches user-facing backend-owned lifecycle copy, disabled reasons,
action labels, scanner labels, workspace labels, timeline labels, status
labels, or backend `message_key` handling, include the Translation
Ownership Laws block below verbatim. Do not collapse translation
ownership into generic "use i18n" wording.

The applicable-laws block belongs near the top of the prompt,
immediately after the role/scope statement and before the hard rules,
so the agent reads it before forming an implementation plan.

#### Registered law sets

##### Translation Ownership Laws

Source: `docs/prompts/implementation-laws.md` § 2 — Translation Ownership Laws.

1. Backend-owned lifecycle concepts must not be translated in portal or mobile.
2. Any backend-emitted user-facing lifecycle label must come from `messageKeys.shared.json` and `mapReadableMessage`.
3. Any enum, status, action, holder, timeline, scanner, or workspace value shown to users must be emitted as a DisplayValue: `{ key, label }`.
4. Clients may use `key` only for icons, branching, analytics, and tests.
5. Clients must not transform backend `message_key` values.
6. Dynamic names stay dynamic: customer names, company names, partner names, account names, location names, and city names come from data, not catalogues.
7. UI chrome stays frontend-owned.
8. Any prompt, builder report, or review for affected work must include the applicable laws and prove they were respected.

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

Project Law preflight (prompter-completed; do not ask the agent to read this prompting guide):
- Applicable law sets: <none | list law set names>.
- Law source the agent must read: `docs/prompts/implementation-laws.md`.

Project Laws (include only when the task touches a registered area; quote the
registered law set from `docs/prompts/implementation-laws.md` verbatim):
- <law>
- <law>

Repo touch scope:
- Touched repo(s): <shanoo-api | shanoo-portal | shanoo-mobile | list exact repos>.
- Not touched repo(s): <list the Shanoo repos that must stay untouched>.
- Allowed file areas: <exact directories/files or narrow ownership areas>.
- Parallel work note: <which repos can be worked in parallel, and which repos
  conflict with this task>.
- If the implementation needs a repo or file area not listed here, stop and
  report the missing scope instead of editing it.

Git workflow first:
1. Run `git status --short --branch`.
2. Run `git fetch origin`.
3. Confirm current repo and branch match this prompt:
   - Base branch: <usually `dev` for Shanoo unless explicitly stated>.
   - Working branch: <exact branch name, preferably the Linear-provided
     `gitBranchName`>.
   - PR target: <usually `dev` unless explicitly stated>.
4. Do not invent branch names. Do not create `codex/...`, `claude/...`, or any
   other agent-named branch unless the prompt explicitly gives that branch name.
5. Do not create or switch to a worktree unless the prompt explicitly asks for a
   worktree.
6. If you are on the wrong branch, stop and report the exact branch mismatch.
   Do not switch branches when there are dirty or untracked files.
7. Run `git diff --name-only`.
8. Run `git ls-files --others --exclude-standard`.
9. Preserve unrelated WIP. Treat `.mcp.json`, `.superpowers/`, env files, logs,
   local scratch files, and generated one-off artifacts as local-only unless the
   prompt explicitly approves them.
10. Stop and report unexpected dirty/untracked files outside approved scope.
11. Do not commit, push, open a PR, rebase, merge, squash, or delete branches
    unless explicitly requested.

Read first, in order:
1. `docs/prompts/implementation-laws.md`
2. <authoritative task-specific doc>
3. <audit/plan/current diff>

Hard rules:
- <rule>
- <rule>

Code Quality / No-Fuckery Gate:
- Fail runtime code that leaks planning vocabulary such as phase, slice,
  temporary, or legacy unless the file is a test, migration note, or historical
  doc.
- Fail policy decisions placed in dumb renderers, serializers, builders, or
  adapters.
- Fail hidden defaults or compatibility shims that mask missing upstream
  decisions.
- Fail responsibility drift where a helper starts knowing business concepts
  owned by another layer.
- Prefer boring, intention-revealing runtime names that describe current
  behavior, not implementation history.

Self-Review Before Final Report:
- grep changed runtime files for `Phase|Slice|temporary|legacy|later work|added later|prove|proof|workaround|TODO|FIXME`;
- verify every new backend `mapReadableMessage(...)` call passes locale when request locale exists;
- verify every new route-level auth/account-type/role/capability/ownership gate has service-level fail-closed validation when the service can be called directly;
- verify new tests include negative auth/scope/ownership cases, not only happy paths;
- verify changed runtime code imports owning vocabulary/constants instead of defining duplicate local enum strings for shared contracts.
- If any gate fails, fix it before reporting. Do not report "ready" with known gate failures.

Assumptions:
- <state whether assumptions are allowed>
- <state what to do if requirements are ambiguous>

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

Docs to update:
- <doc path> — <why>
- or `None. Report doc drift instead of editing docs.`

Final response requirements:
1. Branch
2. Files Changed
3. Scope Confirmation
4. Evidence
5. Tests
6. Known Gaps
7. Safety Check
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

Project Law preflight (prompter-completed; do not ask the agent to read this prompting guide):
- Applicable law sets: <none | list law set names>.
- Law source the agent must read: `docs/prompts/implementation-laws.md`.

Project Laws (include only when the task touches a registered area; quote the
registered law set from `docs/prompts/implementation-laws.md` verbatim — the reviewer must check every law explicitly):
- <law>
- <law>

Read first:
1. `docs/prompts/implementation-laws.md`
2. <authoritative task-specific docs>
3. Builder final response
4. Current git diff
5. Relevant tests/output

Review stance:
Find bugs, contract drift, compatibility leaks, missing tests, scope creep, unsafe assumptions, responsibility drift, and no-fuckery code-quality violations.
Do not implement fixes unless explicitly requested.

Check specifically:
- <forbidden behavior>
- <core invariants>
- <test requirements>
- <scope boundaries>
- whether runtime code leaks planning vocabulary such as phase, slice,
  temporary, or legacy;
- whether policy decisions live in the correct layer rather than in dumb
  renderers, serializers, builders, or adapters;
- whether hidden defaults or compatibility shims mask missing upstream
  decisions;
- whether helper names describe current runtime behavior instead of
  implementation history;
- whether helpers enforce canonical invariants directly, especially ordered
  next-step, first-match-by-contract, active-singleton, owner, and priority
  rules;
- whether any passing test blesses bypassing an invariant rather than proving
  the invariant;
- whether shared vocabulary/constants/enums have exactly one owning definition
  instead of duplicate local aliases for the same contract;
- each Project Law above, with file references for any violation
- whether docs-to-update requirements were followed
- whether assumptions were labeled instead of hidden

Return:
1. Findings first, ordered by severity, with file references.
2. Open questions or blockers.
3. Missing tests.
4. Scope violations.
5. Code Quality / No-Fuckery violations.
6. Project Law violations, listed separately and quoted verbatim.
7. Builder Report Accuracy: compare the builder report to the actual diff,
   tests, grep checks, and docs. If no builder report was provided, say so.
8. Whether the next phase can start or fixes are required first.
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

Project Law preflight (prompter-completed; do not ask the agent to read this prompting guide):
- Applicable law sets: <none | list law set names>.
- Law source the agent must read: `docs/prompts/implementation-laws.md`.

Project Laws (include only when the original task touches a registered area;
quote the registered law set from `docs/prompts/implementation-laws.md` verbatim — fixes must
not silently relax a law to make a finding go away):
- <law>
- <law>

Repo touch scope:
- Touched repo(s): <repo(s) already touched by the accepted findings>.
- Not touched repo(s): <repos that must stay untouched>.
- Allowed file areas: <files/areas needed to fix only the accepted findings>.
- If a fix requires a new repo or file area, stop and report the scope gap.

Git workflow first:
- Run `git status --short --branch`.
- Run `git diff --name-only`.
- Run `git ls-files --others --exclude-standard`.
- Stay on the existing feature branch unless told otherwise.
- Do not invent branch names, create agent-named branches, or use worktrees.
- If you are on the wrong branch, stop and report the mismatch. Do not switch
  branches when there are dirty or untracked files.
- Preserve unrelated WIP.
- Treat `.mcp.json`, `.superpowers/`, env files, logs, local scratch files, and
  generated one-off artifacts as local-only unless explicitly approved.
- Stop and report unexpected dirty/untracked files outside approved scope.
- Do not commit, push, open a PR, rebase, merge, squash, or delete branches
  unless explicitly requested.

Read first:
1. `docs/prompts/implementation-laws.md`
2. Review findings
3. Current git diff
4. Relevant docs

Accepted findings to fix:
1. <finding>
2. <finding>

Do not fix:
- unrelated issues
- future-phase work
- cosmetic refactors

Docs to update:
- <doc path> — <why>
- or `None. This fix is code/test-only; report doc drift instead of editing docs.`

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

## Final Verification Prompt

Use a final-verification prompt after accepted fixes are complete and before
asking for a commit. This is a read-only pass unless explicitly stated
otherwise.

Final-verification prompts must:

- read the original findings;
- read the fix report;
- inspect the current diff directly;
- check tracked and untracked scope;
- run or verify the named tests;
- end with `Ready to commit` or `Needs fixes`.

Final-verification prompt template:

```text
Final-verify <phase/task> in <repo>.

Do not implement fixes.
Do not commit.
Do not push.

Project Law preflight (prompter-completed; do not ask the agent to read this prompting guide):
- Applicable law sets: <none | list law set names>.
- Law source the agent must read: `docs/prompts/implementation-laws.md`.

Project Laws (include every applicable law set verbatim):
- <law>
- <law>

Read first:
1. `docs/prompts/implementation-laws.md`
2. Original review findings
3. Fix builder report
4. Current diff
5. Relevant docs

Run:
- `git status --short --branch`
- `git diff --name-only`
- `git ls-files --others --exclude-standard`
- `git diff --check`
- <targeted tests>
- <full tests if required>

Verify:
- each accepted finding is fixed;
- no unrelated files were added;
- no future-slice work was pulled in;
- docs-to-update requirements were followed;
- Project Laws still pass;
- builder/fix report accurately describes the diff.

Return:
1. Findings first, if any.
2. Scope verdict.
3. Test verdict.
4. Project Laws verdict.
5. Builder Report Accuracy.
6. Residual risks.
7. Final readiness: `Ready to commit` or `Needs fixes`.
```

## Git Steward Prompt

Do not duplicate git finalization instructions in this guide. When a task is
ready for commit, use [`task-complete-git-prompt.md`](task-complete-git-prompt.md)
as the source of truth.

Only draft a git-steward prompt when final verification says `Ready to commit`
or the user explicitly asks for commit/merge/push work. The steward prompt must
be filled from `task-complete-git-prompt.md` and must include:

- repo path;
- approved source branch;
- target branch;
- requested action;
- branch cleanup policy;
- commit message;
- exact approved file list;
- required checks.

Do not ask the steward to infer approved files, commit message, merge target, or
cleanup policy. If any of those are unknown, the task is not ready for git
stewardship.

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
