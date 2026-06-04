# Concept: Product Surfaces

Purpose: Define the responsibility boundary between the three repos so architectural reasoning does not drift into “all clients are the same” assumptions.

## Core invariants

- `shanoo-api` is the shared operational authority.
- `shanoo-mobile` and `shanoo-portal` are clients of that authority, not independent policy engines.
- Shared cross-product concepts are identity, active account context, account-scoped requests, and shipment/account business rules.

## Current decisions

- Mobile is the most operationally coupled client today: it bootstraps identity, resolves an active account, loads backend account context, and uses that context for navigation and workflow access.
- Portal is an admin/operations shell with account selection and `x-account-id` request injection, but it is not yet fully aligned with the mobile/backend capability model.
- The API owns shipment creation, custody transfer, and account-context rules even when a client makes those flows easier to access.

## Allowed variations

- Clients can differ in navigation, storage, and presentation.
- A client can support only part of the backend model without redefining that model.

## Non-goals

- Full route inventory.
- Feature completeness tracking.

## Known edge case

- Portal sidebar visibility is currently derived locally from account type. That is a current client implementation detail, not a system invariant.
