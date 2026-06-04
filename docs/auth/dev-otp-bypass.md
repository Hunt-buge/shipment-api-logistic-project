# DEV OTP Bypass

## Overview

A development-only mechanism that allows the OTP verification step to be skipped during local testing, using a shared bypass code in place of a real OTP.

**This feature is strictly local/dev/test only and cannot run in production.**

---

## Environment Variables

| Variable                 | Required          | Description                                                   |
| ------------------------ | ----------------- | ------------------------------------------------------------- |
| `DEV_OTP_BYPASS_ENABLED` | No                | Set to `"true"` to activate the bypass. Defaults to disabled. |
| `DEV_OTP_BYPASS_CODE`    | If bypass enabled | The bypass code to accept in place of a real OTP.             |

---

## Local Setup

Add to your `.env` file (never commit with `true`):

```env
# DEV ONLY — OTP bypass for local testing
# DO NOT enable in any deployed environment
DEV_OTP_BYPASS_ENABLED=true
DEV_OTP_BYPASS_CODE=dev-bypass-1234
```

Then call the verify endpoint as normal, passing the bypass code as the `code` field:

```http
POST /auth/verify-code
{
  "phone_number": "+963991234567",
  "code": "dev-bypass-1234",
  "purpose": "login"
}
```

---

## Safety Rules

1. **Fails at startup if enabled in production.** If `NODE_ENV=production` and `DEV_OTP_BYPASS_ENABLED=true`, the server refuses to start.
2. **Bypass code is never hardcoded.** It is read from the environment only.
3. **Bypass is never logged.** Only the fact that it was used (plus phone and timestamp) is logged.
4. **Bypass does not weaken production.** All production OTP logic remains fully intact.

---

## How to Disable

Set `DEV_OTP_BYPASS_ENABLED=false` or remove the variable entirely. Without `DEV_OTP_BYPASS_ENABLED=true`, the bypass is completely inert — no code path is reached.

---

## What Is Logged When Bypass Is Used

```
[DEV OTP BYPASS] Bypass used | phone=+963991234567 | env=development | time=2026-04-22T08:00:00.000Z
```

The bypass code itself is never logged.

---

## ⚠️ Warning

Never set `DEV_OTP_BYPASS_ENABLED=true` in:

- Production `.env`
- CI/CD pipelines that point to live environments
- Any shared/staging deployment unless intentionally isolated

If you accidentally push an `.env` containing `DEV_OTP_BYPASS_ENABLED=true`, rotate your `DEV_OTP_BYPASS_CODE` immediately.
