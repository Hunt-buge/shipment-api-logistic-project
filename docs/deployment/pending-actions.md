# Deployment Pending Actions

## Active

### SHA-50 OTP hardening — required env + Redis provisioning

Three new environment variables are validated at boot and the API refuses to start without them. Provision each per environment **before** deploying the SHA-50 commit. See `docs/architecture/auth.md` ("OTP hardening contract") for the full contract.

Provisioning checklist per environment (dev, staging, production):

1. **`OTP_HASH_PEPPER`** — generate with `openssl rand -base64 32` and store in the environment's secret manager. Must be at least 32 UTF-8 bytes. The value must be stable across the API fleet but can be rotated by re-issuing OTPs (no in-place rotation tooling in SHA-50).
2. **`REDIS_URL`** — provision a Redis instance (managed service or self-hosted, single instance is fine; HA can sit behind the URL). Use `rediss://` for TLS in any environment where the API and Redis traffic crosses a network boundary. Confirm reachability from each API instance.
3. **`TRUST_PROXY_HOPS`** — set to the integer count of reverse proxies in front of the API for that environment. Local/dev typically `0`. Behind a single load balancer typically `1`. Misconfiguring this value silently weakens or breaks per-IP rate limiting because `req.ip` will resolve to the wrong address; verify by logging `req.ip` after a deploy and confirming it matches the upstream client IP.

HMAC switch coordination: the OTP hash function changes from raw SHA-256 to HMAC-SHA-256 with the pepper in the same commit. Pre-deploy pending OTPs (created against the old hash) will become unverifiable after the deploy — users must request a new code. Schedule the deploy during low-traffic and confirm with support that the spike in "Incorrect code" reports is expected and self-resolving within one OTP lifetime (5 min today).

Verification after deploy:

- `GET /health` returns `ok` (cheap liveness, no downstream probes).
- `GET /health/ready` returns `{ status: 'ready' }`. If it returns `503 { status: 'not_ready', reason: 'redis_unavailable' }`, do NOT mark the instance live in the LB — Redis is unreachable from this pod.
- Hit `/auth/request-code` with a known test phone in staging. Confirm a 201 response.
- From the same phone, hit it 5 more times within an hour. The 6th call should return `429` with `Retry-After` and `message_key: auth.too_many_attempts`.
- Stop the Redis instance for a moment and hit `/auth/request-code` again. Response should be `503` with `message_key: auth.temporarily_unavailable` and **no** `Retry-After`. Restart Redis. (Production: do not simulate this; rely on staging signal.)

Load-balancer wiring:

- Liveness probe → `/health`. A failure here means restart the pod.
- Readiness probe → `/health/ready`. A failure here means drain the pod out of rotation, but don't restart it (it may recover when Redis comes back).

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
