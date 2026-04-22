# Shipment Label Generation Architecture

## Overview

This document describes the shipment label generation flow as currently implemented in the API codebase.

The current system generates one shipment-level PDF per version. That PDF is multi-page, with one label page per shipment package. All label records in the same generated version point to the same stored PDF URL.

## Endpoint

`POST /shipments/:id/generate-labels`

### Request

Supported request body fields:

```json
{
  "regenerate": false,
  "package_indices": [1, 2]
}
```

Implementation notes:
- `regenerate` is optional and boolean.
- `package_indices` is accepted by validation so it can be detected, but v1 explicitly rejects it.
- If `package_indices` is provided, request fails with `validation.shipment_labels_package_indices_not_supported` (HTTP 400).

## Response Contract

### Success (200)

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

Behavior notes:
- `version` is a shipment-level generation version.
- `shipment_label_url` is the shipment PDF URL for that generated version.
- `labels[]` contains per-package metadata rows; all rows for the version share the same `label_url`.

### Error Envelope

```json
{
  "message_key": "validation.<specific_key>",
  "message": "Readable mapped message"
}
```

## Core Output Model

Current output model is:
- one PDF per shipment generation version,
- multi-page PDF,
- one page per package,
- one storage object upload per generation.

It is not one separate PDF per package.

## Generation Flow

1. Validate requester and request payload.
2. Acquire DB lock for shipment ID (`shipment_label_locks`).
3. Load shipment and packages.
4. Reject when shipment is cancelled.
5. Validate package count consistency.
6. Check active label state:
   - full + `regenerate=false`: return existing active labels.
   - partial + `regenerate=false`: reject.
7. Allocate next shipment-level version.
8. Resolve from/to city display names.
9. Generate shipment barcode SVG and QR SVG once per shipment.
10. Build one page HTML per package.
11. Combine page HTML into one multi-page HTML document.
12. Render one PDF via Puppeteer.
13. Upload one shipment PDF.
14. In a DB transaction:
   - deactivate prior active labels,
   - insert per-package metadata rows for this version,
   - verify inserted row count matches package_count.
15. Return current version rows plus shipment-level URL.
16. Release lock in `finally`.

## Locking Model

Locking is DB-backed through `shipment_label_locks` repository methods.

Implemented lock semantics:
- `acquireLock(shipmentId, lockOwner, ttlMs)` returns immediate success/failure.
- lock ownership is represented by `lock_owner` semantics in repository operations.
- lock expiry uses `expires_at`/TTL behavior in lock storage model.
- long operations periodically call `extendLock(...)`.
- before persistence, service verifies ownership via `assertLockOwned(...)`.
- if lock is busy, request fails immediately with conflict-style behavior (`shipment_labels_generation_in_progress`).

There is no wait-loop retry model in the service for lock acquisition.

## Versioning Model

Versioning is shipment-level.

Current behavior:
- next version is allocated by `allocateNextVersion(shipmentId)`.
- new rows for that version are inserted for all shipment packages.
- prior active rows are deactivated in the same DB transaction.
- `regenerate=true` always creates a new shipment-level version.
- `regenerate=false` returns existing active labels when state is full.

## Renderer Behavior

Renderer receives one combined shipment HTML document and renders one PDF.

Current renderer details:
- Puppeteer `setContent(..., { waitUntil: 'domcontentloaded' })`.
- waits for fonts with `await page.evaluateHandle('document.fonts.ready')` before `page.pdf(...)`.
- one render call per shipment generation.

## Template and Placeholder Behavior

Template substitutions are placeholder-based.

Current template uses explicit placeholder tokens such as:
- `{{tracking_id}}`
- `{{sender_name}}`
- `{{recipient_name}}`
- `{{to_city_name}}`
- `{{from_city_name}}`
- `{{package_count_display}}`

Builder replaces placeholders using explicit token mapping; it does not rely on sample literal text replacement.

## Font and Network Dependency Behavior

Current label rendering is self-hosted/local-font based:
- template does not load Google Fonts CDN links.
- CSS is inlined into HTML by the builder.
- local font files are under `src/modules/shipments/label/fonts/`.
- font URLs are rewritten to absolute `file://` paths when inlining CSS.

Result: no required external HTTP dependencies for font loading during Puppeteer rendering.

## Storage Behavior

Storage uploads are shipment-level PDFs.

Current storage key pattern:
- `shipments/{trackingId}/v{version}/{trackingId}-shipment.pdf`

Behavior:
- upload is done once per generated shipment version.
- storage adapter supports local and S3 modes.
- local mode URL generation uses `LABEL_PUBLIC_BASE_URL` when set to build public URL.

Related environment variables used by current implementation include:
- `SHIPMENT_LABEL_STORAGE` (`local` or `s3`)
- `SHIPMENT_LABEL_LOCAL_DIR`
- `LABEL_PUBLIC_BASE_URL`
- `SHIPMENT_LABEL_S3_BUCKET`
- `SHIPMENT_LABEL_S3_PREFIX`
- `AWS_REGION`
- `SHIPMENT_LABEL_RENDER_TIMEOUT_MS`
- `SHIPMENT_LABEL_LOCK_TTL_MS`
- `SHIPMENT_LABEL_LOCK_EXTEND_INTERVAL_MS`
- `SHIPMENT_LABEL_STORAGE_RETRY_BASE_MS`

## Error Behavior

Current implemented errors include (non-exhaustive):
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

## Outdated Assumptions Removed

This implementation is not based on:
- one PDF per package,
- package_indices partial generation,
- lock wait/retry acquisition loops,
- legacy success/error envelope formats,
- renderer assumptions that depend on external font CDNs.
