# Deployment Pending Actions

## Active

### Shipment awaiting pickup status migration

Required after deploying this API commit to any environment with shipment data.

Runbook:
docs/deployment/runbooks/shipment-awaiting-pickup-status.md

Required per environment:
- run dry-run
- execute if created rows exist
- run dry-run again and confirm created=0 and matched=0

### Shipment ready-for-collection status migration

Required after deploying this API commit to any environment with shipment data.

Runbook:
docs/deployment/runbooks/shipment-ready-for-collection-status.md

Required per environment:
- run dry-run
- execute if ready_for_pickup rows exist
- run dry-run again and confirm ready_for_pickup=0 and matched=0

### Mobile auth-cookie compatibility path removal

The API ships an auth-cookie compatibility behavior for mobile bearer clients:

1. `csrfMiddleware` skips the CSRF cookie/header check when the request carries `X-Client-Type: mobile`, even if a `shanoo_rt` cookie is present.
2. `/auth/verify-code` and `/auth/refresh` emit explicit `Set-Cookie` clears for `shanoo_rt` and `shanoo_csrf` on responses to mobile bearer callers.

This behavior accommodates React Native HTTP stacks that persist `Set-Cookie` from earlier `/auth/verify-code` responses in their per-host cookie jar and ship those values back on subsequent `/auth/*` requests even though the mobile app source code never reads them. Mobile refresh tokens are body-owned; the cookie shipped by the RN cookie jar is incidental.

Removal action: once production telemetry confirms that mobile clients no longer present a `shanoo_rt` or `shanoo_csrf` cookie on `/auth/refresh`, simplify `csrfMiddleware` to apply CSRF enforcement based on cookie presence alone, and remove the mobile-branch refresh-cookie clear from `/auth/refresh`. The verify-code mobile-branch cookie clears can also be removed at that point.

Trigger condition for removal (any one suffices):
- Server access logs show zero `/auth/refresh` requests from `X-Client-Type: mobile` clients that carry a `shanoo_rt` cookie for two consecutive weeks.
- Mobile release telemetry (EAS / store install dashboards) shows the cookie-clearing release at ≥99% adoption of active mobile installs for two consecutive weeks.

Required per environment when removing:
- review the two evidence sources above for the target environment
- execute the runtime removal in a follow-up PR
- run targeted auth tests (`tests/auth.csrf.test.js`, `tests/auth.endpoint-cookies.test.js`, `tests/auth.endpoint-spec.test.js`) against the simplified code
- confirm `/auth/refresh` behavior in staging end to end before promoting
