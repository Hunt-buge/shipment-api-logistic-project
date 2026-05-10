# Shipment Label Differentiation Plan

## Summary
Use a two-phase label cleanup, not two separate templates yet.

Phase 1 is structure-only: refactor the current static shipment label template into named semantic sections and optional blocks while preserving current rendered output. This gives safe hooks for customer/logistics/partner/COD/package-count rules later.

Phase 2 applies product conditions through template data, not scattered HTML logic. Keep one canonical template with variant data and section visibility. Use two full templates only later if customer and logistics labels become fundamentally different layouts.

## Phase 1 — Template Correction Foundation
- Keep `shipment-label.html` as the only template.
- Add a small optional-block renderer in `buildShipmentLabelHtml.js`, for example:
  - remove blocks like `<!-- optional:cod --> ... <!-- /optional:cod -->`;
  - replace semantic tokens as today;
  - allow a wrapper variant class later, but do not activate product variants yet.
- Reorganize label template data into semantic blocks without changing output:
  - sender block;
  - recipient block;
  - route block;
  - package block;
  - COD block;
  - handover block.
- Keep current logistics output visually stable in Phase 1.
- Add tests proving Phase 1 does not change current logistics HTML output except intentional internal token names if required.

## Phase 2 — Apply Conditions
- Determine origin variant once in `labelTemplateData.js`:
  - `logistics_origin` for the current logistics-created label behavior;
  - `customer_origin` for customer-origin create.
- Customer-origin sender block:
  - Main sender line = `shipment.sender.company_name` (customer account name).
  - Show origin city under it using `resolvedNames.from_city_name`.
  - Show contact line at the bottom using `shipment.sender.name` and formatted `shipment.sender.phone`.
- Logistics-origin sender block:
  - Preserve current behavior.
- Recipient block:
  - If `recipient.company_name` exists, it is the primary recipient line.
  - Under it show recipient name, then formatted recipient phone.
  - If no company name exists, keep recipient name as primary and phone below.
- Partner/routing line under city-to-city:
  - For any partner path, show the first available partner/hop display under the route section.
  - Priority: first route-chain hop account name when route_chain exists; otherwise local `partner_id` resolved partner name.
  - For customer private fleet or pickup-location-only paths with no partner/hop, show nothing.
- COD section:
  - Omit the entire COD block when `is_cod` is false.
  - Show COD block only when `is_cod` is true.
- Package count:
  - If total package count is 1, display `1`.
  - If multiple packages, display current page/total style, for example `2 / 4`.

## API/Data Requirements
- Extend label data inputs only if current `shipment + resolvedNames + routingRefs` cannot prove a required value.
- Do not add lifecycle rules to the HTML builder.
- `labelTemplateData.js` owns variant and section decisions.
- `buildShipmentLabelHtml.js` only renders already-decided fields and visibility flags.
- Keep QR, barcode, and tracking payload behavior unchanged.
- Keep phone display formatter behavior unchanged.

## Test Plan
- Phase 1 tests:
  - Current logistics label HTML remains stable.
  - Optional-block renderer removes a named block when false and leaves it when true.
  - No barcode, QR, or tracking changes.
- Phase 2 tests:
  - Logistics-origin label preserves current sender/recipient layout.
  - Customer-origin label shows `sender.company_name`, origin city, sender contact name, and sender phone.
  - Recipient company label shows `recipient.company_name`, then recipient name, then recipient phone.
  - Partner route-chain path shows first hop account name under route.
  - Local partner path shows partner name under route.
  - Private fleet / pickup-location-only path shows no partner/hop line.
  - Non-COD omits COD block entirely.
  - COD shipment renders COD block.
  - Single package displays `1`; multi-package displays `index / total`.

## Assumptions
- “Any partner path” means route-chain first hop when present, otherwise local partner name.
- Phase 1 must not introduce product behavior changes.
- One template remains the default because this is still one label layout with conditional sections, not two fundamentally different label artifacts.
