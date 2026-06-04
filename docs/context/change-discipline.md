# Concept: Change Discipline

Purpose: Keep the system understandable over time by tying behavior changes to tests and by avoiding documentation that drifts faster than the code.

## Core invariants

- Behavior changes should update tests in the same change set.
- API payload and persistence fields use `snake_case`.
- The standard API success shape is message-key-first, even though auth is still partially inconsistent.
- Phase-1 operational modules prefer deactivation over hard delete.

## Current decisions

- API tests are organized by behavioral surface rather than by internal file structure.
- Shipment and account changes are expected to update validation, authorization, response-shape, or business-rule tests together.
- Some auth responses still return raw `message` only; that is a current inconsistency, not the target convention.

## Safe assumptions

- If code changes route protection, validation, or response shape, tests should move with it.
- A concise context file is better than a detailed but stale narrative.

## Unsafe assumptions

- Do not trust older architecture docs when current code and tests disagree.
- Do not document planned behavior as if it were live.

## Non-goals

- Full test inventory.
- Release notes.

## Critical edge case

- Older shipment docs use outdated field names and simpler lifecycle assumptions. Do not use them as current authority without checking code.
