# Translation Ownership Implementation Plan

## Status

- **Type:** decision and sliced implementation plan.
- **Active contract:** [`implementation-laws.md`](implementation-laws.md).
  This file remains the migration plan and audit traceability record; use
  `implementation-laws.md` for prompt-time rules and day-to-day implementation
  decisions.
- **Decision source:** [`translation-ownership-audit.md`](translation-ownership-audit.md).
- **Decision:** adopt Model C, the backend-localized DisplayValue contract.
- **Scope:** shipment lifecycle vocabulary across API, portal, mobile, scanner,
  driver workspace, timeline, action descriptors, and generated shipment label
  PDFs.

This document is not another audit. It is the execution plan for fixing the
translation ownership drift found by the audit.

## 1. Decision

Shanoo will use **Model C: backend-localized DisplayValue** for shipment
lifecycle vocabulary.

Backend-owned lifecycle concepts are emitted as:

```json
{
  "key": "in_transit",
  "label": "In Transit"
}
```

The backend owns the label. The frontend renders the label verbatim. The
frontend may use the key for icons, branching, analytics, and tests.

Frontend-owned translations remain limited to UI chrome the backend has no
semantic ownership over: navigation, tabs, empty states, loading states, local
form labels, generic buttons, and layout copy.

## 2. Audit Traceability

This plan is derived from the audit, not from a new design assumption.

| Plan area | Audit source | Why it exists |
|---|---|---|
| Model C decision | `translation-ownership-audit.md` § 4.3, § 5, § 6 | The weighted matrix chooses backend-localized DisplayValue as the best fit for Shanoo. |
| Translation laws | `translation-ownership-audit.md` § 7 | The laws are the audit's normative contract rules rewritten as implementation guardrails. |
| Backend message-key catalog | D4, D5, D7 and § 8 Phase 1 | Action labels, scanner labels, workspace task text, disabled reasons, and `requires[*].label` are currently hardcoded English. |
| Backend localized descriptors | D4, D5, D7 and § 2.2 | The backend emits labels that clients render verbatim, so those labels must go through `mapReadableMessage`. |
| DisplayValue shape parity | D1, D2, D3 and § 2.4 | Detail emits DisplayValue while list/workspace emit bare enum strings, causing duplicate frontend translation paths. |
| Mobile consumer alignment | D5, D6 and § 2.6 | Mobile renders backend labels verbatim but also transforms backend `message_key` values and has duplicate/error-prone catalogue ownership. |
| Portal consumer alignment | D1, D2, D3, D9 and § 2.5 | Portal list translates status locally while detail renders backend labels, causing visible drift. |
| PDF label policy | D8 and § 2.7 | The generated PDF is backend-rendered and currently has hardcoded Arabic literals outside the shared dictionary path. |
| Guardrails | § 9 | The audit explicitly calls for tests, lint checks, and PR checklist enforcement to prevent re-drift. |
| Prompting-guide update | § 9.4 plus user decision | Future builder/reviewer prompts need a mandatory laws/proof block so implementation does not drift from the chosen contract. |

## 3. Translation Laws

These rules are binding for future shipment lifecycle work.

1. Backend-owned lifecycle concepts must not be translated in portal or mobile.
2. Any backend-emitted user-facing lifecycle label must come from
   `messageKeys.shared.json` and `mapReadableMessage`.
3. Any enum, status, action, holder, timeline, scanner, or workspace value shown
   to users must be emitted as a DisplayValue: `{ key, label }`.
4. Clients may use `key` only for icons, branching, analytics, and tests.
5. Clients must not transform backend `message_key` values.
6. Dynamic names stay dynamic: customer names, company names, partner names,
   account names, location names, and city names come from data, not catalogues.
7. UI chrome stays frontend-owned.
8. Any prompt, builder report, or review for affected work must include the
   applicable laws and prove they were respected.

Violation of these laws is a contract failure, not a style issue.

## 4. Implementation Slices

### Slice 0 — Contract Lock

**Scope:** docs and tests only.

**Goal:** make the decision enforceable before behavior changes start.

**Work:**

1. Land this implementation plan.
2. Update [`ai-development-prompting-guide.md`](ai-development-prompting-guide.md)
   to require a `Project Laws` block in builder and reviewer prompts.
3. Add failing or pending contract tests for the target behavior:
   - list/detail/workspace status labels by locale;
   - action descriptor labels by locale;
   - scanner descriptor labels by locale;
   - driver workspace task labels and disabled reasons by locale.

**Exit criteria:**

1. The docs state the decision as a law, not an open recommendation.
2. Future prompts must include `Project Laws`, proof commands, and
   `Violation = fail`.
3. No runtime behavior changes.

### Slice 1 — Backend Message-Key Catalog

**Scope:** `shanoo-api` only. No response-shape changes.

**Goal:** prepare the dictionary before replacing literals.

**Files:**

- `src/config/messageKeys.shared.json`
- `src/utils/responseMessages.js`

**Work:**

1. Add message keys for shipment action labels.
2. Add message keys for scanner action labels.
3. Add message keys for driver workspace task labels.
4. Add message keys for driver workspace disabled reasons.
5. Add message keys for `requires[*].label` fields.
6. Add English and Arabic values for every new key.

**Exit criteria:**

1. Dictionaries contain all lifecycle strings needed by later slices.
2. No hardcoded lifecycle copy is introduced elsewhere.
3. Existing API response shapes remain unchanged.

### Slice 2 — Backend Localized Descriptors

**Scope:** `shanoo-api` only.

**Goal:** stop returning English literals for backend-owned descriptors.

**Files:**

- `src/modules/shipments/shipments.service.js`
- controller call sites only where locale must be threaded
- related tests

**Work:**

1. Replace hardcoded `next_action.label` literals with `mapReadableMessage`.
2. Replace scanner `action.label` literals with `mapReadableMessage`.
3. Replace driver workspace `task.label` literals with `mapReadableMessage`.
4. Replace driver workspace `disabled_reason` literals with
   `mapReadableMessage`.
5. Replace `requires[*].label` literals with `mapReadableMessage`.
6. Thread locale through resolver call sites using existing request locale
   patterns.

**Tests:**

1. English and Arabic coverage for each action descriptor family.
2. English and Arabic coverage for scanner descriptors.
3. English and Arabic coverage for driver workspace task labels and disabled
   reasons.
4. Existing lifecycle suites remain green.

**Exit criteria:**

1. Arabic users no longer receive English backend-owned lifecycle labels.
2. Portal and mobile can continue rendering descriptor labels verbatim.
3. No lifecycle mutation behavior changes.

### Slice 3 — Backend DisplayValue Shape Parity

**Scope:** API response shape normalization.

**Goal:** remove mixed status shapes between list, detail, and workspace.

**Files:**

- `src/modules/shipments/shipments.controller.js`
- `src/modules/shipments/shipments.service.js`
- list/detail/workspace endpoint tests

**Work:**

1. Normalize `GET /shipments` status output to DisplayValue.
2. Normalize `GET /shipments/driver-workspace` `current_status` output to
   DisplayValue.
3. Keep compatibility deliberate. Either:
   - coordinate mobile and portal updates in the same slice, or
   - add a temporary additive field with a documented removal plan.
4. Do not touch lifecycle mutation logic.

**Tests:**

1. `Accept-Language: en` list endpoint returns status `{ key, label }`.
2. `Accept-Language: ar` list endpoint returns status `{ key, label }`.
3. Workspace endpoint returns status `{ key, label }`.
4. Detail, list, and workspace agree for the same status.

**Exit criteria:**

1. No user-facing lifecycle status is exposed as a bare enum string.
2. Client breakage is either avoided by coordination or explicitly staged.

### Slice 4 — Mobile Consumer Alignment

**Scope:** `shanoo-mobile`.

**Goal:** make mobile a thin renderer for backend-owned lifecycle vocabulary.

**Work:**

1. Consume backend DisplayValue for workspace, list, and shipment detail status.
2. Render backend `task.label`, `task.disabled_reason`, `action.label`, and
   timeline labels verbatim.
3. Remove `snakeToCamelCase` from API message resolution.
4. Make mobile backend-message lookup exact: `t(message_key)`.
5. Keep mobile translations only for UI chrome and mobile-only fallback text.
6. Make scan and card-click shipment flows render the same backend-owned action
   vocabulary.

**Tests:**

1. Backend snake_case message keys resolve without transformation.
2. Workspace card renders backend labels.
3. Scanner confirmation renders backend labels.
4. Shipment view uses backend-provided lifecycle labels from both scan and
   card-click entry points.

**Exit criteria:**

1. Mobile no longer owns shipment lifecycle vocabulary.
2. Mobile still owns tabs, empty states, local form copy, and fallback chrome.

### Slice 5 — Portal Consumer Alignment

**Scope:** `shanoo-portal`.

**Goal:** remove portal-side lifecycle translation duplication.

**Work:**

1. Update shipment list to render backend DisplayValue status labels.
2. Keep detail and action surfaces rendering backend labels verbatim.
3. Remove duplicate local lifecycle status and action keys after they are no
   longer used.
4. Keep portal translations for UI shell only.

**Tests:**

1. Portal list renders `row.current_status.label`.
2. Portal list no longer translates backend-owned statuses through
   `shipments_ui.status.*`.
3. Shipment detail action card still renders backend descriptor labels.
4. Arabic list and detail agree for the same status.

**Exit criteria:**

1. Portal no longer owns shipment lifecycle vocabulary.
2. Portal still owns nav, form chrome, empty states, and generic UI copy.

### Slice 6 — PDF Label Policy

**Scope:** `shanoo-api` generated shipment label artifact.

**Goal:** stop the PDF from being a separate hidden translation system.

**Work:**

1. Keep the current Arabic-primary output if that remains the product decision.
2. Move hardcoded PDF literals into backend dictionary-backed label data.
3. Document the explicit PDF locale policy.
4. Do not move PDF rendering responsibility to portal or mobile.

**Tests:**

1. Label generation still succeeds.
2. Label template data is populated from dictionary-backed values.
3. Current Arabic output is preserved unless product explicitly changes policy.

**Exit criteria:**

1. PDF copy has a backend-owned translation path.
2. Future locale expansion is data-driven, not a template fork.

### Slice 7 — Guardrails

**Scope:** tests, lint, and prompting governance.

**Goal:** prevent the same drift from returning.

**Work:**

1. Add backend tests proving action, scanner, workspace, list, and detail labels
   localize by locale.
2. Add a guard against hardcoded English `label:` values in shipment descriptor
   builders.
3. Add a guard against hardcoded driver workspace `disabled_reason` values.
4. Add a mobile test proving `snakeToCamelCase` is absent from backend message
   resolution.
5. Add reviewer checklist requirements to
   [`ai-development-prompting-guide.md`](ai-development-prompting-guide.md).

**Exit criteria:**

1. Drift fails tests, lint, or review checklist.
2. Every future affected prompt includes laws, proof commands, and explicit
   violation criteria.

## 5. Required Prompt Block

Every builder or reviewer prompt that touches shipment lifecycle labels,
actions, scanner descriptors, workspace cards, status display, timeline display,
or generated shipment labels must include:

```text
Project Laws:
- Backend owns shipment lifecycle vocabulary.
- Lifecycle labels must be emitted as DisplayValue { key, label }.
- Backend labels must come from messageKeys.shared.json + mapReadableMessage.
- Frontends render backend lifecycle labels verbatim.
- Frontends may use keys only for icons, branching, analytics, and tests.
- Frontends must not transform backend message_key values.
- Dynamic record names are data, not catalogue translations.
- UI chrome remains frontend-owned.

Violation = fail.
```

Prompts must also include:

1. which laws are in scope;
2. which laws are intentionally untouched;
3. proof commands or tests for each in-scope law;
4. a scope boundary listing repos and files that must not change.

## 6. Definition of Done

The migration is complete when:

1. API list, detail, workspace, scanner, and action descriptors expose lifecycle
   text through localized DisplayValue or localized message fields.
2. Portal and mobile render backend-owned lifecycle labels verbatim.
3. Portal and mobile keep only UI chrome in their own catalogues.
4. Mobile no longer transforms backend `message_key` values.
5. PDF label copy is dictionary-backed on the backend.
6. Tests or lint fail if hardcoded lifecycle labels return.
7. Builder and reviewer prompts are required to prove adherence to the
   translation laws.
