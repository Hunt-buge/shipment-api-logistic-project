# Final-Mile Route Completeness Brainstorm

## Status

- **Type:** brainstorming note / not canonical architecture.
- **Date:** 2026-05-11.
- **Context:** customer-origin network shipment flow after driver self-pickup / handoff into a logistics account.
- **Purpose:** preserve the product and lifecycle questions before turning them into an audit or implementation plan.

This document is intentionally not a contract yet. It captures the current concern: we may be allowing a logistics driver to complete delivery just because the driver has custody, even when the shipment has not clearly reached the final-mile logistics account.

## Core Distinction

Custody proof is not delivery authority.

A driver self-pickup can prove that a logistics account physically possesses the shipment. It should not automatically prove that this account is allowed to complete final delivery to the recipient.

The safer rule is:

- Driver pickup / self-claim can bypass a lazy admin receipt as custody proof.
- Driver delivery still needs final-mile authority.
- Final-mile authority should come from the route plan, destination coverage, or an explicit final-mile assignment, not from possession alone.

## Example That Exposed The Gap

Flow:

1. Customer-origin shipment is created.
2. Customer driver picks it up.
3. Customer driver drops it off / hands it over to the first logistics company.
4. Logistics driver picks it up before the logistics admin confirms receipt.

This is acceptable as custody proof.

The problem appears when:

- customer origin city matches the first logistics company city;
- destination city is another city;
- there is no downstream planned hop / partner / location route to the destination city.

In that case, it does not necessarily make sense for the first logistics driver's next action to be `confirm_delivery`. The package may still need to travel to the destination city / final-mile logistics account.

## Product Direction Under Consideration

The driver should see why the action is unavailable, not just lose the shipment or see a generic read-only view.

Possible disabled state:

- show disabled `confirm_delivery` or a route-completion task surface;
- disabled reason should clearly say the route is incomplete / final-mile route is not configured;
- this reason is backend-owned lifecycle copy if exposed to mobile/portal.

Important additional condition:

Even when the route is complete, the driver must be operating from the final-mile location/account that owns delivery authority. A driver holding the shipment is not enough if the driver is attached to the wrong account/location for the final delivery leg.

## Tentative Eligibility Model

A logistics driver may confirm delivery only when all are true:

- shipment is in the correct delivery-ready state for the current flow;
- current holder is the authenticated driver or otherwise the current action allows that driver;
- current account is the final-mile account for the shipment;
- no pending downstream account hop remains;
- no off-platform partner handoff remains;
- current account/location is allowed to deliver to the destination city;
- active delivery-run requirements are satisfied when the flow requires a run.

Open nuance:

- Whether “current account can deliver to destination city” should be proven by `account_coverage.can_deliver_to`, explicit route plan, or both.
- Whether same-city local delivery can be allowed without a downstream hop when the selected logistics company is in the customer-origin city.

## Route Planning Gap

The deeper product gap may be route planning at create time.

When a customer selects a logistics company, the system should not merely ask “can this company receive the shipment from this city?” It may also need to know whether the selected logistics company can complete delivery to the destination city.

If the selected logistics company cannot deliver to the destination city, the create flow may need an explicit next step:

- linked logistics account hop;
- off-platform partner handoff;
- pickup/drop-off location;
- or block creation until route configuration exists.

This should not be guessed at driver action time.

## Default Partner / Location Per City Idea

Possible future feature:

- configure default next handoff per destination city / lane / logistics account;
- when customer selects the first logistics company, backend can resolve whether the route is direct or needs a next step;
- if the next step is a linked logistics account, add a route-chain hop;
- if the next step is off-platform, use `partner_id` / regular partner flow;
- if the next step is a location, use the existing location flow;
- if no default exists, block or mark route incomplete.

Concern:

Do not force every next step into `route_chain`. Route-chain is account-backed routing only. Off-platform partner and location paths are different lifecycle modes.

## Important Non-Goals For The Next Audit

Do not solve this by:

- letting driver possession imply delivery authority;
- inventing a third route mode;
- adding `is_partner_linked`;
- putting partner metadata inside route-chain hops;
- making mobile infer route completeness;
- hiding the problem by returning read-only shipment detail with no action/reason.

## Candidate Next Work

Before implementation, do a focused audit of:

- `confirm_delivery` visibility and submit eligibility;
- `dispatch_to_driver` / driver self-pickup fanout;
- start-delivery-run eligibility;
- workspace task classification;
- scanner/detail next-action cascade;
- account coverage helpers and whether they can prove final-mile delivery authority;
- customer-create route planning and partner-candidate coverage logic.

The audit should answer:

1. Where do we currently decide that a driver-held shipment is deliverable?
2. Do those predicates distinguish possession from final-mile authority?
3. Can the current account prove it can deliver to the destination city?
4. What disabled action/reason should the driver see when the route is incomplete?
5. Should route incompleteness be blocked at create time, surfaced at action time, or both?

## Current Lean Opinion

The likely correct shape is:

- driver self-pickup proves custody only;
- final delivery requires final-mile route authority;
- incomplete route should surface an explicit disabled reason instead of hiding the action;
- create-time route planning should eventually auto-resolve the next planned handoff from explicit configuration, never from guesswork.
