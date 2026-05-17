# Integrations Implementation Plan

**Status:** implementation plan for `codex/integrations-build`.

This plan implements [integrations-architecture.md](integrations-architecture.md)
without broadening the generic integration layer into a fake universal provider
framework.

Related always-read contracts:

- [implementation-laws.md](implementation-laws.md)
- [ai-development-prompting-guide.md](ai-development-prompting-guide.md)

## 1. Worktree And Scope

Implementation work must happen in:

```text
/Users/Faris/shanoo/worktrees/shanoo-api-integrations
```

Required branch:

```text
codex/integrations-build
```

Parallel work is happening in a separate contract-hardening worktree. Integration
work must not touch shipment lifecycle, shipment response-shape, custody,
workspace, or contract-hardening files.

Allowed integration scope:

```text
docs/architecture/integrations-architecture.md
docs/architecture/integrations-implementation-plan.md
src/integrations/**
tests/integrations/**
package.json
package-lock.json
```

Existing auth/OTP files may be touched only in the OTP wiring slice:

```text
src/modules/auth/**
src/modules/otp_requests/**
tests/auth*
tests/otp_requests*
```

If implementation appears to require any other existing file, stop and report
the file and reason before editing it.

## 2. Non-Goals

- No shipment notification integration.
- No shipment lifecycle or contract-hardening edits.
- No universal capabilities engine.
- No universal provider config schema.
- No generic `integration_messages` collection.
- No TypeScript migration.
- No email fallback in this implementation plan. Email provider selection and
  fallback behavior require a separate architecture decision and later plan.
- No plaintext secrets in Mongo, logs, API responses, fixtures, or snapshots.

## 3. Slice 1: Core Integration Foundation

Goal: add the generic integration substrate with no Bird API calls.

Files:

```text
src/integrations/integrations.constants.js
src/integrations/integrations.model.js
src/integrations/integrations.repository.js
src/integrations/integrations_accounts.model.js
src/integrations/integrations_accounts.repository.js
src/integrations/integrations.resolver.js
tests/integrations.core.test.js
```

Contracts:

- `integrations` has unique index `{ key: 1 }`.
- `integrations_accounts` has unique index
  `{ account_id: 1, integration_key: 1 }`.
- `default_scope` values are `global` and `account_explicit`.
- `integrations.is_active: false` disables the integration everywhere.
- `global` default scope:
  - no account row means enabled from base config/secrets;
  - account row with `is_active: false` blocks that account;
  - account row with `is_active: true` merges account overrides.
- `account_explicit` default scope:
  - no account row means disabled;
  - account row with `is_active: false` means disabled;
  - account row with `is_active: true` enables with account overrides.

Important boundary:

- The resolver may load and merge `config`, `secrets`, and account overrides.
- The resolver must not validate Bird, Hawak, email, or provider-specific shape.
- Provider-specific shape validation belongs to the provider folder.

Tests:

- global integration resolves without account row.
- global account disable blocks.
- global account override merges config/secrets/rules.
- account-explicit missing row blocks.
- account-explicit active row resolves.
- inactive base integration blocks even with active account row.
- model indexes match the architecture.

## 4. Slice 2: Provider Validation And Secret Reference Contract

Goal: make flexible integration objects safe before provider runtime use.

Files:

```text
src/integrations/bird/bird.constants.js
src/integrations/bird/bird.config.js
src/integrations/secrets/secretRefs.js
tests/integrations.bird-config.test.js
```

Possible dependency:

```text
zod
```

Use Zod only if the dependency is explicitly approved for this slice. Do not
start a repo-wide validation migration.

Contracts:

- Bird owns Bird `config`, `secrets`, and `rules` validation.
- Bird validators must implement only the approved OTP shape:

  ```js
  config: {
    workspace_id: '...',
    message_triggers: {
      auth_otp: {
        channel_id: '...',
        template: {
          project_id: '...',
          locale: '...',
          version: '...'
        }
      }
    }
  }

  secrets: {
    access_key_ref: '...'
  }

  rules: {}
  ```

- Bird-backed names are `workspace_id`, `channel_id`,
  `template.project_id`, `template.locale`, `template.version`, and
  `access_key_ref`.
- Shanoo-owned names approved for this slice are `message_triggers`,
  `auth_otp`, and `is_active`.
- `auth_otp` is the only approved trigger key right now. Future trigger keys,
  including shipment creation or out-for-delivery, require explicit naming
  approval before implementation.
- Account config overrides may override one approved trigger under
  `config_overrides.message_triggers.<trigger_key>`.
- `auth_otp` is a locked Shanoo system trigger. It may carry the generic
  trigger-rule shape, but it cannot be disabled per account:
  - `rules.message_triggers.auth_otp.is_active: true` is allowed but redundant.
  - `rules.message_triggers.auth_otp.is_active: false` is invalid and must be
    rejected by the Bird rules validator.
  - To stop auth OTP delivery, disable the whole Bird integration with
    `integrations.is_active = false`.
- Future non-system trigger keys may reuse the same
  `rules.message_triggers.<trigger_key>.is_active` shape for account-level
  enable/disable, but only after explicit trigger-naming approval.
- `rules` must reject arbitrary rule fields. For now, it may be empty or may
  contain only the approved `message_triggers.auth_otp.is_active: true` entry.
- Do not guess workspace, channel, sender, template, token, webhook, fallback,
  or credential requirements beyond the approved names above.
- Bird validators must fail closed on missing or invalid required values.
- Secret fields are references only.
- No Bird access key, webhook signing secret, refresh token, or API credential
  may be stored as plaintext config.
- Sender or phone-number config fields are forbidden unless a future Bird docs
  audit proves Bird requires them as Shanoo config.
- Webhook signing keys, delivery receipts, outbound audit state, retries,
  shipment notifications, and email fallback are deferred decision gates.
- Generic integration code must not inspect Bird workspace, channel, template,
  or trigger rules.

Tests:

- valid Bird config/secrets passes.
- missing required OTP config fails.
- missing required secret reference fails.
- plaintext-looking secret values are rejected if they violate the approved ref
  shape.
- sender or phone-number fields are rejected as unknown fields.
- unknown trigger keys are rejected until approved by name.
- `rules.message_triggers.auth_otp.is_active: true` is accepted; `false` is
  rejected because `auth_otp` is a locked system trigger.
- arbitrary rule fields are rejected.
- account overrides are validated after merge, not independently guessed by the
  generic resolver.

## 5. Slice 3: Bird Installation Seed And Access Path

Goal: provide an explicit Bird installation path without runtime hidden defaults.

Files:

```text
scripts/seed-integrations.js
tests/integrations.seed.test.js
```

Contracts:

- Seed `bird` in `integrations`.
- `bird.default_scope` is `global`.
- `bird.is_active` is `true`.
- Bird base config lives in `integrations.config`.
- Bird secret references live in `integrations.secrets`.
- Runtime code must not auto-create Bird config if the seed is missing.
- Missing/inactive/invalid Bird config must fail with a controlled Shanoo-owned
  error.

Tests:

- seed creates or updates the Bird integration idempotently.
- seed does not store plaintext secrets.
- missing Bird integration is handled as not configured.
- inactive Bird integration is handled as disabled.

## 6. Slice 4: Bird OTP Delivery Adapter And Audit Decision

Goal: send an OTP through Bird without wiring the auth flow yet, and make the
Bird-owned outbound audit model an explicit approved decision before
implementation.

Before implementation, verify current official Bird API docs. Do not implement
Bird request payloads, response handling, webhook expectations, credential
requirements, template rules, or status mappings from memory.

Files:

```text
src/integrations/bird/bird.client.js
src/integrations/bird/bird.service.js
tests/integrations.bird-otp.test.js
```

Decision gate before implementing this slice:

```text
Read current Bird send-message response docs.
Read current Bird delivery webhook/receipt docs.
Document which Bird docs were used.
Propose required Bird config fields.
Propose required Bird secret references.
Propose OTP template/content requirements.
Propose the Bird-owned outbound audit collection name.
Propose exact field names.
Propose exact status values.
Propose provider-message-id and webhook correlation mapping.
Require every outbound message record to include `account_id`,
`message_trigger`, `created_at`, and `updated_at` so future monthly usage
reports can aggregate by account and trigger. If a proposed outbound send cannot
provide `account_id`, stop for an ownership decision before implementation.
Get approval before implementing the audit model.
```

Do not implement guessed Bird requirements, guessed audit names, or guessed
provider fields. The audit model is required because Bird messaging will grow
beyond OTP, but exact Bird request/response/webhook requirements, collection
name, field names, statuses, and provider-id mapping must be approved after
reading Bird docs. This audit requirement is for operational usage reporting
only; do not design billing or finance behavior in this plan.

Contracts:

- Bird service resolves the Bird integration through the generic resolver.
- Bird service validates final merged Bird config/secrets before provider use.
- Secret references are resolved only at the provider edge.
- Bird client maps provider failures into Shanoo-owned errors.
- Bird outbound sends must create a durable provider-owned audit record once the
  audit model is approved.
- Approved outbound audit records must include `account_id`, `message_trigger`,
  `created_at`, and `updated_at` for account/month usage reporting.
- Provider errors must not leak raw secrets, tokens, or full provider payloads.
- No shipment notifications, delivery receipts, webhooks, retries, or outbox
  behavior in this slice.

Tests:

- Bird OTP send builds the expected provider request from validated config.
- provider request failure maps to a stable Shanoo-owned error.
- invalid config fails before provider call.
- inactive integration fails before provider call.
- approved audit record is created for attempted/accepted/failed sends.
- logs/errors do not include plaintext secrets.

## 7. Slice 5: OTP Flow Wiring

Goal: auth `request-code` creates the OTP and sends it through Bird.

Existing files allowed in this slice only:

```text
src/modules/auth/auth.service.js
src/modules/auth/auth.controller.js
src/modules/auth/auth.validation.js
src/modules/otp_requests/otp_requests.service.js
tests/auth.endpoint-spec.test.js
tests/otp_requests.service.test.js
```

Contracts:

- `requestCode` still creates and stores the OTP through `otp_requests`.
- After OTP creation, delivery is delegated to Bird integration service.
- `request-code` validation must validate `phone_number`, `purpose`, and
  `channel`. Current validation only checks `channel`; that is too weak for this
  slice.
- Service-level validation still rejects unsupported OTP channels.
- Do not return OTP code in production behavior.
- If dev/test needs the code in responses, it must be explicitly environment
  gated and covered by tests.
- If Bird fails and no approved fallback exists, return a controlled error
  without leaking provider details.
- Do not fake email fallback in this slice.

Tests:

- request-code rejects invalid/missing phone number.
- request-code rejects invalid/missing purpose.
- request-code rejects invalid channel.
- successful request-code creates OTP and calls Bird delivery.
- Bird delivery failure returns a stable error and does not expose provider
  internals.
- production behavior does not return raw OTP code.
- dev/test behavior for returning code, if kept, is explicitly gated.

## 8. Deferred: Email Fallback

Email fallback is intentionally not part of this implementation plan.

Before any email fallback work starts, decide the provider and write a separate
plan for:

```text
SES
SMTP
SendGrid
Bird email
other
```

Rules for the future email plan:

- Email owns its own config/secrets/rules validation.
- No email on file must mean no email fallback.
- Bird failure may fall to email only when email integration is configured and a
  destination email exists.
- Do not invent placeholder email destinations.
- Do not add `src/integrations/email/**` in the Bird-only build.

## 9. Build Order

1. Core integration foundation.
2. Provider validation and secret reference contract.
3. Bird installation seed and access path.
4. Bird OTP delivery adapter.
5. OTP flow wiring.

This order keeps the risky auth changes until the integration substrate and Bird
adapter are already test-proven.

## 10. Verification Gate

Every implementation slice must run:

```text
git status --short --branch
git diff --name-only
git ls-files --others --exclude-standard
git diff --check
```

Runtime slices must also run the focused Jest suites for changed behavior.

Before reporting readiness, the builder must prove:

- changed files stayed within the allowed scope;
- no shipment/contract-hardening files changed;
- no plaintext secrets were introduced;
- flexible persisted objects have provider-owned validators;
- new persisted collections use approved names, required fields, indexes, enum
  values, and account-scope behavior;
- new service paths fail closed on inactive/missing/invalid integration config;
- no TypeScript migration was introduced.
