# Bird Slice 4 Official-Documentation Audit

**Status:** read-only audit. Defines the implementation contract that must be
approved before building Bird OTP delivery (Slice 4 of
[integrations-implementation-plan.md](integrations-implementation-plan.md)).
This doc is not implementation and does not change the approved Slice 2 config
contract.

Related: [integrations-architecture.md](integrations-architecture.md),
[integrations-implementation-plan.md](integrations-implementation-plan.md),
[implementation-laws.md](implementation-laws.md) (Laws 10, 11, 13 in scope).

Baseline at audit time: branch `codex/integrations-build`, HEAD
`4a280fe feat: add Bird integration seed path` over
`2af0fec feat: add Bird integration config validation`, clean working tree.
All Bird send/error/status facts below come from current official Bird
documentation only. Names introduced for Shanoo persistence are explicitly
labelled as proposals and require owner approval before coding (Law 11).

## 1. Official Bird Docs Audited

| URL | What it proves | Exact Bird terms |
|---|---|---|
| `docs.bird.com/api/quickstarts/send-a-whatsapp-message` | Concrete OTP send: base URL, path, headers, body, success `id`/`status`. | `https://api.bird.com`, `Authorization: AccessKey`, `Application Developer` role, `receiver.contacts[].identifierValue`, `template.projectId`, `template.version`, `template.locale`, `template.variables.otp`, response `id`, `status:"accepted"` |
| `docs.bird.com/api/channels-api/api-reference/messaging` | Full create-message schema, success 202, error schemas, `variables` deprecated. | `POST /workspaces/{workspaceId}/channels/{channelId}/messages`, `template.name/projectId/version/locale/parameters`, `variables` "Deprecated: Use `parameters` instead", `202 Accepted` `channels.messages.message`, `error.detailed {code,message,details}`, `error.validation` |
| `docs.bird.com/api/channels-api/supported-channels/programmable-whatsapp/sending-whatsapp-messages` | WhatsApp OTP uses `parameters`; sender derived from channel. | `parameters: [{type,key,value}]`, `variables` deprecated, sender "derived from the channel configuration", `sender.connector.identifierValue` (override only) |
| `docs.bird.com/api/touchpoints-api/api-reference/message-templates` | Template identity = projectId + locale; status-based; `authenticationBody` block. | `projectId`, `id` (UUID), `defaultLocale`, `status` (`draft/active/inactive/pending/pendingReview`), `authenticationBody.addSecurityDisclaimer/expirationTime/messageSendTtlSeconds` |
| `docs.bird.com/api/channels-api/message-status-and-interactions` | Outbound status enum, webhook event/payload, signing key. | statuses in §4; service `channels`; event `whatsapp.outbound`; payload `id`,`messageId`,`channelId`,`status`,`direction:"outgoing"`,`lastStatusAt`,`createdAt`,`updatedAt`; `signingKey` |

## 2. Send Contract (docs-backed)

- **Endpoint:** `POST https://api.bird.com/workspaces/{workspaceId}/channels/{channelId}/messages`
- **Path params:** `workspaceId` ← `config.workspace_id`; `channelId` ←
  `config.message_triggers.auth_otp.channel_id`.
- **Headers:** `Content-Type: application/json`,
  `Authorization: AccessKey <key>` (key resolved from `secrets.access_key_ref`
  at the provider edge only — never persisted or logged, Law 13).
- **Request body for OTP send:**

  ```json
  {
    "receiver": { "contacts": [ { "identifierValue": "<E.164 phone>" } ] },
    "template": {
      "projectId": "<config…project_id>",
      "version": "<config…version, if set>",
      "locale": "<config…locale>",
      "parameters": [ { "type": "string", "key": "<otp key>", "value": "<code>" } ]
    }
  }
  ```

- **OTP value placement:** use `template.parameters` (array of
  `{type,key,value}`). The messaging API reference and the WhatsApp sending
  page both mark `template.variables` **deprecated**. The quickstart still
  shows the legacy `variables: { otp }` object form — this inconsistency is an
  open owner decision (§6); recommendation is `parameters`.
- **Sender:** no sender/phone-number config. Docs confirm the sending number
  is derived from the channel; do not add a sender config field. This is
  consistent with the existing approved Shanoo decision.
- **Success response:** `2xx` (API reference: `202 Accepted`; quickstart shows
  `200`) with a `channels.messages.message` object containing `id` (UUID) and
  `status: "accepted"`.
- **Provider message ID field:** `id` on the send response. Proposed Shanoo
  name: `provider_message_id`.

## 3. Error Contract

- Documented Bird error shapes: `error.detailed` → `{ code, message, details }`
  (400/404/409); `error.validation` → per-field messages keyed by JSON path
  (422).
- Proposed Shanoo-owned errors (proposals): `bird_send_failed` (provider
  rejected / transport), `bird_send_invalid_request` (4xx/422 mapped),
  `bird_not_configured` (inactive/missing/invalid integration before any call).
  Reuse existing `bird_config_invalid` / `bird_secrets_invalid` for pre-call
  validation.
- **Must not be logged:** the access key, the resolved `Authorization` header,
  the OTP code value, and full raw provider request/response payloads. Log only
  the Bird `code`/status and the Shanoo-owned error name.

## 4. Delivery / Webhook Contract

- **Outbound statuses (docs):** `accepted`, `processing`, `scheduled`,
  `skipped`, `sent`, `sending_failed`, `delivered`, `delivery_failed`,
  `deleted`. The message schema enum also lists `rejected`.
- **Webhook:** service `channels`; event `whatsapp.outbound`; payload `id`,
  `messageId`, `channelId`, `status`, `direction:"outgoing"`, `lastStatusAt`,
  `createdAt`, `updatedAt`; subscription carries `signingKey` for signature
  verification.
- **Correlation:** docs do **not** explicitly state how webhook `id`/`messageId`
  map to the send-response `id`. Strong inference: send-response `id`
  corresponds to webhook `messageId`. This is not docs-proven.
- **Deferred from Slice 4:** webhook subscription, signing-key handling,
  delivery-receipt ingestion, status reconciliation, retries, outbox. Slice 4
  is send-only; it records the send attempt and the synchronous
  `accepted`/failure outcome only.

## 5. Proposed Shanoo Outbound Audit Collection (proposals — Law 11 approval required)

Operational usage reporting only. **No billing, no finance, no pricing, no
customer-charging logic.**

- **Collection (proposed):** `integrations_bird_outbound_messages` (follows the
  `integrations_bird_*` provider-owned-state pattern in
  [integrations-architecture.md](integrations-architecture.md) §4).
- **Fields (proposed):**

  | Field | Type | Required | Notes |
  |---|---|---|---|
  | `account_id` | ObjectId | required* | *stop-condition for auth OTP — see §6 |
  | `integration_key` | String | required | constant `bird` |
  | `message_trigger` | String | required | locked value `auth_otp` |
  | `provider_message_id` | String | optional | Bird send-response `id`; absent on pre-submit failure |
  | `provider_status` | String | required | last known status (enum below); `submit_failed` when never submitted |
  | `recipient_ref` | String | required | masked/hashed phone reference — never raw OTP or full plaintext number |
  | `channel_id` | String | required | Bird `channelId` used |
  | `error_code` | String | optional | Shanoo-owned error name, never raw payload |
  | `created_at` | Date | required | mandatory audit field |
  | `updated_at` | Date | required | mandatory audit field |

- **Status values (proposed):** `submit_failed` (Shanoo-side, never sent) plus
  the docs Bird statuses (`accepted`, `processing`, `scheduled`, `skipped`,
  `sent`, `sending_failed`, `delivered`, `delivery_failed`, `deleted`,
  `rejected`). Slice 4 only writes `submit_failed` / `accepted` /
  `sending_failed`; the rest are reserved for the deferred webhook slice.
- **Indexes (proposed):** `{ account_id: 1, created_at: -1 }` (usage
  reporting), `{ provider_message_id: 1 }` (future webhook correlation),
  `{ message_trigger: 1, created_at: -1 }`.

## 6. Open Decisions (owner approval required before coding)

1. **`account_id` availability for auth OTP (stop-condition).** Auth OTP is
   sent during login/registration; an `account_id` may not exist or be
   resolved at request-code time. The mandatory audit contract requires
   `account_id`. Owner must decide: (a) auth OTP always has a resolvable
   `account_id`; or (b) the field is nullable for pre-account OTP; or (c) a
   different owner identifier is used. **This blocks the audit model.**
2. **`parameters` vs `variables`.** Recommend `template.parameters`
   (non-deprecated). Owner must accept this despite the quickstart still
   showing legacy `variables`.
3. **Audit collection + field/status/index names (Law 11).** All names in §5
   are proposals and need explicit approval.
4. **`recipient_ref` storage form.** Confirm masking/hashing of the
   destination number (no raw phone/OTP persisted).

## 7. Implementation Recommendation For Slice 4

- **Create:** `src/integrations/bird/bird.client.js` (raw send, error mapping,
  no secret/payload leakage), `src/integrations/bird/bird.service.js` (resolve
  via generic resolver → `validateBirdInstallation` → send → write audit), the
  audit model under `src/integrations/bird/` once names are approved, and
  `tests/integrations.bird-otp.test.js`.
- **Do not touch:** Slice 1 foundation, `bird.config.js` /
  `bird.constants.js` / `secretRefs.js` (frozen contract),
  `scripts/seed-integrations.js`, auth/OTP modules (Slice 5),
  shipment/contract-hardening files, `package.json`.
- **Tests that must exist:** builds the documented request from validated
  config; secret resolved only at the edge; inactive/missing/invalid
  integration fails before any HTTP call; provider 4xx/5xx → stable Shanoo
  error; audit record written for `submit_failed` and `accepted`; logs/errors
  contain no key, no OTP, no raw payload.

## Verdict

`NOT READY - OWNER DECISION NEEDED`

Official Bird docs are sufficient to define the send/error/status contract —
there is no docs gap blocking the send path. Slice 4 cannot start because the
mandatory `account_id` audit field has a genuine stop-condition for auth OTP,
and the audit collection/field/status names plus the `parameters`-vs-`variables`
choice require owner approval per Law 11.
