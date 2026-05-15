# Smart Timeline Architecture

Status: active architecture.

The smart timeline is the shipment-story surface for Shanoo. It explains the shipment journey in product language while keeping lifecycle state, custody mutation, and routing policy in their existing owner modules.

The timeline is a derived read model. It never changes shipment state.

## Goals

The timeline must:

- Tell a clear shipment story for customers and logistics users.
- Show enough movement detail to feel valuable, not like a thin status rail.
- Keep public tracking safe while still naming participating shipping partners when those names improve trust.
- Give authenticated logistics accounts richer context for their own work.
- Stay maintainable by isolating timeline interpretation from core lifecycle code.

## Non-Goals

The timeline must not redesign:

- lifecycle actions;
- event recording;
- event projection;
- route-chain custody rules;
- route-plan rules;
- scanner actions;
- next-action resolution;
- delivery-run behavior;
- driver workspace behavior;
- operational list tabs, buckets, filters, or queues.

Those surfaces may read timeline output later, but they do not own timeline truth.

## Ownership

Timeline assembly belongs in a dedicated read-side module:

```text
src/modules/shipments/shipments.service.timeline.js
```

The timeline module may be called by `shipments.service.read.js`, which already owns shipment detail/read assembly. The controller should receive a prepared `timeline` array and emit it. The controller must not own timeline policy.

Allowed timeline module inputs:

- shipment projection fields: `current_status`, `current_holder`, `current_account_id`, `last_event_at`;
- immutable shipment fields such as `created_at`, `delivery_type`, `to_city_id`, `collection_location_id`, and route-chain shape;
- ordered shipment events from `events/shipments.events.repository.js`;
- read-side hydrated refs such as account, partner, location, and city display data when already loaded or explicitly loaded for timeline presentation;
- viewer context for redaction only.

Forbidden timeline module behavior:

- no writes;
- no lifecycle action calls;
- no projection writes;
- no route-chain mutation;
- no eligibility mutation;
- no scanner or next-action dependency;
- no status derivation that competes with projection;
- no frontend-owned lifecycle labels.

## Maintainability Rule

Timeline changes must not require edits to core lifecycle process code.

If a timeline label, milestone, redaction rule, or story interpretation needs to change, the expected edit surface is:

```text
src/modules/shipments/shipments.service.timeline.js
src/config/messageKeys.shared.json
src/utils/responseMessages.js
timeline-focused tests
```

Timeline changes should not touch:

```text
src/modules/shipments/lifecycle/shipments.service.lifecycle.actions.js
src/modules/shipments/lifecycle/shipments.service.lifecycle.events.js
src/modules/shipments/events/shipments.events.projection.js
src/modules/shipments/route_chain/shipments.route_chain.custody.js
src/modules/shipments/route_plan/shipments.route_plan.rules.js
src/modules/shipments/lifecycle/shipments.service.lifecycle.next_action.js
src/modules/shipments/lifecycle/shipments.service.lifecycle.scanner.js
src/modules/shipments/lifecycle/shipments.service.lifecycle.delivery_runs.js
src/modules/shipments/lifecycle/shipments.service.lifecycle.workspace.js
```

Exception: if the business process itself is wrong, fix the owning lifecycle module first. Do not hide a process bug in the timeline.

## One Timeline, Viewer-Scoped Context

V1 uses one top-level response field:

```json
{
  "timeline": []
}
```

Do not add `operations_timeline` in V1.

The same timeline entries form the shipment story. Viewer-specific differences appear as optional per-entry fields, not as a second lifecycle interpretation.

## Entry Shape

Every entry has:

```json
{
  "key": "heading_to_destination_city",
  "label": "Heading to destination city",
  "status": "completed",
  "timestamp": "2026-05-05T10:00:00.000Z"
}
```

Required fields:

- `key`: stable non-sensitive timeline key.
- `label`: backend-resolved localized string.
- `status`: `completed`, `current`, or `pending`.

Optional fields:

- `timestamp`: source event timestamp when a real event exists.
- `sublabel`: backend-resolved localized string or safe dynamic name phrase.
- `actor_label`: safe dynamic display label, such as a participating shipping partner name.
- `context`: viewer-scoped operational detail. This is present only when the active viewer is allowed to see it.

Labels come from `messageKeys.shared.json` and `mapReadableMessage`. Dynamic company, partner, location, city, and driver names come from data, not translation catalogues.

## Public Story Layer

The public layer is a customer-safe shipment story. It should be polished, specific enough to feel trustworthy, and free of internal action names.

Public timeline may show:

- participating shipping partner or carrier names when they are part of the shipment route;
- destination city wording;
- collection location wording when safe;
- public-safe phase labels;
- public-safe timestamps.

Public timeline must not show:

- driver names;
- admin or operations user names;
- user IDs;
- account IDs;
- holder IDs;
- raw route-chain indexes;
- phone numbers;
- private sender or recipient details beyond the endpoint's existing contract;
- internal action names such as `transfer_to_account`, `receive_from_account`, or `dispatch_to_driver`;
- raw confirmation mechanics such as "admin confirmed receipt".

Public story rendered example:

```text
Shipment created
Picked up
Handed to shipping partner Carrier A
Heading to destination city
Arrived at destination city with Carrier B
Out for delivery
Delivered
```

Those rendered lines come from structured entries such as:

```json
{
  "key": "handed_to_shipping_partner",
  "label": "Handed to shipping partner",
  "actor_label": "Carrier A"
}
```

```json
{
  "key": "arrived_at_destination_city",
  "label": "Arrived at destination city",
  "actor_label": "Carrier B"
}
```

For collection-location shipments:

```text
Shipment created
Picked up
Handed to shipping partner Carrier A
Heading to destination city
Arrived at destination city with Carrier B
Ready for Collection
Collected
```

## Authenticated Context Layer

Authenticated context adds operational evidence to the same story entries. It does not create a second timeline.

Context may include:

- whether receipt was explicit or inferred;
- which participating account or partner handled the viewer-visible leg;
- the viewer account's own driver names;
- the viewer account's own admin or operations actor names when product approves;
- safe leg counts or phase detail text;
- confirmation state when it is meaningful and viewer-safe.

Context must be viewer-scoped:

- A logistics account may see its own driver names.
- A logistics account must not see another account's driver names.
- A logistics account may see participating company or partner names when those companies are part of the route.
- A customer account should not see driver names by default.
- Public/base tracking should not receive `context`.

Example for Carrier B viewing its own final-mile leg:

```json
{
  "key": "out_for_delivery",
  "label": "Out for delivery",
  "actor_label": "Carrier B",
  "status": "completed",
  "context": {
    "driver_name": "Carrier B Driver",
    "receipt_status": "confirmed"
  }
}
```

Example for Carrier A viewing Carrier B's final-mile leg:

```json
{
  "key": "out_for_delivery",
  "label": "Out for delivery",
  "actor_label": "Carrier B",
  "status": "completed"
}
```

Carrier A sees that Carrier B handled the leg, but not Carrier B's driver name.

## Lazy Admin Interpretation

The timeline should not make the public story look broken because an admin skipped a receipt action when downstream evidence proves the shipment continued normally.

Example: Carrier A admin does not confirm receipt, but Carrier A driver later picks up and hands the shipment to Carrier B. Public story can still show:

```text
Handed to shipping partner Carrier A
Heading to destination city
```

Context can record the operational truth:

```json
{
  "receipt_status": "inferred",
  "inferred_from": "driver_action"
}
```

This is backend timeline interpretation, not frontend visual guesswork. The frontend renders what the backend sends.

## Core Public Milestones

V1 public milestones are expected to use this backbone where applicable:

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

Not every shipment receives every milestone.

Rules:

- `Handed to shipping partner` + `actor_label=<name>` appears when the shipment enters a named participating carrier or logistics partner leg that is meaningful to the customer story.
- `Heading to destination city` completes only when a logistics/carrier driver has taken custody to move the shipment toward the destination city — a carrier-driver custody event (`picked_up` or `transferred` to a driver holder) reported by an account that participates in the shipment's non-cancelled route. It is not satisfied by origin/sender pickup, account/partner/location handoff, admin receipt confirmation, inferred lazy receipt, or last-mile `out_for_delivery`, and is never completed from projection state alone. It is omitted entirely (along with `Arrived at destination city`) for same-city shipments where `from_city_id === to_city_id`.
- `Arrived at destination city` + `actor_label=<name>` appears when route/event evidence shows the final destination-side logistics participant has custody or has continued the shipment.
- `Out for delivery` is only recipient-facing last-mile delivery, not driver custody for account, partner, or location dropoff.
- `Ready for Collection` applies to `collection_location` shipments once the shipment is available for recipient collection.
- `Collected` is the terminal public label for a completed `collection_location` shipment.
- `Delivered` is the terminal public label for a completed `to_address` shipment.

## Event And Projection Relationship

Projection remains the current-state truth. The timeline reads projection to know the current lifecycle state.

Shipment events are the ordered history. The timeline reads events to know which story points happened and to assign timestamps.

The timeline must not recompute `current_status`, `current_holder`, `current_account_id`, or `last_event_at`. Those remain projection outputs.

## Current Code Starting Point

Today, timeline assembly is still in `src/modules/shipments/shipments.controller.js` as a thin five-step rail. Implementation should move timeline assembly out of the controller and into the timeline read-side module.

The existing response field is `timeline`. V1 keeps that field and enriches it with stable additive entries and optional viewer-scoped fields.

## Translation Ownership Contract

Timeline labels, sublabels, phase-detail text, context status text, and any
timeline DisplayValue are backend-owned lifecycle copy.

Requirements:

- Add or reuse timeline message keys in `src/config/messageKeys.shared.json`.
- Add English and Arabic strings in `src/utils/responseMessages.js`.
- Resolve timeline copy through `mapReadableMessage` on the backend.
- Emit timeline concepts as backend-prepared `{ key, label }` pairs or entries
  that carry a stable `key` plus backend-resolved `label`.
- Do not ask portal or mobile to translate timeline keys.
- Do not add timeline lifecycle copy to portal or mobile catalogues.
- Do not use frontend enum-to-title-case helpers for timeline labels.
- Do not add English fallback strings that hide missing backend dictionary keys.
- Dynamic names remain data-owned and are inserted only after visibility checks.

Dynamic data-owned text includes:

- shipping partner / carrier names;
- account names allowed by viewer scope;
- location names allowed by viewer scope;
- city names;
- the active viewer account's own driver names when context permits them.

Dynamic names must not be translated through catalogues. They may be combined
with backend-owned labels only after visibility checks.

Examples:

```json
{
  "key": "handed_to_shipping_partner",
  "label": "Handed to shipping partner",
  "actor_label": "Carrier A"
}
```

Here `label` is backend-owned translated lifecycle copy. `actor_label` is a
data-owned dynamic name.

```json
{
  "key": "arrived_at_destination_city",
  "label": "Arrived at destination city",
  "actor_label": "Carrier B"
}
```

Do not emit `"Arrived at destination city with Carrier B"` as a hardcoded
English label. The UI may render `label` + `actor_label`, or the backend may
emit a localized template only if the dynamic value is inserted server-side
through an explicit timeline formatter.

Timeline tests must prove:

- English labels resolve from backend dictionaries;
- Arabic labels resolve from backend dictionaries;
- portal/mobile are not required to translate timeline keys;
- dynamic names are data-owned and visibility-gated;
- missing timeline dictionary keys fail tests instead of falling back silently.

## Testing Requirements

Timeline tests must prove:

- current thin rail compatibility is intentionally replaced or expanded, not accidentally broken;
- public timeline contains the expected story for practical flow tests;
- public/base tracking does not expose private context;
- participating shipping partner names can appear publicly when route-visible;
- logistics accounts see their own driver names but not other accounts' driver names;
- lazy admin flows keep a clean public story while exposing inferred receipt context only to authorized viewers;
- `collection_location` flows use `Ready for Collection` and `Collected` correctly;
- timeline assembly reads events through the read-side path and does not call lifecycle action modules;
- timeline changes do not require edits to core lifecycle process code.
