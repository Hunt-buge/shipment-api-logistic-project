# Integrations Architecture

Canonical design for third-party integrations: Bird, Hawak, email providers, and
future external systems.

**Status: implemented and active.** The generic integration substrate, the Bird
provider (config/secrets/rules validation, OTP send adapter, outbound audit),
the explicit seed/install path, and the auth OTP wiring are all in the codebase.
The normal rule applies: code and tests are the source of truth for implemented
behavior; this document is the canonical intent. If code and this document
disagree, the code wins and this document must be updated.

Related: authentication mechanics live in [auth.md](auth.md). OTP request/verify
lives in `src/modules/otp_requests`. Capability resolution for client surfaces is
unrelated to integration configuration here — see [capability-model.md](capability-model.md)
for that distinction.

---

## 1. Purpose And Scope

Shanoo integrates with external systems whose shapes are not the same. Bird,
Hawak, email, payments, routing, labels, and accounting may all need different
configuration, secrets, rules, workflows, and state.

The architecture must not pretend those integrations share one universal config
schema. The shared integration layer owns only what is truly universal:

- Which integrations Shanoo supports.
- Whether an integration is global by default or account-explicit.
- Which account has an integration enabled, disabled, or overridden.
- Where base/custom config and secret references live.

Everything provider-specific lives inside provider-specific `config`, `secrets`,
and `rules` objects, validated by that provider's own code.

The first concrete use case is Bird WhatsApp OTP delivery. Email fallback is a
separate future decision. Bird OTP is a messaging use case, not the shape of
the whole integration architecture.

---

## 2. Core Model

Use two generic collections:

1. `integrations`
2. `integrations_accounts`

Do not embed account lists inside an integration document. Account-specific
activation, disablement, overrides, and rules belong in `integrations_accounts`.

### `integrations`

One document per supported integration.

Every top-level field must apply to every integration. No nullable provider
fields at the top level.

```
integrations {
  key: 'bird',
  name: 'Bird',
  is_active: Boolean,
  default_scope: 'global' | 'account_explicit',
  config: Object,
  secrets: Object,
  created_at: Date,
  updated_at: Date,
}
```

`config` is fully custom per integration. `secrets` is also fully custom per
integration, but stores secret references only, never secret values.

Indexes:

```
unique:
  { key: 1 }
```

Examples:

```
// Bird
config: {
  workspace_id,
  message_triggers: {
    auth_otp: {
      channel_id,
      template: {
        project_id,
        locale,
        version,
      },
    },
  },
}
secrets: {
  access_key_ref,
}

// Hawak
config: {
  api_base_url,
  default_pickup_location_id,
  service_area_ids,
}
secrets: {
  client_id_ref,
  client_secret_ref,
  refresh_token_ref,
}
```

### `integrations_accounts`

One document only when an account differs from the integration default, or when
an integration requires explicit account onboarding.

```
integrations_accounts {
  account_id: ObjectId,
  integration_key: 'bird',
  is_active: Boolean,
  config_overrides: Object,
  secrets_overrides: Object,
  rules: Object,
  created_at: Date,
  updated_at: Date,
}
```

`config_overrides`, `secrets_overrides`, and `rules` are fully custom per
integration and validated by that integration's service code.

Indexes:

```
unique:
  { account_id: 1, integration_key: 1 }
```

`integrations.is_active` disables the base integration everywhere. If it is
`false`, the resolver must not use that integration, even if account settings
exist.

`integrations_accounts.is_active` controls the account-specific setting.
For `global`, `false` means the integration is blocked for that account. For
`account_explicit`, only `true` enables the integration for that account.

Do not create one `integrations_accounts` row per account for global
integrations. Rows exist only for explicit onboarding, disablement, or
account-specific overrides.

---

## 3. Default Scope

`default_scope` controls what happens when an account has no
`integrations_accounts` row.

### `global`

Used when the integration applies to everyone unless explicitly disabled or
overridden.

Example: Bird auth OTP.

Resolution:

1. Load `integrations.bird`.
2. If no account row exists, use the base integration config/secrets.
3. If an account row exists with `is_active: false`, block the integration for
   that account.
4. If an account row exists with `is_active: true`, merge base config/secrets
   with account overrides and apply account rules.

### `account_explicit`

Used when accounts must be onboarded individually.

Example: Hawak for one customer account.

Resolution:

1. Load the base integration document.
2. If no account row exists, the integration is not enabled for that account.
3. If an account row exists with `is_active: false`, the integration is not
   enabled for that account.
4. If an account row exists with `is_active: true`, merge base config/secrets
   with account overrides and apply account rules.

### Resolver Errors

`integrations.resolver.resolveIntegration({ key, account_id })` fails closed
with stable Shanoo-owned errors and never returns a partial result:

- `integration_not_configured` — no base integration document for the key.
- `integration_disabled` — base `integrations.is_active === false`.
- `integration_blocked_for_account` — `global` scope, account row with
  `is_active: false`.
- `integration_not_enabled_for_account` — `account_explicit` scope with no
  account row or an inactive account row, or no account context at all.

Merge semantics: plain-object overrides deep-merge into the base object; arrays
and non-plain values replace outright. `rules` come from the account row only.

---

## 4. Provider-Owned Shape

The generic integration model does not define provider-specific fields such as:

- Bird workspace IDs, channel IDs, template identifiers, trigger names, or
  message rules.
- Hawak merchant IDs, pickup rules, service areas, order payloads, or tracking
  events.
- Email regions, sender addresses, reply-to addresses, or provider-specific
  credentials.

Each provider owns:

- Its config validator.
- Its secrets-ref validator.
- Its account override merge rules.
- Its domain methods.
- Its webhook/callback handling.
- Its durable workflow state collections, if needed.

Provider validators are mandatory before runtime use. `config`, `secrets`,
`config_overrides`, `secrets_overrides`, and `rules` are intentionally flexible
Mongo objects, but they are not lawless objects. Generic integration code may
load and merge them; provider code must validate the final shape before making a
provider call or applying provider rules.

For new integrations, Zod is the recommended validator for provider-owned
`config`, `secrets`, and `rules` shapes if the dependency is approved for the
slice. Do not migrate existing route request validation from `express-validator`
as part of integration work unless that migration is explicitly approved.

Provider-specific state gets provider-specific collections only when a workflow
needs durable state. Do not create state collections just for organization.

The implemented Bird provider-state collection is
`integrations_bird_outbound_messages` (see §6). Additional provider-state
collections are added only when a provider workflow needs durable state, for
example a future Hawak integration:

```
integrations_hawak_orders
integrations_hawak_tracking_events
```

---

## 5. Layout

`src/integrations/` is top-level cross-cutting infrastructure, not a domain
module under `src/modules/`.

Implemented layout:

```
src/integrations/
  integrations.constants.js          # default_scope vocabulary
  integrations.model.js
  integrations_accounts.model.js
  integrations.repository.js
  integrations_accounts.repository.js
  integrations.resolver.js           # load + merge, no provider validation

  secrets/
    secretRefs.js                    # approved secret-ref prefixes + guard

  bird/
    bird.constants.js                # Bird-owned vocabulary (single source)
    bird.config.js                   # config/secrets/rules validation
    bird.service.js                  # resolve → validate → send → audit
    bird.client.js                   # raw Bird API call, edge secret resolve
    bird_outbound_messages.model.js  # provider-owned outbound audit
    bird_outbound_messages.repository.js
```

A future provider (for example Hawak) would follow the same shape with its own
`*.config.js`, `*.service.js`, `*.client.js`, and provider-state files. Bird
webhook/callback handling is deferred (§6) and has no file yet; it would be
`bird.webhooks.js` when that decision gate opens.

This folder layout is deliberate: generic integration plumbing stays small, and
provider-specific code lives beside the provider-specific rules it understands.

---

## 6. Bird Integration

Bird is seeded as a `global` integration. Its only use case is auth OTP
delivery over WhatsApp.

### 6.1 Config / Secrets / Rules Contract

Stored on the base `integrations` document for `key: 'bird'` and validated by
`src/integrations/bird/bird.config.js` (`validateBirdInstallation`). The
validator rejects unknown keys and fails closed on missing/blank values.

```
config: {
  workspace_id: '...',
  message_triggers: {
    auth_otp: {
      channel_id: '...',
      template: {
        project_id: '...',
        version: '...',
        locale: '...'
      }
    }
  }
}

secrets: {
  access_key_ref: '...'      // reference only, never a key value
}

rules: {}                    // base doc carries no rules; rules live on
                             // integrations_accounts only
```

- Bird-backed names: `workspace_id`, `channel_id`, `template.project_id`,
  `template.version`, `template.locale`, `access_key_ref`.
- Shanoo-owned names: `message_triggers`, `auth_otp`, `is_active`.
- `template.project_id`, `template.version`, and `template.locale` are all
  required by the validator. There are no optional template fields. The seed
  supplies `version` (`latest` in `.env.example`); a stored Bird config with a
  missing template field is rejected. Requiring `template.version` is a
  deliberate Shanoo version-pinning policy: the stored config must always pin a
  template version explicitly, even though Bird itself may allow an unversioned
  send.
- No sender or phone-number config field exists or is added. The WhatsApp
  sending number is derived from the Bird channel.
- `secrets.access_key_ref` must be a secret reference using an approved prefix
  (`env:`, `ssm:`, `secrets-manager:`, `vault:`). Plaintext key values are
  rejected and never echoed in errors, logs, or snapshots.

Account-specific config may override one approved trigger under
`config_overrides.message_triggers.<trigger_key>`. `auth_otp` is the only
approved trigger key. New trigger keys require explicit naming approval before
implementation.

`auth_otp` is a locked Shanoo system trigger. It may carry the generic
trigger-rule shape but cannot be disabled per account:

- `rules.message_triggers.auth_otp.is_active: true` is accepted but redundant.
- `rules.message_triggers.auth_otp.is_active: false` is rejected by the Bird
  rules validator.
- To stop auth OTP delivery, disable the whole Bird integration with
  `integrations.is_active = false`.

### 6.2 Seed / Install Path

`scripts/seed-integrations.js` is the only sanctioned way to install or update
the base Bird `integrations` document. Runtime code never auto-creates Bird
config; a missing, inactive, or invalid Bird integration fails closed with a
controlled Shanoo-owned error before any provider call.

- The seed builds config/secrets from `.env` (`BIRD_WORKSPACE_ID`,
  `BIRD_AUTH_OTP_CHANNEL_ID`, `BIRD_AUTH_OTP_TEMPLATE_PROJECT_ID`,
  `BIRD_AUTH_OTP_TEMPLATE_VERSION`, `BIRD_AUTH_OTP_TEMPLATE_LOCALE`,
  `BIRD_ACCESS_KEY_REF`) and validates it through the same Bird validator —
  one contract, no second mini-schema.
- The seed is idempotent (upsert on `key: 'bird'`).
- The access key value stays outside Mongo. Mongo stores only the secret
  reference; the value is resolved from the reference at the provider edge
  inside `bird.client.js`.

### 6.3 Auth OTP Wiring

`auth.service.requestCode` creates and stores the OTP through `otp_requests`,
then delegates WhatsApp delivery to `bird.service.sendAuthOtp`. There is no
account context at OTP send time, so `auth_otp` is never account-scoped.

- Only the WhatsApp channel is delivered. `sms` request-code is rejected with
  `otp_delivery_channel_unavailable` because no SMS delivery provider exists;
  historical SMS enum/model support is retained for existing records.
- If Bird delivery fails after OTP creation, the created OTP is invalidated
  (marked used) and a controlled error is returned without leaking provider
  detail.
- `DEV_APPROVED_OTP_PHONES` is a production-forbidden Bird-delivery allowlist.
  It may apply in any non-production environment. Blank or unset means
  unrestricted delivery. When set, a WhatsApp number not on the list still
  creates the OTP and the request still succeeds — only the Bird send is
  skipped. It does not gate request success, does not affect `verifyCode`, and
  does not interact with the OTP bypass code. It is forbidden in
  `production`/`prod` by a startup guard.
- The raw OTP code is returned in the response only when
  `DEV_RETURN_OTP_CODE === 'true'` and `NODE_ENV` is exactly `development` or
  `test`; it is forbidden in `production`/`prod` by a startup guard. Production
  behavior never returns the raw code.

### 6.4 Outbound Audit Model

Collection `integrations_bird_outbound_messages`, owned by
`src/integrations/bird/`. It is operational only: it records whether an
outbound send was attempted/accepted/failed. It is **not** billing, finance,
pricing, or customer-charging state, and `auth_otp` rows are not aggregated as
account usage.

| Field                       | Type             | Required                    | Rule                                                                                    |
| --------------------------- | ---------------- | --------------------------- | --------------------------------------------------------------------------------------- |
| `account_id`                | ObjectId \| null | materialized (default null) | Must be `null` for `auth_otp`; validator rejects a non-null value on an `auth_otp` row. |
| `integration_key`           | String           | required                    | Constant `bird`.                                                                        |
| `message_trigger`           | String           | required                    | Constant `auth_otp`.                                                                    |
| `provider_message_id`       | String \| null   | default null                | Bird response `id`; `null` on pre-submit failure.                                       |
| `provider_status`           | String           | required                    | `submit_failed` \| `accepted` \| `send_failed`.                                         |
| `destination_phone_hash`    | String           | required                    | Hash of the E.164 destination; never the raw number or OTP.                             |
| `destination_phone_last4`   | String           | optional                    | Last 4 digits for support triage.                                                       |
| `channel_id`                | String           | required                    | Bird channel used.                                                                      |
| `error_code`                | String           | optional                    | Shanoo-owned error name only; never a raw payload.                                      |
| `created_at` / `updated_at` | Date             | required                    | Audit timestamps.                                                                       |

Indexes: `{ message_trigger: 1, created_at: -1 }`, `{ provider_message_id: 1 }`,
`{ account_id: 1, created_at: -1 }` (the account index serves future
account-scoped triggers; for `auth_otp` `account_id` is always `null`).

A send is accepted only when Bird returns a 2xx whose body carries a non-blank
`id` and `status: "accepted"`. Bird sends must use `template.parameters`, not
`template.variables`. The access key, the
`Authorization` header, the OTP code, and raw provider request/response
payloads are never persisted or logged; failures carry only the stable
Shanoo-owned error name.

### 6.5 Deferred

Webhook signing keys, delivery-receipt ingestion, status reconciliation,
retries, outbox behavior, shipment notifications, and email fallback are
separate decision gates. They are not implemented and must not be forced into
the generic integration schema. Email fallback in particular requires its own
provider decision and plan; no email on file means no email fallback.

---

## 7. Non-Goals

- A universal provider config schema.
- A universal capabilities schema that tries to describe every integration type.
- One collection that stores every provider's workflow state.
- Embedding account lists inside integration documents.
- Storing plaintext secrets in Mongo.
- A TypeScript migration. This repo remains CommonJS JavaScript unless a
  dedicated TypeScript migration is approved.
