# Bird Slice 4 Implementation Plan

## 1. Status

Approved implementation plan for Bird OTP delivery, Slice 4 of
[integrations-implementation-plan.md](integrations-implementation-plan.md).
Based on [bird-slice-4-audit.md](bird-slice-4-audit.md) and current Shanoo
auth/OTP code. Owner decisions are resolved and locked here.

This is not a billing or finance plan. The outbound audit model is operational
only: no billing, finance, pricing, or customer charging.

Laws in scope: Law 10 (owning validators for flexible persisted objects),
Law 11 (no invented collection/field/enum names), Law 13 (no plaintext
secrets in Mongo, logs, responses, snapshots, fixtures).

## 2. Current Code Truth

- `auth.service.requestCode({ phone_number, channel, purpose })` delegates
  straight to `otpRequestsService.createOtpRequest({ phone_number, channel,
  purpose })`. It does not resolve, look up, or attach an account.
- `otpRequestsService.createOtpRequest` accepts an optional `user_id` only;
  there is no `account_id` parameter or persistence.
- The `otp_requests` model has an optional `user_id` ref and no `account_id`
  field; it stamps `created_at` only.
- Account access is resolved later in `auth.service.verifyCode` via
  `userRolesService.getUserAccountsWithRoles`, after the OTP is verified —
  never at request-code/send time.

Conclusion: at OTP send time there is no honest account context. `auth_otp`
is a locked system trigger and is not account usage. Every `auth_otp` outbound
audit record therefore stores `account_id: null`. Inventing or resolving an
account at send time would be a fabricated contract.

## 3. Approved Bird Send Contract

- Endpoint: `POST https://api.bird.com/workspaces/{workspaceId}/channels/{channelId}/messages`
- Auth header: `Authorization: AccessKey <key>`, where `<key>` is resolved
  from `secrets.access_key_ref` only at the provider edge.
- Path params: `workspaceId` ← `config.workspace_id`; `channelId` ←
  `config.message_triggers.auth_otp.channel_id`.
- Request body (uses `template.parameters`, never deprecated
  `template.variables`):

  ```json
  {
    "receiver": { "contacts": [ { "identifierValue": "<E.164 phone>" } ] },
    "template": {
      "projectId": "<config…auth_otp.template.project_id>",
      "version": "<config…auth_otp.template.version, if set>",
      "locale": "<config…auth_otp.template.locale>",
      "parameters": [ { "type": "string", "key": "<otp key>", "value": "<code>" } ]
    }
  }
  ```

- Success: `2xx` `channels.messages.message` with `id` and
  `status: "accepted"`. The Bird response `id` maps to Shanoo
  `provider_message_id`.
- No sender or phone-number config field exists or is added. The sending
  number is derived from the Bird channel.

## 4. Approved Audit Model

Collection: `integrations_bird_outbound_messages`.

Fields:

| Field | Type | Required | Rule |
|---|---|---|---|
| `account_id` | ObjectId \| null | required | Must be `null` for `auth_otp`. Required ObjectId only for future account-scoped triggers (out of Slice 4 scope). |
| `integration_key` | String | required | Constant `bird`. |
| `message_trigger` | String | required | Constant `auth_otp`. |
| `provider_message_id` | String | nullable | Bird response `id`; `null` on pre-submit failure. |
| `provider_status` | String | required | One of the Slice 4 status values below. |
| `destination_phone_hash` | String | required | Hash of the E.164 destination; never the raw number. |
| `destination_phone_last4` | String | optional | Last 4 digits for support triage only. |
| `channel_id` | String | required | Bird `channelId` used for the send. |
| `error_code` | String | optional | Shanoo-owned error name only; never raw provider payload. |
| `created_at` | Date | required | Record creation. |
| `updated_at` | Date | required | Last status/state change. |

Approved Slice 4 status values (`provider_status`):

- `submit_failed` — Shanoo-side or transport failure before Bird accepted; never submitted.
- `accepted` — Bird returned a 2xx with `status: "accepted"`.
- `send_failed` — Bird returned a non-accepted/error response to the send call.

Deferred Bird webhook statuses (NOT written or interpreted in Slice 4;
documented here only so the enum is not re-derived later):
`processing`, `scheduled`, `skipped`, `sent`, `sending_failed`, `delivered`,
`delivery_failed`, `deleted`, `rejected`.

Indexes:

- `{ message_trigger: 1, created_at: -1 }`
- `{ provider_message_id: 1 }`
- `{ account_id: 1, created_at: -1 }` — for future account-scoped triggers
  only. For `auth_otp`, `account_id` is `null` and this index is not used for
  account usage reporting.

## 5. Implementation Scope

Files allowed for the future Slice 4 implementation prompt:

- `src/integrations/bird/bird.client.js`
- `src/integrations/bird/bird.service.js`
- `src/integrations/bird/bird_outbound_messages.model.js`
- `src/integrations/bird/bird_outbound_messages.repository.js`
- `tests/integrations.bird-otp.test.js`

Files not allowed:

- auth/OTP modules (`src/modules/auth/**`, `src/modules/otp_requests/**`) —
  that is Slice 5.
- shipment modules.
- contract-hardening files.
- package files.
- docs, except this plan in this docs-only task.
- existing Slice 1 / Slice 2 / Slice 3 files, unless the implementation prompt
  documents a hard blocker first.

## 6. Required Behavior

- Resolve the Bird integration through the generic integration resolver.
- Validate the final merged config/secrets/rules with
  `validateBirdInstallation` before any provider call.
- Resolve `access_key_ref` to a usable key only at the provider edge in
  `bird.client.js`; it must not be returned, persisted, or logged.
- Send the OTP via Bird using `template.parameters` only.
- On accepted send: write one audit record with `message_trigger: 'auth_otp'`,
  `account_id: null`, `provider_message_id` from the Bird `id`, and
  `provider_status: 'accepted'`.
- On pre-submit failure: write one audit record with
  `provider_status: 'submit_failed'`, `provider_message_id: null`.
- On provider/transport failure after submit attempt: write one audit record
  with `provider_status: 'send_failed'`.
- Never log or persist the access key, the `Authorization` header, the OTP
  code, or raw provider request/response payloads. Failures carry only a
  Shanoo-owned `error_code`.
- Inactive, missing, or invalid Bird integration fails closed before any HTTP
  call.

## 7. Required Tests

- Send request is built from validated merged config.
- Request uses `template.parameters`, never `template.variables`.
- Missing / inactive / invalid Bird integration fails before any HTTP call.
- `access_key_ref` is resolved only at the provider edge, not earlier.
- Accepted response writes an audit record with `account_id: null`,
  `message_trigger: 'auth_otp'`, a `provider_message_id`, and
  `provider_status: 'accepted'`.
- Provider/transport failure writes `send_failed`, pre-submit failure writes
  `submit_failed`, and neither leaks the access key, OTP, or raw payload.
- No sender/phone-number config field is read or required.
- No billing, finance, or account-usage behavior is present; `auth_otp`
  records are not aggregated as account usage.
- No auth/OTP module file is modified.

## 8. Explicit Non-Goals

- No Slice 5 auth/OTP flow wiring.
- No webhook ingestion.
- No delivery-receipt status updates.
- No retries or outbox.
- No shipment notifications.
- No email fallback.
- No billing, finance, pricing, or customer charging.
