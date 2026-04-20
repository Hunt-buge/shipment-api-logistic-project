# Testing

## Stack

- Jest
- Supertest

## Run

```bash
npm test
```

## Watch mode

```bash
npm run test:watch
```

## Current suite

- `tests/health.test.js`
- `tests/accounts.auth.test.js`
- `tests/accounts.endpoint-spec.test.js`

The current API suite is intentionally lean and focused on endpoint behavior that can run without external service setup.

## Organization Rules

- Keep endpoint tests grouped by module intent (accounts/auth/health).
- Keep tests focused on behavior and API contract (status, `message_key`, payload shape).
- Add one file per behavior cluster when a module grows (e.g. `tests/accounts.update.test.js`).

## Change-Driven Test Policy

When code changes, tests must change in the same PR.

- Route/middleware changes: update auth + access tests.
- Controller response changes: update response-shape assertions.
- Validation changes: add/update invalid-input tests.
- Service business-rule changes: add/update rule-driven tests.

See detailed mapping in `tests/TEST_MAP.md`.

## Endpoint Contract Testing

`tests/accounts.endpoint-spec.test.js` is the API contract suite that behaves like manual endpoint testing:

- endpoint input requirements
- expected status codes
- expected `message_key`
- expected response payload shape

When endpoint behavior changes, update this spec suite in the same PR.
