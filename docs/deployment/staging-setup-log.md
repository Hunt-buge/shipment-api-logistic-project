# Shanoo Staging Deployment Setup Log

This is a living operational handoff document for the Shanoo staging server setup.

It records what was actually done, why it was done, and what still needs to be completed. Keep this file factual and update it as the deployment setup evolves.

## Operating Philosophy

- Keep infrastructure simple until real operational pressure justifies more moving parts.
- Staging and production should share the same shape.
- API and portal may share one EC2 initially, but they must behave as logically separate services.
- Do not split API and portal into separate servers until real production usage creates operational pain.
- Prefer manual SSH deployment first so the team understands the moving parts before adding CI/CD.

## Region Decision

Selected AWS region:

- `eu-central-1` - Europe (Frankfurt)

Reasoning:

- Safer starting point than Middle East regions during regional instability.
- Mature AWS region with strong service availability.
- Reasonable latency for a Syria-facing platform during the early stage.
- Avoids Israel-hosted infrastructure entirely.

## Current Staging Server

EC2 instance:

- Name: `shanoo-staging-01`
- Region: `eu-central-1`
- OS: Ubuntu Server 24.04 LTS
- Instance type: `t3.small`
- Public IPv4: `3.70.229.128`
- Root volume: `30 GiB`
- Volume type: `gp3`
- EBS encryption: enabled

Security group:

- Name: `shanoo-staging-web-sg`
- SSH `22`: restricted to admin `My IP`
- HTTP `80`: open to anywhere
- HTTPS `443`: open to anywhere
- Internal API/portal ports are not opened publicly

## Installed Server Software

Installed through SSH as `ubuntu`:

- Ubuntu packages updated and upgraded
- `curl`
- `git`
- `unzip`
- `ca-certificates`
- `gnupg`
- `build-essential`
- `nginx`
- `nvm`
- Node.js LTS
- npm
- PM2

Verified versions:

- Git: `2.43.0`
- Node.js: `v24.15.0`
- npm: `11.12.1`
- PM2: `7.0.1`

Nginx status:

- Installed
- Enabled
- Running
- Default Nginx welcome page was reachable at `http://3.70.229.128`
- API virtual host configured for `api.staging.shanoo.io`
- HTTP redirects to HTTPS for `api.staging.shanoo.io`
- Portal virtual host configured for `staging.shanoo.io`
- HTTP redirects to HTTPS for `staging.shanoo.io`

PM2 status:

- Installed globally
- Startup service configured for user `ubuntu`
- `pm2-ubuntu` systemd service is enabled
- `shanoo-api-staging` process is running
- `shanoo-portal-staging` process is running
- PM2 process list has been saved for reboot recovery

## Directory Structure Created

Application root:

```text
/var/www/shanoo
/var/www/shanoo/shanoo-api
/var/www/shanoo/shanoo-portal
/var/www/shanoo/scripts
```

Logs:

```text
/var/log/shanoo
/var/log/shanoo/shanoo-api
/var/log/shanoo/shanoo-portal
```

Environment files:

```text
/etc/shanoo/shanoo-api.staging.env
/etc/shanoo/shanoo-portal.staging.env
```

Environment file permissions:

- Owned by `ubuntu:ubuntu`
- Mode `600`

## Staging API Deployment

Repository:

```text
/var/www/shanoo/shanoo-api
```

Deployed branch:

```text
feature/scan-track-action-parity-slice-6a-active-run-pickup
```

Deployed commit after staging config preparation:

```text
dd2d66b docs: record staging api deployment
```

Branch note:

- Staging API is currently deployed from the feature branch because `main` did not include the label storage adapter files required by the current API startup path.
- The missing files were caused by the old `.gitignore` rule `storage/`, which ignored `src/modules/shipments/label/storage/`.
- `.gitignore` was corrected to `/storage/`, and the source storage adapter files were committed.
- Move staging API back to `main` after this feature branch is merged and `main` contains the same deployable code.

PM2 process:

```text
shanoo-api-staging
```

Internal port:

```text
3001
```

Logs:

```text
/var/log/shanoo/shanoo-api/out.log
/var/log/shanoo/shanoo-api/error.log
```

Runtime env file:

```text
/etc/shanoo/shanoo-api.staging.env
```

Runtime status verified:

- API starts under PM2.
- API connects to MongoDB Atlas staging.
- API responds locally on `127.0.0.1:3001`.
- `/destinations` returns `401 missing_authorization_header` without auth, proving the real route is reachable.

Useful commands:

```bash
pm2 status
pm2 logs shanoo-api-staging --lines 50
pm2 restart shanoo-api-staging
```

Manual staging API deploy flow:

```bash
cd /var/www/shanoo/shanoo-api
git pull
npm install
pm2 restart shanoo-api-staging
pm2 logs shanoo-api-staging --lines 50
```

Do not run `npm audit fix` as part of deployment. It can change dependencies and should be handled as a separate maintenance task.

## Staging MongoDB Atlas

Atlas deployment:

- Name: `shanoo-staging`
- Tier: Flex
- Provider: AWS
- Region: Frankfurt / `eu-central-1`

Database user:

- Username: `shanoo_staging_api`
- Authentication: password
- Role: read and write to any database

Network access:

- `3.70.229.128` added for `shanoo-staging-01 EC2`
- `0.0.0.0/0` was not used

Application database name in URI:

```text
shanoo_staging
```

## Staging Operator Bootstrap

The first staging operator admin was created manually with a one-time server script.

Script location on staging server:

```text
/var/www/shanoo/shanoo-api/scripts/bootstrap-staging-operator.js
```

The script was run with:

```bash
set -a; source /etc/shanoo/shanoo-api.staging.env; set +a; node scripts/bootstrap-staging-operator.js
```

Created account:

```text
name: Shanoo Staging HQ
account_type: operator
is_active: true
```

Created user:

```text
phone_number: stored in staging database
is_phone_verified: true
is_active: true
```

Created role:

```text
role: admin
is_active: true
is_deleted: false
```

The exact MongoDB document IDs and admin phone number are intentionally not stored in this repository handoff document. Use Atlas or the staging server notes if an authorized operator needs to inspect the live records.

Model shape:

- `accounts` stores the operator organization.
- `users` stores the human identity.
- `user_roles` links the user to the operator account with `role: admin`.

Reason:

- The current auth flow does not auto-create users.
- `verifyCode` requires an existing user by phone number.
- The user must also have at least one active account role to log in.

Production note:

- Do not rely on this ad hoc staging-only file as the production bootstrap mechanism.
- Add a committed, idempotent script such as `scripts/bootstrap-operator-admin.js`.
- The production script should read values from explicit env vars, refuse unsafe environments, and log only safe metadata.

## Staging Label Storage

S3 bucket:

```text
shanoo-staging-labels-219110576032-eu-central-1-an
```

Bucket settings:

- Type: general purpose
- Namespace: account regional namespace
- Region: `eu-central-1`
- Block all public access: enabled
- Object ownership: ACLs disabled
- Versioning: disabled
- Default encryption: SSE-S3
- Label read access: private bucket + backend-generated signed `GetObject`
  URLs. Do not make the bucket public.

Created prefixes:

```text
labels/
previews/
```

IAM policy:

```text
ShanooStagingLabelsS3Access
```

IAM user:

```text
shanoo-staging-api
```

Access key:

- Created for application access
- CSV was downloaded by the operator
- Key values are stored only in `/etc/shanoo/shanoo-api.staging.env`

API env storage settings:

```text
LABEL_STORAGE_DRIVER=s3
AWS_REGION=eu-central-1
LABEL_STORAGE_S3_BUCKET=shanoo-staging-labels-219110576032-eu-central-1-an
LABEL_STORAGE_S3_REGION=eu-central-1
LABEL_STORAGE_S3_SIGNED_URL_TTL_SECONDS=3600
```

## Staging API DNS And SSL

DNS provider:

- AWS Route 53

Hosted zone:

```text
shanoo.io
```

Record created:

```text
api.staging.shanoo.io A 3.70.229.128
```

TTL:

```text
300
```

Nginx site:

```text
/etc/nginx/sites-available/shanoo-api-staging
/etc/nginx/sites-enabled/shanoo-api-staging
```

Routing:

```text
api.staging.shanoo.io -> 127.0.0.1:3001
```

SSL:

- Certbot installed with Nginx plugin
- Certificate issued for `api.staging.shanoo.io`
- HTTP redirects to HTTPS
- Certbot renewal timer exists

Verified:

```bash
curl -i https://api.staging.shanoo.io/destinations
```

Expected current response:

```json
{ "message": "missing_authorization_header" }
```

## Staging Portal Deployment

Repository:

```text
/var/www/shanoo/shanoo-portal
```

Deployed branch:

```text
main
```

Deployed HEAD when cloned:

```text
8ef9f4093686e0f3cf43db5be695628f2113c48c
```

PM2 process:

```text
shanoo-portal-staging
```

Internal port:

```text
3000
```

Logs:

```text
/var/log/shanoo/shanoo-portal/out.log
/var/log/shanoo/shanoo-portal/error.log
```

Runtime env file:

```text
/etc/shanoo/shanoo-portal.staging.env
```

Runtime env values:

```text
NODE_ENV=production
PORT=3000
NEXT_PUBLIC_API_URL=https://api.staging.shanoo.io
```

Runtime status verified:

- Portal builds successfully with staging env.
- Portal starts under PM2.
- Portal responds locally on `127.0.0.1:3000`.
- Portal redirects `/` to `/en`.
- Portal loads in browser at `https://staging.shanoo.io`.

Useful commands:

```bash
pm2 status
pm2 logs shanoo-portal-staging --lines 50
pm2 restart shanoo-portal-staging
```

Manual staging portal deploy flow:

```bash
cd /var/www/shanoo/shanoo-portal
git pull
npm install
set -a; source /etc/shanoo/shanoo-portal.staging.env; set +a; npm run build
pm2 restart shanoo-portal-staging
pm2 logs shanoo-portal-staging --lines 50
```

Do not run `npm audit fix` as part of deployment. It can change dependencies and should be handled as a separate maintenance task.

## Staging Portal DNS And SSL

DNS provider:

- AWS Route 53

Hosted zone:

```text
shanoo.io
```

Record created:

```text
staging.shanoo.io A 3.70.229.128
```

TTL:

```text
300
```

Nginx site:

```text
/etc/nginx/sites-available/shanoo-portal-staging
/etc/nginx/sites-enabled/shanoo-portal-staging
```

Routing:

```text
staging.shanoo.io -> 127.0.0.1:3000
```

SSL:

- Certbot certificate issued for `staging.shanoo.io`
- HTTP redirects to HTTPS
- Certbot renewal timer exists

Verified:

```bash
curl -I https://staging.shanoo.io
```

Expected current response:

```text
HTTP/1.1 307 Temporary Redirect
location: /en
```

## Logical Service Separation Requirement

Even on the same EC2, the API and portal must remain separate services.

`shanoo-api` must have:

- Separate repo
- Separate PM2 process
- Separate environment file
- Separate logs
- Separate internal port
- Separate deployment process

`shanoo-portal` must have:

- Separate repo
- Separate PM2 process
- Separate environment file
- Separate logs
- Separate internal port
- Separate deployment process

Nginx will route public domains:

- `staging.shanoo.io` -> portal
- `api.staging.shanoo.io` -> API

The portal must communicate with the API through:

- `https://api.staging.shanoo.io`

The portal must not communicate with the API through:

- `localhost`
- direct internal ports
- EC2 private IPs

This preserves low-risk future separation: the API can move to another EC2 later without changing portal application behavior.

## GitHub Repository Access

GitHub organization policy disables repository deploy keys for `shanoo-io`.

Access is handled through a GitHub App instead.

GitHub App:

- Name: `Shanoo Staging Deploy`
- App ID: `3659736`
- Installation ID: `130971277`
- Repository access: selected repositories only
- Current repository access: `shanoo-api`, `shanoo-portal`
- Repository permissions: `Contents` read-only
- Webhook: disabled

GitHub App private key locations:

- Local Mac copy: `~/.ssh/shanoo-staging-deploy...private-key.pem`
- Server copy: `/home/ubuntu/.ssh/shanoo-staging-deploy.private-key.pem`

Server private key permissions:

- Mode `600`

Token helper location:

```text
/home/ubuntu/shanoo-tools/github-app-token.mjs
```

Token helper package:

```text
/home/ubuntu/shanoo-tools/package.json
/home/ubuntu/shanoo-tools/node_modules
```

Installed dependency:

```text
@octokit/auth-app
```

Git credential helper:

```text
/home/ubuntu/shanoo-tools/github-credential-helper.sh
```

Git global credential helper setting:

```text
/home/ubuntu/shanoo-tools/github-credential-helper.sh
```

Verified access:

```text
git ls-remote https://github.com/shanoo-io/shanoo-api.git HEAD
0ffcb8a1f5097137da09dd83da262c589a9e3359 HEAD

git ls-remote https://github.com/shanoo-io/shanoo-portal.git HEAD
8ef9f4093686e0f3cf43db5be695628f2113c48c HEAD
```

An unused SSH deploy-key pair was also generated before the org policy blocker was discovered:

```text
/home/ubuntu/.ssh/shanoo-staging-github
/home/ubuntu/.ssh/shanoo-staging-github.pub
```

This unused key pair is not part of the active GitHub access path.

## Current Setup Position

Last completed infrastructure step:

- Bootstrapped the first staging operator admin and verified `https://staging.shanoo.io` loads the PM2-managed staging portal while `https://api.staging.shanoo.io` routes to the PM2-managed staging API.

Current pending step:

- Commit and push this deployment log update.

After that:

- Verify the portal uses `https://api.staging.shanoo.io` for API traffic.
- Create a proper committed bootstrap script for future staging/production use.
- Decide when to merge the deployed API feature branch into `main`.
- After merge, move staging API back to tracking `main`.

## Process Rule

Deployment setup is being done in baby steps.

The operator gives one action at a time, waits for confirmation such as `done` or `next`, and only then proceeds. Do not dump large checklists during live setup unless explicitly requested.
