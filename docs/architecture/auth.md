# Auth Architecture

## Implemented (fully working in code)

### Active endpoints
- POST /auth/request-code
- POST /auth/verify-code
- GET /auth/me

### Supported OTP channels
- whatsapp
- sms

### OTP authentication flow
1. Request code validates supported channels and creates an OTP request record for phone_number, channel, and purpose.
2. Verify code requires an existing user for the submitted phone number.
3. OTP verification enforces expiry and max-attempt protection.
4. Verified OTP channel must be supported before login continues.
5. User must have at least one active account role, otherwise authentication is rejected.
6. Phone verification is marked only on the successful login path.
7. Session is created with hashed refresh token and expiry.
8. Access token is issued with user_id payload.

### Token and session behavior
- Access token is JWT signed with JWT_ACCESS_SECRET.
- Access token expiry defaults to 15m unless JWT_ACCESS_EXPIRY is provided.
- Refresh token is generated and returned once; only its hash is stored.
- Session expiry is 30 days.
- Login method stored in session is derived from the verified OTP channel (whatsapp_otp, sms_otp).

### Auth middleware behavior
- Bearer token is required.
- Decoded user_id is attached to request context as req.user.user_id.
- Invalid or expired token returns 401.

### Auth response behavior
- Verify endpoint maps key auth failures to message_key plus readable message:
  - auth.otp_max_attempts_reached
  - auth.invalid_otp_code
  - auth.user_not_found
  - auth.no_account_access
- Me endpoint returns user, accounts, active_account, roles.
- active_account is only populated when user has exactly one account; otherwise null.
- roles is only populated when active_account is set; otherwise empty array.

## Partially implemented (exists but incomplete)

- Session model supports revocation fields, but no refresh or logout endpoints are exposed.
- Request-code validation rejects unsupported OTP channels.
- Auth response shape is not fully unified with the message_key-first style used in other modules.
- request-code currently returns the OTP code in the response body (development only).

## Planned (not yet implemented)

1. Add input validators for request-code and verify-code.
2. Add refresh endpoint with rotation aligned to stored refresh token hashes.
3. Add logout and logout-all endpoints backed by session revocation.
4. Add email and password authentication only after explicit scope approval.

## Deprecated or legacy assumptions

- Auth does not currently support email and password login.
- Refresh and logout endpoints are not available.
