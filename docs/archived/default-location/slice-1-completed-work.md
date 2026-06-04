> **Historical note — superseded.** This default-location planning / slice document has been folded into active architecture docs. Current code-backed truth lives in [`capability-model.md`](../../architecture/capability-model.md) for account-context membership shape, [`shipment-lifecycle-architecture.md`](../../architecture/shipment-lifecycle-architecture.md) for shipment-create origin derivation, and [`master-data-phase1.md`](../../architecture/master-data-phase1.md) for location/destination data meaning. Code and tests remain authoritative.
> Do not treat this archived document as current implementation truth.

# Slice 1 Completed Work

Handoff document for the Default Location clean-break plan, Slice 1
(backend membership + account member APIs + account context). Read this
before starting Slice 2 — it captures the _current_ state of the
contract, the validation rules now in force, and what was intentionally
deferred so the Slice 2 builder does not re-litigate decisions.

## 1. Status

- **Branch:** `feature/default-location-slice-1` (will be merged into
  `main` immediately after this doc is committed).
- **Commit hash:** To be assigned by the merge commit. At the moment
  this paragraph was written, the working tree was uncommitted against
  `origin/main` (last `main` commit: `df9f0f6 docs: add default
location plan`); the Slice 1 work commit and the merge commit are
  produced together with this doc as the final approval step.
- **Approval status:**
  - Builder: complete.
  - Reviewer: **approved.** Original findings (effective-state edit
    validation, empty-string rejection) were fixed on the same branch;
    re-review approved the post-fix state.
  - Final user acceptance: granted in the merge step — the user
    issued the explicit "Approve and merge Slice 1" instruction.
- **Date:** 2026-05-05.

## 2. Scope

**Slice 1 scope (implemented):**

- Membership schema: replace `user_roles.default_ship_from_city_id`
  with `user_roles.default_location_id`. Replace the corresponding
  index.
- Membership repository / service: populate / forward
  `default_location_id` (with nested `destination_id` populate path)
  wherever a membership is loaded for response hydration.
- Account validation: accept `default_location_id` as optional MongoId
  on add / edit; explicitly reject the retired
  `default_ship_from_city_id` field name.
- Account service: replace `validateMemberDefaultShipFromCity` with
  `validateMemberDefaultLocation` (account ownership, active, has
  destination, destination active + city-type). Enforce
  required-for-logistics on both create and edit (effective post-edit
  state).
- Account controller: read `default_location_id` from the body on add /
  edit. Member list and `/accounts/context/current` return
  `default_location_id` plus a hydrated `default_location` object
  carrying its nested `destination`. The retired city fields are no
  longer emitted on these responses.
- Error keys: add six new `member_default_location_*` keys (validator
  - service paths). Map them in the accounts controller.
- Tests: rewrite the matching service and endpoint test files to the
  new contract; add coverage for the validator's empty-string
  rejection, the effective-state edit requirement, and the
  customer/operator exemption.

**Explicit non-goals (deferred):**

- Shipment-create derivation of `from_city_id`.
- Cleanup of the dead `shipment_member_default_ship_from_city_*` /
  `shipment_from_city_context_mismatch` mappings in
  `src/modules/shipments/shipments.controller.js`.
- Portal changes.
- Mobile changes.
- Pickup-location, driver dispatch, lifecycle / status, action button
  changes.
- Multi-location access, active-location picker, admin override.
- Any `from_location_id` on shipments. **Shipments still do not have a
  `from_location_id`.**

**Confirmed unchanged in Slice 1:**

No edits to `src/modules/shipments/**`, `shanoo-portal/**`, or
`shanoo-mobile/**`. No middleware, route, pickup-location, driver, or
lifecycle file was touched.

## 3. Summary

- Replaced `user_roles.default_ship_from_city_id` (ref `destinations`)
  with `user_roles.default_location_id` (ref `locations`); replaced the
  corresponding `{ account_id, … }` index. The active member document
  no longer carries the retired field.
- The membership repository populates `default_location_id` with a
  nested populate of `destination_id`, so every active membership
  loaded for response hydration arrives with the
  `location → destination` chain in one query.
- New service-layer helper `validateMemberDefaultLocation` enforces:
  account ownership, active location, destination present, destination
  active, destination type `city`. Returns the typed errors listed in
  §7.
- Logistics members are required to carry `default_location_id`; the
  edit path enforces the requirement against the _effective post-edit
  state_, not just explicit null. Customer and operator memberships
  are exempt.
- Member create / edit endpoints accept `default_location_id` only.
  `default_ship_from_city_id` on a request body is hard-rejected by the
  validator with `validation.member_default_location_id_forbidden`.
- Empty string is no longer treated as "absent" for
  `default_location_id`; `""` fails `isMongoId()` and surfaces
  `validation.member_default_location_id_invalid`.
- Member list responses (`GET /accounts/:accountId/members`,
  `GET /accounts/users`) and the account context
  (`GET /accounts/context/current`) emit `default_location_id` plus a
  hydrated `default_location` (with nested `destination`). The retired
  `default_ship_from_city_id` and `default_ship_from_city` fields are
  no longer on the wire.

**Final contract on the wire:**

```text
user_roles.default_location_id        -> location
default_location                       -> hydrated location object
default_location.destination           -> hydrated city destination
```

Shipments still do **not** have a `from_location_id`. Origin remains
city-level on shipments; the Slice 2 builder will derive
`from_city_id` from
`activeMembership.default_location_id.destination_id` (the populated
membership field, not the response alias — see the distinction in
§11 Slice 2).

## 4. Files Changed

| File                                              | Change                                                                                                                                                                                                                                                                                                                                                                                                                                                                  | Why it matters                                                                                                                                                                                 |
| ------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `src/modules/user_roles/user_roles.model.js`      | Replaced `default_ship_from_city_id` field (ref `destinations`) with `default_location_id` (ref `locations`); replaced index `{ account_id, default_ship_from_city_id }` with `{ account_id, default_location_id }`.                                                                                                                                                                                                                                                    | Persistence-level swap. The schema is the foundation that lets every other layer speak the location contract.                                                                                  |
| `src/modules/user_roles/user_roles.repository.js` | Added `DEFAULT_LOCATION_POPULATE` constant (path `default_location_id`, nested populate `destination_id`); applied to `findUserRolesByUserId` and `findUserRolesByAccountId`.                                                                                                                                                                                                                                                                                           | One Mongo query yields `membership → location → destination`, so account context, member list, and `req.activeMembership` all carry the chain without extra round-trips.                       |
| `src/modules/user_roles/user_roles.service.js`    | `createUserRole` forwards `default_location_id` (was `default_ship_from_city_id`).                                                                                                                                                                                                                                                                                                                                                                                      | Service signature aligned with the new contract; old field name no longer accepted internally.                                                                                                 |
| `src/modules/accounts/accounts.validation.js`     | Replaced the four `default_ship_from_city_id` validator rules with `default_location_id` rules using `optional({ nullable: true })` only (no `checkFalsy`). Added `rejectLegacyDefaultShipFromCity` rule that fires `validation.member_default_location_id_forbidden` when the retired field appears on the body.                                                                                                                                                       | Validator is the wire-shape gate. Empty-string rejection lives here; legacy field-name rejection is explicit (no silent rewrite).                                                              |
| `src/modules/accounts/accounts.service.js`        | Replaced `validateMemberDefaultShipFromCity` with `validateMemberDefaultLocation({ account_id })` covering all six rules in §6. Added `isLogisticsAccount(account)` helper. `addUserToAccount` rejects undefined / null `default_location_id` for logistics. `editAccountMember` computes the effective post-edit `default_location_id` (from body or existing membership) and rejects when the result is empty on a logistics account. Imported `locationsRepository`. | Single source of truth for the cross-field business rules. The effective-state check on edit is the fix that closes the "PATCH omits the field on a legacy logistics row with no default" gap. |
| `src/modules/accounts/accounts.controller.js`     | Added `toDefaultLocationRef` / `toDestinationRef` / `toDefaultLocationId` / `toMemberResponse` helpers and `mapMemberDefaultLocationError`. `addUserToAccount`, `addUserToCurrentAccount`, `editAccountMember`, `editCurrentAccountMember` read `default_location_id` and forward it to the service; the four create/edit handlers and the account-context handler emit only the new shape. `getAccountMembers` and `getCurrentAccountMembers` use `toMemberResponse`.  | The controller is the wire-emit boundary. The retired city fields are gone from every active response; new error keys are mapped here.                                                         |
| `src/utils/responseMessages.js`                   | Added English copy for the six new `member_default_location_*` keys. Pre-existing `shipment_member_default_ship_from_city_*` and `shipment_from_city_context_mismatch` strings retained because `shipments.controller.js` still references them (Slice 2 cleanup).                                                                                                                                                                                                      | Wire copy parity with messageKeys.shared.json.                                                                                                                                                 |
| `src/config/messageKeys.shared.json`              | Registered the six new keys under `validation.*`. Legacy ship-from-city keys retained (Slice 2).                                                                                                                                                                                                                                                                                                                                                                        | Shared key registry; clients map message_key → translation off this file.                                                                                                                      |
| `tests/accounts.service.test.js`                  | Replaced `default_ship_from_city_id` service tests with the full `validateMemberDefaultLocation` matrix; added logistics-required-on-create cases (undefined and explicit null), the edit-time effective-state cases (omit + null + omit-with-existing-value), the customer-account exemption, and the new operator-account exemption block.                                                                                                                            | Locks the new validator behavior, the required-for-logistics rule on both create and edit, and the exempt account types.                                                                       |
| `tests/accounts.endpoint-spec.test.js`            | Rewrote the membership fixture to a populated `default_location_id` shape; added member-list endpoint mock and tests; added validator-level rejection tests for the retired field name on create + edit; added empty-string rejection tests on `POST /accounts/users`, `POST /accounts/users` under operator override, `POST /accounts/:accountId/members`, and `PATCH /accounts/users/:userRoleId`; added 400-mapping coverage for each new service error.             | End-to-end proof that the wire contract is location-only and that the validator catches the new shape problems before they reach the service.                                                  |

The docs in `docs/architecture/default-location/` are handoff /
planning artifacts and may be untracked until the approval / merge
step. They are not implementation code.

## 5. Final Contract

### 5.1 Member create / edit request

Accepted field on `POST /accounts/users`,
`POST /accounts/:accountId/members`, `PATCH /accounts/users/:userRoleId`,
and `PATCH /accounts/:accountId/members/:userRoleId`:

```jsonc
{
  // ... other member fields ...
  "default_location_id": "<location-id>", // optional MongoId or null
}
```

Retired field — **rejected with 400
`validation.member_default_location_id_forbidden`** if present:

```jsonc
{
  "default_ship_from_city_id": "...", // ❌ no longer accepted
}
```

### 5.2 Member list response

`GET /accounts/:accountId/members` and `GET /accounts/users` return:

```jsonc
{
  "data": {
    "members": [
      {
        "user_role_id": "...",
        "role": "operations",
        "is_active": true,
        "default_location_id": "<location-id>",
        "default_location": {
          "id": "<location-id>",
          "name": "Damascus Hub",
          "name_ar": "...",
          "is_active": true,
          "destination_id": "<city-id>",
          "destination": {
            "id": "<city-id>",
            "name": "Damascus",
            "name_ar": "...",
            "type": "city",
            "is_active": true,
          },
        },
        "user": {
          /* ... */
        },
      },
    ],
  },
}
```

When the membership has no default location, `default_location_id` is
`null` and `default_location` is `null`.

### 5.3 Account context response

`GET /accounts/context/current`:

```jsonc
{
  "data": {
    "account": {
      /* ... */
    },
    "membership": {
      "membership_id": "...",
      "role": "admin",
      "default_location_id": "<location-id>",
      "default_location": {
        "id": "<location-id>",
        "name": "Damascus Hub",
        "name_ar": "...",
        "is_active": true,
        "destination_id": "<city-id>",
        "destination": {
          "id": "<city-id>",
          "name": "Damascus",
          "name_ar": "...",
          "type": "city",
          "is_active": true,
        },
      },
    },
    "capabilities": {
      /* ... */
    },
  },
}
```

### 5.4 Explicit absences

- `default_ship_from_city_id` is **not** present in any active account /
  member response.
- `default_ship_from_city` is **not** present in any active account /
  member response.
- Shipments do **not** have `from_location_id` on the schema, request,
  or response.

## 6. Validation Rules

In force after Slice 1:

- **Shape (validator-level):**
  - `default_location_id`, when supplied, must be a valid MongoId.
    Empty string fails as `validation.member_default_location_id_invalid`.
  - `default_ship_from_city_id` is hard-rejected by the validator with
    `validation.member_default_location_id_forbidden` regardless of
    value.
  - The validator uses `optional({ nullable: true })` only — no
    `checkFalsy: true`, so `""` and `0` are not skipped.

- **Required-vs-optional (service-level):**
  - **Logistics accounts:** `default_location_id` is required.
    - Create: undefined or null on the body throws
      `member_default_location_required`.
    - Edit: the _effective post-edit state_ must be set. If the body
      omits the field and the existing membership has no
      `default_location_id`, the edit is rejected. If the body
      explicitly sends `null`, the edit is also rejected.
  - **Customer accounts:** exempt. Field optional; explicit null is
    plumbed through to `createUserRole` if supplied.
  - **Operator accounts:** exempt. Same shape as customer.

- **Location validation
  (`validateMemberDefaultLocation(default_location_id, { account_id })`):**
  Skipped entirely when `default_location_id` is `undefined` or `null`.
  Otherwise enforces, in order:
  1. Location exists (else `member_default_location_invalid_or_inactive`).
  2. Location belongs to the membership account
     (else `member_default_location_account_mismatch`).
  3. Location is active
     (else `member_default_location_invalid_or_inactive`).
  4. Location has a `destination_id`
     (else `member_default_location_destination_invalid`).
  5. Destination exists, is active, and `type === 'city'`
     (else `member_default_location_destination_invalid`).

## 7. Error Keys

### 7.1 New keys added in Slice 1

Registered in `src/config/messageKeys.shared.json`
(`validation.*`) and `src/utils/responseMessages.js`:

| Key (camelCase / wire)                                                                               | Trigger                                                                                                                                    |
| ---------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| `memberDefaultLocationIdInvalid` / `validation.member_default_location_id_invalid`                   | Validator: `default_location_id` is supplied but is not a valid MongoId (includes empty string).                                           |
| `memberDefaultLocationIdForbidden` / `validation.member_default_location_id_forbidden`               | Validator: request body contains the retired `default_ship_from_city_id` field.                                                            |
| `memberDefaultLocationRequired` / `validation.member_default_location_required`                      | Service: logistics member create with no `default_location_id`, OR logistics edit whose effective post-edit state has no default location. |
| `memberDefaultLocationInvalidOrInactive` / `validation.member_default_location_invalid_or_inactive`  | Service: location id does not resolve (no row) or the location is inactive.                                                                |
| `memberDefaultLocationAccountMismatch` / `validation.member_default_location_account_mismatch`       | Service: location belongs to an account other than the membership account.                                                                 |
| `memberDefaultLocationDestinationInvalid` / `validation.member_default_location_destination_invalid` | Service: location has no `destination_id`, the destination is missing or inactive, or the destination is not type `city`.                  |

Mapped to wire `message_key` in
`src/modules/accounts/accounts.controller.js` via
`mapMemberDefaultLocationError(error)`.

### 7.2 Legacy keys intentionally retained (deferred to Slice 2)

These are still present in
`src/utils/responseMessages.js` and
`src/config/messageKeys.shared.json` because
`src/modules/shipments/shipments.controller.js:110-112` still maps
them (the _shipment_ controller, not the accounts module). The
shipments service does not currently throw these — they are
pre-wired but inert. Slice 2 will:

- Replace these mappings with location-named errors thrown by the new
  shipment-create derivation rule.
- Remove the corresponding entries from `messageKeys.shared.json` and
  `responseMessages.js`.

| Retained legacy key (wire)                                              | Defer reason                                                                                      |
| ----------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------- |
| `validation.shipment_member_default_ship_from_city_required`            | Mapped in shipments controller, not yet replaced.                                                 |
| `validation.shipment_member_default_ship_from_city_invalid_or_inactive` | Same.                                                                                             |
| `validation.shipment_from_city_context_mismatch`                        | Same — mismatch error for explicit `from_city_id` not matching member default; Slice 2 owns this. |

## 8. Tests Added/Updated

| Test file                              | Cases added / updated                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    | Purpose                                                                                                            |
| -------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------ |
| `tests/accounts.service.test.js`       | Replaced city-default service cases with the full `validateMemberDefaultLocation` matrix: valid active-account-owned location with active city; unknown id; cross-account; inactive location; missing destination; missing destination doc; inactive destination; non-city destination. Added required-for-logistics on create (undefined and explicit null). Added effective-state edit cases (omit on existing-null logistics → reject; explicit null → reject; omit on existing-set logistics → no-op). Added customer-account exemption block (omit and explicit null). Added new operator-account exemption block (omit and explicit null).                                                                                                                                                                                                                                                                                         | Service-validation matrix; required-for-logistics on both create and edit; exemption coverage.                     |
| `tests/accounts.endpoint-spec.test.js` | Updated the active-membership and member-list fixtures to the populated `default_location_id` shape. Added member-list endpoint tests for hydrated `default_location` shape on both `GET /accounts/:accountId/members` and `GET /accounts/users`, and a null-default case. Added account-context tests asserting hydrated `default_location` and the absence of the retired fields, plus a null-default case. Added validator-level rejection of `default_ship_from_city_id` on `POST /accounts/users`, `POST /accounts/:accountId/members`, and `PATCH /accounts/users/:userRoleId`. Added empty-string rejection on `POST /accounts/users` (default + operator override), `POST /accounts/:accountId/members`, and `PATCH /accounts/users/:userRoleId`. Added 400-mapping coverage for each of the four service error names (`member_default_location_required`, `_invalid_or_inactive`, `_account_mismatch`, `_destination_invalid`). | End-to-end request validation, response shape, retired-field rejection, empty-string rejection, error-key mapping. |

## 9. Verification Evidence

Commands run from `shanoo-api/` (after the fix pass that addressed the
reviewer findings):

| Command                                                        | Result                                                                                                                                                                                                                                                                                                                                                                                |
| -------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `npm test -- --runInBand tests/accounts.service.test.js`       | **PASS** — 26/26.                                                                                                                                                                                                                                                                                                                                                                     |
| `npm test -- --runInBand tests/accounts.endpoint-spec.test.js` | **PASS** — 75/75.                                                                                                                                                                                                                                                                                                                                                                     |
| `npm test -- --runInBand` (full suite)                         | **PASS** — 1413 passed, 8 skipped, 0 failed. (One earlier full-suite run produced a flaky `socket hang up` on `tests/shipments.assignment.endpoint-spec.test.js › POST /shipments/:id/assignments rejects unsupported body fields`. That test passed in isolation immediately and on the next full-suite run; not a Slice 1 regression — no shipment-assignment files were modified.) |
| `git diff --check`                                             | **PASS** — no whitespace issues.                                                                                                                                                                                                                                                                                                                                                      |

Grep checks (run from `shanoo-api/`):

```
$ rg -n 'default_ship_from_city_id|default_ship_from_city' src tests
```

Summary: every match falls into one of three intentional categories.

- `tests/accounts.endpoint-spec.test.js` — only `.not.toHaveProperty(...)`
  negative assertions and the rejection-path inputs that prove the
  retired field name is rejected. No active reads.
- `src/modules/accounts/accounts.validation.js:16-22` — the comment +
  `body('default_ship_from_city_id').not().exists()` rejection rule.
  Intentional; the rule's whole point is to mention the retired name
  it rejects.
- `src/modules/shipments/shipments.controller.js:110-112` plus the
  three matching entries in `responseMessages.js` and
  `messageKeys.shared.json` — the dead shipments-controller mappings
  explicitly **deferred to Slice 2**.

```
$ rg -n 'default_operating_location_id|legacy_default_ship_from_city_id|v2_default_location_id|v3_default_location_id|phase_default_location_id' src tests
```

No matches.

```
$ rg -n 'from_location_id' src tests
```

No matches. No `from_location_id` was introduced anywhere.

Schema / population evidence:

- `default_location_id` field + index: `src/modules/user_roles/user_roles.model.js`
  (field at the schema definition; index at the bottom — `userRolesSchema.index({ account_id: 1, default_location_id: 1 })`).
- Populate path: `src/modules/user_roles/user_roles.repository.js`,
  `DEFAULT_LOCATION_POPULATE` const at the top, applied in
  `findUserRolesByUserId` and `findUserRolesByAccountId`.
- Validator: `src/modules/accounts/accounts.service.js`,
  `validateMemberDefaultLocation`. Required-for-logistics enforced by
  `addUserToAccount` (create) and `editAccountMember` (edit).

## 10. Reviewer Findings And Fixes

Two findings were accepted from the reviewer pass and fixed on the
same branch. Both fixes have dedicated tests.

### 10.1 Effective-state required validation on logistics edit

- **What was wrong.** The original implementation rejected only
  `default_location_id === null` on the edit path. A PATCH that
  omitted the field entirely against an existing logistics membership
  whose `default_location_id` was already `null` (legacy row, or
  membership that pre-dated the requirement) silently passed the
  service-level required check.
- **What changed.** `editAccountMember` in
  `src/modules/accounts/accounts.service.js` now computes
  `effectiveLocationId = body-supplied value if defined, else
memberRole.default_location_id` and rejects when the result is
  empty on a logistics account. This catches both "explicit null" and
  "omitted on existing-null" cases.
- **What tests prove it.** `tests/accounts.service.test.js`:
  - `rejects logistics edit when existing membership has no default location and PATCH omits default_location_id` (the new case).
  - `rejects logistics edit when PATCH explicitly clears default_location_id with null` (preserves the prior rejection).
  - `allows logistics edit that omits default_location_id when the membership already has one (no-op for the field)` (confirms a benign omit when the existing state is already set).

### 10.2 Empty string treated as invalid, not absent

- **What was wrong.** The two create-route validators used
  `optional({ nullable: true, checkFalsy: true })`, which caused
  `default_location_id: ""` to be treated as if the field were
  absent. On a customer / operator context this would let `""` reach
  the service with the field "missing"; on a logistics context it
  would surface as `member_default_location_required` rather than the
  more specific shape error. This is a "hidden default" risk.
- **What changed.**
  `src/modules/accounts/accounts.validation.js` now uses
  `optional({ nullable: true })` (without `checkFalsy`) for all four
  `default_location_id` rules. Empty string is no longer skipped —
  it falls through to `isMongoId()` and fails as
  `validation.member_default_location_id_invalid` regardless of
  account type.
- **What tests prove it.** `tests/accounts.endpoint-spec.test.js`,
  inside `Member create — default_location_id forwarding`:
  - `POST /accounts/users rejects empty-string default_location_id as invalid (validator-level)`.
  - `POST /accounts/users on a non-logistics (operator) active context still rejects empty-string default_location_id` (operator override fixture).
  - `POST /accounts/:accountId/members on a logistics target rejects empty-string default_location_id as invalid`.
  - `PATCH /accounts/users/:userRoleId rejects empty-string default_location_id as invalid`.

### 10.3 Re-review verdict

**Re-review approved the post-fix state.** Both original findings
(§10.1, §10.2) were fixed on the same branch with dedicated tests,
the fix-pass verification path passed (focused tests, full suite,
grep checks, `git diff --check`), and final user acceptance was
granted at the Slice 1 merge / approval step.

## 11. Deferred Work

### Slice 2 — Backend shipment-create derivation

> **Field-name distinction (read first).** Slice 2 must consume the
> _populated membership field_ on the request — the path is
> `activeMembership.default_location_id` and, with the populate
> applied by `user_roles.repository.js`, its nested `destination_id`.
> The wire-response alias `default_location` (with nested
> `destination`) is the shape returned to clients in member-list and
> account-context responses; do **not** make the backend service depend
> on that response alias. The Slice 1 final contract in §5 documents
> the response shape; this section documents the persistence /
> populated shape the Slice 2 service should read.

- Make `from_city_id` optional on `POST /shipments`.
- In the shipment service, when `from_city_id` is omitted, derive
  `String(activeMembership.default_location_id.destination_id)`. When
  supplied, reject mismatch.
- Throw new typed errors (location-named): default-location-required,
  default-location-invalid, mismatch.
- Plumb `activeMembership` into the service signature (controller
  already passes `membership`; service accepts only `created_by` +
  `account` today).
- **Cleanup of the deferred wires (paired with the throw site):**
  remove `src/modules/shipments/shipments.controller.js:110-112`
  mappings for `shipment_member_default_ship_from_city_required`,
  `shipment_member_default_ship_from_city_invalid_or_inactive`, and
  `shipment_from_city_context_mismatch`. Drop the matching entries
  from `messageKeys.shared.json` and `responseMessages.js`.

### Slice 3 — Portal default location

- `account-context.tsx`: parse `data.membership.default_location` (and
  `default_location.destination_id`); drop the legacy top-level
  fallback branch and its tests.
- `account-details/types.ts`, `MemberFormModal.tsx`,
  `AccountDetailsView.tsx`, `UsersView.tsx`: switch to
  `default_location_id` / `default_location`. Member form picks a
  _location_ via `GET /locations` (account-scoped, active).
- `CreateShipmentDialog.tsx`: drop the from-city derivation and the
  single-active-location fallback; the backend (Slice 2) owns
  derivation. Either omit `from_city_id` from POSTs or read
  `default_location.destination.id` for display only.
- i18n: rename `accounts_ui.default_ship_from_city_*` →
  `accounts_ui.default_location_*` with "Default Location" copy.

### Slice 4 — Mobile default location

- `accountContext.ts`: type the new shape.
- `AccountScreen.tsx`: render the location, not the city.
- `capabilitySelectors.ts`: rename `showDefaultShipFromCity` →
  `showDefaultLocation`.
- `createShipment.api.ts`: rename the contract-status reason to
  `default_location_missing`. Stop including `from_city_id` in the
  POST.
- `CreateShipmentScreen.tsx`: read `default_location` from context for
  display only; drop `defaultShipFromCityId` state and submission.
- i18n: rename labels and submit-blocked copy; replace error-key copy
  with the new wire keys.

### Slice 5 — Final retirement

- Confirm grep returns zero active references to
  `default_ship_from_city_id`, `default_ship_from_city`,
  `shipment_member_default_ship_from_city_*`, and
  `shipment_from_city_context_mismatch` outside docs.
- Drop any leftover defensive branches.
- Remove any stray index that survived.

## 12. Safety Checklist

- [x] **No compatibility shim.** `default_ship_from_city_id` is
      rejected at the validator boundary; nothing rewrites it to
      `default_location_id`.
- [x] **No dual-field active contract.** Active responses
      (`/accounts/context/current`, member list) emit only the location
      fields. Tests assert the absence of the retired fields.
- [x] **No fallback from the old city default.** No code path consults
      `default_ship_from_city_id` after Slice 1.
- [x] **No `from_location_id`.** Grep confirms zero matches anywhere
      in `src` and `tests`.
- [x] **No portal/mobile changes.** Working tree shows zero edits
      outside `shanoo-api/src/**` and `shanoo-api/tests/**`.
- [x] **No shipment-create behavior changes.**
      `src/modules/shipments/**` is byte-identical to `origin/main`.
      Shipment validation, service, and label-generation paths all
      untouched.
- [x] **No unrelated refactors.** Only the files listed in §4 were
      modified. No drive-by formatting, rename, or restructuring.
- [x] **Tests passed.** Focused suites and full backend suite green
      (with the one flaky `socket hang up` documented in §9 that is
      unrelated to Slice 1 files and self-resolves on rerun).
- [x] **Reviewer approved.** Original reviewer findings (effective-
      state edit validation, empty-string rejection) were fixed on the
      same branch; re-review approved the post-fix state. Final user
      acceptance was given in the merge step.
