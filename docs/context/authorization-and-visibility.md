# Concept: Authorization and Visibility

Purpose: Prevent confusion between what a user can see, what a client may show, and what the backend will actually allow at the moment of action.

## Core invariants

- Route access, account context, and role checks gate entry into a workflow.
- Service-level shipment checks decide whether the exact action is valid for the current shipment state.
- UI visibility and capability checks do not replace backend authorization.
- Shipment transfer and assignment actions usually require the active account to match the shipment holder account.
- Read visibility can intentionally hide a real shipment by returning not found.

## Current decisions

- Shipment lookup by tracking id returns `404` when the shipment is outside the active account’s visibility scope.
- The baseline visibility rule is linkage through owner, fulfillment, operator, or current-holder account.
- Account role gates are broad; shipment service checks are narrower and use live state.

## Explicit exceptions

- Operator or logistics accounts may read a network `request_pickup` shipment by tracking id even when they are not yet linked, so they can identify inbound packages.
- A fulfillment account may take first custody from the sender side for customer-created network `request_pickup` shipments.
- An operator or logistics account may claim first receive-at-location custody for a qualifying network `request_pickup` shipment arriving from a driver.

## Non-goals

- Complete middleware listing.
- Screen-by-screen permission behavior.

## Critical edge case

- A `404` on shipment lookup can mean “hidden from this account,” not only “shipment does not exist.”
