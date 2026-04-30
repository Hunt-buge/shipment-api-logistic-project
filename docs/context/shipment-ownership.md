# Concept: Shipment Ownership and Fulfillment

Purpose: Clarify the meaning of owner, fulfillment, and operator fields so shipment creation and later lifecycle decisions do not mix commercial ownership with execution responsibility.

## Core invariants

- `owner_account_id` is the commercial owner of the shipment.
- `fulfillment_account_id` is the account currently responsible for executing the fulfillment model.
- `operator_account_id` represents the platform/network operator when that role exists for the shipment.
- Clients must not author lifecycle fields such as `current_status`, `current_holder`, `active_assignment`, or `last_transfer_at` during creation.
- Initial custody is derived by the backend, not chosen arbitrarily by the client.

## Current decisions

- Logistics-created shipments are forced into network fulfillment for the active logistics account.
- Customer private-fulfillment shipments keep fulfillment with the customer account.
- Customer network plus `request_pickup` ignores any client-provided `fulfillment_account_id`; the backend derives the operator account as network manager and resolves `fulfillment_account_id` from active operator settings.
- Sender context can be account-linked or contact-only. If sender location is present, it must belong to the sender account.

## Allowed variations

- The concrete logistics partner used for customer network request-pickup may evolve with backend routing configuration.
- Sender details can be sparse when the sender is not a registered account.

## Non-goals

- Route optimization.
- Delivery pricing.
- UI form composition.

## Critical edge cases

- `pickup_location_id` is required only for pickup-location deliveries.
- For external or contact-only senders, initial custody falls back to account-level ownership rather than a specific location.
