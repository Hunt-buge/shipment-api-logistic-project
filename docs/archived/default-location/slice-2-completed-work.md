> **Historical note — superseded.** This default-location planning / slice document has been folded into active architecture docs. Current code-backed truth lives in [`capability-model.md`](../../architecture/capability-model.md) for account-context membership shape, [`shipment-lifecycle-architecture.md`](../../architecture/shipment-lifecycle-architecture.md) for shipment-create origin derivation, and [`master-data-phase1.md`](../../architecture/master-data-phase1.md) for location/destination data meaning. Code and tests remain authoritative.
> Do not treat this archived document as current implementation truth.

# Slice 2 Completed Work

Handoff document for the Default Location clean-break plan, Slice 2
(backend shipment-create derivation). Read this before starting Slice 3
or Slice 4 — it captures the _current_ shipment-create contract, the
service-layer rules now in force, and the deferred-vs-completed split
so client-side builders do not reintroduce client-side `from_city_id`
derivation or accidentally consume the response alias as if it were
the persisted membership field.

## 1. Status

- **Branch:** `feature/default-location-slice-2`.
- **Base:** `origin/main` includes
  `64c5087 docs: add default location slice 2 prompt` (which itself
  builds on `bf355aa Merge branch 'feature/default-location-slice-1'`
  and `acb6055 feat(accounts): use default location for memberships`).
- **Commit hash:** Not committed yet. The Slice 2 changes live as
  uncommitted edits on `feature/default-location-slice-2`; the merge
  commit will be assigned when the user issues the approval/merge
  step.
- **Approval status:**
  - Builder: complete.
  - Reviewer: **approved.** Three preliminary reviewer blockers were
    raised and fixed on the same branch:
    1. Raw `ObjectId` fallback for `default_location_id` and the
       nested `destination_id` (a Mongoose ObjectId is itself an
       object that exposes an `_id`-like surface; the prior populated
       check `typeof === 'object' && _id` would misclassify it).
    2. Service-layer `from_city_id: ""` was being collapsed to "not
       supplied" and silently triggered membership-default
       derivation. Fixed: `""` throws `from_city_id_invalid` before
       the omitted-vs-supplied branch, on every origin path.
    3. Production comments in `shipments.{validation,controller,
service}.js` referenced "Slice 2 of the Default Location
       plan." Replaced with timeless rule-based wording.
- **Date:** 2026-05-05.

## 2. Scope

**Slice 2 scope (implemented):**

- Backend shipment-create derivation only: validation, service, and
  controller error mapping for `POST /shipments`.
- `from_city_id` is optional at the request validator boundary
  (MongoId when supplied; empty string still rejected).
- Logistics-origin shipment-create derives `from_city_id` from
  `activeMembership.default_location_id.destination_id` when omitted
  and rejects mismatched explicit values.
- Customer-origin shipment-create is explicitly exempt from the
  membership-default rule and requires `from_city_id` directly.
- Removed the three retired ship-from-city wire keys and their dead
  controller mappings now that the shipment service throws the new
  location-named error vocabulary.
- Updated the existing logistics shipment-create tests to pass a
  populated membership and added focused coverage for the new
  derive/match/required/invalid behavior, the raw-id and ObjectId
  fallbacks, the empty-string rule on every layer, and a regression
  block proving the retired wire keys are no longer produced.

**Explicit non-goals (deferred):**

- Portal changes (Slice 3).
- Mobile changes (Slice 4).
- Account / member API changes — the only Slice 2 contact point with
  Slice 1's account contract is the populated membership shape used
  in test fixtures.
- Any shipment `from_location_id` or other shipment-level
  origin-location field.
- Pickup-location action changes, driver dispatch rewrite, lifecycle
  / status changes, action-button rewrite.
- Multi-location access, active-location picker, admin override.
- Final all-repo retirement of the retired field/error names outside
  active shipment-create paths (Slice 5).

**Confirmed unchanged in Slice 2:**

No edits to `shanoo-portal/**`, `shanoo-mobile/**`,
`src/modules/accounts/**` (Slice 1 territory),
`src/modules/user_roles/**`, `src/modules/locations/**`,
`src/modules/destinations/**`, middleware, or any
`src/modules/shipments/**` file outside the three Slice 2 production
files. No `from_location_id`, `origin_location_id`,
`allowed_location_ids`, or `active_location_id` introduced. No
shipment lifecycle / status / action / dispatch / label-generation
behavior changed.

## 3. Summary

- `POST /shipments` accepts requests that omit `from_city_id`. The
  validator no longer requires it shape-wise; it must be a valid
  MongoId only when supplied. Empty string remains invalid.
- For logistics-origin shipments, the service derives `from_city_id`
  from `activeMembership.default_location_id.destination_id` when
  omitted. When supplied, it must match the same destination id;
  mismatch rejects with
  `shipment_from_city_id_member_default_location_mismatch`.
- Missing membership / default location, cross-account location,
  inactive location, or missing / inactive / non-city destination all
  reject with the corresponding location-named error
  (`member_default_location_required`, `_invalid_or_inactive`,
  `_account_mismatch`, `_destination_invalid`).
- For customer-origin shipments, the service does not consult any
  membership default location. `from_city_id` is required directly
  (else `shipment_from_city_id_required`); empty string is invalid
  (`from_city_id_invalid`).
- `from_city_id: ""` is invalid at _both_ the route validator
  (`validation.from_city_id_invalid`) and the service layer
  (`from_city_id_invalid` → mapped to the same wire key).
- The default-location resolver tolerates either populated
  documents or raw ids (string / Mongoose `ObjectId`) on both
  `membership.default_location_id` and `location.destination_id`,
  loading from `locationsRepository` / `destinationsRepository` only
  when the value is raw.
- The three retired ship-from-city wire keys
  (`shipment_member_default_ship_from_city_required`,
  `shipment_member_default_ship_from_city_invalid_or_inactive`,
  `shipment_from_city_context_mismatch`) and their controller
  mappings are removed from active shipment-create behavior; the
  shipment remains city-level (no `from_location_id`).

**Important distinction (read this before Slice 3 / 4):**

```text
Backend service reads:    activeMembership.default_location_id.destination_id
Client response alias is: default_location.destination
```

The persisted membership field is `default_location_id`. The
account-context / member-list response hydrates a `default_location`
alias (with nested `destination`) for clients. **The backend
shipment service must not depend on the response alias.** Slice 3
and Slice 4 builders will see both shapes; the wire-response
section in §5 of the Slice 1 doc describes the response, and §5 of
this doc describes the request behavior.

## 4. Files Changed

| File                                                     | Change                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       | Why it matters                                                                                                                                                                             |
| -------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `src/modules/shipments/shipments.validation.js`          | `body('from_city_id')` is now `.optional({ nullable: true }).isMongoId()` (no `checkFalsy`). Empty string still falls through to `isMongoId()` and surfaces `validation.from_city_id_invalid`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               | The shape gate. Lets the service own derivation; keeps `""` invalid at the boundary so a malformed client never derives by accident.                                                       |
| `src/modules/shipments/shipments.service.js`             | Added `isRawObjectIdLike(value)` helper and `resolveActiveMemberDefaultLocationDestinationId({ membership, account })`. `resolveCreateShipmentContext` is now `async` and accepts `{ account, membership }`; logistics-origin path derives or match-checks against the active member default location, customer-origin path explicitly requires direct `from_city_id`. Empty-string `from_city_id` throws `from_city_id_invalid` before the omitted-vs-supplied branch. `createShipment` plumbs `membership` through and `await`s the new async resolver.                                                                                                                                                                                                                                    | Single source of truth for the cross-field rule. The new resolver mirrors the Slice 1 `validateMemberDefaultLocation` checks against the _populated membership_, not the response alias.   |
| `src/modules/shipments/shipments.controller.js`          | `mapCreateErrors` drops the three retired ship-from-city mappings. Adds the six new location-named mappings (`member_default_location_required`, `_invalid_or_inactive`, `_account_mismatch`, `_destination_invalid`, `shipment_from_city_id_required`, `shipment_from_city_id_member_default_location_mismatch`) plus the `from_city_id_invalid` mapping that pins direct-service-caller `""` behavior to the same wire key the route validator emits.                                                                                                                                                                                                                                                                                                                                      | The wire-emit boundary speaks the new vocabulary; the retired keys are no longer producible from active shipment-create code.                                                              |
| `src/utils/responseMessages.js`                          | Removed the three retired English strings (`validation.shipment_member_default_ship_from_city_required`, `_invalid_or_inactive`, `validation.shipment_from_city_context_mismatch`). Added `validation.shipment_from_city_id_required` and `validation.shipment_from_city_id_member_default_location_mismatch`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                               | Wire copy parity with `messageKeys.shared.json`.                                                                                                                                           |
| `src/config/messageKeys.shared.json`                     | Removed `shipmentMemberDefaultShipFromCityRequired`, `shipmentMemberDefaultShipFromCityInvalidOrInactive`, `shipmentFromCityContextMismatch`. Added `shipmentFromCityIdRequired` and `shipmentFromCityIdMemberDefaultLocationMismatch`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      | Shared key registry; clients map `message_key` → translation off this file.                                                                                                                |
| `tests/shipments.create.routing.service.test.js`         | Added `LOGISTICS_LOCATION_ID`, `buildLogisticsMembership(...)` fixture, and a `locationsRepository` import. Threaded `membership: buildLogisticsMembership()` through every existing logistics-origin `createShipment(...)` call (10 sites). Added two describe blocks: "Slice 2 default-location derive/match" (derive when omitted, match when explicit, mismatch reject, missing membership / no default reject, inactive location, cross-account, missing / inactive / non-city destination, raw-string fallback, raw-ObjectId fallback for `default_location_id`, raw-ObjectId fallback for `destination_id`, `""` rejects before derivation) and "Slice 2 customer-origin exemption" (omitted rejects as required, `""` rejects as invalid, no membership consult on customer origin). | Locks the new derive/match contract, the empty-string rule at the service layer, and the populated-vs-raw membership shape handling.                                                       |
| `tests/shipments.create.pickup-location.service.test.js` | Added `LOGISTICS_DEFAULT_LOCATION_ID` constant and a local `buildLogisticsMembership()` fixture; threaded it into the single logistics-context test so the populated membership matches the explicit `from_city_id` carried by `basePayload`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                | Existing pickup-location regression coverage continues to pass under the new derive-or-match rule without any pickup-location behavior change.                                             |
| `tests/shipments.create.endpoint-spec.test.js`           | Added `Slice 2 from_city_id contract` describe block: validator allows omitted `from_city_id`, validator rejects `""` with `validation.from_city_id_invalid`, each new service error round-trips to the expected wire key, and a regression matrix proving the three retired ship-from-city service-error names no longer map to a wire key (they fall through to `validation.shipment_operation_failed`).                                                                                                                                                                                                                                                                                                                                                                                   | End-to-end proof that the wire contract is location-only on shipment-create and that direct service callers and route-validator failures surface the same `from_city_id_invalid` wire key. |

## 5. Final Contract

### 5.1 Shipment create request

`POST /shipments` accepts the same payload it always did, with one
shape change:

- `from_city_id` is **optional** for logistics-origin creates.
- `from_city_id` is **required** for customer-origin creates.
- When supplied, `from_city_id` must be a valid MongoId.
- `from_city_id: ""` is invalid at every layer (validator, service,
  controller mapping). Empty string is _not_ the same as omitted.

The service receives the active membership via `req.activeMembership`
(populated by `requireAccountContext` middleware via Slice 1's
`DEFAULT_LOCATION_POPULATE`), and the controller passes it to
`shipmentsService.createShipment(payload, { created_by, account,
membership })`.

### 5.2 Logistics-origin create

| Client sends                                                             | Service behavior                                                                                                                                                   |
| ------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `from_city_id` omitted                                                   | Derive `from_city_id` from `activeMembership.default_location_id.destination_id`. Continue with the existing `validateCity` + routing checks using the derived id. |
| `from_city_id` matches the active member default location destination    | Accept; persist the supplied id. Routing checks continue.                                                                                                          |
| `from_city_id` does not match                                            | Reject `shipment_from_city_id_member_default_location_mismatch` (wire key `validation.shipment_from_city_id_member_default_location_mismatch`).                    |
| Active membership has no `default_location_id` (or no membership at all) | Reject `member_default_location_required`.                                                                                                                         |
| Default location belongs to a different account                          | Reject `member_default_location_account_mismatch`.                                                                                                                 |
| Default location is inactive, or not found                               | Reject `member_default_location_invalid_or_inactive`.                                                                                                              |
| Default location's destination is missing, inactive, or not city-type    | Reject `member_default_location_destination_invalid`.                                                                                                              |

### 5.3 Customer-origin create

The customer-origin path is **explicitly exempt** from the membership
default-location rule. Customer memberships do not carry
`default_location_id` (Slice 1), so there is no membership authority
to derive from.

| Client sends           | Service behavior                                                                                                                                           |
| ---------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `from_city_id` omitted | Reject `shipment_from_city_id_required` (wire key `validation.shipment_from_city_id_required`).                                                            |
| `from_city_id: ""`     | Reject `from_city_id_invalid` → wire key `validation.from_city_id_invalid`.                                                                                |
| Valid `from_city_id`   | Accept; persist the supplied id. The customer-origin routing rules (`shipment_routing_required`, `partner_id` / `route_chain` interactions) run unchanged. |

This exemption is intentional — not a fallback. The shipment service
does not call the membership default-location resolver for
customer-origin contexts.

### 5.4 Explicit absences

- `shipment.from_city_id` remains the shipment origin field on the
  schema, request, and response.
- No `shipment.from_location_id`.
- No `origin_location_id`.
- No `active_location_id`.
- No `allowed_location_ids`.
- No active shipment-create code path reads or writes
  `default_ship_from_city_id`.
- The retired wire keys
  (`validation.shipment_member_default_ship_from_city_required`,
  `_invalid_or_inactive`,
  `validation.shipment_from_city_context_mismatch`) are no longer
  registered, mapped, or produced.

## 6. Validation And Service Rules

**Validator** (`src/modules/shipments/shipments.validation.js`):

- `body('from_city_id').optional({ nullable: true }).isMongoId()`.
- No `checkFalsy: true`. Empty string is therefore not skipped — it
  falls through to `isMongoId()` and emits the existing
  `validation.from_city_id_invalid` key.

**Service** (`src/modules/shipments/shipments.service.js`,
`resolveCreateShipmentContext`):

- `payload.from_city_id` of `undefined` or `null` is treated as
  omitted (allowing derivation in logistics-origin and triggering
  `shipment_from_city_id_required` in customer-origin).
- `payload.from_city_id === ''` throws `from_city_id_invalid`
  _before_ the omitted-vs-supplied branch, regardless of origin
  path. The throw site is the very top of `resolveCreateShipmentContext`
  so the resolver is never called with `""`.
- Logistics-origin: derives or match-checks against
  `activeMembership.default_location_id.destination_id`.
- Customer-origin: requires explicit non-empty `from_city_id`; never
  consults membership.

**Default-location resolver**
(`resolveActiveMemberDefaultLocationDestinationId`):

| Step                                                                                       | Outcome                                                                                                            |
| ------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------ |
| Membership absent or `default_location_id` missing                                         | Throw `member_default_location_required`.                                                                          |
| `default_location_id` is a string or Mongoose `ObjectId` (`isRawObjectIdLike(value)` true) | Load via `locationsRepository.findById(String(...))`. Missing row → `member_default_location_invalid_or_inactive`. |
| `default_location_id` is a populated location document                                     | Use directly.                                                                                                      |
| `location.account_id` (raw or populated) does not match `account._id`                      | Throw `member_default_location_account_mismatch`.                                                                  |
| `location.is_active !== true`                                                              | Throw `member_default_location_invalid_or_inactive`.                                                               |
| `location.destination_id` missing                                                          | Throw `member_default_location_destination_invalid`.                                                               |
| `location.destination_id` is a string or Mongoose `ObjectId`                               | Load via `destinationsRepository.findById(String(...))`.                                                           |
| Destination missing, inactive, or `type !== 'city'`                                        | Throw `member_default_location_destination_invalid`.                                                               |
| Otherwise                                                                                  | Return `String(destination._id)`.                                                                                  |

The `isRawObjectIdLike(value)` helper recognizes:

- `typeof value === 'string'` → raw id.
- `value instanceof mongoose.Types.ObjectId` → raw id.
- `value._bsontype === 'ObjectId' || 'ObjectID'` → raw id (covers
  bson-driver shapes).
- Anything else that is a non-null object → populated document.

## 7. Error Keys

### 7.1 New / active keys (Slice 2)

Mapped in `src/modules/shipments/shipments.controller.js`
`mapCreateErrors`:

| Service error name                                       | Wire `message_key`                                                  | Trigger                                                                                                                                                                                          |
| -------------------------------------------------------- | ------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `member_default_location_required`                       | `validation.member_default_location_required`                       | Logistics-origin create with no membership / no `default_location_id`.                                                                                                                           |
| `member_default_location_invalid_or_inactive`            | `validation.member_default_location_invalid_or_inactive`            | Resolver could not load the location, or the location is inactive.                                                                                                                               |
| `member_default_location_account_mismatch`               | `validation.member_default_location_account_mismatch`               | Default location's `account_id` ≠ active account `_id`.                                                                                                                                          |
| `member_default_location_destination_invalid`            | `validation.member_default_location_destination_invalid`            | Default location's destination missing / inactive / not city-type.                                                                                                                               |
| `shipment_from_city_id_required`                         | `validation.shipment_from_city_id_required`                         | Customer-origin create with `from_city_id` omitted.                                                                                                                                              |
| `shipment_from_city_id_member_default_location_mismatch` | `validation.shipment_from_city_id_member_default_location_mismatch` | Logistics-origin create with explicit `from_city_id` ≠ derived destination id.                                                                                                                   |
| `from_city_id_invalid`                                   | `validation.from_city_id_invalid`                                   | Service-layer fallback for `from_city_id: ""` from a direct caller. Mapped to the same wire key the route validator emits, so endpoint and direct-service callers surface the same key for `""`. |

### 7.2 Retired shipment-create keys

These are **no longer active** shipment-create mappings or wire
strings:

- `shipment_member_default_ship_from_city_required`
- `shipment_member_default_ship_from_city_invalid_or_inactive`
- `shipment_from_city_context_mismatch`

They are not registered in `messageKeys.shared.json`, not present in
`responseMessages.js`, and not in the `mapCreateErrors` table. The
remaining grep matches in `tests/shipments.create.endpoint-spec.test.js`
are negative regression assertions proving the controller falls
through to `validation.shipment_operation_failed` if some future
caller throws those names.

## 8. Tests Added / Updated

| Test file                                                | Cases added / updated                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             | Purpose                                                                                                                                                                   |
| -------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `tests/shipments.create.routing.service.test.js`         | "Slice 2 default-location derive/match" describe block: derive when omitted; explicit match accepts; explicit mismatch rejects (`shipment_from_city_id_member_default_location_mismatch`); membership absent on logistics rejects (`member_default_location_required`); membership has no `default_location_id` rejects; inactive location rejects (`member_default_location_invalid_or_inactive`); cross-account location rejects (`member_default_location_account_mismatch`); location with no destination rejects (`member_default_location_destination_invalid`); destination inactive rejects; non-city destination rejects; raw-string `default_location_id` falls back through `locationsRepository.findById`; raw Mongoose `ObjectId` `default_location_id` falls back identically; raw `ObjectId` populated-location `destination_id` falls back through `destinationsRepository.findById`; logistics `from_city_id: ""` rejects with `from_city_id_invalid` and never enters the resolver. "Slice 2 customer-origin exemption" describe block: omitted `from_city_id` rejects with `shipment_from_city_id_required`; `""` rejects with `from_city_id_invalid`; no membership consult on customer origin. Plus 10 logistics-origin call sites updated to pass `membership: buildLogisticsMembership()`. | Service-layer derive/match rules, populated-vs-raw membership shapes, ObjectId fallback robustness, customer-origin exemption, and the empty-string-is-invalid invariant. |
| `tests/shipments.create.pickup-location.service.test.js` | Added `buildLogisticsMembership()` fixture and threaded it into the single logistics-context pickup test.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         | Confirms the existing pickup-location flow continues to pass when the new derive-or-match rule runs first in the create context.                                          |
| `tests/shipments.create.endpoint-spec.test.js`           | "Slice 2 from_city_id contract" describe block: validator allows omitted `from_city_id`; validator rejects `""` with `validation.from_city_id_invalid`; service-error mapping matrix covering all six new location-named keys plus the `from_city_id_invalid` direct-caller key; regression matrix proving the three retired service-error names no longer map to wire keys (fall through to `validation.shipment_operation_failed`).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             | End-to-end wire-contract proof: the route validator and the controller mapping speak only the new vocabulary; the retired keys cannot be produced.                        |

## 9. Verification Evidence

Commands run from `shanoo-api/` after the reviewer-fix pass:

| Command                                                                                                                                                                                                          | Result                                                                                                                                                                                                                                                                                                                                                                                                 |
| ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `npm test -- --runInBand tests/shipments.create.endpoint-spec.test.js`                                                                                                                                           | **PASS** — 29/29                                                                                                                                                                                                                                                                                                                                                                                       |
| `npm test -- --runInBand tests/shipments.create.routing.service.test.js`                                                                                                                                         | **PASS** — 46/46                                                                                                                                                                                                                                                                                                                                                                                       |
| `npm test -- --runInBand tests/shipments.create.pickup-location.service.test.js tests/shipments.create.contacts-integration.service.test.js tests/accounts.service.test.js tests/accounts.endpoint-spec.test.js` | **PASS** — 135/135                                                                                                                                                                                                                                                                                                                                                                                     |
| `npm test -- --runInBand` (full suite)                                                                                                                                                                           | **PASS** — 1442 passed, 8 skipped, 0 failed. (One earlier full-suite run produced a flaky `socket hang up` on `tests/shipments.assignment.endpoint-spec.test.js › POST /shipments/:id/assignments rejects unsupported body fields`. That suite passed in isolation immediately and on the next full-suite run; the file is not part of Slice 2 changes — see also Slice 1's record of the same flake.) |
| `git diff --check`                                                                                                                                                                                               | **PASS** — no whitespace issues                                                                                                                                                                                                                                                                                                                                                                        |

### Greps

```
$ rg -n 'default_ship_from_city_id|default_ship_from_city|shipment_member_default_ship_from_city|shipment_from_city_context_mismatch' src tests
```

Expected matches (and only these):

- `tests/accounts.endpoint-spec.test.js` — Slice 1 `.not.toHaveProperty(...)` negative assertions and retired-field rejection inputs.
- `tests/shipments.create.endpoint-spec.test.js` — Slice 2 regression block asserting the three retired _service-error names_ do not map to wire keys.
- `src/modules/accounts/accounts.validation.js:16-19` — Slice 1 validator rejection rule + the comment that names the retired field it rejects.
- `src/utils/responseMessages.js:200` — wire copy for `validation.member_default_location_id_forbidden` mentioning the retired field name in the human-readable reason.
- **Zero** active references in `src/modules/shipments/**`, `messageKeys.shared.json`, or anywhere else in production shipment-create code.

```
$ rg -n 'default_operating_location_id|legacy_default_ship_from_city_id|v2_default_location_id|v3_default_location_id|phase_default_location_id' src tests
```

No matches.

```
$ rg -n 'from_location_id|origin_location_id|allowed_location_ids|active_location_id' src tests
```

No matches. No shipment origin-location field, no allowed-locations
list, no active-location selector field anywhere in `src/` or `tests/`.

```
$ rg -n 'Slice 2 of the Default Location plan|Default Location plan, Slice 2|Slice 2' src/modules/shipments
```

No matches in `src/modules/shipments/**`. Production shipment source
no longer carries Slice 2 implementation-history wording. (Test
files retain their `Slice 2` describe-block headers; those describe
the test suite's purpose, not production rules.)

## 10. Reviewer Findings And Fixes

### 10.1 Raw `ObjectId` fallback for `default_location_id` / `destination_id`

- **Original risk.** `resolveActiveMemberDefaultLocationDestinationId` decided whether a value was populated by `typeof value === 'object' && value._id`. Mongoose `ObjectId` is a non-null object that exposes an `_id`-like surface, so an unpopulated ObjectId would be misclassified as a populated document and skip the repository load. The downstream `account_id` / `is_active` / `destination_id` checks would then run on the ObjectId itself and silently misfire.
- **Final fix.** Added `isRawObjectIdLike(value)` to recognize strings, Mongoose `ObjectId` instances, and `_bsontype === 'ObjectId' | 'ObjectID'`. The resolver now branches on `isRawObjectIdLike(...)` for both `default_location_id` and `location.destination_id`, loading from the appropriate repository when the value is raw and using the populated document directly otherwise. The `location.account_id` normalization uses the same helper to handle populated-account-doc, ObjectId, and string shapes.
- **Tests proving it.** In `tests/shipments.create.routing.service.test.js`:
  - `falls back to repository lookup when membership.default_location_id is a Mongoose ObjectId (not populated)`.
  - `falls back to destinations repository when populated location.destination_id is a Mongoose ObjectId`.
  - `falls back to repository lookup when membership.default_location_id is a raw id (not populated)` (string case, retained from the first pass).

### 10.2 Empty string service-layer rejection

- **Original risk.** `resolveCreateShipmentContext` collapsed `payload.from_city_id === ''` to `null`, so a logistics direct-service caller passing `""` would silently trigger the membership-default derivation, and a customer caller would surface `shipment_from_city_id_required` rather than the correct invalid-shape error.
- **Final fix.** `resolveCreateShipmentContext` now throws `from_city_id_invalid` immediately when `payload.from_city_id === ''`, before the omitted-vs-supplied collapse and before any origin branching. The throw is mapped in `shipments.controller.mapCreateErrors` to `validation.from_city_id_invalid` — the same wire key the route validator already emits — so endpoint, direct-service, validator-bypass, and route-validator paths all surface a single, identical key for `""`.
- **Tests proving it.** In `tests/shipments.create.routing.service.test.js`:
  - `rejects logistics create with from_city_id: "" without attempting derivation` (asserts `locationsRepository.findById` was _not_ called).
  - `rejects a customer-origin create with from_city_id: "" as invalid (not as required)`.
  - `tests/shipments.create.endpoint-spec.test.js` `validator rejects from_city_id: "" with validation.from_city_id_invalid (no checkFalsy)` (route validator path, retained).
  - `tests/shipments.create.endpoint-spec.test.js` controller-mapping matrix includes `['from_city_id_invalid', 'validation.from_city_id_invalid']`.

### 10.3 Production comments cleanup

- **Original risk.** Production comments described the change as "Slice 2 of the Default Location plan." That ages the code and conflates rollout history with rule documentation.
- **Final fix.** Replaced every "Slice 2" / "Default Location plan" reference in `src/modules/shipments/shipments.{validation,controller,service}.js` with timeless wording that describes the rule (what is allowed, what is rejected, why) rather than the slice. Test files retain their `Slice 2` describe-block headers as that wording labels the test suite's coverage scope, not production behavior.

### 10.4 Re-review verdict

**Reviewer approved Slice 2 after these fixes.** No backend Slice 2
blockers remain. Merge / approval is deferred until the user issues
that step.

## 11. Deferred Work

### Slice 3 — Portal default location

- `src/lib/account-context/account-context.tsx`: parse
  `data.membership.default_location` (and its nested `destination`)
  per the Slice 1 wire contract; drop the legacy top-level fallback
  branch and its tests.
- `src/features/accounts/components/account-details/types.ts`,
  `MemberFormModal.tsx`, `AccountDetailsView.tsx`,
  `UsersView.tsx`: switch to `default_location_id` / `default_location`.
  Member form picks a _location_ via account-scoped `GET /locations`.
- `src/features/shipments/components/CreateShipmentDialog.tsx`: drop
  the client-side `from_city_id` derivation and the
  single-active-location fallback. For logistics-origin creates, omit
  `from_city_id` from the POST and let the backend derive it. If the
  portal supports customer-origin shipment creation, keep an explicit
  `from_city_id` path because the backend rejects customer-origin
  omission with `validation.shipment_from_city_id_required`. Read
  `default_location.destination.id` only for _display_ in logistics
  flows if the surface needs it.
- i18n: rename `accounts_ui.default_ship_from_city_*` →
  `accounts_ui.default_location_*` with "Default Location" copy.

### Slice 4 — Mobile default location

- `src/features/accounts/api/accountContext.ts`: type the new shape.
- `src/features/shell/screens/AccountScreen.tsx`: render the
  location, not the city.
- `src/features/accounts/lib/capabilitySelectors.ts`: rename
  `showDefaultShipFromCity` → `showDefaultLocation`.
- `src/features/shipments/create/lib/createShipment.api.ts`: rename
  the contract-status reason to `default_location_missing`. Stop
  including `from_city_id` in the POST when the active context is
  logistics (let the backend derive); customer-origin UX may still
  need an explicit city if mobile ever supports customer create.
- `src/features/shipments/create/screens/CreateShipmentScreen.tsx`:
  read `default_location` from context for display only; drop
  `defaultShipFromCityId` state and submission.
- i18n: rename labels and submit-blocked copy; replace error-key
  copy with the new wire keys
  (`validation.member_default_location_*`,
  `validation.shipment_from_city_id_required`,
  `validation.shipment_from_city_id_member_default_location_mismatch`).

### Slice 5 — Final retirement

- Grep all three repos (`shanoo-api`, `shanoo-portal`,
  `shanoo-mobile`) for retired field / error names outside
  `docs/architecture/default-location/**` and the `tests/**`
  negative-assertion blocks.
- Remove any leftover defensive branches in client code.
- Confirm no stray indexes, no doc drift, no untouched
  ship-from-city fixtures in tests.

## 12. Safety Checklist

- [x] **No compatibility shim.** `default_ship_from_city_id` is rejected at the membership validator (Slice 1) and not consumed by any active shipment-create code (Slice 2).
- [x] **No dual-field active contract.** The shipment-create response shape is unchanged; the request now accepts only `from_city_id` (optional). The retired ship-from-city wire keys are not registered.
- [x] **No fallback from `default_ship_from_city_id`.** No code path in shipment-create reads the retired field.
- [x] **No shipment `from_location_id` / `origin_location_id` / `active_location_id` / `allowed_location_ids`.** Greps return zero matches.
- [x] **No portal / mobile changes.** Working tree shows zero edits outside `shanoo-api/src/{config,utils,modules/shipments}/**` and `shanoo-api/tests/shipments.create.*.test.js`.
- [x] **No lifecycle / status / action / dispatch rewrite.** Shipment lifecycle, label generation, assignment, and event-command paths are byte-identical to `origin/main` apart from the controller's `mapCreateErrors` table edits.
- [x] **No pickup-location behavior rewrite.** `validateCreatePickupLocation` and the `pickup_location_id` rules are unchanged.
- [x] **Customer-origin exemption is explicit, not a fallback.** Customer-origin throws `shipment_from_city_id_required` for omitted `from_city_id`; the membership default-location resolver is never called on the customer path.
- [x] **`from_city_id: ""` is invalid at endpoint and service layer.** Validator rejects with `validation.from_city_id_invalid`; service rejects with `from_city_id_invalid` mapped to the same wire key.
- [x] **Raw `ObjectId` fallback covered.** `isRawObjectIdLike(value)` recognizes string / `mongoose.Types.ObjectId` / `_bsontype === 'ObjectId' | 'ObjectID'`, and tests cover `default_location_id` ObjectId, `destination_id` ObjectId, and the raw-string case.
- [x] **Old shipment ship-from-city errors no longer active.** Wire keys removed from `messageKeys.shared.json` and `responseMessages.js`; controller mapping removed. The endpoint regression matrix proves they fall through to `validation.shipment_operation_failed`.
- [x] **Tests passed.** Focused suites (29 + 46 + 135) and full backend suite (1442 passed, 8 skipped, 0 failed) all green; pre-existing `socket hang up` flake on `shipments.assignment.endpoint-spec.test.js` is unrelated to Slice 2 files and self-resolves on rerun.
- [x] **Reviewer approved.** Three preliminary blockers (raw `ObjectId` fallback, service-layer empty-string handling, slice wording in production comments) were fixed on the same branch; re-review approved the post-fix state.
