# Auth System Specification (v1)

## Status
Locked for implementation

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
- phone_number
- channel
- purpose
- code_hash
- expires_at
- used_at
- attempt_count

---

# 4. Authentication Flows

## WhatsApp OTP Login
1. request code
2. verify code
3. create session
4. return tokens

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
POST /auth/verify-code  
POST /auth/login  
POST /auth/refresh  
POST /auth/logout  
POST /auth/logout-all  
GET  /auth/me  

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
- *_hash for sensitive values

---

# 8. Constraints

- one user identity only
- roles separate from entity_type
- no token before full auth

---

# 9. Version

v1 - Locked
