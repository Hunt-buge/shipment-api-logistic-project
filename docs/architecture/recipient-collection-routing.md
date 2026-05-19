# Recipient Collection Routing

Status: planning/design note for SHA-9 and SHA-10.

This document is the compact code-backed reference for recipient collection
routing work. It is intentionally not a canonical "implemented behavior" doc
yet. Builders and reviewers for SHA-9 and SHA-10 should read this after
`docs/architecture/implementation-laws.md` and before drafting prompts or
editing code.

Once the work lands, fold the durable current truth into the canonical shipment
lifecycle / partner / service-route architecture docs and delete this planning
note.

## Source Order

Use this order when planning or reviewing implementation:

1. Current code and tests.
2. `docs/architecture/implementation-laws.md`.
3. This note for approved product decisions and code anchors.
4. Canonical architecture docs only where they match current code.
5. Linear issues for execution sequencing, not proof.

Do not use older planning docs or chat history as proof.

## Related Linear Issues

- SHA-9: Route setup - make Deliver Through resolve exact collection-capable
  targets.
- SHA-10: Shipment collection - support off-platform partner collection via
  `collection_partner_id`.

SHA-9 owns route setup wording, linked/account exact-branch resolution, and
service-route availability. SHA-10 owns shipment collection target fields,
create validation, projection, lifecycle actions, and recipient collection
close-out.

## Approved Product Decisions

### Wording

- User-facing route/setup wording is `Deliver Through`.
- Drop `Service Route` from logistics create shipment UI.
- Drop `Handler` from service-route setup UI.
- Use `Collection Point` as the generic recipient pickup target label.
- These strings are frontend-owned UI chrome. They belong in Portal i18n where
  applicable and must not duplicate backend lifecycle/action/status labels.

### Collection Targets

- `delivery_type` remains `to_address | collection_location`.
- For `delivery_type === 'collection_location'`, exactly one collection target
  is required:
  - `collection_location_id` for a real `locations` row.
  - `collection_partner_id` for a terminal off-platform partner.
- `collection_location_id` and `collection_partner_id` are mutually exclusive.
- Never store a partner id in `collection_location_id`.
- Do not add a typed wrapper or abstract target object unless a future approved
  product decision requires it. `collection_partner_id` is the current approved
  surgical field.

### Off-Platform Partner Collection

- Off-platform partners can be recipient collection points.
- Off-platform partners are not authenticated system actors.
- The authenticated controlling logistics account reports collection for an
  off-platform partner collection flow.
- Customers do not confirm collection.
- Recipient OTP/signature confirmation is future work and must not be faked in
  this implementation.
- Use the existing backend message-key path for "Report Collected" unless a
  later product copy decision explicitly requires a new key.

### Location Selection

- Avoid unnecessary selections.
- If exactly one valid destination-city collection point exists, show it as
  selected/read-only or auto-selected visibly.
- If multiple valid collection points exist, require exact selection.
- If no valid collection point exists, keep Recipient Collection disabled with
  explanatory setup guidance. Do not silently hide it.
- Do not search for any convenient matching location while bypassing route
  order, route ownership, or the terminal route target.

### Customer-Origin Shipments

- Customer-origin shipments must eventually support recipient collection.
- Do not leave customer recipient collection as a Portal-only convention.
- Backend validation must define customer-origin collection rules explicitly.
- Customer create UI can be enabled in a later Portal slice after the backend
  contract exists.

### Data Cleanup

- Existing shipment data can be wiped after testing.
- Do not add runtime compatibility paths for old optional collection target
  behavior.
- Do not add migration scripts unless non-shipment data is proven to require
  cleanup.

## Current Code Truth

### `service_route_id`

Current truth:

- `service_route_id` is a create-time network selector.
- It is not a shipment field.
- The create service loads the selected route and compiles its template into
  typed `route_chain.hops[]`.
- Direct client `route_chain` and top-level `partner_id` create fields are
  rejected.

Code anchors:

- `src/modules/shipments/shipments.validation.js:31-35` - direct route-chain /
  partner create fields are forbidden; network routing is selected by
  `service_route_id`.
- `src/modules/shipments/shipments.validation.js:237-250` - shape validation for
  `service_route_id`.
- `src/modules/shipments/shipments.service.create.js:456-482` - routing inputs
  are validated and the selected service route is compiled.
- `src/modules/shipments/shipments.service.create.js:550-648` - route template
  hops are compiled into persisted route-chain hops.

### Route Hop Types

Current service-route template / route-chain hop vocabulary:

- `account`
- `location`
- `partner`

Current semantics:

- Account hops grant account standing through the account route-chain logic.
- Location hops carry `account_id` + `location_id`, but a location hop does not
  by itself grant account standing.
- Partner hops carry `partner_id`, represent off-platform partner custody, and
  do not grant account standing.

Code anchors:

- `src/modules/service_routes/service_routes.service.js:182-216` - location hop
  validation requires account, location, active state, owner match, and
  destination-city match.
- `src/modules/service_routes/service_routes.service.js:218-238` - partner hop
  validation requires partner, active state, owner match, and not linked.
- `src/modules/service_routes/service_routes.service.js:430-455` - availability
  hydrates location and partner hops differently.
- `src/modules/shipments/events/shipments.events.projection.js:126-131` -
  account responsibility only changes for account holders.

### Linked Partner Conversion

Current truth:

- When a partner is linked to an on-platform account, service-route templates
  convert matching `partner` hops into `account` hops.
- The current conversion drops `partner_id` and does not select a location.
- This loses branch specificity and is why linked exact-branch routing belongs
  in SHA-9, not inside the first SHA-10 backend collection-target slice.

Code anchors:

- `src/modules/service_routes/service_routes.service.js:533-606` - partner-link
  template conversion.
- `src/modules/service_routes/service_routes.service.js:571-585` - matching
  partner hop is rewritten as `{ type: 'account', account_id }`.

Approved direction:

- Linked/account routes that need collection branch specificity should become
  exact location routes when possible.
- If exactly one active destination-city location exists for the linked account,
  resolve/show that one.
- If multiple exist, require exact branch selection.
- If zero exist, reject setup or disable recipient collection with guidance.

### `collection_location_id`

Current truth:

- `collection_location_id` is a `locations` reference only.
- It is currently optional in route-level validation.
- When supplied, the service validates existence, active state, destination-city
  match, and account ownership against account-backed route hops or logistics
  self-handling.
- Typed `location` and `partner` hops currently do not grant
  collection-location ownership.

Code anchors:

- `src/modules/shipments/shipments.model.js:363-367` - `collection_location_id`
  is `ref: 'locations'`.
- `src/modules/shipments/shipments.validation.js:252-258` - currently optional
  location id shape validation.
- `src/modules/shipments/shipments.service.create.js:651-712` - service-level
  collection-location validation.
- `src/modules/shipments/shipments.service.create.js:687-694` - current comment
  explicitly says typed `location` and `partner` hops do not grant
  collection-location authority.

Gap to fix:

- The required collection-target invariant is not enforced today.
- `shipment_collection_location_required` exists but is not thrown by current
  create code.
- Future work must enforce "exactly one target" for
  `delivery_type === 'collection_location'`.

### `delivery_type === 'collection_location'`

Current truth:

- `delivery_type` is required for all shipments and currently accepts
  `collection_location` or `to_address`.
- `collection_location` drives projection, eligibility, next-action labels,
  timeline, and label text.

Code anchors:

- `src/modules/shipments/shipments.validation.js:26` - delivery type enum.
- `src/modules/shipments/shipments.validation.js:208-214` - delivery type is
  required for all shipments.
- `src/modules/shipments/events/shipments.events.projection.js:224-281` -
  ready-for-collection projection branches.
- `src/modules/shipments/lifecycle/shipments.service.lifecycle.eligibility.js:561-568`
  - `confirm_collection` eligibility.
- `src/modules/shipments/lifecycle/shipments.service.lifecycle.next_action.js:282-293`
  - regular/off-platform partner outcome uses the `reportCollected` label for
  collection shipments.

Gap to fix:

- Today a collection-location shipment can be created with no actual collection
  target.
- That must become invalid.

### Off-Platform Partner Handoff

Current truth:

- Off-platform partner handoff uses a typed `partner` route hop and a
  `partner` current holder.
- `current_account_id` remains with the controlling account because projection
  only moves account responsibility on account holders.
- A partner holder currently does not trigger `ready_for_collection`.
- Current partner terminal outcome falls through to the regular partner outcome
  path and can be relabeled "Report Collected", but that path jumps to the
  terminal delivered state rather than modeling `ready_for_collection`.

Code anchors:

- `src/modules/shipments/events/shipments.events.projection.js:126-131` -
  account responsibility does not move for partner holders.
- `src/modules/shipments/events/shipments.events.projection.js:243-253` -
  account-holder collection branch.
- `src/modules/shipments/events/shipments.events.projection.js:270-281` -
  location-holder collection branch.
- `src/modules/shipments/lifecycle/shipments.service.lifecycle.eligibility.js:256-264`
  - regular/off-platform partner outcome eligibility.
- `src/modules/shipments/lifecycle/shipments.service.lifecycle.next_action.js:282-293`
  - regular partner outcome label switches to `reportCollected` for collection
  shipments.

Gap to fix:

- Add an explicit partner-holder collection branch for
  `collection_partner_id`.
- Do not treat off-platform partner as an actor or account with standing.

### Current `confirm_collection`

Current truth:

- `confirm_collection` is currently for `ready_for_collection` shipments with
  `delivery_type === 'collection_location'`.
- It is admin/operations only.
- It validates `collection_location_id` only when that field exists.
- It has no `collection_partner_id` concept.

Code anchors:

- `src/modules/shipments/lifecycle/shipments.service.lifecycle.eligibility.js:561-568`
  - eligibility.
- `src/modules/shipments/lifecycle/shipments.service.lifecycle.actions.js:1670-1768`
  - action implementation and location defense-in-depth.

Approved direction:

- Off-platform partner collection should use a report flow performed by the
  authenticated controlling logistics account.
- Do not add partner-user auth.
- Do not fake recipient confirmation.
- Do not broaden `confirm_collection` to mean partner-confirmed collection.

### Existing Backend Message Key

Current truth:

- The backend already has `shipment.action.report_collected`.
- It is mapped in English and Arabic.
- The next-action path already uses it for collection shipments in the regular
  partner outcome branch.

Code anchors:

- `src/config/messageKeys.shared.json:413` - `reportCollected`.
- `src/utils/responseMessages.js:492` - English label.
- `src/utils/responseMessages.js:54` - Arabic label.
- `src/modules/shipments/lifecycle/shipments.service.lifecycle.next_action.js:282-293`
  - label selection.

Approved direction:

- Reuse this message-key path unless product explicitly requires a different
  exact string. Do not hardcode action labels.

### Customer-Origin Create

Current truth:

- Backend delivery type validation is account-type agnostic.
- Customer Portal currently fixes customer create to `to_address`.
- Backend does not explicitly state "customer collection is forbidden"; current
  failures are mostly incidental through collection ownership validation.

Code anchors:

- `src/modules/shipments/shipments.validation.js:208-214` - delivery type is
  generic.
- `src/modules/shipments/shipments.service.create.js:525-530` - customer-network
  origin city must match route origin city.
- `src/modules/shipments/shipments.service.create.js:667-710` - customer
  self-handling collection falls through because origin account is only added
  for logistics contexts.
- `shanoo-portal/src/features/shipments/lib/customer-create-shipment-form.ts`
  currently fixes customer delivery to `to_address` (verify current line numbers
  before editing Portal).

Approved direction:

- Customer-origin recipient collection must be supported by the backend contract
  when SHA-10 implements collection targets.
- Customer Portal enablement can be a later Portal slice after backend contract
  is stable.

## Current Portal Truth

### Logistics Create

Current truth:

- The logistics create dialog uses hardcoded English UI copy for `Service Route`,
  `Recipient Collection`, and `Collection Location`.
- It loads active locations for the active account only.
- It filters collection locations by `destination_id === draft.to_city_id`.
- It queries `GET /service-routes/availability` for route options when origin
  and destination city differ.

Code anchors:

- `shanoo-portal/src/features/shipments/components/CreateShipmentDialog.tsx:19-22`
  - current comment describes service route and own active collection location.
- `shanoo-portal/src/features/shipments/components/CreateShipmentDialog.tsx:440-460`
  - own-account locations query.
- `shanoo-portal/src/features/shipments/components/CreateShipmentDialog.tsx:480-511`
  - service-route availability query.
- `shanoo-portal/src/features/shipments/components/CreateShipmentDialog.tsx:558-565`
  - own active locations filtered by destination city.
- `shanoo-portal/src/features/shipments/components/CreateShipmentDialog.tsx:943-970`
  - user-facing `Service Route` selector.
- `shanoo-portal/src/features/shipments/components/CreateShipmentDialog.tsx:1126-1128`
  - `Recipient Collection` option.
- `shanoo-portal/src/features/shipments/components/CreateShipmentDialog.tsx:1157-1184`
  - `Collection Location` selector.
- `shanoo-portal/src/features/shipments/components/CreateShipmentDialog.tsx:1303-1322`
  - review summary wording.

Gap to fix:

- Portal currently cannot select collection locations owned by route account
  hops or linked partner accounts even if backend would accept them.
- Portal has no `collection_partner_id` field or selector.

### Logistics Create Payload Builder

Current truth:

- The logistics create payload builder emits `collection_location_id` only for
  collection-location delivery.
- It has no `collection_partner_id`.
- It strips backend-derived fields such as `from_city_id`, `origin_account_id`,
  `current_account_id`, `fulfillment_type`, and `handover_method`.

Code anchors:

- `shanoo-portal/src/features/shipments/lib/create-shipment-form.ts:1-33` -
  current backend payload contract comment.
- `shanoo-portal/src/features/shipments/lib/create-shipment-form.ts:53-59` -
  current draft fields for `service_route_id` and `collection_location_id`.
- `shanoo-portal/src/features/shipments/lib/create-shipment-form.ts:292-298` -
  current payload emission for collection location.

### Service Route UI

Current truth:

- Service-route setup uses `Handler` language in Portal i18n.
- This is frontend-owned UI chrome.

Code anchors:

- `shanoo-portal/src/messages/en.json:231-297` - current
  `service_routes_ui` strings.
- Same keys must remain in sync in Arabic.

Approved direction:

- Replace `Handler` wording with `Deliver Through` / `Location` / `Partner`
  language in SHA-9.
- Do not rename backend service-route fields solely for UI wording.

## SHA-10 Plan: Shipment Collection Target Contract

### Slice 1 - Backend Collection Target Contract

Goal: make recipient collection target required, explicit, and type-safe.

Allowed conceptual scope:

- Shipment model.
- Shipment create request validation.
- Shipment create service validation.
- Controller error mapping and response messages only if needed.
- API tests.

Requirements:

- Add nullable `collection_partner_id` on shipments, referencing `partners`.
- Keep `collection_location_id` as location-only.
- Enforce for `delivery_type === 'collection_location'`:
  - exactly one of `collection_location_id`, `collection_partner_id`;
  - neither target rejects;
  - both targets reject.
- Enforce for `delivery_type === 'to_address'`:
  - no collection target.
- Validate `collection_partner_id`:
  - partner exists;
  - active;
  - not deleted;
  - unlinked/off-platform (`linked_account_id == null`);
  - belongs to or is reachable through the selected route context;
  - matches the final/terminal partner route target.
- Include logistics-origin and customer-origin create tests.

Hard gates:

- No compatibility path for old optional collection-target behavior.
- No partner id in `collection_location_id`.
- No lower-layer helper guessing a target by convenient match.
- Service-level validation must fail closed; route-level validation is not
  enough.

### Slice 2 - Projection And Lifecycle

Goal: let terminal off-platform partner collection reach the collection-ready
path rather than jumping directly from `in_transit` to `delivered`.

Requirements:

- Add projection branch for partner holder:
  - event type is transferred;
  - shipment `delivery_type === 'collection_location'`;
  - `event.to_holder.holder_type === 'partner'`;
  - `event.to_holder.partner_id === shipment.collection_partner_id`;
  - target is final/terminal route partner target;
  - result status is `ready_for_collection`.
- Preserve existing account-holder and location-holder ready-for-collection
  branches.
- Define collection report action for authenticated controlling logistics
  account.
- Off-platform partner cannot act.
- Customer cannot confirm collection.
- Do not implement OTP/signature.
- Reuse `messageKeys.shipmentAction.reportCollected` unless product requests a
  new exact label.

Open implementation detail for builders to verify:

- Whether to reuse the existing `report_delivered` endpoint/key with
  `reportCollected` label for partner collection close-out, or introduce a
  distinct action key/endpoint. The chosen shape must preserve backend-owned
  labels and avoid frontend inference.

### Slice 3 - Portal Logistics Create Collection Point UX

Goal: expose the backend collection target contract honestly.

Requirements:

- Label the field `Collection Point`.
- Show valid collection locations and terminal off-platform partner collection
  targets according to backend/availability contract.
- One valid target: show selected/read-only or auto-selected visibly.
- Multiple targets: require selection.
- No target: keep Recipient Collection disabled with setup guidance.
- Payload emits either `collection_location_id` or `collection_partner_id`,
  never both.
- UI chrome lives in Portal i18n. Backend lifecycle labels remain backend-owned.

### Slice 4 - Customer-Origin Portal Enablement

Goal: expose recipient collection in customer create after the backend contract
is stable.

Requirements:

- Customer can choose recipient collection only when backend says a valid
  collection target exists.
- Customer never confirms collection.
- Customer payload follows the same exactly-one target contract.
- Disabled-with-guidance behavior when setup is missing.

## SHA-9 Plan: Deliver Through And Exact Branch Routing

### Slice 1 - Terminology Cleanup

Goal: remove setup/admin vocabulary from user-facing Portal chrome without
changing backend service-route semantics.

Requirements:

- `Service Route` -> `Deliver Through` in create shipment UI.
- `Handler` -> `Deliver Through` in service-route setup UI.
- Keep backend field names (`service_route_id`, service route model) unchanged.
- Use Portal i18n for service-route UI chrome.
- Move hardcoded logistics-create chrome into i18n if the touched component
  already needs wording edits.

### Slice 2 - Exact Linked/Account Branch Resolution

Goal: define and enforce when an account or linked partner target must become
an exact location target.

Requirements:

- For linked/account route targets in a destination city:
  - one active destination-city location -> resolve to that location where exact
    branch specificity is required;
  - multiple active destination-city locations -> require explicit location
    target;
  - zero active destination-city locations -> reject route setup or mark
    recipient collection unavailable.
- Preserve existing account/location/partner hop invariants.
- Do not bypass route order.
- Do not search for convenient matching locations downstream.

### Slice 3 - Portal Exact Branch UX

Goal: mirror the backend route setup contract cleanly.

Requirements:

- Single resolved branch: show selected/read-only.
- Multiple branches: require exact branch selection.
- Zero valid branches: show setup guidance.
- Do not duplicate backend route policy in the frontend.

### Slice 4 - Existing Converted Route Cleanup Decision

Goal: decide how to handle routes already converted from linked partner hops to
account hops.

Rules:

- No compatibility behavior.
- If dev/test data can be wiped, document that and do not migrate.
- If production/service-route data must be preserved, create a separate cleanup
  issue before changing runtime behavior.

## Test Matrix

### API Tests

Create validation:

- `collection_location` rejects with neither target.
- `collection_location` rejects with both targets.
- `to_address` rejects any collection target.
- `collection_partner_id` rejects missing, inactive, deleted, linked, wrong
  owner, non-final, and non-route partner.
- Logistics-origin collection partner create succeeds.
- Customer-origin collection partner create succeeds under the approved
  backend contract.
- Existing collection-location city/account validation still passes/fails as
  before, except for the new required/mutual-exclusion rules.

Service routes:

- Off-platform partner hop remains valid.
- Linked partner hop remains forbidden in template setup.
- Location hop still requires destination-city match.
- Partner-link conversion remains unchanged in SHA-10.
- SHA-9 adds zero/one/multiple branch tests.

Projection:

- Partner holder matching `collection_partner_id` moves to
  `ready_for_collection`.
- Non-matching partner holder does not.
- Account and location ready-for-collection branches still pass.
- Preserve-on-transferred behavior still prevents downgrades.

Lifecycle actions / next action:

- Authenticated controlling logistics account sees/executes collection report
  for off-platform partner collection.
- Off-platform partner is not treated as an actor.
- Customer cannot confirm collection.
- Backend label comes from `messageKeys` + `mapReadableMessage`.

Timeline / detail / label:

- Collection milestones remain backend-owned.
- Dynamic partner names remain data-owned.
- No frontend translation of backend lifecycle/action/status keys.

### Portal Tests

Logistics create:

- `Deliver Through` wording.
- `Collection Point` wording.
- Single collection point selected/read-only or visibly auto-selected.
- Multiple collection points require selection.
- No collection point disables Recipient Collection with setup guidance.
- Payload emits `collection_location_id` or `collection_partner_id`, never both.

Service route setup:

- `Handler` wording removed.
- Zero/one/multiple branch UX follows backend contract.
- Payload uses canonical backend fields.

Customer create:

- Deferred until SHA-10 Slice 4.
- Test `to_address` and recipient-collection branches when enabled.

### Mobile Tests

No mobile change is expected unless API response shapes parsed by mobile change.

Builders must verify:

- Driver workspace strict validators are not given unexpected raw fields.
- Any new display field consumed by mobile is a DisplayValue or existing shape.
- No client-side lifecycle translation is introduced.

## Prompting Requirements For Future Builders

Every builder/reviewer/fix/final-verification prompt for SHA-9 or SHA-10 must:

1. Read `docs/architecture/implementation-laws.md` first.
2. Read this note second.
3. Verify current code anchors instead of trusting this note blindly.
4. State applicable Implementation Laws.
5. Include a no-fuckery gate:
   - no compatibility shims;
   - no dual-read old/new behavior;
   - no hidden defaults;
   - no partner ids in `collection_location_id`;
   - no route-order bypass;
   - no frontend lifecycle translation;
   - no OTP/signature fake;
   - no broad lifecycle rewrite.
6. Require RED -> GREEN tests for the targeted slice.
7. Require final self-review greps for planning vocabulary in changed runtime
   files.

## Open Decisions To Reconfirm Before Implementation

These are not blockers for the design direction, but prompts should state the
chosen default:

- Use existing `shipment.action.report_collected` label for Slice 1/2 unless
  product requests exact "Report Collection" wording.
- No migration for existing shipment data.
- SHA-9 linked/account branch routing remains separate from SHA-10 unless code
  proves a hard dependency.
- Customer Portal enablement waits until backend contract is stable.

