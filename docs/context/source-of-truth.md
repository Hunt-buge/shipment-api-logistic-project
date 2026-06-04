# Concept: Source of Truth

Purpose: Prevent false certainty. This file defines what the system treats as authoritative and what should never be inferred from stale docs, UI shape, or historical discussion.

## Core invariants

- The API is the authority for business state, shipment lifecycle, account membership, and action authorization.
- Client apps may shape navigation and UI, but they do not define business truth.
- Current code outranks historical docs when they conflict.
- Unknown behavior must stay unknown until verified in code or active tests.

## Safe assumptions

- Middleware and service logic are stronger evidence than screen structure or old planning docs.
- UI visibility rules are only product hints unless the backend enforces the same rule.
- Historical docs can still explain intent, but not all of them describe the current system.

## Unsafe assumptions

- Do not assume old architecture docs are current just because they are detailed.
- Do not assume one client reflects the rules of another client.
- Do not assume a visible action is authorized, or a hidden action is impossible.

## Allowed variations

- Clients may change local UX, storage, and navigation without changing the underlying system rules.
- This directory may be updated concept-by-concept as long as each file stays self-contained.

## Non-goals

- Full codebase inventory.
- Endpoint listing.
- Detailed implementation walkthroughs.

## Critical exception

- The portal currently contains some locally derived permission behavior. That is a client decision, not a replacement for backend authority.
