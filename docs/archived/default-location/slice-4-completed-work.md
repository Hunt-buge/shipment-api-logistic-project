> **Historical note — superseded.** This default-location planning / slice document has been folded into active architecture docs. Current code-backed truth lives in [`capability-model.md`](../../architecture/capability-model.md) for account-context membership shape, [`shipment-lifecycle-architecture.md`](../../architecture/shipment-lifecycle-architecture.md) for shipment-create origin derivation, and [`master-data-phase1.md`](../../architecture/master-data-phase1.md) for location/destination data meaning. Code and tests remain authoritative.
> Do not treat this archived document as current implementation truth.

# Slice 4 Completed Work

Handoff document for the Default Location clean-break plan, Slice 4
(mobile contract). Read this before starting Slice 5 (final
retirement) — it captures the _current_ mobile shape, the
persistence-vs-display authority distinction the mobile app now
enforces, and the reviewer-found dual-field-authority pitfall so
future changes do not silently reintroduce a hydrated-alias
fallback for shipment-create readiness, re-add the retired
`default_ship_from_city*` field family, or weaken the "logistics
mobile POST omits `from_city_id`" invariant.

## 1. Status

- **Repo:** `shanoo-mobile`.
- **Branch:** `feature/default-location-slice-4`.
- **Commit hash:** Not committed yet. The Slice 4 changes live as
  uncommitted edits on `feature/default-location-slice-4`; the
  merge commit will be assigned when the user issues the approval /
  merge step.
- **Approval status:**
  - Builder: complete.
  - Reviewer: **approved.** One preliminary reviewer blocker was
    raised and fixed on the same branch:
    1. **`CreateShipmentScreen` was treating
       `membership.default_location?.id` /
       `membership.default_location?._id` as fallback authority
       for shipment-create readiness.** This was a dual-field
       authority read: `default_location_id` is the persisted
       authority field; `default_location` is the hydrated display
       alias only. The fix narrows readiness to read
       `membership.default_location_id` exclusively, with a
       regression test pinning the new behavior.
- **Date:** 2026-05-05.

## 2. Scope

**Slice 4 scope (implemented):**

- Mobile account context types
  `data.membership.default_location_id` plus the hydrated
  `data.membership.default_location` (with nested `destination`).
  Exposes the wire-response alias for display while keeping
  `default_location_id` as the single authority field.
- Retired mobile context fields (`default_ship_from_city_id`,
  `default_ship_from_city`) are removed from the active response
  type. They are no longer consumed anywhere in mobile source.
- The Account screen renders the membership's default location with
  a location-first display string and city context derived from the
  nested `destination` when present (Arabic / English locale-aware).
- Capability selector renamed: `showDefaultShipFromCity` →
  `showDefaultLocation`. The capability rule is unchanged — it
  still follows `account.manage`, not `shipments.create`.
- Shipment-create API contract:
  - Reason literal renamed: `default_ship_from_city_missing` →
    `default_location_missing`.
  - `CreateShipmentParams` no longer accepts a `fromCityId` — the
    helper signature is `({ draft })`.
  - `buildCreateShipmentPayload` omits `from_city_id` entirely for
    the logistics-origin mobile create flow.
  - No `from_location_id` introduced.
- `CreateShipmentScreen` uses `membership.default_location_id` as
  the **sole** authority for shipment-create readiness:
  - Does not derive or submit `from_city_id`.
  - Does not consult `default_location.id` or `default_location._id`
    as authority fallbacks.
  - Blocks submit when `default_location_id` is missing, with the
    "default location" copy.
  - Account-context fetch failure and active-account-mismatch
    behaviors remain intact and continue to block submit.
- i18n:
  - `account.sections.shipFromCity` → `account.sections.defaultLocation`
    ("Default Location" / "الموقع الافتراضي").
  - `shipment.submitBlockedFromCity` →
    `shipment.submitBlockedDefaultLocation` with default-location
    copy.
  - Retired validation keys removed:
    `shipment_member_default_ship_from_city_required`,
    `shipment_member_default_ship_from_city_invalid_or_inactive`,
    `shipment_from_city_context_mismatch`.
  - New backend wire keys translated in English and Arabic:
    `member_default_location_required`,
    `member_default_location_invalid_or_inactive`,
    `member_default_location_account_mismatch`,
    `member_default_location_destination_invalid`,
    `shipment_from_city_id_required`,
    `shipment_from_city_id_member_default_location_mismatch`,
    `from_city_id_invalid`.

**Explicit non-goals (deferred):**

- Backend changes (Slice 1 + Slice 2 already shipped).
- Portal changes (Slice 3 already shipped).
- Customer-origin mobile shipment-create UI invention. The mobile
  flow remains logistics-only.
- Multi-location access, active-location picker, admin override.
- Pickup-location action changes, scanner / lifecycle / driver
  dispatch, label-generation rewrite.
- Final all-repo retirement of the retired field / error names
  outside active mobile paths (Slice 5).

**Confirmed unchanged in Slice 4:**

- No `shanoo-api` source files changed.
- No `shanoo-portal` source files changed.
- No `from_location_id`, `origin_location_id`,
  `allowed_location_ids`, or `active_location_id` introduced in
  mobile code.
- No pickup-location, scanner, lifecycle / status, driver dispatch,
  or shipment-view rewrite. Routing, COD, and package-type
  behaviors are unchanged.

## 3. Summary

- Mobile now consumes the default-location backend contract:
  `data.membership.default_location_id` plus the hydrated
  `data.membership.default_location` (with nested `destination`).
- Mobile no longer consumes the retired ship-from-city wire shape.
  `default_ship_from_city_id` and `default_ship_from_city` are not
  on the active response type, are not parsed by the screen, and
  are not referenced anywhere in active mobile source.
- The mobile **logistics** shipment-create payload **omits
  `from_city_id`** entirely. The backend (Slice 2) derives it from
  `activeMembership.default_location_id.destination_id`.
- `default_location_id` is the **only** authority for
  shipment-create readiness on mobile. `default_location` is a
  display alias used for rendering on the Account screen; it never
  feeds the submit-eligibility decision.

**Important distinction (read this before Slice 5):**

```text
Mobile membership response (account-context wire shape):
  membership.default_location_id            -> authority field (location id)
  membership.default_location               -> hydrated display alias
  membership.default_location.destination   -> hydrated city destination

Mobile shipment-create authority for submit readiness:
  membership.default_location_id            -> the ONLY authority field

Mobile logistics POST /shipments:
  omit `from_city_id`; backend derives it from
  activeMembership.default_location_id.destination_id (Slice 2)

Retired (no active reads / writes anywhere in mobile):
  default_ship_from_city_id
  default_ship_from_city
  defaultShipFromCity*
  shipFromCity (account section key)
```

The persistence-side membership field is `default_location_id`.
The wire alias is `default_location`. The mobile screen renders the
hydrated alias for display only. **Mobile must never use
`default_location.id` / `default_location._id` as a readiness
fallback** — the reviewer blocker in §10 documents exactly that
pitfall.

## 4. Files Changed

| File                                                                  | Change                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         | Why it matters                                                                                                                                                                                                    |
| --------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `src/features/accounts/api/accountContext.ts`                         | Replaced retired membership fields (`default_ship_from_city_id`, `default_ship_from_city`) with `default_location_id` + hydrated `default_location` (with nested `destination`). Exported new types `AccountContextDefaultLocation` and `AccountContextDefaultLocationDestination`.                                                                                                                                                                                                                                                                                                                            | Single source of truth for the wire shape mobile consumes. The new types codify the persistence-vs-display split: `default_location_id` is the authority field; `default_location` is the hydrated display alias. |
| `src/features/shell/screens/AccountScreen.tsx`                        | Renamed `IdentityState.defaultShipFromCity` → `defaultLocation`. Replaced `resolveCityName` with `resolveDefaultLocationDisplay`, which reads `membership.default_location` and produces a "Location · City" string when both are present, falling back to a single name when only one is. Locale-aware (Arabic prefers `name_ar`, English prefers `name`). Settings row key/label now `defaultLocation` / `account.sections.defaultLocation`.                                                                                                                                                                 | The Account screen now displays the membership's default location, with city context from the nested destination. Retired ship-from-city display is gone.                                                         |
| `src/features/accounts/lib/capabilitySelectors.ts`                    | Renamed `showDefaultShipFromCity` → `showDefaultLocation` on `AccountPageVisibility`. The capability rule is preserved: it follows `account.manage`, not `shipments.create`.                                                                                                                                                                                                                                                                                                                                                                                                                                   | Property-name parity with the new contract; visibility rule unchanged.                                                                                                                                            |
| `src/features/accounts/lib/capabilitySelectors.test.ts`               | Updated expected property name and test labels (`showDefaultLocation`); preserved the "follows `account.manage`, not `shipments.create`" assertion.                                                                                                                                                                                                                                                                                                                                                                                                                                                            | Locks the visibility rule under the new name.                                                                                                                                                                     |
| `src/features/shipments/create/lib/createShipment.api.ts`             | Renamed contract reason `default_ship_from_city_missing` → `default_location_missing`. `evaluateCreateShipmentContractStatus` now takes `defaultLocationId`. `CreateShipmentParams` no longer accepts `fromCityId`. `buildCreateShipmentPayload({ draft })` omits `from_city_id` from the wire payload entirely. No `from_location_id` introduced.                                                                                                                                                                                                                                                             | The pure shipment-create helper no longer leaks `from_city_id` onto the wire and no longer accepts a derived city id from callers. The backend (Slice 2) owns derivation.                                         |
| `src/features/shipments/create/lib/createShipment.api.test.ts`        | Rewrote for the new contract: payload omits `from_city_id` and `from_location_id` (asserted on every payload-shape case); contract reasons use `default_location_missing`; error-extract test references `validation.member_default_location_required` and the new mismatch wire key `validation.shipment_from_city_id_member_default_location_mismatch`.                                                                                                                                                                                                                                                      | End-to-end proof the wire contract is location-only on shipment-create from the mobile pure helper.                                                                                                               |
| `src/features/shipments/create/screens/CreateShipmentScreen.tsx`      | Replaced `defaultShipFromCityId` state with `defaultLocationId`. After the reviewer fix, `loadAccountContext` reads `currentAccountContext.data?.membership?.default_location_id` **only**; the alias `default_location.id` / `_id` is no longer consulted as authority. Submit guard switched to `defaultLocationId`. `createShipment({ draft })` no longer carries `fromCityId`. Contract-blocked copy points at `shipment.submitBlockedDefaultLocation`. Active-account-mismatch and account-context-failure paths still block submit unchanged.                                                            | Locks `default_location_id` as the _single_ readiness authority. Closes the dual-field-authority gap the reviewer caught.                                                                                         |
| `src/features/shipments/create/screens/CreateShipmentScreen.test.tsx` | Account-context fixture uses `default_location_id` plus a hydrated `default_location.destination`. Mock contract evaluators now reflect real logic (so submit-eligibility tests cover the actual decision tree). New tests: (a) submit calls `createShipment` without a `fromCityId` arg; (b) missing `default_location_id` blocks submit; (c) account-context fetch failure blocks submit; (d) **regression:** `default_location_id` absent + hydrated `default_location.id` present → submit blocked, `createShipment` not called, default-location blocked message rendered. Submit-block copy key updated. | Pins the requiredness rule on the readiness authority field, the no-`fromCityId` invariant on submit, and the no-alias-fallback rule.                                                                             |
| `src/i18n/en.ts`                                                      | Replaced retired validation keys with the new wire-key set (`member_default_location_*`, `shipment_from_city_id_required`, `shipment_from_city_id_member_default_location_mismatch`, `from_city_id_invalid`). Renamed `account.sections.shipFromCity` → `defaultLocation` ("Default Location"). Renamed `shipment.submitBlockedFromCity` → `submitBlockedDefaultLocation`.                                                                                                                                                                                                                                     | UI copy aligned with the new model; old keys removed (no key drift).                                                                                                                                              |
| `src/i18n/ar.ts`                                                      | Same renames in Arabic ("الموقع الافتراضي").                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   | Arabic key parity with English.                                                                                                                                                                                   |

## 5. Final Mobile Contract

### 5.1 Account context

The mobile account-context response type covers:

```ts
type AccountContextResponse = {
  message_key?: string;
  message?: string;
  data?: {
    account?: {
      id?: string;
      name?: string;
      account_type?: string;
      is_active?: boolean;
    };
    membership?: {
      membership_id?: string | null;
      role?: string | null;
      default_location_id?: string | null;
      default_location?: AccountContextDefaultLocation | null;
    };
    capabilities?: Capabilities;
  };
};

type AccountContextDefaultLocation = {
  id?: string;
  _id?: string;
  name?: string | null;
  name_ar?: string | null;
  is_active?: boolean;
  destination_id?: string | null;
  destination?: AccountContextDefaultLocationDestination | null;
};

type AccountContextDefaultLocationDestination = {
  id?: string;
  _id?: string;
  name?: string | null;
  name_ar?: string | null;
  type?: string | null;
  is_active?: boolean;
};
```

- **Authority field:** `membership.default_location_id`. The
  shipment-create screen consults this and only this for submit
  readiness.
- **Display alias:** `membership.default_location`. The hydrated
  location object surfaces in the Account screen; it is never
  consumed for submit eligibility.
- **City context for display:** `membership.default_location.destination`.
  The Account screen reads this to render city context next to the
  location name when present.
- The retired wire fields `default_ship_from_city_id` and
  `default_ship_from_city` are not on the type and are not parsed
  anywhere.

### 5.2 Account screen display

`src/features/shell/screens/AccountScreen.tsx`:

- Reads `context.data.membership.default_location` for display.
- `resolveDefaultLocationDisplay`:
  - Returns `null` when `default_location` is absent.
  - Picks the locale-appropriate location name (Arabic prefers
    `name_ar`; English prefers `name`).
  - When the nested `destination` is present, picks a locale-
    appropriate city name.
  - Renders `<Location name> · <City name>` when both are present
    and distinct, otherwise renders whichever single name is
    present.
- The settings row label uses `account.sections.defaultLocation`
  ("Default Location" / "الموقع الافتراضي"). Visibility is gated
  on `accountVisibility.showDefaultLocation`.

### 5.3 Shipment create readiness

`src/features/shipments/create/screens/CreateShipmentScreen.tsx`:

- `loadAccountContext` reads
  `currentAccountContext.data?.membership?.default_location_id`
  **only**. There is no fallback to the hydrated alias.
- The `defaultLocationId` state is the single readiness authority.
- `evaluateCreateShipmentContractStatus({ defaultLocationId,
logisticsAccountId, activeAccountContextId })` reports the
  reasons block.
- Submit is blocked when:
  - `defaultLocationId` is missing (reason `default_location_missing`).
  - `effectiveLogisticsAccountId` does not match
    `activeAccountContextId` (reason `logistics_account_unconfirmed`).
  - `getCurrentAccountContext()` failed and both ids reset to null
    (both reasons surface).
- The screen never derives a `fromCityId` from `default_location` /
  `default_location.destination` for submission.

### 5.4 Shipment create payload

`buildCreateShipmentPayload({ draft })` (in
`src/features/shipments/create/lib/createShipment.api.ts`):

- Strips `from_city_id` unconditionally for the mobile
  logistics-origin create flow. The wire payload does not contain
  the field at all.
- Carries `to_city_id`, `delivery_type`, `handover_method`,
  `pickup_location_id` (when `branch_pickup`), `area` / `address`
  (when `to_address`), `package_type_id`, `package_count`, COD
  fields, and the sender / recipient snapshots.
- **Does not carry** `from_location_id`, `origin_location_id`,
  `active_location_id`, `allowed_location_ids`, or any retired
  ship-from-city field.
- **No client-side logistics `from_city_id` derivation.** The
  backend (Slice 2) owns it.

### 5.5 i18n

- `account.sections.shipFromCity` → `account.sections.defaultLocation`
  ("Default Location" / "الموقع الافتراضي").
- `shipment.submitBlockedFromCity` →
  `shipment.submitBlockedDefaultLocation` with default-location
  copy.
- Retired validation keys removed in `en.ts` / `ar.ts`:
  - `shipment_member_default_ship_from_city_required`
  - `shipment_member_default_ship_from_city_invalid_or_inactive`
  - `shipment_from_city_context_mismatch`
- New backend wire keys translated in `en.ts` / `ar.ts`:
  - `member_default_location_required`
  - `member_default_location_invalid_or_inactive`
  - `member_default_location_account_mismatch`
  - `member_default_location_destination_invalid`
  - `shipment_from_city_id_required`
  - `shipment_from_city_id_member_default_location_mismatch`
  - `from_city_id_invalid`

### 5.6 Explicit absences

- No `default_ship_from_city_id` in any active mobile request,
  response-parsing path, screen state, or display string.
- No `default_ship_from_city` in any active mobile request,
  response-parsing path, screen state, or display string.
- No `defaultShipFromCity*` form values, screen state, or
  display-state names anywhere in active mobile code.
- No `shipFromCity` settings-row key.
- No client-side logistics `from_city_id` derivation.
- No `from_location_id`, `origin_location_id`,
  `allowed_location_ids`, or `active_location_id` anywhere in
  mobile code.
- No customer-origin mobile shipment-create UI.

## 6. Validation / Submit Rules

In force after Slice 4:

- **`defaultLocationId` present** _and_ `effectiveLogisticsAccountId`
  matches `activeAccountContextId` _and_ reference data ready _and_
  step-two validation passes → submit may proceed; the screen calls
  `createShipment({ draft })` and the wire payload omits
  `from_city_id`.
- **`defaultLocationId` missing** → submit blocked; reason
  `default_location_missing` is added; the contract-blocked copy
  surfaces `shipment.submitBlockedDefaultLocation`; `createShipment`
  is not called.
- **Hydrated `default_location.id` (or `default_location._id`)
  present without `default_location_id`** → still blocked. The
  hydrated alias is not an authority fallback. Tested explicitly
  (§8 regression).
- **`getCurrentAccountContext()` failure** → both
  `activeAccountContextId` and `defaultLocationId` reset to null;
  contract reports both reasons; submit blocked.
- **Active account mismatch** → when
  `effectiveLogisticsAccountId` does not match
  `activeAccountContextId`, the contract reports
  `logistics_account_unconfirmed`; submit blocked.
- **No fallback to retired fields.** No code path consults
  `default_ship_from_city_id` or `default_ship_from_city`.

## 7. i18n Keys

### 7.1 New / renamed keys (Slice 4)

**`account.sections`** in `en.ts` / `ar.ts`:

- `defaultLocation`: "Default Location" / "الموقع الافتراضي".
- (Retired) `shipFromCity` removed.

**`shipment.*`** in `en.ts` / `ar.ts`:

- `submitBlockedDefaultLocation`: "Shipment submit is blocked
  until your default location is confirmed." / "تم حظر إنشاء
  الشحنة حتى يتم تأكيد الموقع الافتراضي."
- (Retired) `submitBlockedFromCity` removed.

**`validation.*`** in `en.ts` / `ar.ts` (translations for the
backend wire-key vocabulary surfaced by `extractCreateShipmentError`):

- `member_default_location_required`
- `member_default_location_invalid_or_inactive`
- `member_default_location_account_mismatch`
- `member_default_location_destination_invalid`
- `shipment_from_city_id_required`
- `shipment_from_city_id_member_default_location_mismatch`
- `from_city_id_invalid`

### 7.2 Retired keys

These keys are **gone** from `en.ts` / `ar.ts` and have no active
references in mobile code:

- `validation.shipment_member_default_ship_from_city_required`
- `validation.shipment_member_default_ship_from_city_invalid_or_inactive`
- `validation.shipment_from_city_context_mismatch`
- `account.sections.shipFromCity`
- `shipment.submitBlockedFromCity`

## 8. Tests Added / Updated

| Test file                                                             | Cases added / updated                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            | Purpose                                                                                                                                             |
| --------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| `src/features/accounts/lib/capabilitySelectors.test.ts`               | Renamed expected property to `showDefaultLocation` across the matrix; updated test labels; preserved the "follows `account.manage`, not `shipments.create`" and "language / logout always visible" assertions; preserved the membership-only-controlled `showMembers` assertion.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 | Locks the visibility rule under the new property name.                                                                                              |
| `src/features/shipments/create/lib/createShipment.api.test.ts`        | Asserts `buildCreateShipmentPayload({ draft })` omits `from_city_id` and `from_location_id` on every payload-shape case (id-first draft, COD + branch pickup variant, the live `createShipment` POST). Contract reasons use `default_location_missing`. Error-extract test references `validation.member_default_location_required`. Mismatch-error test references `validation.shipment_from_city_id_member_default_location_mismatch`.                                                                                                                                                                                                                                                                                                                                                                                                                                                         | Pins the wire-omits-`from_city_id` invariant from the pure helper, the new contract-status reason name, and the new error-key vocabulary.           |
| `src/features/shipments/create/screens/CreateShipmentScreen.test.tsx` | Account-context fixture now returns `default_location_id` plus a fully populated hydrated `default_location.destination`. Mock evaluators reflect real contract logic so submit-eligibility tests exercise the real decision tree. New tests: (a) submit on a logistics-ready context calls `createShipment` without a `fromCityId` arg (asserts the call payload has no `fromCityId` key, only `draft`); (b) missing `default_location_id` blocks submit and `createShipment` is not called; (c) account-context fetch failure blocks submit; (d) **regression for the reviewer blocker** — `default_location_id: null` plus a hydrated `default_location.id` (with nested destination) does NOT make submit ready: `createShipment` is not called and the default-location blocked message ("Shipment submit is blocked until your default location is confirmed.") is rendered in the screen. | Pins the readiness-authority-only-on-`default_location_id` rule, the no-`fromCityId` submit invariant, and the no-alias-fallback-as-authority rule. |

## 9. Verification Evidence

Commands run from `shanoo-mobile/` after the reviewer-fix pass:

| Command                                                                              | Result                          |
| ------------------------------------------------------------------------------------ | ------------------------------- |
| `npx vitest run src/features/accounts/lib/capabilitySelectors.test.ts`               | **PASS** — 12/12                |
| `npx vitest run src/features/shipments/create/lib/createShipment.api.test.ts`        | **PASS** — 9/9                  |
| `npx vitest run src/features/shipments/create/screens/CreateShipmentScreen.test.tsx` | **PASS** — 10/10                |
| `npm test` (full suite)                                                              | **PASS** — 25 files / 229 tests |
| `npx tsc --noEmit`                                                                   | **PASS** — clean                |
| `git diff --check`                                                                   | **PASS** — no whitespace issues |

### Greps

```
$ grep -rn 'default_ship_from_city_id|default_ship_from_city|defaultShipFromCity|shipFromCity|shipment_member_default_ship_from_city|shipment_from_city_context_mismatch' src
```

**0 matches.** The retired field family is not present in active
mobile source, screen state, display strings, or i18n keys.

```
$ grep -rn 'from_location_id|origin_location_id|allowed_location_ids|active_location_id' src
```

3 matches — all `.not.toHaveProperty('from_location_id')` test
assertions in `src/features/shipments/create/lib/createShipment.api.test.ts`
proving no client-side origin-location field is written. **Zero
production-source matches.**

```
$ grep -rn 'from_city_id' src/features/shipments/create
```

7 matches in `createShipment.api.test.ts` only:

- 1 `it(...)` label and 1 describe-block label documenting the
  payload-omits-`from_city_id` rule.
- 3 `.not.toHaveProperty('from_city_id')` assertions.
- 2 references to the active backend wire key
  `validation.shipment_from_city_id_member_default_location_mismatch`
  (translated in i18n; surfaced by the error-extract path).

**Zero production shipment-create source matches.** No mobile code
path reads or writes `from_city_id` in active flows.

## 10. Reviewer Finding And Fix

### 10.1 Dual-field authority read on shipment-create readiness

- **Original risk.** `CreateShipmentScreen.loadAccountContext`
  resolved the readiness authority with a multi-step fallback:

  ```ts
  const resolvedDefaultLocationId =
    membership?.default_location_id ||
    membership?.default_location?.id ||
    membership?.default_location?._id ||
    null;
  setDefaultLocationId(resolvedDefaultLocationId);
  ```

  This treated the hydrated display alias's id as fallback authority
  for shipment-create readiness. `default_location_id` is the
  persisted authority field — the wire response delivers it
  separately precisely so clients can distinguish authority from
  display. `default_location` is the hydrated alias the screen uses
  to render labels; using its id as a readiness fallback was a
  dual-field authority read and would let mobile submit a shipment
  whenever the hydrated alias rendered, even if the underlying
  authority field was unset.

- **Final fix.** `loadAccountContext` now reads the authority field
  exclusively:

  ```ts
  setDefaultLocationId(currentAccountContext.data?.membership?.default_location_id || null);
  ```

  No fallback to the hydrated alias. `default_location` remains
  available on the response type for display use in the Account
  screen, but it is never consulted for submit eligibility.

- **Tests proving it.**
  - `CreateShipmentScreen.test.tsx` — "blocks submit when
    `membership.default_location_id` is absent even though hydrated
    `default_location.id` is present (no fallback authority)":
    fixture sets `default_location_id: null` and a fully populated
    hydrated `default_location.id` + nested destination; the test
    fills a valid shipment form, attempts submit, and asserts (a)
    `createShipment` was not called and (b) the default-location
    blocked message ("Shipment submit is blocked until your default
    location is confirmed.") is rendered.
  - The pre-existing "missing default location blocks submit" test
    (membership `{}`) and the "account-context fetch failure blocks
    submit" test continue to pass and pin the broader authority
    invariant.

### 10.2 Re-review verdict

**Reviewer approved Slice 4 after this fix.** No mobile Slice 4
blockers remain. Merge / approval is deferred until the user
issues that step.

## 11. Deferred Work

### Slice 5 — Final retirement

- Grep all three repos (`shanoo-api`, `shanoo-portal`,
  `shanoo-mobile`) for retired field / error names outside
  `docs/architecture/default-location/**` and the `tests/**`
  negative-assertion blocks.
- Remove any leftover defensive branches in client code.
- Confirm no stray indexes, no doc drift, no untouched
  ship-from-city fixtures in any repo.

### Customer-origin mobile create

- No customer-origin mobile shipment-create UI was invented in
  Slice 4. The mobile flow remains logistics-only.
- If mobile later adds a customer-origin create surface, that flow
  must send an explicit `from_city_id` because the backend
  (Slice 2) rejects customer-origin omission with
  `validation.shipment_from_city_id_required`. The customer-origin
  path is **not** allowed to reuse the logistics omit-and-derive
  rule.

## 12. Safety Checklist

- [x] **No compatibility shim.** The mobile app does not silently
      rewrite `default_ship_from_city_id` to `default_location_id`
      anywhere. The retired field name is rejected at the backend
      validator (Slice 1) and has no active reads on the mobile side.
- [x] **No dual-field authority read.** Shipment-create readiness
      consults `membership.default_location_id` only. The hydrated
      `default_location.id` / `_id` is not used as a readiness
      fallback (the regression test in §8 / §10 pins this).
- [x] **No fallback from `default_ship_from_city_id`.** No code
      path on mobile reads the retired authority field.
- [x] **No `default_ship_from_city` reads.** The retired hydrated
      city alias is not parsed by any mobile screen, helper, or test
      fixture in active flows.
- [x] **No `defaultShipFromCity*` names in active code.**
      Screen state, prop names, helper signatures, and i18n keys all
      use the new `defaultLocation` family. Greps confirm zero
      matches in `src/`.
- [x] **No logistics `from_city_id` in the final POST.** The
      `buildCreateShipmentPayload` builder strips `from_city_id`
      unconditionally for the mobile logistics-origin flow.
- [x] **No `from_location_id` / `origin_location_id` /
      `active_location_id` / `allowed_location_ids`.** Greps return
      zero matches in `src/`; only `.not.toHaveProperty('from_location_id')`
      test assertions exist.
- [x] **No single-active-location fallback.** When the active
      membership has no default location, the screen blocks submit
      with the default-location copy; it does not fall back to a
      pickup-location's destination, an active-locations list, or any
      other heuristic.
- [x] **No backend edits.** Working tree contains zero changes
      in `shanoo-api/**` outside this `docs/architecture/default-location/`
      handoff document.
- [x] **No portal edits.** Working tree contains zero changes in
      `shanoo-portal/**`.
- [x] **No customer-origin mobile UI invented.** The mobile flow
      remains logistics-only. Future customer-origin support is
      flagged in §11 with the explicit `from_city_id` requirement.
- [x] **No pickup / scanner / lifecycle / driver-dispatch
      rewrite.** Routing, COD, package-type, pickup-location, and
      shipment-view behaviors are unchanged.
- [x] **No unrelated refactors or broad UI redesign.** Only the
      files in §4.
- [x] **Tests passed.** Focused suites (12 + 9 + 10) and the full
      vitest run (25 files / 229 tests) all green; `tsc --noEmit`
      clean; `git diff --check` clean.
- [x] **Reviewer approved after fix.** One preliminary blocker
      (dual-field authority fallback in `loadAccountContext`) was
      fixed on the same branch with a dedicated regression test;
      re-review approved the post-fix state.
