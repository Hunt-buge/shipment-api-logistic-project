# Auth System Specification (v1)

> **Status:** archived. Superseded by `docs/architecture/auth.md`. Kept for historical reference only; does not reflect current code.

## Owner

Auth / Core Platform

---

# 1. Overview

This document defines the authentication system for the logistics platform.

The system is designed to:

- Use phone number as the primary identity
- Support WhatsApp-based OTP authentication
- Support email + password login for web users
- Maintain a single unified user identity
- Provide secure session management

---

# 2. Key Concepts

## 2.1 User Identity

- One user = one identity
- Phone number is required and must be verified
- Email is optional and secondary

## 2.2 Roles

Roles define what a user can do.
A user may have multiple roles.

## 2.3 Entity Type

Defines affiliation:

- internal
- partner
- shipper

## 2.4 Shipper Type

Only when entity_type = shipper:

- business
- individual

## 2.5 Sessions

- Created after authentication
- Backed by refresh tokens
- Can be revoked

## 2.6 OTP Requests

Used for:

- login
- phone verification
- second factor

---

# 3. Data Model

## users

- phone_number (required, unique)
- is_phone_verified
- email (optional)
- is_email_verified
- password_hash (optional)
- entity_type
- shipper_type (optional)
- is_active
- created_at
- updated_at

## roles

- key (admin, operations, driver, partner_manager, shipper)
- name
- description

## user_roles

- user_id
- role_id

## sessions

- user_id
- refresh_token_hash
- login_method
- device_platform
- expires_at
- revoked_at

## otp_requests

- user_id (optional)
- phone_number (normalized)
- channel
- purpose
- code_hash
- expires_at
- used_at
- attempt_count

---

# 4. Authentication Flows

## WhatsApp OTP Login

1. Request OTP code for phone number
2. Verify user exists for phone number
3. Verify OTP code
4. Check user has active account access
5. Mark phone as verified if not already
6. Create session and tokens
7. Return tokens

### Error Cases

- `user_not_found`: Phone number not associated with any user
- `invalid_otp_code`: OTP code is incorrect
- `otp_max_attempts_reached`: Too many incorrect attempts
- `no_account_access`: User exists but has no active account roles

## Email + Password Login

1. verify credentials
2. optional second factor
3. create session

## Token Refresh

- rotate refresh token

## Logout

- revoke session

---

# 5. Endpoints

POST /auth/request-code

- Request OTP code for phone number

POST /auth/verify-code

- Verify OTP code and authenticate user
- Body: { phone_number, purpose, code }
- Success: 200 with user, session, tokens
- Errors:
  - 400: invalid_otp_code, otp_max_attempts_reached
  - 403: user_not_found, no_account_access

POST /auth/login  
POST /auth/refresh  
POST /auth/logout  
POST /auth/logout-all  
GET /auth/me

---

# 6. Security

- hash all sensitive data
- limit OTP attempts
- expire OTP
- rotate refresh tokens

---

# 7. Naming

- plural collections
- snake_case fields
- \*\_hash for sensitive values

---

# 8. Constraints

- one user identity only
- roles separate from entity_type
- no token before full auth

---

# 9. Version

v1 - Locked
