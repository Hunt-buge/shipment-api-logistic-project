> **Historical note — superseded.** This default-location planning / slice document has been folded into active architecture docs. Current code-backed truth lives in [`capability-model.md`](../../architecture/capability-model.md) for account-context membership shape, [`shipment-lifecycle-architecture.md`](../../architecture/shipment-lifecycle-architecture.md) for shipment-create origin derivation, and [`master-data-phase1.md`](../../architecture/master-data-phase1.md) for location/destination data meaning. Code and tests remain authoritative.
> Do not treat this archived document as current implementation truth.

# Slice 3 Completed Work

Handoff document for the Default Location clean-break plan, Slice 3
(portal contract). Read this before starting Slice 4 (mobile) or
Slice 5 (final retirement) — it captures the _current_ portal
shape, the persistence-vs-display distinction the portal already
enforces, and the deferred-vs-completed split so client-side
builders do not reintroduce client-side `from_city_id` derivation,
re-add the retired `default_ship_from_city_id` field, or weaken the
logistics requiredness invariant.

## 1. Status

- **Repo:** `shanoo-portal`.
- **Branch:** `feature/default-location-slice-3`.
- **Base:** `origin/main` at
  `4d5838d Merge branch 'feature/portal-unified-phone-input'`
  (which builds on
  `88ea204 Add unified portal phone input` and
  `308bcc0 Merge branch 'fix/default-ship-from-city-context'`).
- **Commit hash:** Not committed yet. The Slice 3 changes live as
  uncommitted edits on `feature/default-location-slice-3`; the
  merge commit will be assigned when the user issues the approval /
  merge step.
- **Approval status:**
  - Builder: complete.
  - Reviewer: **approved.** Three preliminary reviewer blockers
    were raised across two re-review rounds and fixed on the same
    branch:
    1. **Logistics member default location must be required in the
       portal.** Initial implementation kept a "None" sentinel and
       the mutations sent `default_location_id: null` for empty
       selections. Fixed: the modal blocks submission for logistics
       contexts when the field is empty, the `__none__` SelectItem
       is gone, and the mutation builders only emit
       `default_location_id` when truthy.
    2. **`form.watch('defaultLocationId')` triggered the
       `react-hooks/incompatible-library` lint warning.** Fixed by
       switching to `useWatch({ control: form.control, name:
'defaultLocationId' })`. (Switching to `useWatch` unmasked
       a pre-existing `react-hooks/set-state-in-effect` finding on
       the locations-loading effect's reset branch; that branch was
       suppressed with a documented eslint-disable comment because
       the reset is the intended "reset external state when the
       owning context changes" pattern.)
    3. **Logistics member edit regressed when the saved
       `member.default_location_id` was no longer in the active
       `/locations` response.** The fallback option rendered in the
       trigger but submit validation rejected it because
       `locationOptions.some(...)` was strictly required. Fixed
       with the preferred approach: in _edit_ mode only, the
       handler also accepts `data.defaultLocationId ===
member.default_location_id` even when the id is not in the
       active list. Empty submits, arbitrary unknown ids, and
       create-mode submission of a stale id are still all rejected.
- **Date:** 2026-05-05.

## 2. Scope

**Slice 3 scope (implemented):**

- Portal account-context parses
  `data.membership.default_location_id` and the hydrated
  `data.membership.default_location` (with nested `destination`).
  Exposes a clear shape that distinguishes location authority from
  city geography:
  - `defaultLocationId` (the membership's location id)
  - `defaultLocation` (hydrated location object)
  - `defaultLocationDestinationId` (the city id for UI comparison)
- Member account/member typing replaces `default_ship_from_city_id`
  / `default_ship_from_city` with `default_location_id` /
  `default_location`.
- Member forms (`MemberFormModal`, `AccountDetailsView`,
  `UsersView`) load account-scoped `/locations` (active only) and
  submit `default_location_id` for logistics; customer / operator
  payloads omit the field.
- Logistics member create/edit **requires** a default location at
  the modal layer, with `accounts_ui.default_location_required`
  copy. Empty submission is blocked; `null` is never on the wire.
- Logistics member edit gracefully accepts a saved
  `member.default_location_id` that is no longer in the active
  `/locations` response, so unrelated edits save without forcing
  re-selection.
- `CreateShipmentDialog` consumes `defaultLocationDestinationId`
  for client-side same-city detection and "Delivery through"
  option filtering. The wire payload omits `from_city_id` entirely
  for logistics-origin creates — the backend derives it from the
  active member's default location (Slice 2).
- The single-active-location fallback for logistics shipment origin
  is removed.
- `accounts_ui.default_ship_from_city_*` i18n keys renamed to
  `accounts_ui.default_location_*` with "Default Location" copy in
  English and Arabic; new `accounts_ui.default_location_required`
  key added for the modal block.
- Tests rewritten across all five touched modules.

**Explicit non-goals (deferred):**

- Backend changes (Slice 1 + Slice 2 already shipped).
- Mobile changes (Slice 4).
- Any shipment `from_location_id` or other shipment-level
  origin-location field.
- Customer-origin shipment-create UI invention. The portal flow
  remains logistics-only.
- Multi-location access, active-location picker, admin override.
- Pickup-location action changes, driver dispatch rewrite,
  shipment lifecycle / status changes.
- Final all-repo retirement of the retired field/error names
  outside active portal paths (Slice 5).

**Confirmed unchanged in Slice 3:**

- No `shanoo-api` files changed.
- No `shanoo-mobile` files changed.
- No `from_location_id`, `origin_location_id`,
  `allowed_location_ids`, or `active_location_id` introduced.
- No pickup-location, action button, lifecycle/status, driver
  dispatch, or shipment-create routing-rule rewrite.

## 3. Summary

- Account context parses
  `data.membership.default_location_id` and the hydrated
  `data.membership.default_location` (with nested `destination`)
  per the Slice 1 wire contract.
- Account context exposes three distinct values so callers never
  confuse a location id with a city id:
  - `defaultLocationId` — the membership's location id.
  - `defaultLocation` — the hydrated alias for display.
  - `defaultLocationDestinationId` — the city id (resolved from
    the populated `default_location.destination_id` or, when only
    the nested object is populated, from `default_location.destination.id`).
- Member forms load **account-scoped** active `/locations` (no
  more `/destinations?type=city` query). The modal posts
  `default_location_id`; the retired `default_ship_from_city_id`
  is gone from request payloads.
- Logistics member create/edit **requires** a default location at
  the modal layer. Empty submission is blocked client-side with
  `accounts_ui.default_location_required` and the mutation never
  has a chance to send `default_location_id: null`. The "None"
  SelectItem was removed entirely from the logistics selector.
- Customer / operator memberships remain **exempt**: the selector
  is hidden, the field is omitted from their payloads, and the
  Slice 1 backend exemption is preserved.
- Logistics edit gracefully handles a saved
  `member.default_location_id` that is no longer in the active
  `/locations` response: the fallback option still renders, and
  the submit handler accepts the id when (and only when)
  `mode === 'edit'` and `data.defaultLocationId ===
member.default_location_id`. This lets unrelated edits save
  without forcing re-selection. Arbitrary invalid ids that match
  neither the active list nor the saved member default still
  surface `accounts_ui.default_location_invalid`.
- Create mode cannot use a stale fallback. The fallback predicate
  is gated on `mode === 'edit' && Boolean(member?.default_location_id)`,
  and the SelectContent for create exposes only real active
  options.
- `CreateShipmentDialog` no longer consumes
  `defaultShipFromCityId`. It reads `defaultLocationDestinationId`
  from the account context for client-side same-city detection
  and "Delivery through" option filtering only. The slot is never
  user-editable and the wire payload no longer carries
  `from_city_id`.
- The single-active-location fallback for logistics shipment
  origin is **removed**. If the active member has no default
  location, step-1 surfaces a "default location" explainer and
  blocks Next; the dialog never silently uses an account location's
  destination as the from-city.
- The retired `default_ship_from_city*` field names are no longer
  read or written anywhere in active portal code.

**Important distinction (read this before Slice 4 / 5):**

```text
Portal response fields (account-context wire shape):
  membership.default_location_id          -> location id
  membership.default_location             -> hydrated location object
  membership.default_location.destination -> city destination

Portal UI comparison field:
  defaultLocationDestinationId            -> city id only

Logistics create POST:
  omit `from_city_id`; backend derives it from
  activeMembership.default_location_id.destination_id (Slice 2)

Retired (no active reads / writes anywhere in portal):
  default_ship_from_city_id
  default_ship_from_city
  defaultShipFromCity*
```

The persistence-side membership field is `default_location_id`.
The wire alias is `default_location`. The portal exposes both
plus a derived `defaultLocationDestinationId` shortcut for the
city id. **Backend service code reads
`activeMembership.default_location_id.destination_id` (the
populated membership field, per Slice 2 §5).** The portal must
not pass a derived city id to the backend on shipment-create.

## 4. Files Changed

| File                                                                        | Change                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             | Why it matters                                                                                                                                                                     |
| --------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `src/lib/account-context/account-context.tsx`                               | Replaced the legacy `defaultShipFromCityId` parsing (with its top-level fallback) with a strict parser for `data.membership.default_location_id` and the hydrated `data.membership.default_location` (nested `destination`). Exposes `defaultLocationId`, `defaultLocation`, `defaultLocationDestinationId`. Added `normalizeDefaultLocation` and `normalizeDefaultLocationDestination` helpers.                                                                                                                                                                                                                   | Single source of truth for default-location consumers across the portal. The naming distinguishes location authority from city geography so future callers cannot confuse the two. |
| `src/lib/account-context/account-context.test.tsx`                          | Rewrote the mapping matrix for the new shape. Added negative tests proving the retired `default_ship_from_city_id` / `default_ship_from_city` fields are not consumed even when present at the top level or under membership.                                                                                                                                                                                                                                                                                                                                                                                      | Pins the parser against legacy-fixture leakage.                                                                                                                                    |
| `src/features/accounts/components/account-details/types.ts`                 | `Member.default_location_id` and hydrated `Member.default_location` (with nested `destination`); `MemberFormValues.defaultLocationId`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                             | Aligns the local type contract with the backend response.                                                                                                                          |
| `src/features/accounts/components/account-details/MemberFormModal.tsx`      | Switched to `useWatch({ control: form.control, name: 'defaultLocationId' })` for compiler-friendly subscription. Member form selector loads `/locations?account_id=…&include_inactive=false` (no more `/destinations?type=city`). Required for logistics: `handleSubmitMember` blocks empty submit with `accounts_ui.default_location_required` and rejects ids that are neither in active options nor — only in edit mode — equal to `member.default_location_id`. The `__none__` SelectItem is removed for logistics. The locations-loading effect's reset branch carries one documented eslint-disable comment. | Locks the logistics requiredness invariant client-side and lets unrelated edits save when the existing default location has been deactivated.                                      |
| `src/features/accounts/components/account-details/MemberFormModal.test.tsx` | Switched the cities-mock fixture to a `/locations` mock. Logistics required-error test, selected-location submit test, no-`None`-option test. Customer exemption test. New describe block `MemberFormModal — logistics edit fallback for stale member.default_location_id` with three tests: stale-fallback edit accepts unrelated edits without re-selection (payload preserves the saved id), edit-mode empty submit still blocks, create mode does not render a stale fallback.                                                                                                                                 | Pins the requiredness rule, the stale-fallback acceptance, the create-mode strict path, and the customer exemption.                                                                |
| `src/features/accounts/components/account-details/MembersSection.tsx`       | Added `accountId` prop forwarded to `MemberFormModal`; `onSubmitMember` payload type renamed from `defaultShipFromCityId` to `defaultLocationId`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                  | Lets the modal scope the locations query to the account it manages.                                                                                                                |
| `src/features/accounts/components/AccountDetailsView.tsx`                   | Mutation builder emits `default_location_id` only when truthy for logistics: `data.account_type === 'logistics' && formData.defaultLocationId ? { default_location_id: ... } : {}`. Customer / operator payloads omit the field entirely.                                                                                                                                                                                                                                                                                                                                                                          | Enforces the "no `null` for logistics" wire invariant.                                                                                                                             |
| `src/features/accounts/components/AccountDetailsView.test.tsx`              | Replaced "logistics POST sends `null`" with "logistics empty submit is blocked at the modal — no POST fired". The selected-location case asserts `not.toBeNull()`. Customer exemption case asserts both `default_location_id` and `default_ship_from_city_id` absent.                                                                                                                                                                                                                                                                                                                                              | Pins the wire invariant from the operator-admin path.                                                                                                                              |
| `src/features/users/components/UsersView.tsx`                               | Same mutation guard pattern; passes `activeAccount.id` to the modal as `accountId`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                | Active-account path mirrors the operator-admin path.                                                                                                                               |
| `src/features/users/components/UsersView.test.tsx`                          | Same test pattern for `/accounts/users` endpoints.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 | Pins the wire invariant from the active-account path.                                                                                                                              |
| `src/features/shipments/components/CreateShipmentDialog.tsx`                | Replaced `defaultShipFromCityId` with `defaultLocationDestinationId` from the account context. Removed the auto-fill ref, the source-tracking metadata, and the single-active-location fallback. The hidden from-city slot is mirrored from `defaultLocationDestinationId` solely for client-side same-city / delivery-through filtering; the wire payload omits `from_city_id`. Step-1 explainer copy updated to "default location" language.                                                                                                                                                                     | Lets the backend (Slice 2) own `from_city_id` derivation; removes the hidden-default risk the plan called out.                                                                     |
| `src/features/shipments/components/CreateShipmentDialog.test.tsx`           | Rewrote for the new contract: payload omits `from_city_id` and `from_location_id`; no single-active-location fallback; "default location" explainer for missing default; default destination re-mirrors on account switch; service-error matrix unchanged.                                                                                                                                                                                                                                                                                                                                                         | End-to-end proof the wire contract is location-only on shipment-create.                                                                                                            |
| `src/features/shipments/lib/create-shipment-form.ts`                        | Payload shape (`LogisticsCreateShipmentPayload`) and builder strip `from_city_id` entirely (backend derives). The draft retains `from_city_id` for client-side same-city / delivery-through logic only. Comments updated to describe the rule, not the slice.                                                                                                                                                                                                                                                                                                                                                      | The pure form module no longer leaks `from_city_id` onto the wire.                                                                                                                 |
| `src/features/shipments/lib/create-shipment-form.test.ts`                   | Asserts the payload always omits `from_city_id` (non-empty draft, empty draft, same-city) and never includes `from_location_id`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   | Pins the build-payload contract.                                                                                                                                                   |
| `src/messages/en.json`, `src/messages/ar.json`                              | Renamed `accounts_ui.default_ship_from_city_*` → `accounts_ui.default_location_*` with "Default Location" copy. Added `accounts_ui.default_location_required` for the logistics required block.                                                                                                                                                                                                                                                                                                                                                                                                                    | UI copy aligned with the new model; old keys are gone (no key drift).                                                                                                              |

## 5. Final Contract

### 5.1 Account context (consumer view)

`useAccountContext()` exposes:

```ts
type AccountContextValue = {
  // ... existing fields ...
  defaultLocationId: string | null;
  defaultLocation: PortalDefaultLocation | null;
  defaultLocationDestinationId: string | null;
  // ... existing fields ...
};

type PortalDefaultLocation = {
  id: string;
  name: string | null;
  name_ar: string | null;
  is_active: boolean;
  destination_id: string | null;
  destination: PortalDefaultLocationDestination | null;
};

type PortalDefaultLocationDestination = {
  id: string;
  name: string | null;
  name_ar: string | null;
  type: string | null;
  is_active: boolean;
};
```

- `defaultLocationId` reflects `data.membership.default_location_id`
  (or, when only the alias is populated, `default_location.id`).
- `defaultLocation` is the hydrated alias (with nested
  `destination`).
- `defaultLocationDestinationId` is the city id resolved from
  `default_location.destination_id` (or the nested
  `destination.id`). This is the value any city-level UI should
  consume.

When membership is absent, all three resolve to `null`. When the
context fetch errors, all three reset to `null`. There is no
legacy-field fallback.

### 5.2 Member create / edit request

Accepted field on `POST /accounts/users`,
`POST /accounts/:accountId/members`, `PATCH /accounts/users/:userRoleId`,
and `PATCH /accounts/:accountId/members/:userRoleId`:

- `default_location_id`: Logistics-only. Present and non-empty
  on every logistics payload. **Omitted entirely** for customer /
  operator payloads.
- `default_ship_from_city_id`: **never sent**. Backend rejects if
  present (Slice 1).

The portal modal blocks logistics empty submission so the wire
layer never has to send `null`.

### 5.3 Logistics member modal behavior

| Path                                                                     | Behavior                                                                                                        |
| ------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------- |
| Logistics create with no selection                                       | Blocked at the modal with `accounts_ui.default_location_required`; mutation never invoked.                      |
| Logistics create with active option selected                             | Submits `default_location_id: <id>`.                                                                            |
| Logistics create with stale id                                           | Cannot happen via UI — the SelectContent only contains active options for create.                               |
| Logistics edit with empty existing default and no selection              | Blocked with `accounts_ui.default_location_required`.                                                           |
| Logistics edit with saved default in active list                         | Submits the saved id verbatim or whatever the operator newly selects.                                           |
| Logistics edit with **stale** saved default (not in active `/locations`) | Fallback option renders in the trigger; saving unrelated edits succeeds and the payload preserves the saved id. |
| Logistics edit with arbitrary id (neither active nor saved)              | Blocked with `accounts_ui.default_location_invalid`.                                                            |
| Customer / operator create or edit                                       | Selector hidden; field omitted from payload.                                                                    |

### 5.4 Shipment create payload (logistics, the only portal flow)

`POST /shipments` payload:

- Uses `defaultLocationDestinationId` from the account context
  for **client-side same-city / delivery-through UI logic only**.
  The slot is never user-editable and never on the wire.
- **Omits `from_city_id`** entirely. The backend derives it from
  `activeMembership.default_location_id.destination_id`
  (Slice 2 §5.2).
- Carries `to_city_id`, `delivery_type`, `fulfillment_type:
'network'`, sender/recipient snapshots, `package_type_id`,
  `package_count`, COD fields, and (depending on the "Delivery
  through" pick) one of `pickup_location_id`, `partner_id`,
  `route_chain.hops`.
- **Never carries** `origin_account_id`, `planned_account_id`,
  `handover_method`, `from_location_id`, or any retired
  ship-from-city field.
- **No client-side logistics `from_city_id` derivation.** The
  backend owns it.
- **No single-active-location fallback.** When the active member
  has no default location, step 1 surfaces a "default location"
  explainer and blocks Next.
- **Customer-origin UI is not invented in this slice.** The
  portal flow is logistics-only today. If a future portal flow
  adds customer-origin shipment creation, that flow must send
  an explicit `from_city_id` because the backend rejects
  customer-origin omission with
  `validation.shipment_from_city_id_required` (Slice 2 §5.3).

### 5.5 i18n

- `accounts_ui.default_ship_from_city_*` keys renamed to
  `accounts_ui.default_location_*` in `en.json` and `ar.json`.
- New `accounts_ui.default_location_required` key added for the
  logistics required block.
- Both English and Arabic copy updated to "Default Location"
  language. The retired keys are gone (no key drift).
- Full key inventory and the wire keys the portal surfaces
  (e.g. `validation.member_default_location_*`,
  `validation.shipment_from_city_id_*`,
  `validation.from_city_id_invalid`) live in §7.

### 5.6 Explicit absences

- No `default_ship_from_city_id` in any active portal request or
  response-parsing path.
- No `default_ship_from_city` in any active portal request or
  response-parsing path.
- No `defaultShipFromCity*` form values, hook outputs, or
  display-state names anywhere in active portal code.
- No client-side logistics `from_city_id` derivation.
- No single-active-location fallback for shipment origin.
- No `from_location_id`, `origin_location_id`,
  `allowed_location_ids`, `active_location_id` anywhere in
  portal code.

## 6. Validation, Form, And Submit Rules

**Account-context parsing** (`account-context.tsx`):

- Membership absent → all three default-location values resolve
  to `null`.
- `default_location` malformed (no usable id) → all three resolve
  to `null`.
- Retired `default_ship_from_city_id` / `default_ship_from_city`
  on the response (top level or under membership) is **ignored**
  (negative tests pin this).
- The `defaultLocationDestinationId` shortcut prefers
  `default_location.destination_id` and falls back to the nested
  `destination.id` when only the populated object is present.

**Member form** (`MemberFormModal.tsx`):

- Form schema field is `defaultLocationId: z.string()`, defaulted
  to `member?.default_location_id ?? ''`.
- Subscription: `useWatch({ control: form.control, name:
'defaultLocationId' })` (compiler-friendly; replaces the
  pre-existing `form.watch(...)` warning).
- Selector: account-scoped active locations from
  `/locations?account_id=<active>&include_inactive=false`. No
  `/destinations?type=city` query. No `__none__` SelectItem for
  logistics. A "saved location unavailable" fallback option
  renders only when the form's current value is non-empty and not
  in the loaded options list.
- Submit guard for logistics:
  1. `data.defaultLocationId` non-empty (else
     `accounts_ui.default_location_required`).
  2. Either `existsInActiveOptions` OR (in edit mode only)
     `data.defaultLocationId === member?.default_location_id`
     (else `accounts_ui.default_location_invalid`).
- Customer / operator: the whole logistics block is skipped; the
  selector is not rendered; the form submits without the field.

**Mutations** (`AccountDetailsView.tsx`, `UsersView.tsx`):

- Logistics: `data.account_type === 'logistics' &&
formData.defaultLocationId ? { default_location_id: ... } : {}`.
  Defense-in-depth: if a malformed form ever surfaced an empty
  string, the mutation still falls to `{}` rather than sending
  `null`.
- Customer / operator: `{}` — the field is omitted from the
  payload entirely.

**Shipment create dialog** (`CreateShipmentDialog.tsx`):

- Reads `defaultLocationDestinationId` from the account context.
- Single mirror effect: when `open` and `defaultLocationDestinationId`
  changes (or `activeAccountId` changes), seed `draft.from_city_id`
  for client-side detection.
- Step-1 validation surfaces the "default location" explainer
  when the slot is empty (the active member has no default
  location set).
- Payload builder (`buildLogisticsCreateShipmentPayload`) **strips
  `from_city_id`** unconditionally for logistics-origin creates.

## 7. i18n Keys

### 7.1 New / renamed keys (Slice 3)

In `src/messages/en.json` and `src/messages/ar.json`:

- `accounts_ui.default_location_label` ("Default Location" / "الموقع الافتراضي").
- `accounts_ui.default_location_placeholder`.
- `accounts_ui.default_location_empty_option` (still in the
  catalogue for non-logistics flows that may surface the
  "None" copy elsewhere; the logistics modal does not render it).
- `accounts_ui.default_location_missing_label` (used for the
  "saved location unavailable" fallback option in edit mode).
- `accounts_ui.default_location_invalid`.
- `accounts_ui.default_location_required` (new — surfaces from
  the modal block when logistics empty submission is attempted).

### 7.2 Retired keys

These keys are **gone** from `en.json` / `ar.json` and have no
active references:

- `accounts_ui.default_ship_from_city_label`
- `accounts_ui.default_ship_from_city_placeholder`
- `accounts_ui.default_ship_from_city_empty_option`
- `accounts_ui.default_ship_from_city_missing_label`
- `accounts_ui.default_ship_from_city_invalid`

The portal does not translate the backend's
`validation.member_default_location_*` /
`validation.shipment_from_city_id_*` /
`validation.from_city_id_invalid` wire keys locally — these are
surfaced by the shared `useApiMessageResolver` against the
backend's English copy. The `npm run i18n:check` warning list
mirrors the same long-standing pre-existing condition for
shipment / partner / coverage / event keys.

## 8. Tests Added / Updated

| Test file                                                                   | Cases added / updated                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   | Purpose                                                                                                                 |
| --------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| `src/lib/account-context/account-context.test.tsx`                          | Replaced the entire `defaultShipFromCityId` mapping matrix with a `defaultLocation` parsing matrix: extracts `defaultLocationId` from `membership.default_location_id`; derives the location id from the hydrated alias when the bare-id slot is absent; uses the nested destination id when `default_location.destination_id` is absent but the destination object is populated; resolves to null when membership is absent / `default_location` is null / the alias is malformed; does NOT consume retired `default_ship_from_city_id` / `default_ship_from_city` at the top level OR nested under membership; resets all three values when the context fetch errors. | Pins the parser against legacy-fixture leakage and codifies the three exposed values' semantics.                        |
| `src/features/accounts/components/account-details/MemberFormModal.test.tsx` | Updated the cities-mock fixture to a `/locations` mock. Logistics required-error block test, selected-location submit test (asserts `defaultLocationId` and not `defaultShipFromCityId`), no-`None`-option assertion, customer exemption assertion. New `MemberFormModal — logistics edit fallback for stale member.default_location_id` describe block: (a) stale-fallback edit accepts unrelated edits without re-selection and the payload preserves the saved id, (b) edit-mode empty submit is still blocked, (c) create mode does not render a stale fallback.                                                                                                    | Locks the requiredness rule, the stale-fallback acceptance, the create-mode strict path, and the customer exemption.    |
| `src/features/accounts/components/AccountDetailsView.test.tsx`              | Replaced "logistics POST sends `null`" with "logistics empty submit is blocked at the modal — no POST fired". The selected-location case asserts both the expected `default_location_id` value and `not.toBeNull()`. Customer-exemption case asserts both `default_location_id` and the retired `default_ship_from_city_id` are absent.                                                                                                                                                                                                                                                                                                                                 | Pins the wire invariant from the operator-admin path.                                                                   |
| `src/features/users/components/UsersView.test.tsx`                          | Same shape for `/accounts/users` endpoints: blocked-at-modal test for empty logistics submit, `not.toBeNull()` assertion on selected-location case, customer-exemption assertion.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       | Pins the wire invariant from the active-account path.                                                                   |
| `src/features/shipments/components/CreateShipmentDialog.test.tsx`           | Rewrote for the new contract. Account-context fixtures use `defaultLocationDestinationId` / `defaultLocation`. Asserts the payload omits `from_city_id` (and `from_location_id`, `default_ship_from_city_id`). Asserts no single-active-location fallback. Step-1 "default location" explainer test. Reseeds-on-account-switch test. Service-error mapping matrix preserved.                                                                                                                                                                                                                                                                                            | End-to-end proof the wire contract is location-only on shipment-create and the single-active-location fallback is gone. |
| `src/features/shipments/lib/create-shipment-form.test.ts`                   | Asserts the payload always omits `from_city_id` (non-empty draft, empty draft, same-city). Asserts no `from_location_id`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               | Pins the pure-builder contract.                                                                                         |

## 9. Verification Evidence

Commands run from `shanoo-portal/` after the final reviewer-approved
state (vite + vitest + ESLint + i18n key-check + git):

| Command                                                                                 | Result                                                                                                                                                                                                                                                                                                                             |
| --------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `npm test -- src/lib/account-context/account-context.test.tsx`                          | **PASS** — 11/11                                                                                                                                                                                                                                                                                                                   |
| `npm test -- src/features/accounts/components/account-details/MemberFormModal.test.tsx` | **PASS** — 13/13                                                                                                                                                                                                                                                                                                                   |
| `npm test -- src/features/accounts/components/AccountDetailsView.test.tsx`              | **PASS** — 14/14                                                                                                                                                                                                                                                                                                                   |
| `npm test -- src/features/users/components/UsersView.test.tsx`                          | **PASS** — 7/7                                                                                                                                                                                                                                                                                                                     |
| `npm test -- src/features/shipments/components/CreateShipmentDialog.test.tsx`           | **PASS** — 29/29                                                                                                                                                                                                                                                                                                                   |
| `npm test -- src/features/shipments/lib/create-shipment-form.test.ts`                   | **PASS** — 32/32                                                                                                                                                                                                                                                                                                                   |
| `npm test` (full suite)                                                                 | **PASS** — 25 files, 335 tests (was 329 before Slice 3; the +6 are: 2 stale-fallback edit assertions and 4 new requiredness / no-`None` / customer-exemption assertions)                                                                                                                                                           |
| `npm run lint`                                                                          | 1 pre-existing error in `PortalHeader.tsx:66` (`react-hooks/set-state-in-effect`) and 1 pre-existing warning in `ShipmentDetailView.test.tsx:396` (`@typescript-eslint/no-unused-vars`). **Zero new lint findings**; the pre-existing `react-hooks/incompatible-library` warning on `form.watch('defaultShipFromCityId')` is gone. |
| `npm run i18n:check`                                                                    | Exit 0. en/ar in sync. The "Missing API message keys" warning list reflects the long-standing pre-existing portal-doesn't-translate-backend-wire-keys-locally condition; the new `member_default_location_*` and `shipment_from_city_id_*` keys appear with the same status as their siblings.                                     |
| `git diff --check`                                                                      | **PASS** — no whitespace issues                                                                                                                                                                                                                                                                                                    |

### Greps

```
$ rg -n 'default_ship_from_city_id|default_ship_from_city|defaultShipFromCity' src tests
```

All matches fall into three intentional categories:

1. `account-context.test.tsx` — negative tests proving the
   retired wire fields are not consumed even when present in
   stale fixtures.
2. `.not.toHaveProperty(...)` payload-absence assertions in
   `AccountDetailsView.test.tsx`, `UsersView.test.tsx`,
   `CreateShipmentDialog.test.tsx`, and `MemberFormModal.test.tsx`.
3. `types.ts` — a single comment naming what was retired.

**Zero active reads or writes anywhere in portal source.**

```
$ rg -n 'from_location_id|origin_location_id|allowed_location_ids|active_location_id' src tests
```

Three matches — all `.not.toHaveProperty('from_location_id')`
assertions in shipment-create tests proving no client-side
origin-location field was introduced.

```
$ rg -n 'default_location_id: null|defaultLocationId: null|defaultLocationId: ""' \
       src/features/accounts src/features/users tests
```

Four matches:

- Three are **inline test comments** in `AccountDetailsView.test.tsx`,
  `UsersView.test.tsx`, and `MemberFormModal.test.tsx`
  documenting the "wire never sends null" invariant.
- One at `MemberFormModal.test.tsx:475` is a **fixture**
  (`memberMissingDefault.default_location_id: null`) representing
  a legacy member document with no default — used by the
  edit-mode empty-block test. This is the _member object_ shape,
  not a wire payload.

**Zero wire payloads carry `default_location_id: null` or
`""`.**

```
$ rg -n 'Slice 3' src/features/accounts src/features/shipments src/lib src/features/users \
                  src/messages
```

Test files retain their `Slice 3` describe-block headers as
suite-purpose labels. Production code in the touched files no
longer references the slice as implementation history (the
shipment library uses the rule-based wording introduced in
Slice 2's reviewer cleanup; portal production files describe the
rule, not the rollout).

## 10. Reviewer Findings And Fixes

Three preliminary reviewer blockers were raised across two
re-review rounds and fixed on the same branch.

### 10.1 Logistics member default location must be required in the portal

- **Original risk.** `MemberFormModal` exposed a `__none__`
  SelectItem and the form schema accepted an empty string. The
  mutation builders in `AccountDetailsView` and `UsersView`
  collapsed empty selections to `default_location_id: null`,
  which the Slice 1 backend rejects for logistics members. The
  portal would surface a backend rejection rather than block
  client-side, _and_ would weaken the front-end invariant that
  logistics memberships always carry a default location.
- **Final fix.**
  - `MemberFormModal.handleSubmitMember` blocks logistics empty
    submission with `accounts_ui.default_location_required` and
    rejects ids that are neither in active options nor (in edit
    mode) equal to `member.default_location_id`.
  - The `__none__` SelectItem is removed from the logistics
    selector.
  - `AccountDetailsView` and `UsersView` mutation builders now
    use `data.account_type === 'logistics' &&
formData.defaultLocationId ? { default_location_id: ... } :
{}`, defending against any future malformed form state.
  - Added `accounts_ui.default_location_required` i18n key.
- **Tests proving it.** `MemberFormModal.test.tsx`:
  required-error block test, selected-location submit test, no-`None`-option
  assertion, customer-exemption assertion.
  `AccountDetailsView.test.tsx` and `UsersView.test.tsx`:
  blocked-at-modal tests for empty logistics submit;
  `not.toBeNull()` assertions on selected-location cases.

### 10.2 `form.watch` lint warning

- **Original risk.** Replacing `defaultShipFromCityId` with
  `defaultLocationId` in `form.watch(...)` flagged a new
  `react-hooks/incompatible-library` warning ("Compilation
  Skipped: Use of incompatible library") in touched code, even
  though the same `watch()` call existed pre-Slice-3 with the
  retired field name.
- **Final fix.** Switched to `useWatch({ control: form.control,
name: 'defaultLocationId' })`, which is the React-Compiler-
  friendly form. The pre-existing
  `react-hooks/incompatible-library` warning is gone.
  - Switching to `useWatch` unmasked a pre-existing
    `react-hooks/set-state-in-effect` finding on the
    locations-loading effect's reset branch (the React Compiler
    had skipped compiling the hook because of the previous
    `incompatible-library` warning, hiding the second rule's
    findings). The reset is the intended "reset external state
    when the owning context changes" pattern; suppressed with one
    documented eslint-disable comment that names the rule and
    explains the intent. Net lint count went from 1 error + 2
    warnings (pre-Slice-3) → 1 error + 1 warning (now). Both
    remaining issues are pre-existing and outside Slice 3 scope.
- **Tests proving it.** `npm run lint` — explicit lint count
  comparison in the verification table above.

### 10.3 Stale existing `default_location_id` edit path

- **Original risk.** Logistics member **edit** regressed when the
  saved `member.default_location_id` was no longer in the active
  `/locations` response. The fallback option (`missingCurrentLocationOption`)
  rendered in the trigger so the operator saw the saved value as
  selected, but `handleSubmitMember`'s strict
  `locationOptions.some(...)` check rejected the submit with
  `accounts_ui.default_location_invalid`. Unrelated edits became
  unsaveable until the operator picked a brand-new active
  location.
- **Final fix.** Used the **preferred approach** from the
  re-review prompt. `handleSubmitMember` now accepts the saved
  id when (and only when):
  - `mode === 'edit'`, AND
  - `Boolean(member?.default_location_id)`, AND
  - `data.defaultLocationId === member?.default_location_id`.
    The strict `existsInActiveOptions` check still applies to all
    other submissions, including create mode (which has no
    `member` and therefore no fallback), so arbitrary unknown ids
    remain rejected. Empty submit still blocks first with
    `accounts_ui.default_location_required`.
- **Tests proving it.** `MemberFormModal.test.tsx` —
  `MemberFormModal — logistics edit fallback for stale
member.default_location_id` describe block: (a) stale-fallback
  edit accepts unrelated edits without re-selection and the
  payload preserves the saved id, (b) edit-mode empty submit is
  still blocked, (c) create mode does not render a stale
  fallback.

### 10.4 Re-review verdict

**Reviewer approved Slice 3 after these fixes.** The final
re-review message explicitly approved the stale existing
`default_location_id` edit fix. No backend Slice 3 blockers
remain. Merge / approval is deferred until the user issues
that step.

## 11. Deferred Work

### Slice 4 — Mobile default location

`shanoo-mobile` builders consume the same backend contract this
portal slice now respects. Concrete tasks:

- `src/features/accounts/api/accountContext.ts`: type the new
  shape (`data.membership.default_location_id`,
  `data.membership.default_location` with nested `destination`).
  Drop the retired `default_ship_from_city_id` /
  `default_ship_from_city` types.
- `src/features/shell/screens/AccountScreen.tsx`: render the
  default location (with city context from the nested
  destination) instead of the city-as-authority "Ship from
  City" copy.
- `src/features/accounts/lib/capabilitySelectors.ts`: rename
  `showDefaultShipFromCity` → `showDefaultLocation`. Update its
  test in `capabilitySelectors.test.ts`.
- `src/features/shipments/create/lib/createShipment.api.ts`:
  rename the contract-status reason literal to
  `default_location_missing`. Stop including `from_city_id` in
  the POST when the active context is logistics (Slice 2
  backend derives it). Update `createShipment.api.test.ts`.
- `src/features/shipments/create/screens/CreateShipmentScreen.tsx`:
  read `default_location` from context for display only; drop
  `defaultShipFromCityId` state and submission. Update
  `CreateShipmentScreen.test.tsx`.
- i18n: rename `account.sections.shipFromCity` →
  `account.sections.defaultLocation`. Replace the
  `shipment.submitBlockedFromCity` copy with default-location
  language. Replace error-key copy for
  `validation.shipment_member_default_ship_from_city_*` with
  the new `validation.member_default_location_*` /
  `validation.shipment_from_city_id_*` /
  `validation.from_city_id_invalid` wire keys.

The Slice 4 builder should also note the **persistence-vs-display
distinction** the portal already enforces: backend service code
reads `activeMembership.default_location_id.destination_id`
(populated membership field), while clients display
`default_location` / `default_location.destination` (response
alias). Mobile must not re-introduce client-side `from_city_id`
derivation; the backend owns it.

### Slice 5 — Final retirement

- Grep all three repos (`shanoo-api`, `shanoo-portal`,
  `shanoo-mobile`) for retired field / error names outside
  `docs/architecture/default-location/**` and the `tests/**`
  negative-assertion blocks.
- Remove any leftover defensive branches in client code.
- Confirm no stray indexes, no doc drift, no untouched
  ship-from-city fixtures or i18n keys.

## 12. Safety Checklist

- [x] **No compatibility shim.** The portal does not silently
      rewrite `default_ship_from_city_id` to `default_location_id`
      anywhere. The retired field name is rejected at the backend
      validator (Slice 1) and ignored by the portal's account-context
      parser.
- [x] **No dual-field active read.** Account-context legacy
      top-level / nested ship-from-city fallback is gone. Negative
      tests pin that retired fields cannot leak through stale
      fixtures.
- [x] **No fallback from `default_ship_from_city_id`.** No code
      path reads the retired field.
- [x] **No `default_ship_from_city_id` writes.** Greps confirm
      no active write to the retired field anywhere in portal source.
- [x] **No shipment `from_location_id` / `origin_location_id` /
      `active_location_id` / `allowed_location_ids`.** Greps return
      zero matches in `src/`; only `.not.toHaveProperty('from_location_id')`
      test assertions exist.
- [x] **No backend changes.** Working tree contains zero edits
      in `shanoo-api/**`.
- [x] **No mobile changes.** Working tree contains zero edits in
      `shanoo-mobile/**`.
- [x] **No single-active-location logistics fallback.** The
      auto-fill ref tracking and fallback identity logic are removed
      from `CreateShipmentDialog`. If the active member has no
      default location, step 1 blocks with the "default location"
      explainer.
- [x] **No client-side logistics `from_city_id` derivation in
      the final POST.** The `LogisticsCreateShipmentPayload` builder
      strips the field unconditionally; the draft retains it for
      client-side same-city / delivery-through detection only.
- [x] **Delivery-through UI uses `defaultLocationDestinationId`
      only for comparison.** The slot is mirrored into
      `draft.from_city_id` for same-city detection and option
      filtering; it is never user-editable and never on the wire.
- [x] **Logistics member default location required.** Modal
      blocks empty submission with
      `accounts_ui.default_location_required`; mutation builders
      emit the field only when truthy; the `__none__` SelectItem is
      removed from the logistics selector.
- [x] **Customer / operator exemption preserved.** The whole
      logistics block (selector + required + selected-id check) is
      gated on `accountType === 'logistics'`. Customer / operator
      payloads omit the field; the selector is hidden.
- [x] **Stale existing edit path handled safely.** In _edit_
      mode only, the modal accepts
      `data.defaultLocationId === member?.default_location_id` even
      when that id is not in the active `/locations` response, so
      unrelated edits save without forcing re-selection. Empty
      submission, arbitrary unknown ids, and create-mode use of a
      stale id are still blocked.
- [x] **No pickup / action / lifecycle / driver-dispatch
      rewrite.** Routing, COD, package-type, pickup-location, and
      delivery-through behaviors are unchanged.
- [x] **No unrelated refactors or broad UI redesign.** Only the
      files in §4.
- [x] **Tests passed.** Focused suites and the full vitest run
      green; lint count flat or improved.
- [x] **Reviewer approved.** Three preliminary blockers
      (logistics requiredness, `form.watch` lint warning,
      stale-fallback edit path) were fixed on the same branch;
      re-review approved the post-fix state.
