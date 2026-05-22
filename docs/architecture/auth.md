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

- `/auth/verify-code` rejects users with no account access (`auth.no_account_access`).
- This is acceptable for now (operator-first system), but must be revisited later.

### Active endpoints
- `POST /auth/request-code` — create OTP request
- `POST /auth/verify-code` — verify OTP, return tokens
- `GET /auth/me` — return profile, accounts, active_account, roles

### Supported OTP channels
- `whatsapp`, `sms` (from `SUPPORTED_OTP_CHANNELS` in `otp_requests.service.js`)
- `login_method` persisted on session is derived as `${channel}_otp` (`whatsapp_otp`, `sms_otp`). Session model also declares `email_password`, unused today.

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
1. Find user by phone number; fail `user_not_found` (403) if missing. Users are never auto-created here.
2. Verify OTP, unless a dev bypass is matched (see below):
   - Latest unused, unexpired OTP for `(phone_number, purpose)` is fetched.
   - If `attempt_count >= OTP_MAX_ATTEMPTS`, the record is marked used and `otp_max_attempts_reached` is thrown.
   - On hash mismatch, `attempt_count` is incremented; if it hits the cap, the record is marked used and `otp_max_attempts_reached` is thrown, otherwise `invalid_otp_code`.
   - On match, the record is marked used.
3. Fetch user's (account, role) pairs and filter to active accounts.

   Current behavior:
   - If no active accounts are found, request fails with `auth.no_account_access` (403).

   Note:
   - This enforces organization-based access only.
   - This will need to change when personal (non-org) user access is introduced.
4. Re-check `verifiedOtpRequest.channel ∈ SUPPORTED_OTP_CHANNELS`; otherwise throw `validation.channel_invalid`.
5. Mark `is_phone_verified = true` (idempotent).
6. Create session: generate refresh token, store `sha256(refresh_token)` as `refresh_token_hash`, set `expires_at = now + 30d`, `login_method = ${channel}_otp`.
7. Sign access token with `JWT_ACCESS_SECRET`, payload `{ user_id }`, expiry `ACCESS_TOKEN_EXPIRY`.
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
- `auth.otp_max_attempts_reached` (400)
- `auth.invalid_otp_code` (400)
- `validation.channel_invalid` (400)
- `auth.user_not_found` (403)
- `auth.no_account_access` (403)

Unmapped branches (for example `invalid_or_expired_otp` thrown by `otp_requests.service.verifyOtp` when no valid OTP exists) fall through to the generic `400 { message: <raw_error_message> }`.

### Session storage (`sessions.model.js`)
Stored fields: `user_id`, `refresh_token_hash`, `login_method` (`whatsapp_otp|sms_otp|email_password`), optional `device_name|device_platform|user_agent|ip_address`, `expires_at`, `revoked_at`, `last_used_at`, `created_at`, `updated_at`.

## Partially implemented

- Validators: `request-code` has only a `channel` check. `verify-code` has no validator chain; `phone_number`, `purpose`, and `code` are consumed directly in the controller.
- Response shape consistency: `/auth/request-code`, `/auth/verify-code` (success), and `/auth/me` return `{ message, data }` using a raw string rather than the project's `{ message_key, message, data }` convention. Verify error branches already use the `message_key` shape.
- Auth middleware returns `{ message }` only; does not yet emit `auth.invalid_or_expired_token` as `message_key`.
- Session model supports `revoked_at` and `last_used_at`, but no refresh/logout/logout-all endpoints are exposed and `last_used_at` is never written.
- `otp_requests.service.createOtpRequest` re-validates the channel even though the route validator already rejects invalid channels. This is defensive, not harmful.

## Planned (next)

1. Add validators for `request-code` (`phone_number`, `purpose`) and `verify-code` (`phone_number`, `purpose`, `code`).
2. Align success responses (`otp_request_created`, `otp_verified`, `me`) with the `{ message_key, message, data }` shape and move the literals into `messageKeys.shared.json` / `responseMessages.js` (keys already exist under `success.otpRequestCreated`, `success.otpVerified`, `success.me`).
3. Align auth middleware 401 responses with `message_key` + `message`.
4. Stop returning the generated OTP `code` in the `/auth/request-code` response once a real WhatsApp/SMS delivery path exists.
5. Expose `POST /auth/refresh` with refresh-token rotation against `refresh_token_hash`.
6. Expose `POST /auth/logout` and `POST /auth/logout-all` backed by `revoked_at`.
7. Email + password login is out of scope until explicitly approved; `email_password` exists in the session enum only as a forward-compatible placeholder.
8. Introduce "personal auth mode":
   - Allow OTP-verified users to access the system without requiring account membership.
   - `/auth/me` should support returning user-only context when no accounts exist.
   - Authorization middleware and downstream services must support both:
     - org-context (current)
     - user-only context (future)

## Deprecated / legacy

- Email + password login is not implemented. Do not treat the `email_password` entry in the session `login_method` enum as a live path.
- Refresh, logout, and logout-all endpoints do not exist today; any external reference describing them (for example `docs/archived/auth-spec-v1.md`) is historical.
