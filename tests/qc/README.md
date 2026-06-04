# Shanoo QC suites

External / staging quality-control suites. These run **real HTTP requests**
against a deployed Shanoo API — they are not the mocked endpoint-spec tests in
`tests/*.test.js`.

QC suites are named `*.qc.js` (never `*.test.js`) and the root
`jest.config.cjs` only collects `*.test.js`, so **`npm test` never runs them**.
They run only on demand, via the QC-scoped config in this folder.

## Codex runner contract

When a Linear QC issue says `@Codex run this QC test`, Codex should:

1. Read the Linear issue to identify the suite and repo.
2. Use `/Users/Faris/shanoo/shanoo-api` unless the issue says otherwise.
3. Load QC config from the local `.env` file or the current shell environment.
4. Run only the explicit QC command listed for the suite.
5. Never print OTP bypass codes, access tokens, refresh tokens, or full phone numbers.
6. Comment the result back on the Linear QC issue.

Result comments should include:

- `passed`, `failed`, or `blocked`
- command run
- target type inferred from `QC_API_BASE_URL` as `local`, `dev`, `staging`, or `unknown`
- passed test count
- failed test names and short failure reasons, if any
- missing env var names only, if blocked

## Suites

| Suite                | Linear issue | Covers                                                             |
| -------------------- | ------------ | ------------------------------------------------------------------ |
| `auth-login.qc.js`   | SHA-35       | Auth & Login 360 verification: `request-code`, `verify-code`, `me` |
| `auth-session.qc.js` | SHA-36       | Auth sessions: `refresh`, `logout`, session revocation             |

The QC Jest config matches every `tests/qc/**/*.qc.js`. With more than one
suite present, always pass the explicit suite path so a run targets exactly
one suite.

## Running `auth-login.qc.js` (SHA-35)

```bash
npx jest --config tests/qc/jest.qc.config.js tests/qc/auth-login.qc.js --runInBand
```

### Required environment variables

| Variable                  | Meaning                                                                   |
| ------------------------- | ------------------------------------------------------------------------- |
| `QC_API_BASE_URL`         | Base URL of the QC API target. A trailing slash is trimmed automatically. |
| `QC_OTP_BYPASS_CODE`      | Dev OTP bypass code accepted by the QC environment.                       |
| `QC_OPERATOR_ADMIN_PHONE` | Phone with exactly **one** active, selectable membership.                 |
| `QC_MULTI_ACCOUNT_PHONE`  | Phone with **two or more** selectable memberships.                        |
| `QC_UNKNOWN_PHONE`        | Well-formed phone with **no** user account.                               |

If any variable is missing, the suite fails fast with one clear error before
making any HTTP request.

### Optional environment variables

| Variable              | Meaning                                                                                                               |
| --------------------- | --------------------------------------------------------------------------------------------------------------------- |
| `QC_NO_ACCOUNT_PHONE` | Known user with **no** active account access. When unset, the `auth.no_account_access` live fixture check is skipped. |

### Environment preconditions

The target QC/staging environment must have the dev OTP bypass enabled so the
`verify-code` checks can authenticate without a live OTP:

- `DEV_OTP_BYPASS_ENABLED=true`
- `DEV_OTP_BYPASS_CODE` set to the same value as `QC_OTP_BYPASS_CODE`
- `NODE_ENV` must be non-production (the server refuses to start otherwise).

### Example

```bash
QC_API_BASE_URL="https://staging.example.com/api" \
QC_OTP_BYPASS_CODE="..." \
QC_OPERATOR_ADMIN_PHONE="+9639........" \
QC_MULTI_ACCOUNT_PHONE="+9639........" \
QC_UNKNOWN_PHONE="+9639........" \
npx jest --config tests/qc/jest.qc.config.js tests/qc/auth-login.qc.js --runInBand
```

## Running `auth-session.qc.js` (SHA-36)

```bash
npx jest --config tests/qc/jest.qc.config.js tests/qc/auth-session.qc.js --runInBand
```

### Required environment variables

| Variable                  | Meaning                                                                               |
| ------------------------- | ------------------------------------------------------------------------------------- |
| `QC_API_BASE_URL`         | Base URL of the QC API target. A trailing slash is trimmed automatically.             |
| `QC_OTP_BYPASS_CODE`      | Dev OTP bypass code accepted by the QC environment.                                   |
| `QC_OPERATOR_ADMIN_PHONE` | Phone with an active membership, used to mint sessions for the refresh/logout checks. |

If any variable is missing, the suite fails fast with one clear error before
making any HTTP request. The same environment preconditions as
`auth-login.qc.js` apply: `DEV_OTP_BYPASS_ENABLED=true`, `DEV_OTP_BYPASS_CODE`
equal to `QC_OTP_BYPASS_CODE`, and a non-production `NODE_ENV`.

### SHA-36 manual client checks

The Node QC suite covers the API contract only. Portal and Mobile offline /
recovery behavior is verified manually:

- **Portal — offline preserves the session:** with a valid session, go
  offline, trigger an authenticated action, confirm the app does not log out
  or clear stored tokens; go back online and retry, confirm recovery.
- **Mobile — offline preserves the session:** with a valid session, kill and
  reopen the app while offline, confirm it does not return to OTP/login; go
  back online and retry, confirm recovery.
- **Portal & Mobile — offline logout:** logging out while offline clears the
  local session and routes to login without trapping the user.
- **Portal & Mobile — revoked/expired session:** a revoked or expired session
  triggers exactly one refresh attempt, then routes to login.

### Access-token TTL cutover (deferred)

SHA-36 plans to shorten the access-token lifetime, but the cutover is **not
performed on this branch**. The executable fallback in `config/constants.js`
and the documented value in `.env.example` both remain `15m`.

After the API, Portal, and Mobile refresh clients are merged/released,
deployed environment config should set `JWT_ACCESS_EXPIRY=1h` (dev, staging,
and production) so access tokens shorten only once clients can refresh them.
The local `.env` file is not the source of truth for deployed environments
and must not be committed.

## Notes

- The suite never prints the OTP bypass code, access tokens, or refresh tokens.
- `verify-code` returns tokens nested under `data.tokens`
  (`access_token` / `refresh_token`), matching `src/modules/auth/auth.controller.js`.
