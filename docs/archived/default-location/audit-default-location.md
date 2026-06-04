> **Historical note — superseded.** This default-location planning / slice document has been folded into active architecture docs. Current code-backed truth lives in [`capability-model.md`](../../architecture/capability-model.md) for account-context membership shape, [`shipment-lifecycle-architecture.md`](../../architecture/shipment-lifecycle-architecture.md) for shipment-create origin derivation, and [`master-data-phase1.md`](../../architecture/master-data-phase1.md) for location/destination data meaning. Code and tests remain authoritative.
> Do not treat this archived document as current implementation truth.

# Default Location Audit

Date: 2026-05-05

Status: Audit-only artifact for the clean-break Default Location plan
(`docs/architecture/default-location/default-location-plan.md`). This
document maps the _current_ implementation across `shanoo-api`,
`shanoo-portal`, and `shanoo-mobile` against the target model. It records
drift, files to change, and builder-ready slices. No code, no tests, and
no contracts have been changed during this audit.

Authority order:

- Current repo code is the source of truth for what exists now.
- `docs/architecture/default-location/default-location-plan.md` is the
  source of truth for the target model.
- Drift between code and the plan is reported, not "fixed."

## 1. Summary

**Current model.** The active logistics membership stores a destination
id directly on `user_roles.default_ship_from_city_id`. The accounts
controller serializes it into both member-list responses and
`/accounts/context/current`. Portal and mobile both read
`membership.default_ship_from_city_id` from the account-context endpoint
and feed it into the shipment-create payload as `from_city_id`. The
backend `POST /shipments` validator currently _requires_
`from_city_id` and never derives it from membership. The `locations`
collection already exists and already carries `destination_id`, but it
is wired only to pickup-location resolution in the shipment-create flow,
not to membership.

**Target model.**
`membership.default_location_id -> location.destination_id ->
shipment.from_city_id`. Membership stores `default_location_id`. Account
context returns hydrated `default_location` with its nested
`destination`. Backend shipment-create derives `from_city_id` from
`activeMembership.default_location.destination_id` when omitted, and
rejects mismatched explicit values. Portal and mobile select a _location_
(not a city) when assigning a member default and stop sending
`default_ship_from_city_id` entirely.

This plan does **not** add `shipment.from_location_id`. Location is the
member's operating authority. Shipment origin remains city-level for
this foundation pass, with `from_city_id` derived from the active
membership's `default_location_id`.

**Biggest implementation risks.**

1. Two clients (portal `CreateShipmentDialog`, mobile
   `CreateShipmentScreen`) currently _derive_ `from_city_id`
   client-side. The portal even has a "single active location"
   fallback. Moving derivation to the backend without removing those
   client-side code paths in the same slice will produce slightly
   different rules on each surface (the failure mode the plan calls
   out in §16).
2. The `accounts` controller currently emits `default_ship_from_city_id`
   AND the populated `default_ship_from_city` object in three responses
   (`getAccountContext`, `getAccountMembers`,
   `getCurrentAccountMembers`). Portal account-context already has a
   "legacy top-level fallback" branch and a wide test matrix asserting
   that fallback. The plan forbids dual-field final contract — those
   fallbacks must be removed, not extended.
3. The shipment controller has _pre-wired_ error-key mappings for
   `shipment_member_default_ship_from_city_required`,
   `shipment_member_default_ship_from_city_invalid_or_inactive`, and
   `shipment_from_city_context_mismatch`, but the shipment service
   never throws them. They are wire-facing mappings without a
   producer. The plan says rename, not preserve as aliases — these must
   be replaced with location-named errors when the service learns to
   derive.

## 2. Current Behavior Map

### 2.1 Backend membership

- `src/modules/user_roles/user_roles.model.js`
  - Schema field `default_ship_from_city_id` (ObjectId ref `destinations`,
    optional, default null).
  - Index: `{ account_id: 1, default_ship_from_city_id: 1 }`.
- `src/modules/user_roles/user_roles.repository.js`
  - `findUserRolesByUserId` and `findUserRolesByAccountId` both populate
    `default_ship_from_city_id`.
- `src/modules/user_roles/user_roles.service.js`
  - `createUserRole` forwards `default_ship_from_city_id` when defined.
- `src/middleware/requireAccountContext.js`
  - Calls `findUserRolesByUserId`, picks the matching membership and
    attaches it as `req.activeMembership`. The active membership object
    therefore already carries the populated
    `default_ship_from_city_id` everywhere downstream.

### 2.2 Backend account member APIs

- `src/modules/accounts/accounts.validation.js`
  - `addUserToAccountValidation`, `addUserToCurrentAccountValidation`,
    `editMemberValidation`, `editCurrentAccountMemberValidation` all
    accept `default_ship_from_city_id` as optional MongoId.
- `src/modules/accounts/accounts.service.js`
  - `validateMemberDefaultShipFromCity()` requires a destination with
    `type === 'city'` and `is_active === true`. Rejects with
    `shipment_member_default_ship_from_city_invalid_or_inactive`.
  - `addUserToAccount` and `editAccountMember` both call the validator
    and pass `default_ship_from_city_id` straight through.
- `src/modules/accounts/accounts.controller.js`
  - `addUserToAccount`, `addUserToCurrentAccount`,
    `editCurrentAccountMember`, `editAccountMember` accept the field on
    the body and forward to service.
  - `getAccountMembers` and `getCurrentAccountMembers` serialize
    `default_ship_from_city_id` and a nested `default_ship_from_city`
    object (`{ id, name, name_ar, is_active }`) per row.

### 2.3 Backend account context

- `src/modules/accounts/accounts.controller.js`,
  `getAccountContext()` (line ~371) builds:
  ```
  data.membership.default_ship_from_city_id
  data.membership.default_ship_from_city = { id, name, name_ar, is_active }
  ```
  No location field is hydrated. No `default_location_id` exists in the
  response.

### 2.4 Locations

- `src/modules/locations/locations.model.js`
  - Required fields: `account_id`, `name`, `destination_id`. Optional
    `name_ar`, `latitude`, `longitude`, `address_line`, `contact_name`,
    `phone_number`. Has `is_active` (default true).
  - Unique index `{ account_id, name }`.
  - **No** index on `account_id, is_active` or
    `account_id, destination_id, is_active`. (Not strictly required for
    Phase 1, but flagged.)
- `src/modules/locations/locations.repository.js`
  - `findById(id)` returns the raw location (no destination populate).
  - `findAll({ account_id, destination_id, is_active })` filters but
    does not validate ownership.
  - **No helper** validates "this location belongs to this account, is
    active, and its destination is an active city" in one call. The
    accounts service will need either a new repository helper or a new
    service helper that composes `locationsRepository.findById` +
    `destinationsRepository.findById`.
- `src/modules/locations/locations.service.js`
  - `getLocationById(id)` returns raw model.
  - `createLocation` already validates the destination exists, but does
    not validate that it is `type === 'city'` (the plan requires this
    when used as a _member default_ — the location itself can in
    principle reference any destination type via the existing schema).

### 2.5 Shipment create

- `src/modules/shipments/shipments.validation.js`
  - `body('from_city_id').isMongoId()` — currently _required_.
- `src/modules/shipments/shipments.service.js`
  - `resolveCreateShipmentContext` reads `payload.from_city_id`
    verbatim. No derivation from `activeMembership`. No mismatch check.
  - `createShipment` validates `from_city_id` is an active city
    destination via `validateCity`, but does not consult the active
    membership for derivation or for matching.
- `src/modules/shipments/shipments.controller.js`
  - Lines 110–112: error-key mapping table includes
    `shipment_member_default_ship_from_city_required`,
    `shipment_member_default_ship_from_city_invalid_or_inactive`, and
    `shipment_from_city_context_mismatch`. **Service never throws
    them.** They are dead wires today.
- `src/utils/responseMessages.js` and
  `src/config/messageKeys.shared.json` register English text and keys
  for those three errors.

### 2.6 Portal

- `src/lib/account-context/account-context.tsx`
  - Parses `payload.membership.default_ship_from_city_id` first, falls
    back to `payload.default_ship_from_city_id` "for older mocks /
    pre-migration responses." Exposes `defaultShipFromCityId` on the
    React context.
  - Has a typed `ShipFromCityField` accepting either `string` or
    `{ _id }` / `{ id }` populated objects.
- `src/features/accounts/components/account-details/types.ts`
  - `Member.default_ship_from_city_id` and
    `Member.default_ship_from_city` (with `id`, `name`, `name_ar`,
    `is_active`).
  - `MemberFormValues.defaultShipFromCityId`.
- `src/features/accounts/components/account-details/MemberFormModal.tsx`
  - Loads cities from `GET /destinations?type=city&include_inactive=false`.
  - Renders a "Default Ship From City" select for logistics accounts
    only; emits the chosen destination id as `defaultShipFromCityId`.
  - Validates the selected id against the loaded city list before
    submit.
- `src/features/accounts/components/AccountDetailsView.tsx`
  - For logistics accounts only, attaches
    `{ default_ship_from_city_id: formData.defaultShipFromCityId || null }`
    onto member create _and_ edit payloads
    (`POST /accounts/:accountId/members`,
    `PATCH /accounts/:accountId/members/:userRoleId`).
- `src/features/users/components/UsersView.tsx`
  - Same pattern for the active-account member endpoints
    (`POST /accounts/users`, `PATCH /accounts/users/:userRoleId`).
- `src/features/shipments/components/CreateShipmentDialog.tsx`
  - Reads `defaultShipFromCityId` from the account-context hook.
  - Derives `from_city_id` for the shipment-create payload using
    priority: (1) member default, (2) **single-active-location
    fallback** — i.e. if exactly one active location is loaded, use its
    `destination_id`. (This is the "hidden default" the plan
    explicitly forbids.)
- `src/messages/en.json`, `src/messages/ar.json`
  - i18n keys `accounts_ui.default_ship_from_city_*`
    (label, placeholder, empty option, missing label, invalid).

### 2.7 Mobile

- `src/features/accounts/api/accountContext.ts`
  - Types `data.membership.default_ship_from_city_id` and
    `data.membership.default_ship_from_city = { id, name, name_ar,
is_active }`.
- `src/features/shell/screens/AccountScreen.tsx`
  - Resolves a city display name from
    `context.data.membership.default_ship_from_city` and renders it as
    a "Ship from City" settings row, gated by `showDefaultShipFromCity`.
- `src/features/accounts/lib/capabilitySelectors.ts`
  - Exposes `getAccountPageVisibility(...).showDefaultShipFromCity`
    (driven by `account.manage`).
- `src/features/shipments/create/lib/createShipment.api.ts`
  - `CreateShipmentContractStatus.reasons` contains the literal
    `'default_ship_from_city_missing'`.
  - `evaluateCreateShipmentContractStatus({ defaultShipFromCityId, ...
})` blocks submission when missing.
  - `buildCreateShipmentPayload` sends `from_city_id` directly from the
    caller-supplied value.
- `src/features/shipments/create/screens/CreateShipmentScreen.tsx`
  - Calls `getCurrentAccountContext()` and stores
    `data.membership.default_ship_from_city_id` as
    `defaultShipFromCityId`. Submits it as `fromCityId`.
- `src/i18n/en.ts`, `src/i18n/ar.ts`
  - `account.sections.shipFromCity` label.
  - `shipment.submitBlockedFromCity` copy.
  - Error copy for
    `shipment_member_default_ship_from_city_required` and
    `shipment_member_default_ship_from_city_invalid_or_inactive`.

### 2.8 Tests

**Backend (`shanoo-api/tests/`)**

- `accounts.endpoint-spec.test.js` — many cases asserting
  `default_ship_from_city_id` is forwarded, validated, persisted,
  rejected on malformed input, and present in member responses.
- `accounts.service.test.js` — service-level cases for
  `validateMemberDefaultShipFromCity` (active city / inactive city /
  non-city / missing destination).

**Portal**

- `src/lib/account-context/account-context.test.tsx` — large matrix
  asserting nested membership-first parsing and the
  legacy-top-level fallback semantics. The plan retires both shapes.
- `src/features/accounts/components/account-details/MemberFormModal.test.tsx`
  — asserts the city select shows on logistics, hides on customer.
- `src/features/accounts/components/AccountDetailsView.test.tsx` —
  asserts the create payload includes / excludes
  `default_ship_from_city_id` per account type.
- `src/features/users/components/UsersView.test.tsx` — same shape for
  the active-account routes.
- `src/features/shipments/components/CreateShipmentDialog.test.tsx`
  (referenced via `defaultShipFromCityId` test fixtures) — asserts
  derivation + fallback behavior.

**Mobile**

- `src/features/shipments/create/lib/createShipment.api.test.ts` —
  asserts contract status reasons literal
  `'default_ship_from_city_missing'` and the wire error key
  `validation.shipment_member_default_ship_from_city_required`.
- `src/features/shipments/create/screens/CreateShipmentScreen.test.tsx`
  — exercises the `default_ship_from_city_id` read path.
- `src/features/accounts/lib/capabilitySelectors.test.ts` — covers
  `showDefaultShipFromCity` flag.

## 3. Active References Inventory

Active code references first, then docs/i18n/test references.

### 3.1 Active backend code

| File                                              | Symbol / location                                                                                                               | Current behavior                                                                    | Required change                                                                                                                                                                                            |
| ------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `src/modules/user_roles/user_roles.model.js`      | `default_ship_from_city_id` field, index `{ account_id, default_ship_from_city_id }`                                            | Stores destination id; indexed for member-by-default lookups                        | Replace with `default_location_id` (ref `locations`); replace index with `{ account_id, default_location_id }`                                                                                             |
| `src/modules/user_roles/user_roles.repository.js` | `findUserRolesByUserId`, `findUserRolesByAccountId`                                                                             | `.populate('default_ship_from_city_id')`                                            | Populate `default_location_id` and (transitively) its `destination_id` for the response shape the plan wants                                                                                               |
| `src/modules/user_roles/user_roles.service.js`    | `createUserRole`                                                                                                                | Forwards `default_ship_from_city_id`                                                | Forward `default_location_id`                                                                                                                                                                              |
| `src/modules/accounts/accounts.validation.js`     | `addUserToAccountValidation`, `addUserToCurrentAccountValidation`, `editMemberValidation`, `editCurrentAccountMemberValidation` | Accepts `default_ship_from_city_id` as MongoId                                      | Accept `default_location_id` only; reject `default_ship_from_city_id` with a clear validation error                                                                                                        |
| `src/modules/accounts/accounts.service.js`        | `validateMemberDefaultShipFromCity`, `addUserToAccount`, `editAccountMember`                                                    | Validates destination type=city, persists destination id                            | Replace with `validateMemberDefaultLocation` that checks: location exists, location.account_id === membership account, location.is_active, destination exists, destination is active and `type === 'city'` |
| `src/modules/accounts/accounts.controller.js`     | `addUserToAccount`, `addUserToCurrentAccount`, `editAccountMember`, `editCurrentAccountMember`                                  | Reads `default_ship_from_city_id` off body                                          | Read `default_location_id`                                                                                                                                                                                 |
| `src/modules/accounts/accounts.controller.js`     | `getAccountMembers`, `getCurrentAccountMembers`                                                                                 | Returns `default_ship_from_city_id` + nested `default_ship_from_city`               | Return `default_location_id` + hydrated `default_location` (with nested destination)                                                                                                                       |
| `src/modules/accounts/accounts.controller.js`     | `getAccountContext`                                                                                                             | Returns `membership.default_ship_from_city_id` + populated `default_ship_from_city` | Return `membership.default_location_id` + hydrated `membership.default_location` (with nested `destination`)                                                                                               |
| `src/modules/accounts/accounts.controller.js`     | error mapping `shipment_member_default_ship_from_city_invalid_or_inactive` (3 places)                                           | Maps to legacy wire key                                                             | Replace with new error key (e.g. `member_default_location_invalid_or_inactive`) and drop legacy mapping                                                                                                    |
| `src/modules/locations/locations.repository.js`   | _no helper today_                                                                                                               | n/a                                                                                 | Add a helper that returns the location only when active and owned by a given account, or compose at service level                                                                                          |
| `src/modules/shipments/shipments.validation.js`   | `body('from_city_id').isMongoId()`                                                                                              | Required                                                                            | Make optional; service derives                                                                                                                                                                             |
| `src/modules/shipments/shipments.service.js`      | `resolveCreateShipmentContext`, `createShipment`                                                                                | Uses `payload.from_city_id` verbatim                                                | Derive from `activeMembership.default_location.destination_id` when omitted; reject mismatch when supplied; throw new typed errors                                                                         |
| `src/modules/shipments/shipments.controller.js`   | `mapCreateErrors` table (lines 110–112)                                                                                         | Pre-wired keys for member-default-ship-from-city errors that nothing throws         | Replace with location-named keys; service must throw them                                                                                                                                                  |
| `src/utils/responseMessages.js`                   | `validation.shipment_member_default_ship_from_city_*`, `validation.shipment_from_city_context_mismatch`                         | Wire copy                                                                           | Replace with `member_default_location_*` and `from_city_id_member_default_location_mismatch` (or equivalent clean names — no `legacy_`/`v2_`/`v3_`/`phase_`)                                               |
| `src/config/messageKeys.shared.json`              | `shipmentMemberDefaultShipFromCityRequired`, `…InvalidOrInactive`, `shipmentFromCityContextMismatch`                            | Wire keys                                                                           | Replace with location-named keys                                                                                                                                                                           |

### 3.2 Active portal code

| File                                                                   | Symbol / location                                                                         | Current behavior                                                                    | Required change                                                                                                                                                                   |
| ---------------------------------------------------------------------- | ----------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `src/lib/account-context/account-context.tsx`                          | `AccountContextResponsePayload`, `normalizeShipFromCityId`, `defaultShipFromCityId` state | Parses nested `membership.default_ship_from_city_id` with legacy top-level fallback | Replace with parser for `membership.default_location` and a derived `defaultLocationDestinationId` (or expose `defaultLocation` directly). Drop the top-level fallback.           |
| `src/features/accounts/components/account-details/types.ts`            | `Member`, `MemberFormValues`                                                              | Carries city fields                                                                 | Carry `default_location_id` and `default_location` (with nested `destination`); rename form value to `defaultLocationId`                                                          |
| `src/features/accounts/components/account-details/MemberFormModal.tsx` | City select, `defaultShipFromCityId` form path, `/destinations?type=city` query           | Picks a city                                                                        | Pick a _location_ via `GET /locations?account_id=<active>&include_inactive=false`; show location name + city; emit `defaultLocationId`                                            |
| `src/features/accounts/components/AccountDetailsView.tsx`              | `memberFormMutation` payload (`default_ship_from_city_id`)                                | Posts city id                                                                       | Post `default_location_id`                                                                                                                                                        |
| `src/features/users/components/UsersView.tsx`                          | `memberFormMutation` payload (`default_ship_from_city_id`)                                | Posts city id                                                                       | Post `default_location_id`                                                                                                                                                        |
| `src/features/shipments/components/CreateShipmentDialog.tsx`           | `from_city_id` auto-fill (member default → single-active-location fallback)               | Client-side derivation with hidden fallback                                         | Drop the derivation entirely; let the backend derive. If the surface still needs a city for _display_, read `defaultLocation.destination.id` and label it (no payload writeback). |
| `src/messages/en.json`, `src/messages/ar.json`                         | `accounts_ui.default_ship_from_city_*` keys                                               | Copy: "Default Ship From City"                                                      | Replace with `accounts_ui.default_location_*` and copy "Default Location"                                                                                                         |

### 3.3 Active mobile code

| File                                                             | Symbol / location                                                                                                                                                                                     | Current behavior                             | Required change                                                                                                       |
| ---------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------- | --------------------------------------------------------------------------------------------------------------------- |
| `src/features/accounts/api/accountContext.ts`                    | `AccountContextResponse.data.membership.default_ship_from_city_id`, `default_ship_from_city`                                                                                                          | Types                                        | Replace with `default_location_id` and hydrated `default_location` (with nested destination)                          |
| `src/features/shell/screens/AccountScreen.tsx`                   | `resolveCityName(...)`, `IdentityState.defaultShipFromCity`, "Ship from City" settings row                                                                                                            | Reads city object                            | Read `default_location` and render `<Location name> (<City>)`; rename i18n                                            |
| `src/features/accounts/lib/capabilitySelectors.ts`               | `AccountPageVisibility.showDefaultShipFromCity`                                                                                                                                                       | Visibility flag                              | Rename to `showDefaultLocation`                                                                                       |
| `src/features/shipments/create/lib/createShipment.api.ts`        | `CreateShipmentContractStatus.reasons` literal `default_ship_from_city_missing`, `evaluateCreateShipmentContractStatus({ defaultShipFromCityId, ... })`, `buildCreateShipmentPayload({ fromCityId })` | Client-side gating + literal id pass-through | Rename literal to `default_location_missing` (or block-only flag); stop sending `from_city_id` and let backend derive |
| `src/features/shipments/create/screens/CreateShipmentScreen.tsx` | `defaultShipFromCityId` state, `getCurrentAccountContext` read of `default_ship_from_city_id`, `fromCityId: defaultShipFromCityId` submit                                                             | Reads city id and submits as `from_city_id`  | Read `default_location.destination.id` for display only; stop submitting `from_city_id`                               |
| `src/i18n/en.ts`, `src/i18n/ar.ts`                               | `account.sections.shipFromCity`, `shipment.submitBlockedFromCity`, `validation.shipment_member_default_ship_from_city_*`                                                                              | Copy                                         | Replace with location copy and the new error keys                                                                     |

### 3.4 Test references (backend, portal, mobile)

| File                                                                                      | Reason it references the field                                                    |
| ----------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------- |
| `shanoo-api/tests/accounts.endpoint-spec.test.js`                                         | Forward / reject / persist / response-shape cases for `default_ship_from_city_id` |
| `shanoo-api/tests/accounts.service.test.js`                                               | `validateMemberDefaultShipFromCity` cases                                         |
| `shanoo-portal/src/lib/account-context/account-context.test.tsx`                          | Nested-vs-legacy parsing matrix                                                   |
| `shanoo-portal/src/features/accounts/components/account-details/MemberFormModal.test.tsx` | Logistics-only city select rendering                                              |
| `shanoo-portal/src/features/accounts/components/AccountDetailsView.test.tsx`              | Create payload includes/excludes ship-from city per account type                  |
| `shanoo-portal/src/features/users/components/UsersView.test.tsx`                          | Same shape for active-account endpoints                                           |
| `shanoo-portal/src/features/shipments/components/CreateShipmentDialog.test.tsx`           | `defaultShipFromCityId` derivation + late-arrival behavior                        |
| `shanoo-mobile/src/features/shipments/create/lib/createShipment.api.test.ts`              | Contract reasons + wire error keys                                                |
| `shanoo-mobile/src/features/shipments/create/screens/CreateShipmentScreen.test.tsx`       | Reads `default_ship_from_city_id` from context fixture                            |
| `shanoo-mobile/src/features/accounts/lib/capabilitySelectors.test.ts`                     | `showDefaultShipFromCity` flag                                                    |

### 3.5 Doc references

| File                                                                     | Reason                                                                          |
| ------------------------------------------------------------------------ | ------------------------------------------------------------------------------- |
| `shanoo-api/docs/architecture/capability-model.md`                       | Mentions `default_ship_from_city_id` (lines around 170) in a capability example |
| `shanoo-api/docs/architecture/default-location/default-location-plan.md` | Authoritative target plan                                                       |

## 4. Contract Drift And Risks

1. **Membership stores a destination, not a location.** The whole point
   of the plan is that "city is geography, location is where a member
   operates." Today every member-default write hits a destination id,
   not a location id. Risk: until membership stores a location, no
   downstream contract (account context, member list, shipment derive)
   can be made correct.
2. **Account context emits both `default_ship_from_city_id` and the
   nested object.** That is two surface fields for the same fact and
   the portal has tested support for two response _shapes_
   (membership-nested vs top-level). Plan §6 forbids retaining
   `default_ship_from_city_id` as an active contract; it must be
   removed, not extended.
3. **Portal `CreateShipmentDialog` has a single-active-location
   fallback.** This is a "hidden default" — when the member has no
   default and the account happens to have one active location, the
   form silently uses it. Plan §10–§16 owns derivation in the backend
   exclusively. The fallback must go in the same slice that adds
   backend derivation, otherwise the slice does not actually centralize
   the rule.
4. **Mobile sends `from_city_id` directly.** Once backend derivation
   lands, mobile must stop sending it (or at least stop deriving it
   client-side). If both clients keep their own derivation while the
   backend also derives, the "two slightly different rules" failure
   re-appears.
5. **Shipment controller has dead error mappings.** The wire keys
   `shipment_member_default_ship_from_city_required`,
   `shipment_member_default_ship_from_city_invalid_or_inactive`, and
   `shipment_from_city_context_mismatch` are mapped but never thrown
   from the shipments service. They look like leftover scaffolding
   from a prior attempt. The plan says rename, not preserve as
   permanent aliases — so those mappings should be deleted as part of
   adding the new location-named errors.
6. **Locations service has no member-default validator.** The plan
   requires "location must belong to the membership account, must be
   active, must have a destination, destination must be active and
   city-type." None of those four checks are composed anywhere today.
   `locations.service.createLocation` validates destination existence
   but not type. New helper required.
7. **Locations schema permits non-city destinations.** Today
   `location.destination_id` references the `destinations` collection
   without a type constraint. The plan only requires city-type _for the
   membership-default use_; it does not require the locations schema
   itself to add a type guard. So the city-type check belongs in the
   member-default validator, not in `locations.model.js`.
8. **Index hygiene.** Membership currently has
   `{ account_id, default_ship_from_city_id }`. The plan replaces it
   with `{ account_id, default_location_id }`. Phase 9 of the plan also
   removes the old index. Must be done in the retirement slice.
9. **i18n drift.** Portal `accounts_ui.default_ship_from_city_*` and
   mobile `account.sections.shipFromCity` /
   `shipment.submitBlockedFromCity` will all rename. These are
   user-visible strings; copy must change to "Default Location."
10. **Test debt is concentrated in 4 files**
    (`accounts.endpoint-spec.test.js`, `accounts.service.test.js`,
    portal `account-context.test.tsx`, portal `MemberFormModal.test.tsx`)
    plus the two shipment-create test files on each client. These
    tests assert the _current_ shape — they will fail loudly when the
    contract flips, which is the correct failure mode.

## 5. Required Implementation Slices

Slices ordered for safe, independently testable progress. Each slice is
self-contained but the dependency arrows below must be respected.

```
[1 backend membership + member APIs + account context]
        |
        +-- [2 backend shipment-create derivation]
        |
        +-- [3 portal cleanup]
        |
        +-- [4 mobile cleanup]
                                |
                                v
                         [5 retirement (final grep cleanup)]
```

### Slice 1 — Backend: membership stores location, hydrates account context

Foundation. After this slice the API speaks the location contract on
member create/edit, member list, and `/accounts/context/current`. The
field `default_ship_from_city_id` is no longer accepted on inputs and
no longer returned on outputs. Old data may be reset or repaired
manually per plan §13.

Scope:

- `user_roles.model.js`: rename field to `default_location_id`
  (ref `locations`), replace index.
- `user_roles.repository.js`: switch population to `default_location_id`
  with nested destination.
- `user_roles.service.js`: forward `default_location_id`.
- `accounts.validation.js`: drop `default_ship_from_city_id`, accept
  `default_location_id` as the default member location field. Require it
  for logistics shipment-operating members; keep non-logistics/customer
  members exempt. Reject the old field name with a clear validation
  error key.
- `accounts.service.js`: replace
  `validateMemberDefaultShipFromCity` with
  `validateMemberDefaultLocation` enforcing all four plan-required
  checks (account ownership, active, destination present + active +
  city-type).
- `accounts.controller.js`: accept `default_location_id` on body for
  add/edit endpoints; drop legacy field. Member list and
  `/accounts/context/current` return `default_location_id` and
  hydrated `default_location` (with nested `destination`).
- New error keys (clean names — no `legacy_`/`v2_`/`v3_`/`phase_`):
  e.g. `member_default_location_invalid_or_inactive`,
  `member_default_location_account_mismatch`,
  `member_default_location_destination_invalid`. Wire copy in
  `responseMessages.js` and `messageKeys.shared.json`.
  Do not clean up shipment-create error mappings in this slice unless
  they are directly used by account member create/edit. Shipment
  derivation errors stay with Slice 2.

### Slice 2 — Backend: shipment-create owns city derivation

Depends on Slice 1 (membership must already populate `default_location`).

Scope:

- `shipments.validation.js`: make `from_city_id` optional MongoId.
- `shipments.service.js`: in `resolveCreateShipmentContext`, when
  `payload.from_city_id` is missing, derive
  `String(activeMembership.default_location.destination_id)`. When
  supplied, reject mismatch with a typed error. When membership has
  no default location, reject with
  `member_default_location_required`.
- Do not add `from_location_id` or any shipment-level origin location
  field in this slice. The shipment stores/validates city geography;
  the membership stores location authority.
- `shipments.controller.js`: replace the three dead error mappings
  with the new location-named keys; service throws them.
- `responseMessages.js` / `messageKeys.shared.json`: drop the three
  obsolete keys, register the replacements.
- Plumb `activeMembership` into the create call. Today
  `shipments.controller.createShipment` already passes
  `membership: req.activeMembership` to `shipmentsService.createShipment`,
  but the service signature only takes `created_by` and `account` —
  the service must also accept `membership`.

### Slice 3 — Portal cleanup

Depends on Slice 1.

Scope:

- `account-context.tsx`: parse the new payload shape; expose
  `defaultLocation` (and a `defaultLocationDestinationId` derived
  field if useful for callers). Drop the legacy top-level fallback
  branch entirely.
- `account-details/types.ts`, `MemberFormModal.tsx`,
  `AccountDetailsView.tsx`, `UsersView.tsx`: use
  `default_location_id` / `default_location`. Member form picks a
  location via `GET /locations` (account-scoped, active only); show
  location name plus the city derived from the location's destination.
- `CreateShipmentDialog.tsx`: drop the from-city derivation and the
  single-active-location fallback. Either omit `from_city_id` from the
  POST entirely (preferred — backend derives in Slice 2) or read
  `defaultLocation.destination.id` for _display_ only.
- i18n: rename `accounts_ui.default_ship_from_city_*` →
  `accounts_ui.default_location_*` with "Default Location" copy.

### Slice 4 — Mobile cleanup

Depends on Slice 1 (and prefers Slice 2 already merged so client can
stop sending `from_city_id`).

Scope:

- `accountContext.ts`: type the new shape.
- `AccountScreen.tsx`: render the location, not the city.
- `capabilitySelectors.ts`: rename `showDefaultShipFromCity` →
  `showDefaultLocation`.
- `createShipment.api.ts`: rename the contract-status reason to
  `default_location_missing`. Stop including `from_city_id` in
  `buildCreateShipmentPayload` (backend derives).
- `CreateShipmentScreen.tsx`: read `default_location` from context
  for display; drop `defaultShipFromCityId` state and submission.
- i18n: rename labels and submit-blocked copy; replace error-key copy
  with the new wire keys.

### Slice 5 — Retirement

Depends on Slices 1–4 having shipped.

Scope:

- Confirm grep returns zero active references to
  `default_ship_from_city_id`, `default_ship_from_city`,
  `shipment_member_default_ship_from_city_*`,
  `shipment_from_city_context_mismatch` outside docs/migration tools.
- Drop any leftover defensive code or comments.
- Remove the old user_roles index if it survived as a stray.
- Confirm no `from_location_id` or equivalent shipment-level origin
  location field was introduced.

## 6. Files To Change

### 6.1 Backend (`shanoo-api`)

- `src/modules/user_roles/user_roles.model.js`
- `src/modules/user_roles/user_roles.repository.js`
- `src/modules/user_roles/user_roles.service.js`
- `src/modules/accounts/accounts.validation.js`
- `src/modules/accounts/accounts.service.js`
- `src/modules/accounts/accounts.controller.js`
- `src/modules/locations/locations.repository.js` (new helper or
  account-scoped finder)
- `src/modules/locations/locations.service.js` (optional — depends on
  whether the validator lives in accounts or locations)
- `src/modules/shipments/shipments.validation.js`
- `src/modules/shipments/shipments.service.js`
- `src/modules/shipments/shipments.controller.js`
- `src/utils/responseMessages.js`
- `src/config/messageKeys.shared.json`

### 6.2 Portal (`shanoo-portal`)

- `src/lib/account-context/account-context.tsx`
- `src/features/accounts/components/account-details/types.ts`
- `src/features/accounts/components/account-details/MemberFormModal.tsx`
- `src/features/accounts/components/AccountDetailsView.tsx`
- `src/features/users/components/UsersView.tsx`
- `src/features/shipments/components/CreateShipmentDialog.tsx`
- `src/messages/en.json`, `src/messages/ar.json`

### 6.3 Mobile (`shanoo-mobile`)

- `src/features/accounts/api/accountContext.ts`
- `src/features/shell/screens/AccountScreen.tsx`
- `src/features/accounts/lib/capabilitySelectors.ts`
- `src/features/shipments/create/lib/createShipment.api.ts`
- `src/features/shipments/create/screens/CreateShipmentScreen.tsx`
- `src/i18n/en.ts`, `src/i18n/ar.ts`

### 6.4 Tests

- `shanoo-api/tests/accounts.endpoint-spec.test.js`
- `shanoo-api/tests/accounts.service.test.js`
- (new) backend shipment-create derivation test (extension to
  `shanoo-api/tests/shipments.create.endpoint-spec.test.js` or
  `shipments.create.routing.service.test.js`)
- `shanoo-portal/src/lib/account-context/account-context.test.tsx`
- `shanoo-portal/src/features/accounts/components/account-details/MemberFormModal.test.tsx`
- `shanoo-portal/src/features/accounts/components/AccountDetailsView.test.tsx`
- `shanoo-portal/src/features/users/components/UsersView.test.tsx`
- `shanoo-portal/src/features/shipments/components/CreateShipmentDialog.test.tsx`
- `shanoo-mobile/src/features/shipments/create/lib/createShipment.api.test.ts`
- `shanoo-mobile/src/features/shipments/create/screens/CreateShipmentScreen.test.tsx`
- `shanoo-mobile/src/features/accounts/lib/capabilitySelectors.test.ts`

### 6.5 Docs

- `shanoo-api/docs/architecture/capability-model.md` — refresh the
  example that mentions `default_ship_from_city_id` to use
  `default_location_id` once the backend slice lands.

## 7. Tests To Add Or Update

Concrete cases the implementation must produce. Names are suggestions
matching existing repo style.

### 7.1 Backend

Add to `shanoo-api/tests/accounts.service.test.js` (or split into a new
`accounts.member-default-location.service.test.js`):

- `validateMemberDefaultLocation` — accepts a valid, active,
  account-owned location whose destination is active + city.
- Rejects an unknown location id.
- Rejects a location owned by a different account.
- Rejects an inactive location.
- Rejects a location whose destination is missing, inactive, or not
  city-type.
- Rejects when `default_ship_from_city_id` appears on the body
  (validator-level reject; should not even reach the service).

Add to `shanoo-api/tests/accounts.endpoint-spec.test.js`:

- `POST /accounts/:accountId/members` and `POST /accounts/users` with
  a valid `default_location_id` persists and returns `default_location`
  hydrated.
- Logistics shipment-operating member create/edit without
  `default_location_id` is rejected with the new required-location
  validation key.
- `PATCH .../members/:userRoleId` with a valid `default_location_id`
  updates and returns hydrated.
- 400 on cross-account location id.
- 400 on `default_ship_from_city_id` on the body.
- `GET /accounts/users` and `GET /accounts/:accountId/members` return
  `default_location_id` and `default_location` with nested
  `destination`. They no longer return `default_ship_from_city_id`.
- `GET /accounts/context/current` returns
  `data.membership.default_location_id` and `data.membership.default_location`
  (with `default_location.destination`). It no longer returns
  `default_ship_from_city_id` or `default_ship_from_city`.

Add to `shanoo-api/tests/shipments.create.endpoint-spec.test.js` (or
the routing service test file):

- `POST /shipments` with `from_city_id` omitted derives it from
  `activeMembership.default_location.destination_id`.
- `POST /shipments` with explicit `from_city_id` matching the member
  default succeeds.
- `POST /shipments` with explicit mismatched `from_city_id` returns
  the new mismatch error key.
- `POST /shipments` when the active membership has no default location
  returns the new "default location required" error.

### 7.2 Portal

Update `account-context.test.tsx`:

- Replace the entire nested-vs-top-level matrix with cases that assert
  `defaultLocation` is parsed from `data.membership.default_location`.
- Drop the "legacy top-level fallback" cases — the plan retires that
  behavior.

Update `MemberFormModal.test.tsx`:

- Logistics: location select is rendered, options come from
  `GET /locations`, the modal posts `default_location_id`.
- Customer: no location select, payload omits `default_location_id`.
- Selecting a missing/disabled location surfaces a clear error
  (replacing the existing "saved city unavailable" / "invalid city"
  paths).

Update `AccountDetailsView.test.tsx`:

- Logistics create posts `default_location_id` and blocks/surfaces a
  validation error when a shipment-operating logistics member has no
  selected location.
- Customer create payload does not include `default_location_id`.

Update `UsersView.test.tsx`:

- Same pattern for `POST /accounts/users` and `PATCH /accounts/users/:id`.

Update `CreateShipmentDialog.test.tsx`:

- Assert the create payload no longer contains `from_city_id`
  (preferred) or, if the surface still sets it for display
  symmetry, that it equals
  `defaultLocation.destination.id`.
- Drop the single-active-location fallback test cases.

### 7.3 Mobile

Update `createShipment.api.test.ts`:

- Contract-status reason is `default_location_missing`.
- `buildCreateShipmentPayload` does not include `from_city_id`.
- Wire error key for the legacy ship-from-city case is replaced
  with the new location error key.

Update `CreateShipmentScreen.test.tsx`:

- Reads `data.membership.default_location` from the context fixture;
  derives display values; submits without `from_city_id`.

Update `capabilitySelectors.test.ts`:

- Rename the asserted key to `showDefaultLocation`.

### 7.4 Verification commands

After each slice, run from the relevant repo root:

- `shanoo-api`: `npm test -- --runInBand` (or the focused file groups
  for the affected modules).
- `shanoo-portal`: `npm test` (vitest) and the relevant
  `playwright` smoke if it covers the modified surfaces.
- `shanoo-mobile`: `npm test` (jest).

Then:

- `rg -n 'default_ship_from_city_id' --hidden -g '!node_modules' -g '!.git'`
  in each repo. After Slice 5 the only matches should be in archived
  docs / migration scripts (if any), never in active code or tests.
- `rg -n 'default_ship_from_city' --hidden -g '!node_modules' -g '!.git'`
  in each repo. Same expectation.
- `rg -n 'default_operating_location_id|legacy_default_ship_from_city_id|v2_default_location_id|v3_default_location_id|phase_default_location_id'`
  must return zero matches outside the plan/audit docs.

## 8. Forbidden Behavior Checklist

| Forbidden behavior             | Status                                                                                                                                                                                                                                                                                                                                                                                                                       | Where |
| ------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----- |
| Compatibility shim             | **Not found** in code; the plan explicitly forbids one and none has been introduced.                                                                                                                                                                                                                                                                                                                                         |
| Dual-field read                | **Found.** `shanoo-portal/src/lib/account-context/account-context.tsx` lines 36–53 and 222–251 read `data.membership.default_ship_from_city_id` first, then fall back to top-level `data.default_ship_from_city_id`. The fallback is documented as "older mocks / pre-migration responses" but is exercised by tests and is on the active code path. The plan retires both shapes — the fallback must be removed in Slice 3. |
| Fallback from old city default | **Found.** `shanoo-portal/src/features/shipments/components/CreateShipmentDialog.tsx` lines 474–570 derive `from_city_id` from `defaultShipFromCityId` first and from a "single active location" fallback otherwise. The plan moves derivation to the backend; the fallback must be deleted in Slice 3.                                                                                                                      |
| Legacy response field          | **Found.** `accounts.controller.js` `getAccountContext`, `getAccountMembers`, `getCurrentAccountMembers` still return `default_ship_from_city_id` and the populated `default_ship_from_city` object. Plan §6 forbids retaining either as an active contract; both must be removed in Slice 1.                                                                                                                                |
| Versioned field names          | **Not found.** Repo grep for `default_operating_location_id`, `legacy_default_ship_from_city_id`, `v2_default_location_id`, `v3_default_location_id`, `phase_default_location_id` matches only the plan and this audit.                                                                                                                                                                                                      |
| Hidden default                 | **Found.** `CreateShipmentDialog.tsx` single-active-location fallback (see "Fallback from old city default" above). This is the same code path; calling out separately because it satisfies the plan's "no hidden defaults" rule on its own.                                                                                                                                                                                 |

## 9. Decisions And Remaining Nuance

These decisions should be treated as resolved before Slice 1 starts:

1. `default_location_id` is required for logistics shipment-operating
   members. Non-logistics/customer members are exempt from the member
   default-location requirement unless a later product decision says
   otherwise.
2. Shipments do not gain `from_location_id` in this foundation pass.
   Shipment origin remains `from_city_id`, derived from
   `activeMembership.default_location_id -> location.destination_id`.
3. Shipment-create error-key cleanup belongs with Slice 2, where the
   service actually derives `from_city_id` and throws the new
   location-named errors. Slice 1 should not edit shipment create
   behavior.

Remaining Slice 2 nuance:

- The builder must inspect the existing shipment-create contexts and
  apply the default-location derive-or-match rule to the active
  membership path that owns shipment creation. If a customer-origin path
  truly has no logistics membership authority, it should be explicitly
  exempted in code and tests rather than hidden behind a fallback.

All other open product decisions in plan §20 are already resolved by
the plan's own recommendation block and do not need to be reopened
during implementation.

## 10. Recommended First Builder Prompt Scope

**Scope: Slice 1 only.** Backend membership + member APIs + account
context. Surgical pass.

Concretely the first builder prompt should produce:

- `user_roles.default_location_id` field, ref `locations`; index
  `{ account_id: 1, default_location_id: 1 }`. Old field and old index
  removed (per plan: clean break, not dual-write). Validation requires
  it for logistics shipment-operating members and exempts
  non-logistics/customer members.
- Repository population of `default_location_id` and its destination.
- `validateMemberDefaultLocation(default_location_id, { account_id })`
  in the accounts service performing all four plan checks.
- Validation rules: `default_location_id` accepted as MongoId and
  required for logistics shipment-operating members;
  `default_ship_from_city_id` rejected with a clear message key.
- Account member create/edit accept and persist
  `default_location_id`. Member list and `/accounts/context/current`
  return `default_location_id` plus a hydrated `default_location` with
  nested `destination`. No `default_ship_from_city_id` /
  `default_ship_from_city` anywhere in the response.
- New, location-named error keys in `responseMessages.js` and
  `messageKeys.shared.json` for account member default-location
  validation. Do not remove or rewrite shipment-create error mappings
  in Slice 1; those move with Slice 2 when shipment derivation is
  implemented.
- Updated backend tests: rewrite the four
  `validateMemberDefaultShipFromCity` cases to
  `validateMemberDefaultLocation`, and rewrite the endpoint cases to
  expect the new request body and the new response shape.

Slice 1 should explicitly not touch:

- the shipments validator/service (Slice 2),
- shipment-create controller error mappings (Slice 2),
- any shipment-level `from_location_id` or origin-location field,
- portal or mobile (Slices 3 and 4),
- pickup-location flows, action buttons, driver dispatch, or shipment
  lifecycle status (plan non-goals).

The required-vs-optional decision is resolved in §9. Slice 1 builders
should not reopen it.
