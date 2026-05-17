# Integrations Architecture

Canonical design for third-party integrations: Bird, Hawak, email providers, and
future external systems.

**Status: forward-looking design. Not yet implemented.** Unlike most docs in this
folder, the code is *not* yet the source of truth here — this doc defines the
target. Once Phase 1 lands, the normal rule applies: if code and this doc
disagree, the code wins and this doc must be updated.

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

Examples:

```
integrations_bird_delivery_attempts
integrations_hawak_orders
integrations_hawak_tracking_events
```

---

## 5. Layout

`src/integrations/` is top-level cross-cutting infrastructure, not a domain
module under `src/modules/`.

```
src/integrations/
  integrations.model.js
  integrations_accounts.model.js
  integrations.repository.js
  integrations_accounts.repository.js
  integrations.resolver.js

  bird/
    bird.config.js          # config/secrets/rules validation
    bird.service.js         # Shanoo-facing Bird operations
    bird.client.js          # raw Bird API calls
    bird.webhooks.js        # Bird callback handling, when needed

  hawak/
    hawak.config.js
    hawak.service.js
    hawak.client.js
    hawak.webhooks.js
```

This folder layout is good architecture: generic integration plumbing stays
small, and provider-specific code lives beside the provider-specific rules it
understands.

---

## 6. Bird Phase 1

Bird Phase 1 should stay narrow:

- Add `integrations` and `integrations_accounts`.
- Seed `bird` as `global`.
- Store Bird base config in `integrations.config`.
- Store Bird secret references in `integrations.secrets`.
- Add Bird-specific config/secrets validation in `src/integrations/bird/`.
- Store secret references only. Do not store Bird access keys, webhook signing
  secrets, refresh tokens, or API credentials as plaintext Mongo values.
- Wire OTP delivery through Bird.

Approved Bird OTP shape:

```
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

Bird-backed names are `workspace_id`, `channel_id`, `template.project_id`,
`template.locale`, `template.version`, and `access_key_ref`. Shanoo-owned names
approved for this step are `message_triggers`, `auth_otp`, and `is_active`.

Account-specific config may override one approved trigger under
`config_overrides.message_triggers.<trigger_key>`. `auth_otp` is the only
approved trigger key right now. Future trigger keys such as shipment creation or
out-for-delivery require explicit naming approval before implementation.

`auth_otp` is a locked Shanoo system trigger. It may carry the generic
trigger-rule shape, but it cannot be disabled per account:

- `rules.message_triggers.auth_otp.is_active: true` is allowed but redundant.
- `rules.message_triggers.auth_otp.is_active: false` is invalid and is rejected
  by the Bird rules validator.
- To stop auth OTP delivery, disable the whole Bird integration with
  `integrations.is_active = false`.

Future non-system trigger keys may reuse the same
`rules.message_triggers.<trigger_key>.is_active` shape for account-level
enable/disable, but only after explicit trigger-naming approval.

Sender or phone-number config fields are forbidden unless a future Bird docs
audit proves Bird requires them as Shanoo config. Webhook signing keys, delivery
receipts, outbound audit state, retries, shipment notifications, and email
fallback are separate decision gates. They should not be forced into the
generic integration schema.

---

## 7. Non-Goals

- A universal provider config schema.
- A universal capabilities schema that tries to describe every integration type.
- One collection that stores every provider's workflow state.
- Embedding account lists inside integration documents.
- Storing plaintext secrets in Mongo.
- A TypeScript migration. This repo remains CommonJS JavaScript unless a
  dedicated TypeScript migration is approved.
