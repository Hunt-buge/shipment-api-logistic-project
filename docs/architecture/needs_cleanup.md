# Needs Cleanup

Working scratchpad for lifecycle/code smells noticed while building the canonical architecture docs. Items here are not active scope unless explicitly pulled into a cleanup task.

## Shipment Lifecycle

### Phase-era event command constants

- Current smell: runtime validation constants still use phase-era names:
  - `PHASE_2A_EVENT_TYPES`
  - `PHASE_2A_EVENT_TYPES_SET`
  - `PHASE_2A_CONFIRMATION_STATES`
  - `PHASE_2A_CONFIRMATION_STATES_SET`
- Why it smells: phase names make current runtime contracts look temporary/migration-scoped and leak implementation history into architecture discussion.
- Better naming direction:
  - `EVENT_COMMAND_EVENT_TYPES`
  - `EVENT_COMMAND_EVENT_TYPES_SET`
  - `EVENT_COMMAND_CONFIRMATION_STATES`
  - `EVENT_COMMAND_CONFIRMATION_STATES_SET`
- Keep separate from `CONFIRMATION_STATES` and `ADVANCING_CONFIRMATION_STATES`; those are different contracts.

### Phase-era projection allowlist

- Current smell: `PHASE_2B_PROJECTION_FIELDS` is the live projection persistence allowlist, but the name still carries the old implementation phase.
- Why it smells: permanent projection contract looks temporary and mirrors the `PHASE_2A_*` confusion in validation.
- Better naming direction: `SHIPMENT_PROJECTION_FIELDS` or `SHIPMENT_EVENT_PROJECTION_FIELDS`.

### Slice / phase language in live code comments and tests

- Current smell: service, controller, route, projection, validation, and tests still contain comments and test titles like `Slice 1`, `Slice 2`, `Slice 3`, `Phase 2A`, and `Phase 2B` for current production behavior.
- Why it smells: implementation history leaks into current contracts and makes permanent behavior read like temporary build scaffolding.
- Better cleanup direction: replace phase/slice labels with domain labels such as own-network terminal action, pickup-location collection action, event command boundary, projection persistence, and scanner action.

### Generic confirmation override escape hatch

- Current smell: `recordShipmentEvent` accepts service-only `confirmationStateOverride`.
- Current use: `performTransferToLocationAction` uses it for the action-local confirmation rule where admin/operations confirm only when `activeMembership.default_location_id` matches `shipment.pickup_location_id`; drivers report.
- Why it smells: a generic override can become an easy bypass around central confirmation derivation if future actions reuse it casually.
- Better modeling direction:
  - use named action-local derivation helpers such as `deriveTransferToLocationConfirmationState`, or
  - pass a typed derivation source/value object rather than a naked override value.
- Do not change during canonical-doc build unless explicitly scoped; document current truth first, then clean up separately.

### Driver-select action payload allowlist gap

- Current smell: `pickupActionValidation` and `dispatchToDriverActionValidation` validate optional `driver_user_id` but do not reject unrelated body fields the way empty-body action validators do.
- Current mitigation: controllers pass only `driver_user_id` into the service, so extra fields are ignored rather than trusted.
- Why it smells: the wire contract is less explicit than the docs/action model wants, and clients may think arbitrary fields are accepted.
- Better cleanup direction: add top-level field allowlists for driver-select action bodies, with tests for unknown-field rejection, if the product contract should be strict.

### Deferred customer-account lifecycle

- Current smell: the canonical shipment lifecycle doc can easily drift into describing customer-account lifecycle shapes even though that lifecycle is not implemented yet.
- Why it smells: documenting unimplemented customer-account behavior as current truth would blur the Shanoo operational lifecycle with future product scope.
- Scope guard: this means customer accounts only. Do not remove sender/recipient/person, regular partner, or other non-customer-account lifecycle concepts just because they are human-facing.
- Better cleanup direction: keep customer-account lifecycle out of the canonical current-truth doc until it is implemented, then add it as its own reviewed section with code/test anchors.
