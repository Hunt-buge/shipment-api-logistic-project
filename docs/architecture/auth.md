# Auth Architecture

Scope: phone + OTP authentication as implemented in `src/modules/auth`, `src/modules/otp_requests`, `src/modules/sessions`, `src/middleware/auth.middleware.js`, `src/config/devBypass.js`, `src/config/authHardening.js`, `src/config/refreshTokenCrypto.js`, and the Bird OTP integration.

Code and tests are authoritative. This document records the current API contract and the known follow-up work; it must not be treated as a license to change wire contracts casually.

## 1. Identity model alignment

The authentication system follows the current identity model:

- `users` are individual people and global phone-based identities.
- `accounts` are organizations such as logistics companies, operators, and business customers.
- `user_roles` is the user-account membership and role binding.
- `contacts` are account-owned local relationships and are not auth identities.

Canonical specifications:

- [identity.md](identity.md)
- [contacts.md](contacts.md)

Key rules:

1. A `user` is identified by phone number via OTP.
2. A `user` does not automatically belong to an `account`.
3. Account-scoped routes require `user_roles` membership plus the relevant account context checks.
4. A user may exist with no account access in the data model, but personal mode is not implemented.
5. Current login requires active account access.

Current limitation:

- `/auth/verify-code` rejects users with no active account access.
- That rejection is collapsed into the same generic `401 auth.invalid_credentials` response as unknown phone, expired/missing OTP, or wrong OTP. See "Account enumeration collapse".

Future personal mode should allow a verified user to log in without account membership and access user-owned resources. That is not implemented today.

## 2. Active endpoints

- `POST /auth/request-code` - create OTP request.
- `POST /auth/verify-code` - verify OTP and create a session.
- `POST /auth/refresh` - exchange a refresh token for a new access token; can rotate refresh tokens when enabled.
- `POST /auth/logout` - revoke the presented refresh-token session through the bound logout flow.
- `GET /auth/me` - return the authenticated user's membership context.

`/auth/logout-all` is not exposed.

## 3. Supported auth methods

Implemented:

- Phone OTP over WhatsApp request-code flow.
- SMS is represented structurally in OTP/session constants but is not operationally deliverable through the current request-code flow.

Not implemented:

- Email/password login.
- Personal mode login without active account access.
- `/auth/logout-all`.

## 4. Supported OTP channels

`SUPPORTED_OTP_CHANNELS` includes:

- `whatsapp`
- `sms`

Session `login_method` is derived as `${channel}_otp`, so the model accepts:

- `whatsapp_otp`
- `sms_otp`

Operational delivery differs from structural support:

- `whatsapp` is delivered through Bird.
- `sms` currently returns `otp_delivery_channel_unavailable` from the request-code flow because no SMS delivery provider is wired.

## 5. OTP constants

From `config/constants.js`:

- `OTP_LENGTH = 4`
- `OTP_EXPIRY_MINUTES = 5`
- `OTP_MAX_ATTEMPTS = 3`
- `ACCESS_TOKEN_EXPIRY = process.env.JWT_ACCESS_EXPIRY || '15m'`
- `SESSION_EXPIRY_DAYS = 30`

SHA-36 cutover is deferred: deployed environments can set `JWT_ACCESS_EXPIRY=1h` once Portal and Mobile refresh clients are ready. The executable fallback remains `15m`.

## 6. Request code flow

Endpoint: `POST /auth/request-code`

Route validation:

- `phone_number` must be a valid normalized phone number.
- `channel` must be in `SUPPORTED_OTP_CHANNELS`.
- `purpose` must be in `SUPPORTED_OTP_PURPOSES`.

Flow:

1. Controller fails closed with `503 auth.temporarily_unavailable` if `req.ip` is missing.
2. Service validates `channel`, `purpose`, and normalized phone defensively.
3. Non-WhatsApp channels currently throw `otp_delivery_channel_unavailable`.
4. Per-phone and per-IP request rate limits are consumed.
5. OTP request row is created with a HMAC-hashed code and 5-minute expiry.
6. If Bird delivery is allowed for the phone, the OTP is sent through Bird.
7. If Bird send fails after OTP creation, the OTP is invalidated and the rate-limit members inserted by that call are best-effort refunded.

Success response:

```json
{
  "message": "otp_request_created",
  "data": {
    "id": "...",
    "phone_number": "+9639...",
    "channel": "whatsapp",
    "purpose": "login",
    "expires_at": "..."
  }
}
```

Raw OTP code exposure:

- `data.code` is included only when `DEV_RETURN_OTP_CODE=true` and `NODE_ENV` is `development` or `test`.
- It is not returned in production, staging, QA, unset env, or typoed env values.

Delivery failures:

- Bird failure maps to `502 { "message": "otp_delivery_failed" }`.
- SMS/unavailable delivery maps to `400 { "message": "otp_delivery_channel_unavailable" }`.

## 7. Verify code flow

Endpoint: `POST /auth/verify-code`

Route validation:

- `phone_number` must be a valid normalized phone number.
- `purpose` must be in `SUPPORTED_OTP_PURPOSES`.
- `code` must be a non-empty string.

Flow:

1. Controller fails closed with `503 auth.temporarily_unavailable` if `req.ip` is missing.
2. Service normalizes the phone number.
3. Unless dev bypass is active, service checks the per-phone lockout and consumes per-IP then per-phone verify limits.
4. User is loaded by phone number.
5. Missing or inactive users throw `user_not_found`.
6. OTP is verified unless dev bypass is active.
7. OTP channel is checked against `SUPPORTED_OTP_CHANNELS`.
8. User phone is marked verified.
9. Matching contacts are best-effort linked to the verified user.
10. Active account-role pairs are loaded.
11. No active account access throws `no_account_access`.
12. Session is created with `refresh_token_hash`, `expires_at`, and `login_method`.
13. Access token is signed with `user_id` and `session_id`.

Success response:

```json
{
  "message": "otp_verified",
  "data": {
    "user": {
      "id": "...",
      "phone_number": "+9639...",
      "is_phone_verified": true,
      "email": null,
      "is_email_verified": false
    },
    "session": {
      "id": "...",
      "expires_at": "..."
    },
    "tokens": {
      "access_token": "..."
    }
  }
}
```

Refresh-token transport on verify:

- Browser/cookie clients receive the refresh token in an httpOnly cookie only.
- Mobile bearer clients, signaled by `X-Client-Type: mobile`, receive `data.tokens.refresh_token` in the JSON body and receive clears for stale auth cookies.

## 8. Dev OTP bypass

Controlled by:

- `DEV_OTP_BYPASS_ENABLED=true`
- `DEV_OTP_BYPASS_CODE=<secret>`

Rules:

- `validateDevBypassConfig()` runs in `server.js`.
- Bypass is forbidden in `NODE_ENV=production|prod`.
- Matching bypass code in a non-production environment skips OTP verification.
- The synthetic verified OTP channel is `whatsapp`, so the session `login_method` is `whatsapp_otp`.
- Bypass logs event context but must not log the OTP code, bypass code, phone number, tokens, or secrets.

Operational notes:

- [../auth/dev-otp-bypass.md](../auth/dev-otp-bypass.md)

## 9. Account enumeration collapse

`/auth/verify-code` must not reveal whether:

- the phone number is registered;
- the OTP is expired or missing;
- the OTP code is wrong;
- the verified user has no account access.

The controller maps these service errors to one response:

- `user_not_found`
- `invalid_or_expired_otp`
- `invalid_otp_code`
- `no_account_access`

Wire response:

```json
{
  "message_key": "auth.invalid_credentials",
  "message": "Invalid login details. Please check your phone number and code."
}
```

The response is always `401` and the body shape is byte-identical across the collapsed reasons. Internal reason and request id are logged server-side through `[auth.verify-code] collapsed_failure`; OTP code, phone number, and secrets must not be logged.

`AUTH_VERIFY_FAILURE_MIN_MS` applies a small latency floor to collapsed failures. Default is `250` ms.

`otp_max_attempts_reached` keeps its own `400 auth.otp_max_attempts_reached` response because that state is reached only against an active OTP row and gives useful UX to a real user.

## 10. `/auth/me`

Endpoint: `GET /auth/me`

Requires:

- `Authorization: Bearer <access_token>`

Success response:

```json
{
  "message": "me",
  "data": {
    "user": {
      "id": "...",
      "phone_number": "+9639...",
      "is_phone_verified": true,
      "email": null,
      "is_email_verified": false,
      "first_name": "Layla",
      "last_name": "Hassan",
      "is_active": true
    },
    "memberships": [],
    "active_membership": null
  }
}
```

Current response contract:

- `first_name` and `last_name` are the user's raw name fields, passed through as dynamic user data; clients compose any display name themselves. They are `null` when unset.
- `memberships` is the account membership list.
- `active_membership` is set only when exactly one selectable membership exists.
- The endpoint does not expose legacy top-level `accounts`, `active_account`, or `roles`.

Identity rejection:

- Missing user or globally deactivated user maps to `401 { message_key: 'auth.invalid_or_expired_token', message }`.
- Clients already classify this as an invalid identity/session and clear local session state.

Catch behavior:

- Unknown `/auth/me` errors return generic `500 { "message": "internal_server_error" }`.
- This path does not echo the raw error message, but it is still not message_key-first.

## 11. Auth middleware

`src/middleware/auth.middleware.js` protects normal bearer-authenticated routes.

Rules:

- Requires `Authorization: Bearer <token>`.
- Verifies through `auth.accessToken.verifyAccessToken`.
- Enforces HS256 algorithm pinning.
- Enforces `JWT_ISSUER` and `JWT_AUDIENCE` unless the explicit unscoped-token transition flag is enabled and the token is fully unscoped.
- Attaches `req.user = { user_id }`.

Current middleware 401 responses are message-only:

- `{ "message": "missing_authorization_header" }`
- `{ "message": "invalid_authorization_format" }`
- `{ "message": "invalid_or_expired_token" }`

This is a known response-shape gap. `auth.invalid_or_expired_token` exists in `messageKeys.shared.json`.

## 12. Access-token signing and startup config

Access tokens:

- Use HS256.
- Include `user_id`.
- Include `session_id` on current mint paths.
- Include configured `issuer` and `audience`.

Current boot-time auth hardening config validates:

- `OTP_HASH_PEPPER`
- `REDIS_URL`
- `TRUST_PROXY_HOPS`
- `JWT_ISSUER`
- `JWT_AUDIENCE`

`JWT_ACCESS_SECRET` is read by signing/verification helpers. Do not document a boot-fail guarantee for the access-token secret unless startup validation for that exact env is verified in code.

## 13. Refresh

Endpoint: `POST /auth/refresh`

Transport:

- Browser/cookie flow uses `shanoo_rt` httpOnly refresh cookie plus matching CSRF cookie/header.
- Mobile bearer flow sends `refresh_token` in the JSON body.
- For browser callers, a present refresh cookie is authoritative over a body field.
- For `X-Client-Type: mobile`, the body refresh token is authoritative and stale cookies are ignored.

Validation:

- If no refresh cookie is present, body `refresh_token` is required.
- If a refresh cookie is present, malformed or empty body `refresh_token` does not block the cookie flow.

Success response without rotation:

```json
{
  "message": "token_refreshed",
  "data": {
    "access_token": "..."
  }
}
```

Rotation behavior:

- `REFRESH_TOKEN_ROTATION_ENABLED=true` enables rotation.
- Browser clients receive the rotated refresh token as a fresh httpOnly cookie only.
- Mobile clients receive the rotated refresh token in `data.refresh_token`.
- Mobile refresh responses emit a refresh-cookie clear to converge stale React Native cookie jars.

Replay behavior:

- In-grace reuse of the previous refresh token returns the same encrypted successor.
- Beyond-grace replay revokes all live sessions for that user and returns `401 auth.invalid_or_expired_token`.
- Replay responses clear refresh and CSRF cookies on issued paths.

Inactive-user behavior:

- Refresh loads the session user and rejects missing/inactive users as `invalid_refresh_token`.
- The controller maps that to `401 auth.invalid_or_expired_token`.

## 14. CSRF for browser auth endpoints

CSRF protection applies when the refresh cookie is present for browser-style auth endpoints:

- `/auth/refresh`
- `/auth/logout`

Requirements:

- `shanoo_csrf` cookie must match `X-CSRF-Token`.
- Missing or mismatched token returns `403 auth.csrf_invalid`.

Mobile bearer callers use body refresh-token transport and do not depend on cookies or CSRF headers.

## 15. Logout integrity contract

Endpoint: `POST /auth/logout`

`POST /auth/logout` revokes the session resolved from the presented refresh token through `sessions.service.revokeSessionBound`.

Refresh-token source:

- Browser/cookie clients use the refresh cookie.
- Mobile bearer clients use body `refresh_token`.
- `X-Client-Type: mobile` never falls back to a stale cookie jar value.

Bound revocation flow:

1. Hash the refresh token.
2. Load the live session by `refresh_token_hash`.
3. Optionally assert bearer ownership against the loaded session.
4. Revoke that exact row by `_id`.

The bound flow returns idempotent success for unknown or already-revoked refresh tokens.

## 16. Logout bearer binding

Logout uses `src/modules/auth/auth.logoutVerifier.js`, not the normal auth middleware.

Bearer states:

| Bearer state                                | Verifier result                          |
| ------------------------------------------- | ---------------------------------------- | ----------------------- |
| Missing header                              | `{ state: 'missing' }`                   |
| Malformed, bad signature, missing `user_id` | `{ state: 'invalid' }`                   |
| Normally signed                             | `{ state: 'valid', user_id, session_id   | null, expired: false }` |
| Expired but otherwise valid                 | `{ state: 'expired', user_id, session_id | null, expired: true }`  |

`LOGOUT_ACCESS_BINDING_REQUIRED=false` is transition mode:

- Missing bearer still allows refresh-only logout.
- Supplied invalid bearer fails.
- Supplied valid/expired bearer must own the session.

`LOGOUT_ACCESS_BINDING_REQUIRED=true` is required mode:

- Missing bearer fails.
- Invalid bearer fails.
- Valid/expired bearer must own the session.

Expired-but-signed bearer is accepted as the documented idle-logout fallback after ownership comparison.

Logout authorization failures use one non-enumerating shape:

```json
{
  "message_key": "auth.unauthorized_logout",
  "message": "..."
}
```

Cookies are cleared only after successful revoke. A `500` revoke failure and a `401` authorization failure leave existing cookies untouched so client retry behavior can replay against the same browser jar.

## 17. Session storage

`sessions.model.js` stores:

- `user_id`
- `refresh_token_hash`
- `login_method`
- `device_name`
- `device_platform`
- `user_agent`
- `ip_address`
- `expires_at`
- `revoked_at`
- `last_used_at`
- rotation fields for current/previous refresh-token state
- timestamps

`last_used_at` is touched on refresh paths.

`sessions.service.revokeAllSessionsForUser(user_id)` exists for policy callers such as deactivation workflows. It is not exposed as `/auth/logout-all`.

## 18. OTP hardening contract

The OTP keyspace is locked at 4 digits as a product decision. Hardening exists around that small keyspace.

Code generation:

- Uses `crypto.randomInt`.
- Emits `1000..9999`.
- No leading-zero codes.

Code storage:

- Uses HMAC SHA-256 with `OTP_HASH_PEPPER`.
- There is no raw SHA-256 dual-read compatibility path.

Rate limits:

| Endpoint             | Scope             | Limit | Window |
| -------------------- | ----------------- | ----- | ------ |
| `/auth/request-code` | per-phone         | 5     | 1h     |
| `/auth/request-code` | per-IP (`req.ip`) | 20    | 1h     |
| `/auth/verify-code`  | per-IP (`req.ip`) | 60    | 1h     |
| `/auth/verify-code`  | per-phone         | 30    | 1h     |

Rate-limit denial response:

```json
{
  "message_key": "auth.too_many_attempts",
  "message": "...",
  "retry_after_seconds": 42
}
```

`Retry-After` is also set.

## 19. Failed-verify lockout

Only errors that prove a guess against an active OTP row count toward failed-verify lockout:

- `invalid_otp_code`
- `otp_max_attempts_reached`

Excluded:

- `invalid_or_expired_otp`
- `user_not_found`
- validation errors

At 10 counted failures in 60 minutes:

- a 15-minute lock key is set;
- the failed-verify counter is cleared;
- subsequent calls return `429 auth.too_many_attempts` with `Retry-After`.

Successful non-bypass verify clears the failed-verify counter after session creation succeeds.

## 20. Redis and readiness

Auth hardening depends on Redis for OTP request/verify limits and lockout.

Redis outage behavior:

- Limiter helper errors surface as `rate_limit_unavailable`.
- Controllers map that to `503 auth.temporarily_unavailable`.
- There is no rate-limit bypass.
- No `Retry-After` is set for Redis outage.

Missing `req.ip`:

- `/auth/request-code` and `/auth/verify-code` fail closed with `503 auth.temporarily_unavailable`.

Readiness:

- `GET /health/ready` pings Redis with a 500 ms timeout.
- Ready response: `200 { "status": "ready" }`.
- Not ready response: `503 { "status": "not_ready", "reason": "redis_unavailable" }`.

Startup:

- `startServer()` pings Redis after database connect and before `app.listen()`.
- Failure exits non-zero instead of briefly serving broken auth traffic.

## 21. Bird OTP delivery

Bird is the current WhatsApp OTP provider.

Rules:

- Bird is used only for WhatsApp auth OTP delivery.
- SMS delivery is intentionally unavailable today.
- `DEV_APPROVED_OTP_PHONES` can restrict Bird sends by phone.
- When the allowlist is present and the phone is not allowed, the OTP row is still created and request-code succeeds, but Bird send is skipped.
- Bird failure after OTP creation invalidates the OTP row and best-effort refunds rate-limit consumes.

See [integrations-architecture.md](integrations-architecture.md) for provider configuration and operational details.

## 22. Client transport boundaries

Portal/browser auth:

- Uses httpOnly refresh cookie.
- Requires CSRF cookie/header for refresh/logout when the refresh cookie is present.
- Must use credentialed CORS for browser cookie transport.

Mobile auth:

- Uses bearer/body refresh-token transport.
- Sends `X-Client-Type: mobile`.
- Does not rely on refresh cookies.
- API responses explicitly clear stale auth cookies for mobile callers where needed.

Account resolution policies differ between Portal and Mobile and should remain explicitly documented in client architecture docs. Backend `/auth/me` exposes membership context; account-scoped UI gating should continue converging on backend-provided capabilities as the authority.

## 23. Response-shape status

Aligned message-key responses:

- verify-code collapsed auth failures
- verify-code max attempts
- rate-limit denials
- temporary auth unavailable
- `/auth/me` identity rejection
- refresh invalid/expired token
- refresh replay detection
- CSRF failures
- logout authorization failures
- many validation failures through `validateRequest`

Known message-only responses still present:

- auth success responses: `otp_request_created`, `otp_verified`, `token_refreshed`, `logged_out`, `me`
- auth middleware 401 responses
- request-code delivery failures: `otp_delivery_channel_unavailable`, `otp_delivery_failed`
- generic internal error responses: `internal_server_error`

Response-shape changes are client-visible and must be deliberate.

## 24. Known gaps and planned work

Current known gaps:

1. Auth success responses are not consistently message_key-first.
2. Auth middleware still returns raw message errors.
3. `/auth/me` controller catch path still returns a generic message-only response rather than message_key-first.
4. SMS is structurally supported but not operationally deliverable through the current request-code flow.
5. Email/password login is not implemented.
6. `/auth/logout-all` is not implemented.
7. Personal mode is not implemented; login currently requires active account access.
8. Portal and mobile account-resolution policies differ and should remain explicitly documented.
9. Portal should continue converging on backend capabilities as the authority for account-scoped UI gating.
10. Access-token secret startup validation should be verified before documenting any boot-fail guarantee outside the middleware request-time check.

Completed work that should not appear as future/planned:

- request-code and verify-code validators exist;
- `/auth/refresh` exists;
- `/auth/logout` exists;
- OTP code exposure is gated by dev/test controls;
- WhatsApp/Bird delivery integration exists;
- CSRF browser refresh/logout protection exists;
- refresh-token rotation and replay detection exist.

## 25. Change discipline

When changing auth behavior:

1. Update API implementation and tests first.
2. Verify portal/mobile transport assumptions.
3. Update this architecture doc in the same change.
4. Keep archived docs archived.
5. Make response-shape changes deliberately because clients depend on current wire contracts.
6. Preserve the identity/account-context boundary:
   - auth proves identity and session;
   - account context proves active account and capabilities.

## 26. Deprecated and archived docs

Archived auth specs are historical. They must not be treated as current endpoint truth when they conflict with this document, live code, or tests.

In particular, `docs/archived/auth-spec-v1.md` may describe older planned endpoints or response shapes that have since changed.
