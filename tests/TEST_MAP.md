# API Test Map (Change Impact Guide)

Use this map when changing API code to know which tests must be updated or added.

> **Shipment lifecycle v3 — Phase 1 coverage gap.** The legacy lifecycle
> action endpoints (`POST /shipments/:id/pickup-from-sender`,
> `/receive-at-location`, `/handover-to-account`, `/dispatch-to-driver`,
> `/deliver-to-recipient`) and their service/controller/validator surface
> were removed in v3 Phase 1 and the corresponding test files were deleted
> rather than left as `describe.skip`. Phase 1 ships with narrow
> removal-proof coverage only:
>
> - `tests/shipments.lifecycle-v3-phase-1-removal.test.js` proves the
>   routes return 404, the service / controller / validator no longer
>   export the legacy functions, and `resolveScannerAction` returns null.
> - `tests/shipments.shipment-events.model.test.js` and
>   `tests/shipments.shipment-events.repository.test.js` lock the v3
>   event-store contract.
>
> **TODO: full lifecycle behavioral coverage (event commands,
> corrections, disputes, scanner actions, holder transitions) will be
> reintroduced in the v3 event-command phase.** Until that phase lands,
> there is intentionally no test coverage for the lifecycle action
> endpoints — they do not exist in active code.

## Current Coverage

- Health route
  - Source: `src/app.js` (`GET /health`)
  - Test: `tests/health.test.js`
- Accounts auth guards
  - Source: `src/modules/accounts/accounts.routes.js`
  - Test: `tests/accounts.auth.test.js`
- Accounts endpoint requirements and response contracts
  - Source: `src/modules/accounts/*`
  - Test: `tests/accounts.endpoint-spec.test.js`
- Locations endpoint requirements and response contracts
  - Source: `src/modules/locations/*`
  - Test: `tests/locations.endpoint-spec.test.js`

## Change Impact Matrix

- If you change `src/modules/accounts/accounts.routes.js`:
  - Update auth/guard tests for new or changed route protections.
  - Add route-level integration tests for new endpoints.
  - Update endpoint-spec cases for new/removed route requirements.
- If you change `src/modules/accounts/accounts.controller.js`:
  - Add/adjust response-shape tests (status, `message_key`, payload fields).
  - Update endpoint-spec expected result contracts.
- If you change `src/modules/accounts/accounts.service.js`:
  - Add/adjust business-rule tests (valid/invalid profile, role checks, status transitions).
- If you change `src/modules/accounts/accounts.validation.js`:
  - Add/adjust validation tests for each affected field and error key.
- If you change auth middleware or auth routes:
  - Add/adjust token and missing-header tests.
- If you change shared response message keys:
  - Add/adjust tests that assert response `message_key` and key mapping behavior.

## Naming Convention

- `tests/<module>.<scope>.test.js`
- Examples:
  - `tests/accounts.auth.test.js`
  - `tests/accounts.create.test.js`
  - `tests/accounts.update.test.js`

## PR Test Checklist

- Added tests for any new endpoint behavior.
- Updated tests for any changed response shape.
- Updated tests for any changed validation rules.
- Ran `npm test` locally and confirmed pass.
