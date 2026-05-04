# Audit For Routechain

Date: May 3, 2026

Status: temporary implementation-control document. Delete this file after the route-chain implementation is complete and the active architecture docs match the shipped code.

Scope: clean-forward removal of `planned_account_id` as a routing, standing, visibility, response, and event-authority concept. No compatibility shims, no dual-field reads, no fallbacks.

Authoritative architecture:

1. [shipment-routing-plan.md](shipment-routing-plan.md)
2. [shipment-lifecycle-v3.md](shipment-lifecycle-v3.md)
3. [shipment-actions-button-plan.md](shipment-actions-button-plan.md)

## Core Decision

Use `route_chain` for account-backed logistics routing and route standing. Use top-level `partner_id` for local/off-platform partners that can appear in routing, labels, views, and holder history but cannot log in and never receive Shanoo account standing.

`planned_account_id` must be removed from schema, validation, create flow, repository queries, response formatters, standing helpers, event authority, action derivation, examples, tests, and active architecture docs.

## Implementation Invariants

- `SHIPMENT_ROUTE_CHAIN_MAX_HOPS = 4` is a backend product constant, not stored shipment state and not a response field.
- `route_chain.hops[].status` values are `pending`, `active`, `completed`, and `cancelled`.
- At most one route-chain hop may be `active`.
- Hop indexes are stable and ordered.
- `origin_account_id` always grants standing.
- `current_account_id` grants current operational standing.
- Non-cancelled account-backed route-chain hops grant route standing.
- Completed hops keep route standing but never keep current-control actions.
- Pending hops may only receive route actions matching the expected receiver.
- `partner_id` grants no standing, no confirmation authority, and no account responsibility.
- Generic event projection must not infer or rewrite route planning.

## Hit Inventory

### Schema

| Site | Current | Replacement |
| --- | --- | --- |
| `src/modules/shipments/shipments.model.js` | `planned_account_id` field | Delete. Add `route_chain.hops[]` and top-level `partner_id`. |
| `src/modules/shipments/shipments.model.js` | Planned-account index | Delete. Add route-chain hop account/status index, hop index support if needed, and `partner_id` index. |
| `src/modules/shipments/shipments.model.js` | Comments naming planned routing | Rewrite around `route_chain` and `partner_id`. |

### Validation And Messages

| Site | Current | Replacement |
| --- | --- | --- |
| `src/modules/shipments/shipments.validation.js` | `body('planned_account_id')` rules | Delete. Validate `route_chain`, hop status enum, hop count, single active hop, ordered indexes, and optional `partner_id`. |
| Forbidden-field allowlist | Allows `planned_account_id` | Remove it. Add `route_chain` and `partner_id` only where create/update contracts permit them. |
| `pickup_location_id` rule | Required for every `pickup_location` delivery | Keep concrete and optional. Allow null when the selected local partner is the pickup/delivery party. |
| `src/utils/responseMessages.js` | Planned-account error keys | Replace with route-chain and partner-routing validation keys. |

### Create And Operator Default

| Site | Current | Replacement |
| --- | --- | --- |
| `src/modules/shipments/networkFulfillmentProviderResolver.js` | Hidden operator-preferred routing | Delete file and callers. |
| `src/modules/shipments/shipments.service.js` | `resolveOperatorAccountForNetworkRequestPickup` | Delete. Create must use explicit route input. |
| `src/modules/shipments/shipments.service.js` | `resolveCreateShipmentContext` writes `planned_account_id` | Rewrite to build `route_chain` for account-backed partners or `partner_id` for local/off-platform partners. |
| `src/modules/shipments/shipments.service.js` | Planned account validation | Validate every route-chain hop account and validate local `partner_id`. |
| `src/modules/shipments/shipments.service.js` | Create persistence writes `planned_account_id` | Persist `route_chain` and `partner_id`. |

### Repository And Visibility

| Site | Current | Replacement |
| --- | --- | --- |
| `src/modules/shipments/shipments.repository.js` | Planned-account list filter | Remove or replace with route-chain hop account filter only if product still needs that filter. |
| `src/modules/shipments/shipments.repository.js` | Visibility is origin/current/planned | Visibility is origin/current/non-cancelled route-chain hop. |
| `src/modules/shipments/shipments.repository.js` | Comments mention origin/current/planned | Update to origin/current/non-cancelled hop. |

### Response And Detail Access

| Site | Current | Replacement |
| --- | --- | --- |
| `src/modules/shipments/shipments.controller.js` | `formatShipment` returns `planned_account_id` | Remove it. Return `route_chain` and `partner_id`. |
| `src/modules/shipments/shipments.controller.js` | List/detail/event formatters echo `planned_account_id` | Remove it. Add route fields only where the parent response includes routing. |
| `src/modules/shipments/shipments.controller.js` | Inline planned standing checks | Replace with centralized standing helper. |

### Standing, Event Authority, And Actions

| Site | Current | Replacement |
| --- | --- | --- |
| `src/modules/shipments/shipments.service.js` | `hasAccountStanding` origin/current/planned | Replace with `hasShipmentStanding` origin/current/non-cancelled route-chain hop. |
| `src/modules/shipments/shipments.service.js` | Action gates mix standing and control | Add separate current-control/action predicate. Completed hops do not get current-control actions. |
| `src/modules/shipments/shipments.service.js` | Event gates compare against three scalar accounts | Call the centralized standing helper. |
| `src/modules/shipments/shipments.service.js` | `reported_by_account_id` falls back to planned | Use the active account context from the command envelope. |
| `src/modules/shipments/shipments.controller.js` | Inline three-account access checks | Replace with helper call or a shared service access function. |

### Examples, Docs, And Tests

| Site | Current | Replacement |
| --- | --- | --- |
| `src/requests/*.http` | Planned-account examples | Rewrite to `route_chain` or `partner_id`. |
| `tests/**` | Planned-account fixtures/assertions | Rewrite fixtures to route-chain hops or local partner routes. |
| Active architecture docs | Planned as routing/standing source | Remove or mark only as an implementation-removal target. |

## Tests To Rewrite Or Add

Rewrite planned-account fixtures as follows:

- account-backed route: `route_chain: { hops: [{ index: 0, account_id, status: 'active' }] }`
- local/off-platform route: `partner_id`
- no route: `route_chain: { hops: [] }, partner_id: null`

Required focused coverage:

- `shipments.standing.helper.test.js`: origin/current/hop standing matrix; pending, active, completed, cancelled; standing vs current-control.
- `shipments.route-chain.validation.test.js`: hop count, status enum, ordered indexes, single active hop, valid account ids, partner conflict/coexistence rules.
- `shipments.create.routing.service.test.js`: explicit routing required, no operator default, route-chain flow, partner flow, neither-set rejection.
- `shipments.list.route-chain-visibility.test.js`: non-cancelled hop visibility and cancelled-hop exclusion.
- response-shape tests: assert `planned_account_id` is absent and `route_chain`/`partner_id` are present where expected.
- projection tests: assert route-chain planning is not inferred by generic event projection.

## Order Risks

1. Schema, validation, service, repository, response, fixtures, and tests must move together. Partial cuts will fail because Mongoose strict mode rejects unknown fields and validators reject unknown payloads.
2. Removing hidden operator default routing breaks network request-pickup callers that do not send explicit routing. Coordinate clients before implementation or expect intended failures.
3. Standing helper and current-control helper must land before or together with all caller rewrites so gates do not diverge.
4. `reported_by_account_id` must come from active account context. Confirm every event-command path has that context before deleting planned fallback.
5. Route-chain visibility indexes may change list query plans. Validate realistic list data shapes.
6. Partner selection for create requires a selectable partner source. Confirm or add the endpoint before removing operator defaults from clients.

## Completion Criteria

- No `planned_account_id` references remain in `src/`, `tests/`, or `src/requests/`.
- Active architecture docs mention `planned_account_id` only as removed historical/current-response text, or not at all.
- No shipment response includes `planned_account_id`.
- `route_chain` and `partner_id` are persisted, validated, and returned according to the routing plan.
- List/detail/event/action authority uses centralized standing and current-control helpers.
- All affected backend tests pass.
- This temporary audit doc is deleted after the implementation is complete.