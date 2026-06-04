# Shipment Label Generation

Scope: shipment label generation implemented under
`src/modules/shipments/label/` and exposed through
`POST /shipments/:id/generate-labels`.

## Current Implemented State

### Output Model

- One PDF is generated per shipment label version.
- The PDF is multi-page: one page per `ShipmentPackage`.
- All per-package label rows in the same version point to the same stored PDF URL.
- There is no one-PDF-per-package output.
- The label uses one canonical HTML template with data-owned optional sections; there is no separate customer/logistics template.

### Endpoint

`POST /shipments/:id/generate-labels`

Request body:

```json
{ "regenerate": false, "package_indices": [1, 2] }
```

- `regenerate` is optional.
- `package_indices` is accepted by validation so it can be detected, then rejected. When present, the request fails with `validation.shipment_labels_package_indices_not_supported` (HTTP 400).

### Success Response (200)

```json
{
  "message_key": "success.shipment_labels_generated",
  "message": "Shipment labels generated successfully",
  "data": {
    "shipment_id": "<shipment_id>",
    "tracking_id": "<tracking_id>",
    "version": 3,
    "shipment_label_url": "<single-shipment-pdf-url>",
    "labels": [
      {
        "package_index": 1,
        "package_tracking_id": "<tracking_id>-01",
        "label_url": "<single-shipment-pdf-url>",
        "file_path": "<local-path-when-not-http>"
      }
    ]
  }
}
```

- `version` is shipment-level, not package-level.
- `shipment_label_url` is the PDF URL for that version.
- Every row in `labels[]` shares the same `label_url`.

### Error Envelope

```json
{ "message_key": "validation.<specific_key>", "message": "Readable mapped message" }
```

## Generation Flow

1. Validate requester and request payload.
2. Acquire a DB lock on shipment ID through `shipment_label_locks`.
3. Load shipment and packages.
4. Reject cancelled shipments.
5. Validate package count consistency.
6. Inspect current active label state:
   - full + `regenerate=false` -> return existing active labels;
   - partial + `regenerate=false` -> reject.
7. Allocate the next shipment-level version with `allocateNextVersion(shipmentId)`.
8. Load origin account, routing refs, and `from_city` / `to_city` display names.
9. Generate shipment barcode SVG and QR SVG once per shipment.
10. Build template data and one HTML page per package.
11. Combine pages into one multi-page HTML document.
12. Render one PDF through Puppeteer.
13. Upload one shipment PDF.
14. In a DB transaction: deactivate prior active labels, insert one metadata row per package for this version, then verify inserted row count equals `package_count`.
15. Return current version rows plus shipment-level URL.
16. Release the lock in `finally`.

## Template Data Contract

`buildShipmentLabelTemplateData` is the data-policy owner for the printed label. It receives shipment snapshot data, per-package data, resolved city names, routing refs, and the origin account. It emits both the flat token fields consumed by the HTML builder and semantic blocks for conditional layout decisions.

Semantic blocks:

- `sender` — sender contact name, formatted phone, and sender company name.
- `recipient` — recipient name, formatted phone, city, area, address details, and optional company name.
- `route` — origin and destination city display names.
- `package` — package index, package tracking ID, total package count, and display count.
- `cod` — COD flag, numeric amount, and display amount text.
- `handover` — handover method and display text.
- `origin` — `customer_origin` or `logistics_origin`, derived from the loaded origin account.
- `partner` — resolved partner/hop line text plus its visibility boolean.
- `routing` — raw/resolved pickup-location, partner, and route-chain refs available for label layout/debugging.
- `blocks` — the visibility map consumed by the optional-block renderer.

The HTML builder must not decide product policy. It only renders tokens, barcode/QR SVGs, route-size classes, delivery icon swaps, and optional regions according to `templateData.blocks`.

## Conditional Label Sections

Optional regions use this marker form:

```html
<!-- optional:NAME -->
...
<!-- /optional:NAME -->
```

`renderOptionalBlocks` removes a region only when `blocks[NAME].visible === false`. Any other state keeps the region content and strips the marker comments. Production template data is expected to provide explicit visibility for all current conditional regions.

Current block names:

- `sender_logistics` — logistics-origin sender layout.
- `sender_customer` — customer-origin sender layout.
- `recipient_company` — recipient company primary layout.
- `recipient_person` — recipient person primary layout.
- `partner` — partner / route-chain hop line under the city route.
- `cod` — inner COD content inside the package/COD row.
- `handover` — footer handover text; currently visible.

## Display Rules

### Origin Variant

- `originAccount.account_type === 'customer'` -> `customer_origin`.
- Missing origin account or any non-customer account type -> `logistics_origin`.
- The origin account decides the variant only. Rendered sender values still come from the shipment sender snapshot and resolved city data.

### Sender

- Logistics origin renders the sender contact name and formatted sender phone.
- Customer origin renders sender company name, origin city, a contact label, then formatted sender phone plus sender contact name as currently laid out in the template.
- Missing customer sender company/contact values fall back to the label fallback `-`.

### Recipient

- When `recipient.company_name` is present, it renders as the primary recipient line, followed by recipient name and formatted recipient phone.
- When `recipient.company_name` is absent, recipient name is the primary line and formatted recipient phone follows.
- Recipient address details, area, and city stay in the existing address row.

### Partner / Hop Line

- The label helper consults `route_chain.hops[]` first. When `route_chain.hops[]` is non-empty AND the first hop's `account_id` resolves to a name via `routingRefs.route_chain_accounts`, the partner / hop line renders that account name. This is the on-platform / account-backed routing case.
- When `route_chain.hops[]` is empty AND `partner_id` resolves to a partner record name via `routingRefs.partner`, the partner / hop line renders that partner name. This is the off-platform partner case.
- The lifecycle write boundary enforces single-mode persistence: a shipment carries either a non-empty `route_chain.hops[]` (account-backed) or a non-null `partner_id` (off-platform), not both. The label helper relies on that invariant — see `docs/architecture/shipment-lifecycle-architecture.md` § Authority Model and § Disjointness rule for the broader off-platform partner shape (`isOffPlatformPartnerShape`) used by action predicates and resolvers.
- Private fleet paths and pickup-location-only paths with neither shape render no partner line.
- Raw routing IDs are never rendered.
- No locally-stored linked-partner alias is preserved on the label. If product later wants to render the carrier alias the customer originally selected, that requires a separately approved non-lifecycle metadata field; it is not part of the current label contract.

### COD

- When `is_cod` is true, the COD label, amount, and icon render inside the COD half of the package/COD row.
- When `is_cod` is false, the inner COD content is hidden.
- The package/COD row shell, COD flex container, and vertical divider remain so the package quantity area keeps its printed layout position.
- The data object may still carry `0 USD` for non-COD shipments; hidden COD tokens must not reach rendered HTML.

### Package Count

- Single-package shipments display `1`.
- Multi-package shipments display `<package_index> / <package_count>`.

### Phone And Tracking Display

- Sender and recipient phones are display-formatted for the label only.
- Syrian phone display formats match portal/mobile display behavior; persisted values, request payloads, API response values, and search inputs are unchanged.
- Unknown phone shapes render unchanged.
- Missing label phones render `-`.
- Shipment tracking display is grouped for print, while barcode and QR generation still use raw `shipment.tracking_id`.

## Template Tokens And Media

Template rendering uses explicit token substitution, not sample-literal replacement.

Current token families include:

- shipment metadata: tracking display, shipment date, destination badge;
- sender: sender name, sender phone, sender company name;
- recipient: recipient company name, recipient name, recipient phone, recipient city, recipient area, recipient address details;
- route: from city, to city, partner line text;
- delivery/package: delivery method text, package count display, COD amount text;
- media: barcode and QR placeholders replaced by generated SVG/data.

Barcode and QR behavior:

- Barcode SVG is generated once from raw `shipment.tracking_id`.
- QR SVG is generated once from raw `shipment.tracking_id`.
- Both are reused across all package pages in the same shipment PDF.

## Rendering, Fonts, And Network Dependencies

- Puppeteer uses `setContent(..., { waitUntil: 'domcontentloaded' })`.
- Rendering waits for `document.fonts.ready` before `page.pdf(...)`.
- One render call produces the shipment PDF.
- CSS is inlined into HTML by the builder.
- Local font files live under `src/modules/shipments/label/fonts/`.
- Font URLs are embedded as data URLs during CSS inlining.
- The template does not depend on Google Fonts or any external HTTP font/CDN call during render.

## Locking Model

Backed by the `shipment_label_locks` repository. Acquisition is immediate-fail, not wait/retry.

- `acquireLock(shipmentId, lockOwner, ttlMs)` controls ownership.
- Ownership is tracked by `lock_owner`; expiry by `expires_at` / TTL.
- Long operations call `extendLock(...)` periodically.
- Before persistence, the service calls `assertLockOwned(...)`.
- Busy lock -> `shipment_labels_generation_in_progress` (409).

## Versioning Model

- Versioning is shipment-level.
- `allocateNextVersion(shipmentId)` allocates the new version.
- New rows for that version are inserted for every shipment package.
- Prior active rows are deactivated in the same DB transaction.
- `regenerate=true` always creates a new version.
- `regenerate=false` returns existing active labels when state is full.

## Storage

- Key pattern: `shipments/{trackingId}/v{version}/{trackingId}-shipment.pdf`.
- One upload per generated version.
- Adapter supports `local` and `s3` modes.
- Local mode uses `LABEL_PUBLIC_BASE_URL` when set to build the public URL.

## Error Codes

Current non-exhaustive set:

- `validation.shipment_labels_generation_in_progress` (409)
- `validation.shipment_labels_lock_lost` (409)
- `validation.shipment_label_package_count_mismatch` (409)
- `validation.shipment_label_qrcode_failed` (500)
- `validation.shipment_labels_not_found` (400)
- `validation.shipment_labels_partial_state` (400)
- `validation.shipment_label_template_failed` (400)
- `validation.shipment_label_storage_failed` (400)
- `validation.shipment_label_generation_failed` (400)
- `validation.shipment_labels_cancelled_not_allowed` (400)
- `validation.shipment_labels_package_indices_not_supported` (400)

## Environment Variables

- `SHIPMENT_LABEL_STORAGE` (`local` | `s3`)
- `SHIPMENT_LABEL_LOCAL_DIR`
- `LABEL_PUBLIC_BASE_URL`
- `SHIPMENT_LABEL_S3_BUCKET`
- `SHIPMENT_LABEL_S3_PREFIX`
- `AWS_REGION`
- `SHIPMENT_LABEL_RENDER_TIMEOUT_MS`
- `SHIPMENT_LABEL_LOCK_TTL_MS`
- `SHIPMENT_LABEL_LOCK_EXTEND_INTERVAL_MS`
- `SHIPMENT_LABEL_STORAGE_RETRY_BASE_MS`

## Current Backlog State

- No active label-differentiation work remains tracked in this doc.
- Partial-package regeneration through `package_indices` is unsupported; accepting-then-rejecting the field is deliberate.
- One-PDF-per-package output is not used.
- Lock wait/retry acquisition loops are not used.
- Renderer assumptions that depend on external font CDNs are not used.
