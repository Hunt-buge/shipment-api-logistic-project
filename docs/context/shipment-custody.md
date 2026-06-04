# Concept: Shipment Custody

Purpose: Keep shipment reasoning anchored to physical custody instead of screen flow, assignment UI, or vague status labels.

## Core invariants

- A shipment must be reasoned about through both `current_status` and `current_holder`.
- `current_holder` is the source of truth for physical custody.
- `active_assignment` is planning state only. It does not transfer custody.
- Custody-changing actions must update live shipment state and append a row to the `shipment_events` history.
- Actions such as pickup, receive, handover, dispatch, and delivery are events, not standalone lifecycle states.
- When holder detail is known, the most specific holder should be stored.

## Current decisions

- Shipment creation starts in `created` and records an initial holder derived from sender context.
- Pickup from sender moves a shipment from `created` to `in_transit`.
- Delivery to recipient moves custody to `recipient` and ends in `delivered`.

## Allowed variations

- Additional statuses can evolve if they still preserve the distinction between lifecycle stage and physical holder.
- UI can present grouped workflow steps, but must not collapse assignment into custody.

## Non-goals

- Label-generation behavior.
- Pricing logic.
- Full action catalog.

## Critical edge cases

- Shipments missing lifecycle fields are treated as invalid for assignment/transfer logic.
- Some network request-pickup flows allow narrow custody-claim exceptions; those are explicit exceptions, not the baseline rule.
