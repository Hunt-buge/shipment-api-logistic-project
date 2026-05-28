# Auth Architecture

Scope: phone + OTP authentication as implemented in `src/modules/auth`, `src/modules/otp_requests`, `src/modules/sessions`, `src/middleware/auth.middleware.js`, and `src/config/devBypass.js`.

## Current implemented state

## Identity Model Alignment (Important)

The authentication system must align with the current identity model:

- `users` = individual people (global, phone-based identity)
- `accounts` = organizations (logistics companies, operators, business customers)
- `user_roles` = user's role within an account (contextual, not global)
- `contacts` = local relationships owned by an account (not part of auth directly)

> Canonical specifications: see [identity.md](identity.md) for identity structure and [contacts.md](contacts.md) for contact behavior. This section is a summary.

Key rules:

1. A `user` is created/identified by phone number via OTP.
2. A `user` does NOT automatically belong to any `account`.
3. Access to protected org routes requires `user_roles` linking the user to an `account`.
4. A user may exist with **no account access** (future: personal mode).
5. Auth should not assume that every verified user has an account.

Future requirement (do not implement yet, but do not block):

- Support a **personal mode** where a verified user can:
  - log in
  - access shipments linked to their `user_id`
  - without belonging to any `account`

Current limitation:

- `/auth/verify-code` rejects users with no account access. The rejection is delivered as the same generic `401 auth.invalid_credentials` response as an unknown phone or a wrong OTP code (see "Account enumeration collapse" below).
- This is acceptable for now (operator-first system), but must be revisited later.

### Active endpoints
- `POST /auth/request-code` — create OTP request
- `POST /auth/verify-code` — verify OTP, return tokens
- `GET /auth/me` — return profile, accounts, active_account, roles

### Supported OTP channels
- `whatsapp`, `sms` (from `SUPPORTED_OTP_CHANNELS` in `otp_requests.constants.js`)
- `login_method` persisted on session is derived as `${channel}_otp`. The session `login_method` enum is derived from `SUPPORTED_OTP_CHANNELS`, so the allowed persisted values are `whatsapp_otp` and `sms_otp`.

### OTP rules and constants (`config/constants.js`)
- `OTP_LENGTH = 4`
- `OTP_EXPIRY_MINUTES = 5`
- `OTP_MAX_ATTEMPTS = 3`
- `ACCESS_TOKEN_EXPIRY = process.env.JWT_ACCESS_EXPIRY || '15m'`
- `SESSION_EXPIRY_DAYS = 30`
- SHA-36 cutover (deferred): once the Portal and Mobile refresh clients are merged/released, deployed environments set `JWT_ACCESS_EXPIRY=1h` to shorten the access-token lifetime. The executable fallback stays `15m` until then.

### OTP request flow (`POST /auth/request-code`)
1. `requestCodeValidation` enforces `channel ∈ SUPPORTED_OTP_CHANNELS` (no validators on `phone_number` or `purpose` yet).
2. Phone number is normalized in `otp_requests.service.createOtpRequest`.
3. OTP code is generated, hashed (sha256), and stored with `expires_at = now + 5m`.
4. Response (201): `{ message: "otp_request_created", data: { id, phone_number, channel, purpose, expires_at, code } }`.
5. `code` is returned in the body as a development convenience; there is no SMS/WhatsApp delivery integration yet.

### OTP verify flow (`POST /auth/verify-code`)
1. Find user by phone number; the service throws `user_not_found` if the phone has no record. The controller collapses this into the generic `401 auth.invalid_credentials` response — clients (and attackers) cannot distinguish unknown phone from a wrong code. Users are never auto-created here.
2. Verify OTP, unless a dev bypass is matched (see below):
   - Latest unused, unexpired OTP for `(phone_number, purpose)` is fetched.
   - If `attempt_count >= OTP_MAX_ATTEMPTS`, the record is marked used and `otp_max_attempts_reached` is thrown.
   - On hash mismatch, `attempt_count` is incremented; if it hits the cap, the record is marked used and `otp_max_attempts_reached` is thrown, otherwise `invalid_otp_code`.
   - On match, the record is marked used.
3. Fetch user's (account, role) pairs and filter to active accounts.

   Current behavior:
   - If no active accounts are found, the service throws `no_account_access`. The controller collapses this into the same generic `401 auth.invalid_credentials` response (see "Account enumeration collapse" below).

   Note:
   - This enforces organization-based access only.
   - This will need to change when personal (non-org) user access is introduced.
4. Re-check `verifiedOtpRequest.channel ∈ SUPPORTED_OTP_CHANNELS`; otherwise throw `validation.channel_invalid`.
5. Mark `is_phone_verified = true` (idempotent).
6. Create session: generate refresh token, store `sha256(refresh_token)` as `refresh_token_hash`, set `expires_at = now + 30d`, `login_method = ${channel}_otp`.
7. Sign access token with `JWT_ACCESS_SECRET`, payload `{ user_id, session_id }`, expiry `ACCESS_TOKEN_EXPIRY`. `session_id` is the freshly persisted session `_id` and is included on every mint path (login, non-rotating refresh, rotating refresh success, rotating refresh in-grace successor) so a later bound logout can assert exact same-session ownership. Tokens issued before SHA-51 carry only `user_id`; consumers must treat the session claim as optional during the transition window.
8. Response (200):
   ```json
   {
     "message": "otp_verified",
     "data": {
       "user": { "id", "phone_number", "is_phone_verified", "email", "is_email_verified" },
       "session": { "id", "expires_at" },
       "tokens": { "access_token", "refresh_token" }
     }
   }
   ```

### Dev OTP bypass (`config/devBypass.js`)
- Controlled by `DEV_OTP_BYPASS_ENABLED=true` and `DEV_OTP_BYPASS_CODE=<secret>`.
- `validateDevBypassConfig()` runs in `server.js` and hard-fails startup if bypass is enabled with `NODE_ENV=production|prod`.
- When the submitted `code` equals `DEV_OTP_BYPASS_CODE` in a non-production environment, OTP verification is skipped. The synthetic verified record has `channel = 'whatsapp'`, so the session `login_method` becomes `whatsapp_otp` regardless of the real channel used.
- Bypass usage logs `phone`, `env`, and timestamp. The bypass code itself is never logged.
- Full operational notes live in `docs/auth/dev-otp-bypass.md`.

### `GET /auth/me`
- Requires `Authorization: Bearer <access_token>`.
- Response (200): `{ message: "me", data: { user, accounts, active_account, roles } }`.
  - `accounts`: all `(account, role)` pairs collapsed to accounts (`id, name, account_type, is_active`), including inactive ones.
  - `active_account`: set only when `accounts.length === 1`; otherwise `null`. Multi-account users resolve an active account through the portal's `/select-account` + `x-account-id`, not through `/auth/me`.
  - `roles`: roles for `active_account` only; empty when `active_account` is null.

### Auth middleware (`middleware/auth.middleware.js`)
- Requires header `Authorization: Bearer <token>`.
- Verifies with `JWT_ACCESS_SECRET`; throws at boot if secret is missing.
- Attaches `req.user = { user_id }`.
- Error responses (401) return `{ message: <code> }` only, with codes `missing_authorization_header`, `invalid_authorization_format`, `invalid_or_expired_token`. No `message_key` is attached even though `auth.invalid_or_expired_token` exists in `messageKeys.shared.json`.

### Error response mapping on verify
Mapped branches return `{ message_key, message }`:
- `auth.invalid_credentials` (401) — every auth-enumeration failure collapses into one byte-identical response. The controller maps the service's `user_not_found`, `invalid_or_expired_otp`, `invalid_otp_code`, and `no_account_access` errors into this single shape (see "Account enumeration collapse" below).
- `auth.otp_max_attempts_reached` (400)
- `validation.channel_invalid` (400)

Any unrecognized error from the service is logged at warn and surfaced as a generic `500 internal_server_error` — raw `error.message` is never echoed.

### `/auth/me` identity rejection
- Service identity failures (`user_not_found`, globally deactivated user) return `401 { message_key: 'auth.invalid_or_expired_token', message }`. Portal and mobile already classify any `401` as identity_invalid and clear the stored session, so a stale or deactivated session is forced through a fresh login.
- Any unrecognized `/auth/me` error is logged at warn and surfaced as a generic `500 internal_server_error`. The raw `error.message` is never echoed.

### Session storage (`sessions.model.js`)
Stored fields: `user_id`, `refresh_token_hash`, `login_method` (enum derived from `SUPPORTED_OTP_CHANNELS` — currently `whatsapp_otp|sms_otp`), optional `device_name|device_platform|user_agent|ip_address`, `expires_at`, `revoked_at`, `last_used_at`, `created_at`, `updated_at`.

## Partially implemented

- Validators: `request-code` has only a `channel` check. `verify-code` has no validator chain; `phone_number`, `purpose`, and `code` are consumed directly in the controller.
- Response shape consistency: `/auth/request-code`, `/auth/verify-code` (success), and `/auth/me` return `{ message, data }` using a raw string rather than the project's `{ message_key, message, data }` convention. Verify error branches already use the `message_key` shape.
- Auth middleware returns `{ message }` only; does not yet emit `auth.invalid_or_expired_token` as `message_key`.
- Session model supports `revoked_at` and `last_used_at`, but no refresh/logout/logout-all endpoints are exposed and `last_used_at` is never written.
- `otp_requests.service.createOtpRequest` re-validates the channel even though the route validator already rejects invalid channels. This is defensive, not harmful.

## OTP hardening contract (SHA-50)

The OTP keyspace is locked at 4 digits as a product decision. SHA-50 hardens defenses around the small keyspace so brute-force and OTP-bombing are not viable.

**Code generation.** `crypto.randomInt(min, max)` only. `Math.random` is forbidden in `src/modules/otp_requests/**` and `src/modules/auth/**`. The locked range is `1000..9999` (9,000 codes — SHA-50 product decision); no leading-zero codes are emitted.

**Code storage.** `crypto.createHmac('sha256', OTP_HASH_PEPPER)`. The raw `crypto.createHash('sha256')` path is removed entirely; there is no dual-read compatibility window for in-flight OTPs. A deploy should run during low-traffic so pre-deploy pending OTPs can be re-requested without user pain.

**Required env.** All three are validated at boot. Missing or invalid → process exits before the listener opens:

| Env | Rule |
| --- | --- |
| `OTP_HASH_PEPPER` | Non-empty string, `>= 32` UTF-8 bytes. `openssl rand -base64 32` recommended. |
| `REDIS_URL` | Non-empty, starts with `redis://` or `rediss://`. No split host/port/password/TLS envs. |
| `TRUST_PROXY_HOPS` | Non-negative integer string. `0` for direct, otherwise the count of reverse-proxy hops in front of the API. |

**Rate limits.** All windows are Redis sorted-set sliding windows, atomic via a single Lua script:

| Endpoint | Scope | Limit | Window |
| --- | --- | --- | --- |
| `/auth/request-code` | per-phone | 5 | 1h |
| `/auth/request-code` | per-IP (`req.ip`) | 20 | 1h |
| `/auth/verify-code` | per-IP (`req.ip`) | 60 | 1h |
| `/auth/verify-code` | per-phone | 30 | 1h |

The per-IP verify cap is consumed before the per-phone cap, so an attacker rotating phones from one IP is throttled at the IP layer first. When a window denies, the response is `429` with `Retry-After: <seconds>` header and body `{ message_key: 'auth.too_many_attempts', message, retry_after_seconds }`. The same key is used for both rate-limit denials and lockout to avoid phone-number enumeration via response-shape differences.

**Failed-verify lockout.** A sliding window counts only failures that signal an attacker submitted a guess against an active OTP row: `invalid_otp_code` and `otp_max_attempts_reached`. Excluded by design: `invalid_or_expired_otp` and `user_not_found` (fire before any code is checked, so counting them lets a hostile caller permanently lock any phone — registered or not — by hammering it through lockout cycles), plus all `validation.*` errors (caller bugs, not brute-force signal).

At `10` failures in a `60`-minute sliding window, a lockout key is set with `SET … EX 900 NX` AND the failed-verify counter is cleared in the same step. Subsequent calls within the 15-minute window get a `429 auth.too_many_attempts` response with `Retry-After` pointing at the lock TTL. Clearing the counter at lockout time prevents the prior 10-failure window from outliving the 15-minute lock and instantly re-locking on the first post-expiry attempt.

**Successful verify clearance.** A non-bypass success after partial failures clears the `auth:otp:verify-fail:phone:<phone>` counter. The lock key auto-expires.

**Account enumeration collapse (SHA-54).** `/auth/verify-code` does not reveal whether a phone is registered, whether the OTP record was wrong/expired, or whether the user has account access. The service-level `user_not_found`, `invalid_or_expired_otp`, `invalid_otp_code`, and `no_account_access` error paths are all mapped to the same `401 { message_key: 'auth.invalid_credentials', message }` response in every environment — status code, message_key, and body shape are byte-identical across the four reasons. The `otp_max_attempts_reached` response keeps its own message_key because that path is only reachable by a real user who has tried too many wrong codes against their own live OTP — the "request a new code" hint is useful UX and does not leak account-existence. The internal reason and the `X-Request-Id` correlation id are logged server-side (`[auth.verify-code] collapsed_failure`) so operators can debug a specific failure without exposing the distinction on the wire. The OTP code, phone number, and any raw secret are intentionally excluded from that log line. A small minimum-latency floor (`AUTH_VERIFY_FAILURE_MIN_MS`, default `250` ms) is applied only to the collapsed branches so the four reasons are not distinguishable by response time either.

**Bird send-failure refund.** If Bird send fails after a successful limiter consume + OTP row creation, the OTP is invalidated AND the per-phone + per-IP sorted-set members inserted by that call are removed (`ZREM`). The user keeps their hourly budget for an OTP that never delivered.

**Per-IP-denial refund.** If the per-phone window allowed the call but the per-IP window denied, the per-phone window's just-inserted member is also refunded. A user denied because they share an IP with someone else does not lose their personal budget.

**Redis outage: fail closed.** Any Redis error from limiter helpers re-throws as `Error('rate_limit_unavailable')`. The controller maps this to `503 { message_key: 'auth.temporarily_unavailable', message }` with **no** `Retry-After`. There is no rate-limit bypass — when the rate-limiter cannot work, neither can OTP. Refund-path failures inside the Bird-send catch are swallowed (logged at warn) so the original delivery error is what the caller sees, not a 503; the lingering window entries self-expire within an hour.

**Missing `req.ip` → fail closed.** Both `/auth/request-code` and `/auth/verify-code` return `503 auth.temporarily_unavailable` before any service call when `req.ip` is empty. A missing client IP indicates a trust-proxy / infrastructure misconfiguration; failing open would silently disable the per-IP cap, so we fail closed instead.

**Trust proxy.** `validateAuthHardeningConfig()` runs at `src/app.js` module load (next to the existing CORS and refresh-token-crypto assertions) so `app.set('trust proxy', Number(process.env.TRUST_PROXY_HOPS))` never receives `NaN`. All IP-derived state (per-IP rate-limit keys, audit logs) consumes `req.ip`.

**Hash comparison.** `otp_requests.service.verifyOtp` compares the submitted hash to the stored hash with `crypto.timingSafeEqual` after a length check (length-aware so a length mismatch does not throw inside `timingSafeEqual`).

**Readiness probe.** `GET /health/ready` pings Redis with a 500 ms timeout and returns `200 { status: 'ready' }` or `503 { status: 'not_ready', reason: 'redis_unavailable' }`. Use it for load-balancer readiness so a fresh pod is drained out of rotation until Redis is reachable. `GET /health` stays a cheap liveness probe (no downstream checks).

**Eager Redis ready at boot.** `startServer()` calls `pingRedis(5000)` after `connectDb()` and before `app.listen()`. An instance that cannot reach Redis at boot exits non-zero rather than starting and serving 503s for the first few seconds while ioredis still connects.

**Graceful shutdown.** `process.on('SIGTERM' | 'SIGINT')` invokes a one-shot drain that calls `server.close()` then `disconnectRedis()`, with a 10-second force-exit safety net.

**Dev OTP bypass interaction.** `isDevBypassAttempt(code)` continues to short-circuit OTP verification in non-production environments. When the bypass branch fires, verify rate-limit consume AND lockout check are skipped, and on a successful bypass verify the `auth:otp:verify-fail:phone:<phone>` counter is cleared. Behavior at the boundary (production guard, allowlists) is unchanged.

**Redis key namespace (locked).**

```
auth:otp:request:phone:<normalizedPhone>    sorted set, 1h
auth:otp:request:ip:<ip>                     sorted set, 1h
auth:otp:verify:phone:<normalizedPhone>      sorted set, 1h
auth:otp:verify:ip:<ip>                      sorted set, 1h
auth:otp:verify-fail:phone:<normalizedPhone> sorted set, 1h (window) — lockout trigger at 10
auth:otp:verify-lock:phone:<normalizedPhone> string, SET … EX 900 NX
```

**Phone normalization.** `src/utils/phone.js::normalizePhoneNumber` + `isValidPhoneNumber` are the only canonical normalizers. Redis keys use the validated `+9639XXXXXXXX` form. `otp_requests.service.createOtpRequest` rejects invalid input early (`validation.phone_number_invalid`) — there is no fallback to raw input.

## Logout integrity contract (SHA-51)

`POST /auth/logout` binds revocation to the access token that owns the session, so an attacker who only holds a copy of the refresh token can no longer revoke a victim's session as a DoS and a flaky-network logout cannot leave the refresh token live server-side.

**Access-token claim.** Every access-token mint path includes `session_id` alongside `user_id`: login (`auth.service.verifyCode`), non-rotating refresh, rotating-refresh success, and the rotating-refresh in-grace successor mint all pass the persisted session `_id`. Tokens minted before SHA-51 carry only `user_id`; downstream code treats the session claim as optional during the transition window so old tokens still authenticate.

**Logout-specific bearer verifier.** `src/modules/auth/auth.logoutVerifier.js::verifyLogoutBearer(req)` is used instead of the generic `authMiddleware` because logout has stricter semantics:

| Bearer state | Verifier result |
| --- | --- |
| No `Authorization` header | `{ state: 'missing' }` |
| Malformed header / no Bearer prefix / empty token | `{ state: 'invalid' }` |
| Signed with the wrong secret | `{ state: 'invalid' }` |
| Signed token whose payload lacks `user_id` | `{ state: 'invalid' }` |
| Normally signed | `{ state: 'valid', user_id, session_id|null, expired: false }` |
| Expired but otherwise valid | `{ state: 'expired', user_id, session_id|null, expired: true }` |

`expired` is the documented idle-logout fallback — the controller still binds ownership against the session before revoking, so a stale bearer for a different session cannot revoke the victim. `JWT_ACCESS_SECRET` is read lazily: a missing header never touches the secret.

**Bound revocation flow.** `sessions.service.revokeSessionBound({ refreshToken, assertOwnership })` is the only revocation entry point:

1. Hash the refresh token (`sha256`).
2. Load the live session row by `refresh_token_hash`. Unknown or already-revoked → `{ outcome: 'no_session' }`.
3. If `assertOwnership` was supplied, call it with the loaded session. A `false` result returns `{ outcome: 'mismatch' }` and no write happens.
4. Revoke that exact row by `_id` via `sessions.repository.markRevokedById(_id, revoked_at)`, which filters by `revoked_at: null` to keep the write idempotent.

The legacy hash-only revoke is gone — there is no path that revokes by `refresh_token_hash` without a same-process loaded-session reference.

**Controller decision table.**

| Bearer state \ Mode | Transition (`LOGOUT_ACCESS_BINDING_REQUIRED=false`, default) | Required (`true`) |
| --- | --- | --- |
| `missing` | Refresh-only logout via bound flow, no ownership assertion. 200 `logged_out`. | 401 `unauthorized_logout`, no revoke attempt. |
| `invalid` | 401 `unauthorized_logout`, no revoke attempt. Never silently downgrades to refresh-only. | 401 `unauthorized_logout`. |
| `valid` (ownership matches) | 200 `logged_out`. | 200 `logged_out`. |
| `valid` (user or session mismatch) | 401 `unauthorized_logout`. | 401 `unauthorized_logout`. |
| `expired` (ownership matches) | 200 `logged_out`. Ops log warns to track the expired-bearer fallback during rollout. | Same. |
| `expired` (mismatch) | 401 `unauthorized_logout`. | Same. |

Failure responses share a single body shape — `{ message_key: 'auth.unauthorized_logout', message: <localized> }` resolved through `mapReadableMessage(messageKeys.auth.unauthorizedLogout, resolveLocale(req))` per the Translation Ownership Laws — so the endpoint cannot be probed to learn whether a given refresh token belongs to a specific user or session.

**Ownership comparison.** The controller compares `String(session.user_id) === String(claims.user_id)`. When `claims.session_id` is set (SHA-51+ token), `String(session._id) === String(claims.session_id)` must also hold. Older tokens with no `session_id` claim fall back to user-only ownership during the transition.

**Cookie hygiene on failure.** Refresh and CSRF cookies are cleared only after a successful revoke. A `500` (revoke service threw) and a `401` (bearer rejected) both leave the existing cookies untouched so the SHA-51 portal/mobile await + retry contract can replay the request against the same browser jar. Cookie identities cleared on success are unchanged from the previous implementation (host-only + domain-scoped at `Path=/` and `Path=/auth`).

**Mobile bearer flow preservation.** `X-Client-Type: mobile`, the JSON-body `refresh_token` transport, and the absence of cookies on mobile callers are preserved. Bearer Authorization is still attached by the mobile API client.

**Rollout sequencing.** The API ships transition mode first. Portal and mobile then ship await-and-retry plus Authorization-attached logout. Once both clients are at parity, `LOGOUT_ACCESS_BINDING_REQUIRED` is flipped to `true` per environment. The `/auth/logout-by-refresh` escape hatch is intentionally deferred — see audit decisions in the SHA-51 implementation plan.

## Planned (next)

1. Add validators for `request-code` (`phone_number`, `purpose`) and `verify-code` (`phone_number`, `purpose`, `code`).
2. Align success responses (`otp_request_created`, `otp_verified`, `me`) with the `{ message_key, message, data }` shape and move the literals into `messageKeys.shared.json` / `responseMessages.js` (keys already exist under `success.otpRequestCreated`, `success.otpVerified`, `success.me`).
3. Align auth middleware 401 responses with `message_key` + `message`.
4. Stop returning the generated OTP `code` in the `/auth/request-code` response once a real WhatsApp/SMS delivery path exists.
5. Expose `POST /auth/refresh` with refresh-token rotation against `refresh_token_hash`.
6. Expose `POST /auth/logout` and `POST /auth/logout-all` backed by `revoked_at`.
7. Introduce "personal auth mode":
   - Allow OTP-verified users to access the system without requiring account membership.
   - `/auth/me` should support returning user-only context when no accounts exist.
   - Authorization middleware and downstream services must support both:
     - org-context (current)
     - user-only context (future)

## Deprecated / legacy

- Refresh, logout, and logout-all endpoints do not exist today; any external reference describing them (for example `docs/archived/auth-spec-v1.md`) is historical.
