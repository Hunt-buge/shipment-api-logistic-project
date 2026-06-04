# Concept: Capabilities

Purpose: Define what backend capability flags mean so clients do not turn roles, account types, or local navigation rules into hidden permission systems.

## Core invariants

- Capabilities are named booleans for the active account context.
- The backend resolves capabilities; clients consume them.
- Missing capability values must be treated as denied.
- A capability represents access to a workflow surface. It does not authorize a specific shipment lifecycle transition.
- Capabilities must never encode lifecycle transitions or custody-changing actions.
- Clients must not infer capabilities from `account_type`, role, or profile when a capability map is available.

## Current decisions

- The backend capability resolver currently uses only active account type and membership role.
- The currently shipped mobile capability set is small and explicit: `shipments.create`, `shipments.scan`, `shipments.track`, `account.manage`, and `account.members.manage`.
- Mobile normalizes the backend map and uses selectors for UI decisions.
- Portal still derives some sidebar access locally from account type instead of consuming backend capability context.

## Allowed variations

- Clients may group capabilities into screen-level selectors or navigation helpers.
- The backend may add more workflow-surface capability keys later without changing the meaning of existing keys.

## Non-goals

- Replacing backend authorization.
- Encoding UI elements directly into capability names.
- Encoding lifecycle transitions or custody-changing actions directly into capability names.
- Recreating role matrices inside clients.

## Known edge case

- A user can see a workflow surface and still be rejected by shipment-specific lifecycle checks. Capability visibility is broader than exact action authorization.

## Unknown / undecided

- Full portal convergence onto backend-provided capabilities is not complete today.
