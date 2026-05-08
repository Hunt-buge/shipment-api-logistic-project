# Smart Timeline Plan

Date: May 5, 2026

Status: Product and architecture planning note. This document captures the desired timeline direction so it can be revisited later for a more technical implementation design.

## 1. Goal

Replace the thin status-only shipment timeline with a more expressive shipment story for both public tracking and authenticated operations views.

The timeline should feel like it understands the shipment journey, not just the latest enum value. It should explain what happened, what is happening now, and what the next meaningful phase is, while still protecting private party and custody information.

## 2. Product Direction

The preferred direction is two product-facing versions powered by one canonical lifecycle interpretation:

- `timeline`: public-safe shipment story.
- `operations_timeline`: authenticated operations story with custody and accountability detail.

Both versions should describe the same shipment journey. The difference is visibility, not lifecycle logic.

Public tracking should not feel basic or unintelligent. It should still show meaningful phases such as pickup, movement to destination city, arrival, dispatch, collection readiness, and delivery. It should simply avoid exposing private details about accounts, drivers, partners, reporters, confirming users, holder IDs, and internal route-chain structure.

## 3. Why Not Keep The Thin Timeline

The current timeline is useful as a compatibility shape, but the product experience is too flat. A five-step status rail does not communicate the actual routing and custody intelligence now available in the shipment model.

The stronger product model is a timeline that speaks in operational phases:

- Shipment created.
- Awaiting pickup.
- Picked up from sender.
- On the way to destination city.
- Arrived at destination city.
- Awaiting driver dispatch.
- Out for delivery.
- Ready for collection.
- Delivered.

If the existing thin timeline is needed for compatibility or computing logic, it can be kept temporarily. Otherwise, the goal should be to upgrade the timeline experience rather than preserve the old shape for its own sake.

## 4. Public Timeline

The public timeline should be customer-safe and expressive.

Example for address delivery:

1. `Shipment Created`
2. `Awaiting Pickup`
3. `Picked Up From Sender`
4. `On The Way To Destination City`
5. `Arrived At Destination City`
6. `Awaiting Driver Dispatch`
7. `Out For Delivery`
   - Sublabel: `Driver dispatched`
8. `Delivered`

Example for pickup-location delivery:

1. `Shipment Created`
2. `Awaiting Pickup`
3. `Picked Up From Sender`
4. `On The Way To Destination City`
5. `Arrived At Destination City`
6. `Ready For Collection`

For pickup-location shipments, the final account receipt should lead to `Ready For Collection`, not last-mile delivery language.

Public timeline entries may include:

- phase label
- status, such as completed/current/pending
- timestamp where available
- safe city-level or area-level wording, if approved
- generic sublabels

Public timeline entries must not expose:

- account names
- driver names
- partner names
- sender or recipient private details
- internal holder IDs
- route-chain account order
- reporting actor
- confirming actor
- operational responsibility internals

## 5. Operations Timeline

The operations timeline should tell the same story with more detail for authenticated users.

Example for address delivery:

1. `Shipment Created`
   - Created by the origin account.
2. `Awaiting Pickup`
   - Current holder is sender or unresolved pickup holder.
3. `Picked Up From Sender`
   - Shows who reported or confirmed pickup when available.
4. `Transferred To Destination Account`
   - Shows from-holder and to-holder/account details when available.
5. `Destination Account Confirmed Receipt`
   - Shows current custody, confirming account, and route-hop context.
6. `Awaiting Driver Dispatch`
   - Shows current responsible account.
7. `Out For Delivery`
   - Shows driver dispatch detail and confirmation state.
8. `Delivered`
   - Shows delivery confirmation detail when available.

Example for pickup-location delivery:

1. `Shipment Created`
2. `Awaiting Pickup`
3. `Picked Up From Sender`
4. `Transferred To Destination Account`
5. `Destination Account Confirmed Receipt`
6. `Ready For Collection`
   - Shows final custody account/location in operations view only.

Private operations entries may include:

- current custody
- from-holder and to-holder
- responsible account
- route-hop index or routing context
- reported-by actor
- confirmed-by actor
- confirmation state
- driver, account, partner, or location display labels where visibility allows

The operations timeline should feel powerful without becoming a noisy audit log. Detailed fields can be shown as compact chips or expandable row details in the portal.

## 6. Canonical Builder, Two Presenters

The preferred technical direction is one canonical timeline builder with two presenters:

1. Build a normalized internal activity list from shipment lifecycle data.
2. Present that list through public redaction rules for `timeline`.
3. Present that same list with authenticated operations detail for `operations_timeline`.

This avoids two divergent lifecycle implementations while still providing two product experiences.

The canonical builder may use:

- projection fields: `current_status`, `current_holder`, `current_account_id`, `last_event_at`
- shipment events: creation, pickup, transfer, receipt, dispatch, delivery, return, cancellation, correction, dispute where supported
- route-chain hops and receipt state
- delivery type
- current `next_action`, only as context for the current phase

Projection remains the current-state truth. The timeline can explain history, but it must not independently decide the shipment's current lifecycle state.

## 7. Labeling Rules

Timeline labels should use product language, not raw event or status names.

Driver custody must not be flattened into only `Out For Delivery`. A driver can
hold parcels for different operational reasons at the same time: some are
recipient deliveries, while others are drop-offs to an account, partner, or
location for further handling. The timeline should derive that wording from the
existing lifecycle state instead of adding a new persisted intent field.

For example, when a shipment is still `in_transit`, `current_holder` is a
driver, and the next lifecycle responsibility is a logistics/account/partner
handoff, the timeline may say:

```text
Heading to logistics partner for further handling
```

That copy is a timeline/view interpretation, not shipment status. It must not
move the shipment to `out_for_delivery`, and it must not require an active
delivery run. `out_for_delivery` stays reserved for recipient-facing delivery
attempts. Drop-off tasks can appear in a driver's run/workspace experience while
remaining `in_transit` in lifecycle projection.

Recommended mappings:

| Source state or event | Public label | Operations label examples |
| --- | --- | --- |
| `created` | `Shipment Created` | `Shipment Created` |
| awaiting initial pickup | `Awaiting Pickup` | `Awaiting Pickup From Sender` |
| `picked_up` | `Picked Up From Sender` | `Picked Up From Sender` with reporter/confirmation detail |
| account transfer in progress | `On The Way To Destination City` | `Transferred To Destination Account` |
| final account receipt for address delivery | `Arrived At Destination City` | `Destination Account Confirmed Receipt` |
| address shipment eligible for dispatch | `Awaiting Driver Dispatch` | `Awaiting Driver Dispatch` with responsible account |
| `out_for_delivery` | `Out For Delivery` | `Out For Delivery` with driver/dispatch detail |
| final account receipt for pickup-location delivery | `Ready For Collection` | `Ready For Collection` with custody account/location |
| `delivered` | `Delivered` | `Delivered` with confirmation detail |

The internal status key `ready_for_pickup` remains unchanged. Its user-facing label should be `Ready For Collection`.

## 8. Response Shape Direction

Recommended future response shape:

```json
{
  "timeline": [
    {
      "key": "picked_up_from_sender",
      "label": "Picked Up From Sender",
      "status": "completed",
      "timestamp": "2026-05-05T10:00:00.000Z"
    }
  ],
  "operations_timeline": [
    {
      "key": "picked_up_from_sender",
      "label": "Picked Up From Sender",
      "status": "completed",
      "timestamp": "2026-05-05T10:00:00.000Z",
      "details": {
        "confirmation_state": "confirmed",
        "from_holder": {},
        "to_holder": {},
        "reported_by": null,
        "confirmed_by": null
      }
    }
  ]
}
```

The exact schema should be designed later. This document only records the product and architecture direction.

## 9. Deferred Implementation Questions

The later technical design should answer:

1. Whether `timeline` can be upgraded in place or must keep compatibility with the current `{ key, label, status, timestamp }` shape.
2. Whether `operations_timeline` should be included only in shipment detail responses.
3. Which public city/location labels are safe to expose.
4. How to map reported vs confirmed transfer events without making the timeline confusing.
5. How much correction/dispute/return detail belongs in the default timeline versus an expanded event log.
6. Whether the portal should show a compact progress rail plus a separate activity feed, or a single richer vertical timeline.

## 10. Explicit Non-Goals

This plan does not implement or define:

- recipient collection confirmation
- delivery type change
- partner-to-driver dispatch
- new event types
- multiple simultaneous actions
- `available_actions`
- failure, return, correction, or dispute redesign beyond displaying currently supported states

## 11. Summary

The future timeline should make Shanoo feel operationally smart.

The shipment story should be clear enough for customers and detailed enough for operations, without leaking private information or creating duplicate lifecycle logic.

The preferred direction is:

- one canonical lifecycle timeline interpretation
- public-safe `timeline`
- private `operations_timeline`
- product-language labels
- projection remains the source of current-state truth
- `ready_for_pickup` displays as `Ready For Collection`
