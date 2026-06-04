# Implementation Laws

## Status

- **Type:** active implementation contract.
- **Audience:** builders, reviewers, fix agents, and final-verification agents.
- **Use:** every development prompt must require the agent to read this file before task-specific docs or diffs.
- **Prompting guide:** `ai-development-prompting-guide.md` is for the prompt writer. Agents doing implementation or review should not need to read the prompting guide unless the task is about prompts, process docs, or this file.

This file collects Shanoo's always-on implementation laws. These are not style preferences. A violation is a contract failure unless a prompt explicitly narrows the task to historical docs, tests, or migration notes where the rule does not apply.

## 1. Universal Runtime Hygiene Laws

These laws apply to all runtime code changes across API, portal, and mobile.

1. Runtime names, comments, and constants must describe current behavior, not implementation history.
2. Do not introduce planning vocabulary in runtime code: `Phase 1`, `Phase 2`, `slice`, `temporary`, `legacy`, or similar process labels.
3. Do not put business policy in dumb renderers, serializers, builders, adapters, or UI shells whose job is only to render, serialize, build, or adapt decisions made elsewhere.
4. Do not add compatibility shims, hidden defaults, fallback branches, or dual-read behavior that masks missing upstream decisions.
5. Do not move authority into a lower layer because it is convenient. Eligibility, lifecycle policy, permissions, and ownership decisions must stay in their owning service, resolver, policy, or canonical data-preparation layer.
6. Prefer boring, intention-revealing names that describe what the code does now.
7. If requirements are ambiguous and affect API shape, persisted state, lifecycle semantics, permissions, translation ownership, or user-visible copy, stop and report the decision needed.
8. Helpers that centralize an invariant must enforce that invariant directly. Do not search for a convenient matching record while bypassing the canonical ordering, priority, ownership, or singleton rule the helper exists to protect. For ordered plans, queues, route hops, lifecycle steps, or precedence lists, the next item is the canonical next item; later matching items must not be activated, selected, or mutated by skipping earlier unresolved items.
9. Do not duplicate contract vocabulary, enum strings, validation constants, helper names, or shape definitions for the same concept across modules. If two layers share a concept, define the vocabulary once in the owning module and import it. A second local alias is allowed only when it represents a genuinely different concept, and the difference must be obvious from the name and contract.
10. Flexible persisted objects are allowed only behind an owning module's runtime validator. A field such as `config`, `secrets`, `rules`, `metadata`, or `payload` must not be consumed raw by unrelated code; the module that owns that shape must validate it before use and fail closed on missing, unknown, or invalid required values.
11. New persisted contracts must define their collection/table name, required fields, indexes, allowed enum values, and ownership/account-scope behavior before implementation. Builders must not invent collection names, field names, enum names, or externally visible contract names when the prompt or architecture doc has not approved them.
12. Route-level validation is not sufficient for critical invariants. Services that can be called directly must re-check account scope, active/inactive state, ownership, authorization, and persisted config validity when those invariants affect behavior.
13. Runtime code must not store plaintext secrets in Mongo, logs, API responses, test snapshots, or fixtures. Persist secret references by default. If product requirements require user-provided dynamic secrets in the database, the storage/encryption mechanism must be explicitly approved before implementation.

Reviewers must treat these as findings-worthy. Passing tests is not enough when the responsibility boundary is wrong, and tests that bless invariant bypasses are themselves findings.

## 2. Translation Ownership Laws

These laws apply whenever work touches user-facing backend-owned lifecycle copy, disabled reasons, action labels, scanner labels, workspace labels, timeline labels, status labels, generated shipment-label lifecycle copy, or backend `message_key` handling.

1. Backend-owned lifecycle concepts must not be translated in portal or mobile.
2. Any backend-emitted user-facing lifecycle label must come from `messageKeys.shared.json` and `mapReadableMessage`.
3. Any enum, status, action, holder, timeline, scanner, or workspace value shown to users must be emitted as a DisplayValue: `{ key, label }`.
4. Clients may use `key` only for icons, branching, analytics, and tests.
5. Clients must not transform backend `message_key` values.
6. Dynamic names stay dynamic: customer names, company names, partner names, account names, location names, and city names come from data, not catalogues.
7. UI chrome stays frontend-owned.
8. Any prompt, builder report, or review for affected work must include the applicable laws and prove they were respected.

Violation = fail.

## 3. Language Ownership Decision Table

Use this table before adding or changing any user-facing text.

| Text kind                                                                                                            | Owner    | Required behavior                                                                                                                              |
| -------------------------------------------------------------------------------------------------------------------- | -------- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| Shipment lifecycle status, action, holder, timeline, scanner action, workspace task, disabled reason                 | Backend  | Resolve through `messageKeys.shared.json` + `mapReadableMessage`; emit localized `label` or DisplayValue as defined by the canonical contract. |
| Backend response `message` / `message_key`                                                                           | Backend  | Emit stable `message_key`; resolve readable `message` server-side using locale. Clients must not rewrite `message_key`.                        |
| Generated shipment-label lifecycle copy                                                                              | Backend  | Use backend-owned localization path. The PDF/label must not become a separate hidden translation system.                                       |
| Navigation, tabs, local buttons, empty/loading states, form labels, local validation helper text, layout helper copy | Frontend | Keep in portal/mobile i18n catalogues. This is UI chrome.                                                                                      |
| Customer, company, partner, account, person, location, city, address, tracking number, phone number                  | Data     | Render from data. Do not translate through catalogues. City display may be selected server-side by locale where the API contract defines it.   |

If a string does not clearly fit one row, stop and report the ownership decision needed.

## 4. Implementation Rules For Language Changes

Backend-owned language:

- Add or reuse a key in `src/config/messageKeys.shared.json`.
- Add English and Arabic values in `src/utils/responseMessages.js`.
- Resolve labels with `mapReadableMessage(key, locale)`; locale must come from the request context or existing resolver context.
- For enum-bound concepts, emit `{ key, label }` unless the canonical architecture doc explicitly defines a different localized field shape.
- Add tests that prove English and Arabic labels come from the dictionary path.

Frontend-owned UI chrome:

- Add keys only to the relevant frontend catalogue.
- Do not duplicate backend-owned lifecycle vocabulary in frontend catalogues.
- Do not convert backend keys or enum strings into readable labels locally.

Data-owned text:

- Pass through the data value.
- Format only when the product has a formatting rule, such as phone-number display formatting.
- Do not catalogue dynamic names.

## 5. Anti-Patterns

Reject these unless the task is explicitly a historical-doc cleanup or test-only fixture:

- `label: "Confirm Delivery"` hardcoded in backend lifecycle descriptors instead of a message key.
- Mobile or portal translating a backend action/status/workspace key into display copy.
- `snake_case` / `camelCase` / enum-to-title-case helpers for backend-owned labels.
- English fallback strings that hide a missing backend dictionary entry.
- Renderer-owned product block lists, business-policy constants, or visibility defaults.
- Adapters that silently accept old and new fields instead of requiring the caller to send the current contract.
- Raw reads from flexible persisted objects such as `config`, `secrets`, `rules`, `metadata`, or `payload` outside their owning module's validator/resolver path.
- New Mongo collections, field names, or enum values invented by a builder without an approved architecture doc or prompt decision.
- Plaintext API keys, tokens, refresh tokens, webhook secrets, or signing keys in Mongo documents, logs, API responses, snapshots, or fixtures.
- Runtime comments explaining that something is a phase, slice, temporary bridge, or legacy behavior.
- Helpers that use "first matching" logic when the contract says "next", "first", "active singleton", "owner", "priority", or "canonical source". This includes tests that assert a later matching record may be selected while an earlier unresolved record remains.
- Duplicate enums/constants for the same contract, such as one module defining `HOP_TYPE_*` and another defining `ROUTE_HOP_TYPE_*` with the same values and meaning instead of importing the shared source of truth.

## 6. Required Proof In Builder And Review Reports

When a task touches a law area, the final report must include:

- which laws were in scope;
- files changed that touch the law area;
- tests proving the law is respected;
- grep evidence for removed or forbidden behavior when relevant;
- explicit statement that no forbidden frontend translation, hidden fallback, or responsibility drift was introduced.

## 7. Builder Self-Review Gate

Before any builder or fix agent reports readiness, it must run its own
reviewer-style gate on the files it changed. If any gate fails, the agent must
fix the issue before sending the final report; it must not report known gate
failures as "ready".

Minimum gate for runtime changes:

- grep changed runtime files for planning/proof vocabulary such as `Phase`,
  `Slice`, `temporary`, `legacy`, `later work`, `added later`, `prove`,
  `proof`, `workaround`, `TODO`, and `FIXME`;
- verify every new backend `mapReadableMessage(...)` call passes the request
  locale when a request locale exists;
- verify every new route-level auth, account-type, role, capability, or
  ownership gate has service-level fail-closed validation when the service can
  be called directly;
- verify every changed flexible persisted object has an owning validator and is
  not consumed raw across module boundaries;
- verify new persisted collections/contracts use approved names, required
  fields, indexes, enum values, and account-scope behavior;
- verify new tests include negative auth/scope/ownership cases, not only happy
  paths;
- verify changed runtime code imports owning vocabulary/constants instead of
  defining duplicate local enum strings for shared contracts.

Reports must include the commands or concrete evidence used for this gate when
the task changes runtime code.
