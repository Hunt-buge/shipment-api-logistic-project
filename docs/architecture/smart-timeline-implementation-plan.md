# Smart Timeline Implementation Plan

Status: implementation plan for `smart-timeline-architecture.md`.

This plan slices the smart timeline build so the architecture can land without destabilizing shipment lifecycle behavior.

## Source Of Truth

Read first:

1. `docs/architecture/implementation-laws.md`
2. `docs/architecture/smart-timeline-architecture.md`
3. `docs/architecture/shipment-lifecycle-architecture.md`
4. current shipment read/detail/timeline code
5. current practical flow tests under `tests/flows/`

Code and tests are current truth when docs disagree.

## Global Guardrails

- Timeline is read-only.
- Timeline must not mutate shipment state.
- Timeline changes must not require edits to core lifecycle process code.
- Translation Ownership Laws apply to every slice.
- No rules engine.
- No state machine.
- No generic facts object.
- No coupling to `next_action`.
- No controller-owned timeline policy.
- No frontend-owned timeline labels.
- No frontend enum-to-title-case timeline labels.
- No English fallback strings hiding missing backend dictionary keys.
- No `operations_timeline` field in V1.
- One `timeline` field with optional viewer-scoped context.

Timeline label contract:

- backend-owned timeline copy lives in `src/config/messageKeys.shared.json`;
- English and Arabic values live in `src/utils/responseMessages.js`;
- labels resolve through `mapReadableMessage`;
- timeline entries carry stable `key` plus backend-resolved `label`;
- dynamic names such as carrier, account, city, location, and permitted driver
  names come from data after visibility checks;
- portal/mobile render backend timeline output verbatim.

## Slice 1 - Timeline Module And Current Rail Move

Goal: move today's timeline assembly out of the controller without changing behavior.

Allowed files:

- `src/modules/shipments/shipments.service.timeline.js`
- `src/modules/shipments/shipments.service.read.js`
- `src/modules/shipments/shipments.controller.js`
- focused timeline/detail tests

Requirements:

- Create `shipments.service.timeline.js`.
- Move the current five-step timeline builder into it.
- Keep the existing `timeline` response shape and current tests passing.
- Controller emits a prepared `timeline`; it does not own milestone policy.
- No shipment event reads yet unless required for a clean module seam.

Acceptance:

- Existing timeline/detail tests pass.
- Grep shows no local `buildShipmentTimeline` policy in the controller.
- No lifecycle action, projection, route-chain, route-plan, scanner, or next-action files changed.

## Slice 2 - Event-Backed Story Builder

Goal: build the real public story timeline from projection plus ordered events.

Allowed files:

- `src/modules/shipments/shipments.service.timeline.js`
- `src/modules/shipments/shipments.service.read.js`
- `src/config/messageKeys.shared.json`
- `src/utils/responseMessages.js`
- focused timeline tests
- practical flow tests if they pin timeline output

Requirements:

- Read shipment events through `events/shipments.events.repository.js` from the read-side path.
- Build public story milestones for practical flows.
- Add message keys for timeline labels.
- Add English and Arabic timeline strings.
- Add tests proving timeline labels resolve from backend dictionaries in both English and Arabic.
- Keep participating carrier names data-owned; do not bake names into message strings.
- Keep one top-level `timeline` field.
- Do not expose viewer-scoped `context` yet unless a test requires the field to stay absent publicly.

Initial public story backbone:

```text
Shipment created
Picked up
Handed to shipping partner + <Partner Name>
Heading to destination city
Arrived at destination city + <Partner Name>
Out for delivery
Ready for Collection
Delivered
Collected
```

`<Partner Name>` is data-owned dynamic text emitted separately, for example as
`actor_label`, not hardcoded into the translated timeline `label`.

Acceptance:

- Customer-origin linked carrier flow emits the expected public story.
- Lazy admin version emits the same clean public story when downstream evidence proves the shipment continued.
- `out_for_delivery` appears only for recipient-facing delivery.
- `collection_location` terminal wording is correct.

## Slice 3 - Viewer-Scoped Context

Goal: add authenticated context without creating a second timeline.

Allowed files:

- `src/modules/shipments/shipments.service.timeline.js`
- `src/modules/shipments/shipments.service.read.js`
- read-side reference loaders if needed
- focused timeline tests

Requirements:

- Add optional `context` per entry only when the viewer has permission.
- Logistics accounts may see their own driver names.
- Logistics accounts must not see other accounts' driver names.
- Customers do not see driver names by default.
- Public/base tracking receives no `context`.
- Lazy admin receipt gaps may appear as inferred operational context for authorized viewers.

Acceptance:

- Carrier B can see Carrier B driver details on its own final-mile entries.
- Carrier A can see Carrier B as a participating company but not Carrier B driver details.
- Public/base tracking has no `context` and no driver/admin/user names.

## Slice 4 - Flow Coverage Expansion

Goal: lock the architecture against regressions using practical flow tests.

Add timeline assertions for:

- customer private fleet to address;
- customer carrier with regular partner;
- customer carrier with linked partner, explicit receipts;
- customer carrier with linked partner, lazy admin at intermediate carrier;
- logistics-to-logistics to-address with receipt;
- logistics-to-logistics to-address lazy receipt;
- logistics-to-logistics collection-location with receipt;
- logistics-to-logistics collection-location lazy receipt;
- regular partner to-address;
- regular partner collection-location.

Acceptance:

- Each practical flow starts at `createShipment` and drives real service actions.
- Timeline assertions verify public story and authorized context separately.
- No test blesses frontend inference of timeline meaning.

## Slice 5 - Portal/Mobile Consumption

Goal: render backend-owned timeline output without duplicating lifecycle policy.

Requirements:

- Portal/mobile render backend `timeline` entries verbatim.
- Clients may use `key` for icons, branching, analytics, and tests only.
- Clients do not translate backend timeline keys.
- Clients do not title-case, prettify, or map timeline keys to local labels.
- Clients do not duplicate timeline lifecycle copy in frontend catalogues.
- Clients do not infer lazy admin, partner handoff, or city-arrival semantics.

## Verification

Each implementation slice should run:

```bash
git status --short --branch
git diff --name-only
git ls-files --others --exclude-standard
git diff --check
npx jest tests/shipments.detail.endpoint-spec.test.js --runInBand
npx jest tests/flows/shipments.flows.customer-to-delivery.test.js tests/flows/shipments.flows.logistics-to-logistics.test.js --runInBand
```

Run broader shipment/full suites before commit when runtime code changes.
