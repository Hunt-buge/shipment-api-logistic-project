# Concept: Account Context

Purpose: Separate authentication from operational authority. Many system decisions are wrong if identity and active account are treated as the same thing.

## Core invariants

- Authenticated identity and active account context are separate states.
- Account-scoped backend behavior requires a valid active account context, not just a valid token.
- Account-scoped requests require `x-account-id` plus a live membership in that account.
- Inactive accounts are not valid active context.
- Multi-account users may be authenticated while still lacking a resolved active account.

## Safe assumptions

- `/auth/me` tells clients which accounts are available, but not always which account should be active.
- Role meaning is account-scoped, not global to the user.

## Unsafe assumptions

- Do not assume `/auth/me.active_account` is always present.
- Do not assume a stored account id is still valid without rechecking membership and account activity.

## Current decisions

- Mobile bootstrap validates identity first, then resolves an account id, then requests `/accounts/context/current` for the active account.
- Portal stores `active_account_id` client-side and uses guard flows to enforce selection when multiple active accounts exist.

## Allowed variations

- Client-side account selection UX and storage can vary.
- The priority used to auto-pick an account may change.

## Non-goals

- Capability resolution.
- Shipment authorization.

## Critical exception

- Mobile currently contains fallback account-picking heuristics when `/auth/me` does not provide an active account. Treat those heuristics as a client decision, not a domain invariant.
