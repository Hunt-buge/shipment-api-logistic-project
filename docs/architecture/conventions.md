# Project Conventions

## Implemented (fully working in code)

### Access control and tenant boundaries

- Account-scoped routes require x-account-id header.
- Role checks are enforced through middleware layering.
- Operator-admin gate is enforced for all master-data mutation routes.

### Middleware composition patterns

- Auth-only: authMiddleware
- Operator-admin: authMiddleware → requireOperatorAdmin
- Account role: authMiddleware → requireAccountContext → requireAccountRoles([...])

### Validation and response shape

- Module-level validation uses express-validator chains per module plus shared validateRequest middleware.
- Standard success response: { message_key, message, data }
- Validation failure response: { message: "validation_failed", errors: [{ field, message_key, message }] }
- message_key values are centralized in messageKeys.shared.json.
- Readable messages are resolved via mapReadableMessage; falls back to the key string if no mapping exists.

### Data lifecycle

- Phase-1 operational modules use deactivate flows instead of hard delete (is_active = false).
- No hard deletes in phase-1 scope.

### Naming

- API payload fields and persistence fields use snake_case.
- Sensitive stored values use \_hash suffix where applicable.

## Partially implemented (exists but incomplete)

- Auth endpoint responses are not fully aligned with the message_key-first response shape.
- Auth validation file exists but contains no active validators.
- Some auth error branches return message only without message_key.

## Planned (not yet implemented)

1. Align auth success and fallback responses with the project-wide message_key-first convention.
2. Add auth validators to match module validation standards.

## Deprecated or legacy assumptions

- Auth validation is not complete; do not treat it as parity with other modules.
- Response shape is broadly consistent but not globally uniform.
