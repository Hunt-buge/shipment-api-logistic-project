# Shipment Label Generation

Scope: label generation for shipments as implemented under `src/modules/shipments/label/` and exposed through `POST /shipments/:id/generate-labels`.

## Current implemented state

### Output model
- One PDF per shipment generation version.
- PDF is multi-page; one page per `ShipmentPackage`.
- All per-package label rows in the same version point to the same stored PDF URL.
- There is no one-PDF-per-package output.

### Endpoint
`POST /shipments/:id/generate-labels`

Request body:
```json
{ "regenerate": false, "package_indices": [1, 2] }
```
- `regenerate` — optional boolean.
- `package_indices` — accepted by validation so it can be detected, then rejected. When present, the request fails with `validation.shipment_labels_package_indices_not_supported` (HTTP 400).

### Success response (200)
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

### Error envelope
```json
{ "message_key": "validation.<specific_key>", "message": "Readable mapped message" }
```

### Generation flow
1. Validate requester and request payload.
2. Acquire DB lock on shipment ID via `shipment_label_locks`.
3. Load shipment and packages.
4. Reject if shipment is cancelled.
5. Validate package count consistency.
6. Inspect current active label state:
   - full + `regenerate=false` → return existing active labels.
   - partial + `regenerate=false` → reject.
7. Allocate next shipment-level version via `allocateNextVersion(shipmentId)`.
8. Resolve `from_city` / `to_city` display names.
9. Generate shipment barcode SVG and QR SVG once per shipment.
10. Build one HTML page per package.
11. Combine pages into one multi-page HTML document.
12. Render one PDF via Puppeteer.
13. Upload one shipment PDF.
14. In a DB transaction: deactivate prior active labels → insert per-package metadata rows for this version → verify inserted row count equals `package_count`.
15. Return current version rows plus shipment-level URL.
16. Release the lock in `finally`.

### Locking model
Backed by `shipment_label_locks` repository. Immediate-fail, not wait/retry.
- `acquireLock(shipmentId, lockOwner, ttlMs)` — immediate success/failure.
- Ownership tracked by `lock_owner`; expiry by `expires_at` / TTL.
- Long operations call `extendLock(...)` periodically.
- Before persistence, service calls `assertLockOwned(...)`.
- Busy lock → `shipment_labels_generation_in_progress` (409).

### Versioning model
- Versioning is shipment-level.
- `allocateNextVersion(shipmentId)` allocates the new version.
- New rows for that version are inserted for every shipment package.
- Prior active rows are deactivated in the same DB transaction.
- `regenerate=true` always creates a new version.
- `regenerate=false` returns existing active labels when state is full.

### Renderer
- Puppeteer `setContent(..., { waitUntil: 'domcontentloaded' })`.
- Waits for fonts via `page.evaluateHandle('document.fonts.ready')` before `page.pdf(...)`.
- One render call per shipment generation.

### Template placeholders
Explicit token substitution, not sample-literal replacement. Current tokens include:
- `{{tracking_id}}`
- `{{sender_name}}`
- `{{recipient_name}}`
- `{{from_city_name}}`
- `{{to_city_name}}`
- `{{package_count_display}}`

### Fonts and network dependencies
- Template does not load Google Fonts CDN links.
- CSS is inlined into HTML by the builder.
- Local font files live under `src/modules/shipments/label/fonts/`.
- Font URLs are rewritten to absolute `file://` paths during CSS inlining.
- Result: no external HTTP dependency during Puppeteer rendering.

### Storage
- Key pattern: `shipments/{trackingId}/v{version}/{trackingId}-shipment.pdf`.
- One upload per generated version.
- Adapter supports `local` and `s3` modes.
- Local mode uses `LABEL_PUBLIC_BASE_URL` when set to build the public URL.

### Error codes (current, non-exhaustive)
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

### Environment variables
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

## Partially implemented
- None tracked at this time.

## Planned (next)
- None tracked at this time. Partial-package regeneration via `package_indices` is explicitly out of scope in v1.

## Deprecated / legacy
- One-PDF-per-package output model is not used.
- `package_indices` partial-generation is not supported; accepting-then-rejecting is deliberate.
- Lock wait/retry acquisition loops are not used; acquisition is immediate-fail.
- Legacy success/error envelope formats are replaced by the `{ message_key, message, data }` shape above.
- Renderer assumptions that depend on external font CDNs are removed; fonts are self-hosted and inlined.
