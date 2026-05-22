# Clean-Cut Service Routes + Typed Route Plan

## Summary

Replace editable `account_coverage` and the split shipment routing shape with one operational truth:

```text
service_route = origin_location_id + destination_city_id + ordered route template
```

Shipment routing becomes one ordered typed route plan:

```js
route_chain: {
  hops: [
    { index, type: "account", account_id, status },
    { index, type: "location", account_id, location_id, status },
    { index, type: "partner", partner_id, status }
  ]
}
```

This is a local clean cut. We do not preserve old coverage-based routing behavior through compatibility shims. The API core work is reviewed as one coherent cut: create must not emit typed hops until the lifecycle/action readers in the same cut understand them.

## Locked Model

- `service_routes` replaces `account_coverage` as operational route truth.
- `account_coverage` is removed from runtime reads and write surfaces.
- `route_chain.hops[]` means ordered route stops, not account-only custody.
- Hop types are exactly `account`, `location`, and `partner`.
- All persisted shipment hops use `pending | active | completed | cancelled`.
- `account` hop requires `account_id`.
- `location` hop requires `account_id + location_id`; service validates the location belongs to that account.
- `partner` hop requires `partner_id`; partner must be off-platform/unlinked.
- Linked partners compile to `account` hops, not `partner` hops.
- When an off-platform partner becomes linked to a logistics account, service
  route templates that reference that partner are converted in place from
  `partner` hops to `account` hops.
- Partner-link conversion updates service route templates only. Already-created
  shipments keep their compiled route snapshot and continue on the old route.
- Clearing a partner link does not convert `account` hops back to `partner`
  hops.
- Customer choosing a route owned by logistics account A always starts with A as the first account hop/custodian.
- Logistics account A using its own service route does not duplicate A as a hop; A is already the origin/current controller, so only downstream template hops compile.
- Logistics-origin use of another account's service route is not allowed in v1.
- Service route templates do not carry runtime `status`; compiled shipment hops get `status: "pending"`.
- The hop cap applies after compile, including any prepended customer-intake account hop.
- Top-level shipment `partner_id` is retired as routing truth.
- Recipient branch pickup is renamed cleanly:
  - `delivery_type = "collection_location"`
  - `collection_location_id`
- Old `pickup_location_id` is retired as a dual-purpose field.
- Pricing, commissions, SLA, route costing, and margins are out of scope.

## API Core Clean Cut

Implement these API changes as one coherent core cut, not as independently shippable micro-slices.

### Service Routes

- Add `src/modules/service_routes/` with model/repository/service/controller/routes/validation.
- Service route fields:
  - `origin_location_id`
  - `destination_city_id`
  - `hops[]` route template
  - `is_active`
  - `route_signature` — canonical route-identity string; see
    [Duplicate Route Prevention](#duplicate-route-prevention).
- Route template hop shape:
  - `{ index, type: "account", account_id }`
  - `{ index, type: "location", account_id, location_id }`
  - `{ index, type: "partner", partner_id }`
- Template validation:
  - origin location must be active and owned by a logistics account;
  - destination must be an active city;
  - account hops must target active logistics accounts;
  - location hops must target active locations and carry the owning account id;
  - partner hops must target active off-platform/unlinked partners;
  - route owner account is not duplicated inside the template.
- Availability endpoint derives options from active origin locations + active service routes only.
- Availability must not read `account_coverage` or customer partner directories.

### Partner Linking And Service Routes

- Operator partner linking is allowed to mutate service route templates in one
  targeted case only: when partner P is linked to logistics account A, every
  service route template hop owned by P's owner account with
  `{ type: "partner", partner_id: P }` becomes
  `{ type: "account", account_id: A }`.
- The conversion preserves hop `index`, route active/inactive state, route
  owner, origin location, destination city, and all other hops.
- The conversion removes `partner_id` from the converted hop.
- The conversion must not touch already-created shipments. Shipment
  `route_chain.hops[]` is a compiled snapshot.
- The conversion must not run when a link is cleared. Unlinking is not a
  lossy reverse-migration from account hop back to partner hop.
- The link operation must fail instead of partially converting if any affected
  route would become invalid, including a duplicate route-owner account hop or
  a duplicate account hop in the same template.
- Tests must prove the conversion is targeted: unrelated routes, unrelated
  partners, already-account hops, route ordering, and route active state remain
  unchanged.

### Typed Route Plan Rules

- Add `src/modules/shipments/route_plan/shipment_route_plan.rules.js` as the pure route authority.
- Rules module owns:
  - typed-hop normalization and validation;
  - next pending hop;
  - active hop;
  - route exhausted;
  - standing/visibility by account;
  - typed-hop advancement;
  - compile service-route template into persisted shipment hops.
- Existing account-only route behavior is replaced, not dual-read through a hidden fallback.

### Shipment Create Compile

- Network create accepts `service_route_id`.
- Customer-network create requires `service_route_id`.
- Logistics-network create uses `service_route_id` when routing/handoff is needed; logistics self-handling with no onward route remains allowed.
- Customer-origin compile:
  - resolve customer origin city from the customer location as today;
  - load service route;
  - require service route origin location city to match the customer origin city;
  - prepend the service route owner account as first `account` hop;
  - append service route template hops;
  - reject when compiled hop count exceeds the route cap.
- Logistics-origin compile:
  - derive origin location from active member default location as today;
  - require selected service route origin location to equal that default location;
  - compile only service route template hops;
  - reject cross-account service-route consumption.
- Old direct client `partner_id` and direct client `route_chain.hops[]` are rejected for new network create paths.

### Lifecycle And Actions

All route/lifecycle readers must be converted in the same API core cut before typed hops are emitted.

- Account-hop surfaces:
  - `transfer_to_account`
  - `receive_from_account`
  - `report_handover`
  - route-chain advancement helpers
- Location-hop surfaces:
  - `transfer_to_location`
  - target location is derived from the active/next `location` hop, not from `pickup_location_id`.
- Partner-hop surfaces:
  - `transfer_to_partner`
  - target partner is derived from the active/next `partner` hop, not top-level `partner_id`.
- Terminal surfaces:
  - `dispatch_to_driver`
  - `confirm_delivery`
  - `confirm_collection`
  - `report_delivered`
  - delivery-run eligibility
  - completed/workspace classification
- Projection and event helpers:
  - account responsibility advances only from `account` hops;
  - `location` and `partner` hops do not grant account responsibility by being hops;
  - picked-up/transferred projection paths must preserve typed-hop invariants;
  - origin-last-mile route reclaim must be reviewed against typed hops.
- Scanner/detail/workspace surfaces:
  - scanner action resolver;
  - detail `next_action`;
  - driver workspace task classification;
  - action descriptor parity between Scan and Track.

### Collection Rename

- Replace recipient collection semantics:
  - `pickup_location` -> `collection_location`
  - `pickup_location_id` -> `collection_location_id`
- `collection_location_id` is only for recipient collection.
- Internal location routing must use `route_chain.hops[].type === "location"`.
- Confirm-collection, labels, detail refs, scanner/detail descriptors, and workspace display must use the new naming.

### Coverage And Old Candidate Removal

- Remove `/account-coverage` routes and module.
- Remove `partners/customer-shipment-candidates`.
- Remove runtime reads from `account_coverage`.
- Remove or update coverage-related error keys once no runtime caller remains.
- Grep-prove no source runtime references to `account_coverage`, `findCustomerShipmentCandidates`, or `assertCustomerShipmentCoverage`.

## Portal Cut

- Remove Coverage management as editable truth.
- Add Service Routes setup under logistics account settings.
- Route setup UI:
  - pick origin location;
  - pick destination city;
  - add ordered template hops;
  - hop type controls target picker: account, location, partner.
- Customer create and logistics create use service-route availability.
- Create dialogs submit `service_route_id`, not `partner_id` or `route_chain`.
- Portal must not infer lifecycle policy; backend compiles route and validates authority.

## Error And Translation Requirements

- Add message keys and English/Arabic readable strings for every new backend-owned validation error.
- Required error families include:
  - service route not found/inactive;
  - origin location invalid/inactive/not logistics-owned;
  - destination city invalid/inactive;
  - route template hop invalid;
  - route template target unavailable;
  - route origin mismatch;
  - cross-account service-route consumption forbidden;
  - compiled route too long;
  - duplicate active service route (`service_route_duplicate_active`);
  - duplicate inactive service route (`service_route_duplicate_inactive`).
- If any user-facing label changes from pickup/branch wording to collection wording, add or update message keys and prove locale resolution in tests.
- Backend-owned action labels and disabled reasons must continue to come from `messageKeys.shared.json` + `mapReadableMessage`.
- Dynamic account, partner, location, city, contact, and address names remain data-owned values, not catalogue strings.

## Duplicate Route Prevention

A service route exists at most once per identity. Duplicate routes create
redundant availability/setup entries and have no operational meaning.

### Route identity

- A route's identity is `origin_location_id + destination_city_id +
  canonical normalized hops`.
- `is_active` is route state, not identity: an identity is unique across
  active and inactive rows together.
- Identity is computed from the persisted canonical hop shape — the hops
  returned by `validateRouteTemplate`, with terminal `account` hops
  already promoted to `location` hops — never from the raw request
  payload. Two payloads that normalize to the same persisted shape are
  the same identity.
- `src/modules/service_routes/service_routes.signature.js` owns the
  identity definition. The service layer and the cleanup script both
  compute identity through it; the algorithm is not duplicated.

### Persisted contract

- `route_signature` is a required string field on the `service_routes`
  collection.
- The collection carries a unique index `{ route_signature: 1 }`. It is
  unique across active and inactive rows together and is the race-safe
  backstop behind the service-layer duplicate preflight.
- Existing rows must be deduplicated and backfilled with `route_signature`
  before the unique index is relied on (see [Deployment cleanup](#deployment-cleanup)).
  There is no runtime compatibility mode for rows missing a signature.

### API behavior

- Create and update compute the signature from the persisted canonical
  shape and preflight for an existing route with the same identity.
- An identical **active** route rejects with `service_route_duplicate_active`
  (HTTP 409).
- An identical **inactive** route rejects with
  `service_route_duplicate_inactive` (HTTP 409); the response carries
  `data.existing_route_id` so the client can offer explicit reactivation.
- Update self-excludes the route being updated, so a no-op or
  self-targeting rewrite is not flagged.
- An `is_active`-only update (reactivation) does not recompute identity
  or run a duplicate check — the unique identity already guarantees no
  active twin exists. Reactivation stays explicit through the existing
  `PATCH /service-routes/:id` path with `{ "is_active": true }`. There is
  no separate reactivation endpoint and no silent reactivation.
- A Mongo unique-index violation (a lost preflight race) is mapped to a
  typed 409 duplicate conflict; the raw `E11000` error is never returned.

### Partner-link conversion

- Partner-link template conversion recomputes `route_signature` for every
  rewritten route and persists it alongside the converted `hops`.
- Before any write, the conversion fails closed if a converted template
  would collide with another route — either another route inside the same
  conversion batch or a different persisted route. The link fails with
  `partner_link_service_route_conversion_conflict` and no route is
  partially mutated.

### Deployment cleanup

- `scripts/dedupe-service-routes.js` (npm: `one-time:dedupe-service-routes`)
  is a one-time cleanup run before the unique index is relied on.
- Dry-run by default; `--apply` is required before any delete or update.
- It computes signatures only for canonical route rows. A row is
  canonical when it satisfies the route identity contract — origin,
  destination, and a hop list of well-formed typed hops whose `index`
  values are stable, unique, and exactly contiguous `0..N-1`. Duplicate
  or gapped hop indexes make a row invalid.
- The script fails closed on rows it cannot sign. Any unsignable row is
  reported as invalid (route id + reason). Invalid rows are never grouped
  with each other, never backfilled, and never deleted.
- If any invalid row exists the run stops before grouping, backfill, or
  delete — in both dry-run and `--apply` — and exits non-zero so a
  deployment step cannot miss it. Invalid rows must be fixed or removed
  manually, then the script re-run.
- For each duplicate identity group of valid rows it keeps the oldest
  active route, or the oldest inactive route when the group has no
  active route, and removes the rest.
- It backfills `route_signature` on every kept row whose stored value is
  missing or stale.

## Implementation Slices

These slices are exact implementation prompts, but they are not all independent
production boundaries. The API core must land as one coherent clean cut: do not
merge or push a state where shipment create emits typed hops while lifecycle,
projection, scanner, detail, and workspace readers still assume account-only
hops. Local work-in-progress may be broken between API slices as long as the
final API core verification is green before review.

### Slice 0 — Planning Snapshot

Goal:

- Preserve the current-truth audit and this implementation plan before code
  starts.

Files:

- `docs/architecture/service-routes-current-truth-audit.md`
- `docs/architecture/service-routes-route-plan-implementation-plan.md`

Required work:

- Keep the truth audit factual only: no recommendations, no implementation
  instructions.
- Keep this plan as the implementation contract.
- Review both documents before writing each builder prompt.

Must not do:

- No source code edits.
- No portal edits.
- No runtime docs pretending `service_routes` already exists.

Verification:

- `git diff --check`
- Review-only prompt against the audit + plan before Slice 1.

Commit boundary:

- Safe as a docs-only commit if desired.

### Slice 1 — API Service Routes Foundation

Goal:

- Add the `service_routes` module as the new route-template setup surface
  without wiring shipment create to it yet.

Files / modules:

- New `src/modules/service_routes/`
  - `service_routes.model.js`
  - `service_routes.repository.js`
  - `service_routes.service.js`
  - `service_routes.controller.js`
  - `service_routes.routes.js`
  - `service_routes.validation.js`
- Module registration / route mounting files as required by the existing API
  structure.
- `src/config/messageKeys.shared.json`
- `src/utils/responseMessages.js`
- New focused `tests/service_routes.*.test.js` files following existing module
  test style.

Data contract:

- Service route fields:
  - `origin_location_id`
  - `destination_city_id`
  - `hops[]`
  - `is_active`
  - `route_signature` — required string; canonical route identity (see
    [Duplicate Route Prevention](#duplicate-route-prevention)).
  - timestamps / created metadata following existing module conventions.
- Template hop shapes:
  - `{ index, type: "account", account_id }`
  - `{ index, type: "location", account_id, location_id }`
  - `{ index, type: "partner", partner_id }`
- Template hops do not carry runtime `status`, `received_at`, or holder state.

Ownership / auth:

- A logistics account admin or operations member may manage routes owned by
  their own logistics account.
- Operator-admin may manage routes for any logistics account.
- Customer accounts cannot author service routes.

Validation:

- Origin location must exist, be active, and belong to a logistics account.
- Destination must exist, be active, and be a city.
- Account hop target must be an active logistics account.
- Location hop target must be an active location, and `account_id` must match
  that location's owner.
- Partner hop target must be an active, non-deleted, off-platform partner owned
  by the route owner account.
- Linked partners are not valid partner hops; linked partners resolve to
  account hops during setup or are represented directly as account hops.
- Route owner account must not be duplicated inside the route template.
- Hop indexes must be stable, unique, ordered, and capped by the route cap
  before compile.

Availability endpoint:

- Add `GET /service-routes/availability?from_city_id=&to_city_id=`.
- It returns active service routes whose origin location city equals
  `from_city_id` and whose destination city equals `to_city_id`.
- It hydrates origin location and hop targets enough for portal option display.
- It must not read `account_coverage`.
- It must not read the customer account's private partner directory.

Must not do:

- Do not change shipment create yet.
- Do not remove `account_coverage` yet.
- Do not remove `partners/customer-shipment-candidates` yet.
- Do not emit typed shipment hops yet.

Verification:

- Service route model/repository/service/controller tests.
- Availability tests proving:
  - active route included;
  - inactive route excluded;
  - inactive origin location excluded;
  - inactive destination excluded;
  - inactive target account/location/partner excluded;
  - off-platform partner target allowed;
  - linked partner as partner hop rejected;
  - no `account_coverage` repository call.
- `git diff --check`.

Commit boundary:

- Safe as an additive local commit. Do not merge as the final product cut while
  old coverage/candidate flows are still the shipment-create source.

### Slice 1A — API Partner Linking Converts Service Route Templates

Goal:

- Keep service route templates canonical when an off-platform partner becomes
  linked to an on-platform logistics account.

Files / modules:

- `src/modules/partners/partners.service.js`
- `src/modules/partners/partners.repository.js` if needed for existing link
  flow wiring.
- `src/modules/service_routes/service_routes.repository.js`
- `src/modules/service_routes/service_routes.service.js`
- Operator partner-linking tests.
- Service-routes tests for the targeted conversion behavior.

Required behavior:

- In the operator partner-link flow, after validating the target linked account
  is an active logistics account, convert affected service route template hops:
  - from `{ type: "partner", partner_id: P }`;
  - to `{ type: "account", account_id: A }`.
- Only convert service routes owned by the same account that owns partner P.
- Only convert hops whose type is `partner` and whose `partner_id` is P.
- Preserve hop `index`, route active/inactive state, route owner, origin
  location, destination city, and all unrelated hops.
- Remove `partner_id` from converted hops.
- Do not mutate existing shipment route chains.
- Do not convert account hops back to partner hops when a partner link is
  cleared.

Failure behavior:

- If conversion would duplicate the route owner account inside the template,
  fail the link and report a typed validation error.
- If conversion would duplicate another `account` hop in the same template,
  fail the link and report a typed validation error.
- Do not partially convert some routes and then fail others.

Must not do:

- Do not change shipment create.
- Do not change lifecycle/action predicates.
- Do not introduce a runtime fallback that treats linked partner hops as
  account hops without converting the template.
- Do not mutate already-created shipments.

Verification:

- Tests prove partner P linking to account A converts only matching partner
  hops on routes owned by P's owner account.
- Tests prove unrelated routes, unrelated partners, already-account hops, route
  active state, and hop order are unchanged.
- Tests prove active and inactive service routes are both converted.
- Tests prove unlinking does not reverse-convert account hops.
- Tests prove duplicate route-owner/account conflicts fail before mutation.
- Grep or test evidence proves shipment records are not updated.
- `git diff --check`.

Commit boundary:

- This slice depends on Slice 1 service routes existing. It should land before
  shipment create compile relies on service route templates as canonical truth.

### Slice 2 — API Typed Route Plan Rules

Goal:

- Introduce the pure typed route-plan authority before shipment create emits
  typed hops.

Files / modules:

- New `src/modules/shipments/route_plan/shipment_route_plan.rules.js`.
- Focused unit tests for the route-plan rules module.

Required rules:

- Normalize persisted shipment hops.
- Validate persisted typed shipment hops:
  - account hop has `account_id`;
  - location hop has `account_id + location_id`;
  - partner hop has `partner_id`;
  - every persisted hop has runtime `status`;
  - statuses are `pending | active | completed | cancelled`;
  - indexes are stable and unique.
- Compile a service route into persisted shipment hops:
  - customer route owned by A to B compiles `[account A, account B]`;
  - customer route owned by A to location L compiles `[account A, location L]`;
  - customer route owned by A to partner P compiles `[account A, partner P]`;
  - logistics A using its own route to B compiles `[account B]`;
  - logistics A using its own route to location L compiles `[location L]`;
  - logistics A using its own route to partner P compiles `[partner P]`;
  - logistics A cannot consume another account's route;
  - compiled route must respect the post-compile hop cap.
- Resolve route state:
  - first pending hop by index;
  - active hop by type and target;
  - active unresolved hop;
  - route exhausted;
  - expected next account receiver;
  - expected next location receiver;
  - expected next partner receiver.
- Resolve standing:
  - account hops grant route-chain standing to their account;
  - location hops do not grant route-chain standing merely because they are
    locations, but their `account_id` is available for ownership checks;
  - partner hops do not grant account standing;
  - origin/current-account standing remains governed by shipment fields.
- Advance typed hops:
  - transfer to account;
  - receive from account;
  - report handover;
  - transfer to location;
  - transfer to partner;
  - origin reclaim.

Must not do:

- Do not wire typed hops into shipment create until Slice 4.
- Do not leave the module as an alternate hidden read path after final API cut;
  it becomes the route authority when lifecycle is converted.

Verification:

- Pure route-plan unit tests for every rule above.
- Existing shipment tests may still pass through old readers at this checkpoint.
- `git diff --check`.

Commit boundary:

- Safe as a local checkpoint. It is not the final API behavior until Slice 3 and
  Slice 4 wire all readers and writers to it.

### Slice 3 — API Lifecycle Readers Convert To Typed Hops

Goal:

- Convert lifecycle, action, projection, scanner, detail, and workspace readers
  to the typed route-plan rules before shipment create writes typed hops.

Files / modules:

- `src/modules/shipments/shipments.service.js`
- `src/modules/shipments/shipment_route_chain.helpers.js`
- `src/modules/shipments/shipment_events.projection.js`
- Related shipment tests under `tests/shipments.*.test.js`.

Required conversion:

- Replace account-only hop assumptions with route-plan rules.
- Preserve current behavior for cases that still model as account-hop chains.
- Account-hop surfaces:
  - `transfer_to_account`;
  - `receive_from_account`;
  - `report_handover`;
  - account-hop route advancement;
  - report-delivered prior-custodian path.
- Location-hop surfaces:
  - `transfer_to_location`;
  - target comes from the active or next `location` hop;
  - target does not come from top-level `pickup_location_id`.
- Partner-hop surfaces:
  - `transfer_to_partner`;
  - regular partner outcome report;
  - target comes from the active or next `partner` hop;
  - target does not come from top-level `partner_id`.
- Terminal surfaces:
  - `dispatch_to_driver`;
  - `confirm_delivery`;
  - `confirm_collection`;
  - `report_delivered`;
  - delivery-run start / delivery-run gate checks;
  - driver workspace `deliver` vs `drop_off` classification;
  - drop-off target display.
- Projection and event helpers:
  - account responsibility changes only through account-holder events and
    account hops;
  - location and partner holders do not change `current_account_id`;
  - `applyPickedUp`, `applyTransferred`, `applyOutForDelivery`,
    `applyDelivered`, and `applyCreated` preserve typed-hop fields;
  - origin reclaim is reviewed against typed hops.
- Scanner/detail/workspace:
  - scanner action resolver;
  - detail `next_action`;
  - Scan/Track descriptor parity;
  - driver workspace task descriptor.

Must not do:

- Do not create a hidden fallback that treats missing `type` as a supported new
  runtime mode after the final cut.
- Do not keep top-level `partner_id` as the partner-action source after typed
  partner hops are active.
- Do not keep top-level `pickup_location_id` as the transfer-to-location source
  after typed location hops are active.

Verification:

- Existing route-chain/account-hop action tests rewritten as typed account-hop
  fixtures where needed.
- New focused tests for:
  - account hop transfer/receive/handover;
  - location hop transfer;
  - partner hop transfer and outcome report;
  - terminal delivery after route exhaustion;
  - terminal collection after route exhaustion;
  - scanner/detail parity for account/location/partner hops;
  - workspace deliver/drop-off classification for typed routes.
- `git diff --check`.

Commit boundary:

- Local checkpoint only unless Slice 4 is in the same branch/PR. This slice
  teaches readers typed hops but old create still has to be cut over.

### Slice 4 — API Shipment Create Compile And Field Retirement

Goal:

- Cut shipment create over to `service_route_id`, compile typed route plans, and
  retire direct client routing fields for network create.

Files / modules:

- `src/modules/shipments/shipments.service.js`
- Shipment validation files.
- Shipment create endpoint/service tests.
- Any shipment model/projection fixtures that still construct old direct
  routing shapes.
- `src/config/messageKeys.shared.json`
- `src/utils/responseMessages.js`

Create contract:

- Customer-network create requires `service_route_id`.
- Logistics-network create uses `service_route_id` when routing/handoff is
  needed.
- Logistics self-handling to address may omit `service_route_id`.
- Logistics self-handling for recipient collection uses
  `delivery_type: "collection_location"` and `collection_location_id`.
- Direct client `partner_id` is rejected in network create.
- Direct client `route_chain.hops[]` is rejected in network create.
- `service_route_id` is a create-time selector and is not persisted as route
  truth unless a separate audit/debug field is explicitly approved later.

Compile rules:

- Customer origin city remains the customer's single active location city.
- Service route origin location city must match the customer origin city.
- Customer route owner account A is prepended as first `account` hop.
- Logistics origin location remains the active member default location.
- Logistics create may only consume a route owned by the same logistics account.
- Logistics compile does not duplicate the route owner account as a hop.
- Compiled hop count is checked after all prepending/appending.
- Compiled route is persisted only as typed `route_chain.hops[]`.

Field retirement:

- Top-level `partner_id` is no longer written for new network create.
- Top-level `partner_id` is no longer read as route truth.
- `pickup_location_id` is replaced by `collection_location_id`.
- `delivery_type: "pickup_location"` is replaced by
  `delivery_type: "collection_location"`.
- Recipient collection validation moves from pickup-location naming to
  collection-location naming.

Must not do:

- Do not normalize old direct inputs into service routes.
- Do not silently accept direct `partner_id` or direct `route_chain` for network
  create.
- Do not infer service routes in Portal or request payloads.

Verification:

- Customer create:
  - A -> B route compiles `[account A, account B]`;
  - A -> location route compiles `[account A, location L]`;
  - A -> partner route compiles `[account A, partner P]`;
  - missing route rejected;
  - inactive route rejected;
  - origin mismatch rejected;
  - direct `partner_id` rejected;
  - direct `route_chain` rejected.
- Logistics create:
  - A -> B route compiles `[account B]`;
  - A -> location route compiles `[location L]`;
  - A -> partner route compiles `[partner P]`;
  - cross-account route rejected;
  - self-handling without route still allowed where intended.
- Collection:
  - `collection_location_id` validates destination city and owner;
  - old `pickup_location_id` create payload rejected.
- Translation:
  - every new validation key has `messageKeys.shared.json` entry;
  - every new key has EN and AR readable strings;
  - endpoint tests assert mapped response keys.
- `git diff --check`.

Commit boundary:

- This must be reviewed together with Slice 3. After this slice, create writes
  typed hops and all readers must understand them.

### Slice 5 — API Remove Coverage And Old Candidate Truth

Goal:

- Remove `account_coverage` and old partner-candidate routing from runtime.

Files / modules:

- Delete `src/modules/account_coverage/`.
- Delete account-coverage route registration.
- Remove account-coverage tests.
- Remove `partners/customer-shipment-candidates` route/controller/service
  validation/tests.
- Remove `findCustomerShipmentCandidates`.
- Remove `assertCustomerShipmentCoverage`.
- Remove unused coverage-specific message keys and response messages once no
  runtime caller remains.

Must not do:

- Do not keep a compatibility endpoint.
- Do not keep a dormant coverage write surface.
- Do not let shipment create read coverage.
- Do not let availability read coverage.

Verification:

- Grep gates:
  - no `account_coverage` runtime references;
  - no `accountCoverage` runtime references;
  - no `findCustomerShipmentCandidates`;
  - no `assertCustomerShipmentCoverage`;
  - no `/account-coverage` route;
  - no `/partners/customer-shipment-candidates` route.
- API route tests prove old endpoints are gone or no longer registered.
- Full shipment create tests still pass through service routes only.
- `git diff --check`.

Commit boundary:

- This completes the API clean cut. Final API review should cover Slices 1-5 as
  one route-truth change.

### Slice 6 — API Core Final Verification

Goal:

- Prove the API clean cut is coherent after service routes, typed hops,
  collection naming, and coverage removal.

Required checks:

- `git diff --check`
- Focused service-route tests.
- Focused shipment create tests.
- Focused lifecycle/action suites:
  - transfer to account;
  - receive from account;
  - report handover;
  - transfer to location;
  - transfer to partner;
  - report delivered;
  - dispatch to driver;
  - confirm delivery;
  - confirm collection;
  - scanner/detail parity;
  - driver workspace.
- Label/detail routing-ref tests if field names or route refs changed.
- Full `npx jest`.
- Grep gates:
  - no runtime `account_coverage`;
  - no old candidate endpoint;
  - no top-level `partner_id` routing reader;
  - no `pickup_location_id` reader;
  - no direct network-create `route_chain` acceptance;
  - no direct network-create `partner_id` acceptance;
  - no runtime planning vocabulary in added source comments.

Commit boundary:

- This is the API merge/readiness boundary.

### Slice 7 — Portal Service Routes Setup

Goal:

- Replace editable Coverage management with Service Routes setup.

Files / modules:

- New `src/features/service-routes/` feature.
- Navigation/account-settings route wiring.
- Delete or remove access to `src/features/coverage/` screens and `/coverage`
  route.

UI contract:

- Service Routes table:
  - origin location;
  - destination city;
  - ordered template hops;
  - active state;
  - actions.
- Add/edit dialog:
  - origin location dropdown from own active locations;
  - destination city dropdown;
  - ordered hop editor;
  - hop type: account, location, partner;
  - target picker changes by hop type.

Must not do:

- Do not keep Coverage as editable truth.
- Do not recreate can-ship-from / can-deliver-to fields under a new name.
- Do not push lifecycle/action policy into Portal.

Verification:

- Service Routes UI tests for create/edit/deactivate payloads.
- Coverage route/screen tests removed or rewritten.
- Grep gates:
  - no `/account-coverage` API usage in Portal;
  - no `customer-shipment-candidates` API usage in Portal;
  - no Coverage management nav entry.
- Portal typecheck / test commands appropriate to the repo.

Commit boundary:

- Portal setup can be reviewed after API service-route endpoints exist.

### Slice 8 — Portal Create Flows Use `service_route_id`

Goal:

- Cut customer and logistics shipment-create dialogs over to availability and
  `service_route_id`.

Files / modules:

- Customer create dialog and payload builder.
- Logistics create dialog and payload builder.
- Shipment create tests under Portal.

Customer create:

- Carrier dropdown reads `GET /service-routes/availability`.
- Selected option submits `service_route_id`.
- Payload does not submit `partner_id`.
- Payload does not submit `route_chain`.
- Private fleet remains unchanged.

Logistics create:

- Delivery-through dropdown reads service-route availability for the active
  member default location's city and destination city.
- Selected route submits `service_route_id`.
- Self-handling remains available where the API allows no route.
- Recipient collection submits `collection_location_id`, not
  `pickup_location_id`.

Must not do:

- Do not compile hops in Portal.
- Do not infer route owner custody in Portal.
- Do not inspect hop template and decide lifecycle behavior in Portal.

Verification:

- Customer create tests:
  - availability called with from/to city;
  - submit includes `service_route_id`;
  - submit excludes `partner_id` and `route_chain`.
- Logistics create tests:
  - availability called from default-location city to destination city;
  - routed submit includes `service_route_id`;
  - self-handling submit omits `service_route_id`;
  - collection submit uses `collection_location_id`.
- Broader `src/features/shipments/` portal tests.
- Portal typecheck.

Commit boundary:

- This is the Portal create-flow readiness boundary.

### Slice 9 — Docs Finalization

Goal:

- Reconcile canonical architecture docs after the API and Portal cuts are real.

Files:

- `docs/architecture/master-data-phase1.md`
- `docs/architecture/partners.md`
- `docs/architecture/shipment-lifecycle-architecture.md`
- `docs/architecture/shipment-label-generation.md` if label refs changed.
- This plan and the truth audit, if status notes need updating.

Required doc updates:

- Remove account coverage as serviceability truth.
- Document service routes as the route setup truth.
- Document typed route hops.
- Document route-owner customer intake hop.
- Document logistics same-account route compile without duplicate owner hop.
- Document collection-location naming.
- Document removed old candidate endpoint.
- Mark the truth audit as the pre-cut snapshot, not current post-cut runtime.

Must not do:

- Do not document compatibility behavior that does not exist.
- Do not leave old `partner_id + route_chain` route truth language.
- Do not leave pickup-location wording where it now means recipient
  collection.

Verification:

- Grep docs for stale active-contract wording:
  - `account_coverage`
  - `can_ship_from`
  - `can_deliver_to`
  - `customer-shipment-candidates`
  - `pickup_location`
  - `partner_id + route_chain`
- Allow historical/changelog mentions only when clearly marked as historical.
- `git diff --check`.

Commit boundary:

- Final docs-readiness boundary after code behavior is verified.

## Test Plan

- Service routes:
  - CRUD/list/deactivate;
  - availability derives from service routes only;
  - inactive origin locations, destinations, routes, accounts, locations, partners excluded;
  - no `account_coverage` read.
- Partner linking:
  - linking partner P to account A converts matching service route template
    hops from partner to account;
  - already-created shipments are not mutated;
  - unlinking does not reverse-convert;
  - duplicate account/route-owner conflicts fail before mutation;
  - unrelated routes/hops are unchanged.
- Route plan rules:
  - typed-hop normalization;
  - hop target validation by type;
  - next-hop selection;
  - route exhaustion;
  - advancement for account, location, and partner hops;
  - account standing excludes partner/location hops unless their owning account rules explicitly allow it.
- Shipment create:
  - customer route A -> B compiles `[account A, account B]`;
  - customer route A -> partner compiles `[account A, partner P]`;
  - customer route A -> location compiles `[account A, location L]`;
  - logistics A route to B compiles `[account B]`;
  - logistics A route to partner compiles `[partner P]`;
  - logistics A route to location compiles `[location L]`;
  - wrong origin location rejected;
  - cross-account route consumption rejected;
  - direct old `partner_id` / direct old `route_chain` rejected in network create.
- Lifecycle/actions:
  - account hop surfaces account handoff actions;
  - location hop surfaces `transfer_to_location`;
  - partner hop surfaces `transfer_to_partner`;
  - terminal to-address route surfaces delivery-run/confirm-delivery flow;
  - terminal collection-location route surfaces confirm-collection flow;
  - scanner/detail/workspace parity holds.
- Field retirement:
  - no top-level `partner_id` routing reads remain;
  - no `pickup_location_id` recipient-collection reads remain after rename;
  - `collection_location_id` is collection-only.
- Portal:
  - service-route setup payloads;
  - availability query usage;
  - create dialogs submit `service_route_id`;
  - Coverage UI removed.
- Grep gates:
  - no runtime `account_coverage` references;
  - no old editable coverage route;
  - no new runtime planning vocabulary such as `Phase`, `Slice`, `temporary`, or `legacy`;
  - no hidden dual routing truth through top-level `partner_id + route_chain`.

## Assumptions

- This is local clean-cut work; no production compatibility window is required.
- The final API core cut must pass tests as a coherent unit, but intermediate local implementation checkpoints may be broken.
- Existing local data may be reset or migrated without preserving old behavior.
- `shipments.service.js` remains the public facade during the transition.
- Broader action-module extraction is deferred unless needed to keep the API core cut understandable.
- Pricing remains separate and can later reference service routes without changing route truth.
