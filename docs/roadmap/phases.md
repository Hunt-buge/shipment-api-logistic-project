# Project Phases

## Implemented (fully complete)

### Phase 1 — Backend foundation
- Destinations module
- Package types module
- Routes module
- Account routes module
- Locations module
- One-time DB migration for existing environments: rename Mongo collection `pickup_locations` -> `locations` via `npm run migrate:rename-pickup-locations`
- Auth endpoints: POST /auth/request-code, POST /auth/verify-code, GET /auth/me
- Access middleware: authMiddleware, requireAccountContext, requireAccountRoles, requireOperatorAdmin

### Phase 1 — Portal foundation (completed slices)
- Protected shell with header, sidebar, content area
- Auth guard and account context guard
- Account selection and switching flow
- Capability-driven navigation
- Customers: list and create
- Logistics Partners: list and create

## Partially implemented (in progress)

### Phase 1 — Portal foundation remaining
1. Dashboard Option A content blocks (KPI row, quick actions, operational preview table)
2. Shell and navigation i18n parity completion
3. Role and account guard scenario validation
4. Account detail view and account-level user management links

### Phase 1 — Auth lifecycle
- Session and refresh token storage is implemented but refresh, logout, and logout-all endpoints are not yet exposed.

## Planned (not yet started)

1. Auth validation for request-code and verify-code.
2. Refresh and logout endpoints.
3. Logistics and business workspace portal expansion (post-foundation, requires explicit scope approval).

## Deprecated or legacy assumptions

- Archived planning documents are not active source of truth.
- Post-foundation workspace scope is not current phase work.
