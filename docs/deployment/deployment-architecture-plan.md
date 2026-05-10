# Shanoo Deployment Architecture Plan

This document describes the intended deployment shape for Shanoo infrastructure.

It is a planning document, not a record of completed setup. Completed infrastructure work should be recorded in `staging-setup-log.md`.

## Core Philosophy

Shanoo infrastructure should stay operationally simple until real production usage justifies more complexity.

Optimize for:

- Reliability
- Debuggability
- Operational clarity
- Low cognitive load
- Low maintenance burden
- Smooth future evolution

Avoid:

- Premature Kubernetes
- Premature microservices
- Premature multi-server topology
- Cloud architecture built to impress rather than operate

The guiding principle is:

> Minimal infrastructure that survives real logistics operations.

## Platform Components

Current platform:

- Node.js backend: `shanoo-api`
- Next.js portal: `shanoo-portal`
- React Native mobile app: `shanoo-mobile`
- MongoDB Atlas
- AWS EC2
- Nginx
- PM2

Planned later:

- GitHub Actions CI/CD
- Optional background worker separation
- Additional EC2 separation only when operationally justified

## GitHub Access Strategy

Server-side GitHub access should use organization-controlled credentials, not personal developer credentials.

Preferred access method:

- GitHub App
- Selected repositories only
- Read-only `Contents` permission for deployment pulls
- No write access for staging server deployment reads
- Webhook disabled unless a later automation phase requires it

Avoid for server deploy reads:

- Personal access tokens tied to an individual user
- Broad organization-wide credentials
- Write access unless a specific deployment workflow truly requires it

Deploy keys are not the active strategy because the `shanoo-io` organization policy disables them.

## Region Strategy

Initial AWS region:

- `eu-central-1` - Europe (Frankfurt)

Reasoning:

- Mature AWS region
- Strong service availability
- Reasonable latency for a Syria-facing platform during early operations
- Lower regional instability risk than nearby Middle East regions during active conflict periods
- Avoids Israel-hosted infrastructure entirely

## Environment Shape

Staging and production should share the same architecture shape.

Differences should mainly be:

- Server size
- Database tier
- Operational scale

Differences should not be:

- Runtime architecture
- Deployment methodology
- Environment structure
- Service boundaries

## Staging Shape

Initial staging:

- Single EC2 instance
- API and portal on the same server
- Nginx reverse proxy
- PM2 process manager
- SSL certificates
- MongoDB Atlas staging database

Staging domains:

- `staging.shanoo.io`
- `api.staging.shanoo.io`

## Production Shape

Initial production:

- Single EC2 instance
- API and portal on the same server
- Nginx reverse proxy
- PM2 process manager
- SSL certificates
- MongoDB Atlas production database

Production domains:

- `my.shanoo.io`
- `api.shanoo.io`

## Logical Service Separation

Shared hardware is acceptable initially.

Tightly coupled deployment architecture is not acceptable.

Even when API and portal run on the same EC2, they must behave as logically separate services.

`shanoo-api` must have:

- Separate repo
- Separate PM2 process
- Separate environment variables
- Separate logs
- Separate internal port
- Separate deploy process

`shanoo-portal` must have:

- Separate repo
- Separate PM2 process
- Separate environment variables
- Separate logs
- Separate internal port
- Separate deploy process

Nginx public routing:

- `my.shanoo.io` -> portal
- `api.shanoo.io` -> API
- `staging.shanoo.io` -> portal
- `api.staging.shanoo.io` -> API

## API Communication Rule

The portal must always communicate with the API through the public API domain for its environment:

- Production: `https://api.shanoo.io`
- Staging: `https://api.staging.shanoo.io`

The portal must never communicate with the API through:

- `localhost`
- Direct internal ports
- EC2 private IPs

Reason:

Future infrastructure separation must be low-risk.

When separation becomes necessary, Shanoo should be able to:

- Move API to a new EC2
- Update DNS/Nginx routing
- Keep portal application behavior untouched

## Deployment Phases

### Phase 1: Manual SSH Deploys

Purpose:

- Learn the infrastructure directly
- Keep deployment mechanics visible
- Avoid hiding unknowns behind automation too early

Expected shape:

- SSH into EC2
- Pull or fetch repo updates
- Install dependencies
- Build API/portal separately
- Restart PM2 processes manually
- Check logs manually
- Validate Nginx/domain behavior manually

### Phase 2: GitHub Actions CI/CD

Add automation after the manual deployment path is understood and stable.

Expected shape:

- Automated staging deploys
- Production deploy workflow with optional manual approval
- Tests/builds before deploy
- Same server shape as Phase 1

Phase 2 should automate the known process, not introduce a new architecture.

### Phase 3: Operational Separation

Consider further separation only when real usage justifies it.

Potential future moves:

- Background worker separation
- API on separate EC2
- Portal on separate EC2 or managed hosting
- More formal deployment pipelines
- Additional monitoring and alerting

Do not split API and portal until all are true:

1. Three or more real logistics companies are actively operating daily.
2. Real driver scanning and delivery activity exists in production.
3. Operational pain appears, such as:
   - Risky deployments
   - PM2 restarts affecting unrelated services
   - CPU or memory contention
   - Backend jobs affecting portal responsiveness
   - Deploy fear
   - Operational downtime risk

Until then:

- Simplicity wins
- Fewer moving pieces wins
- Lower operational burden wins

## Current Bias

The default answer should be the smallest reliable step that keeps future separation possible.

Infrastructure should evolve from real operational pressure, not theory.
