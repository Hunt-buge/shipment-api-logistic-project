# Shipment Label Generation Architecture & Implementation Guide

## Overview

This document specifies the complete shipment label generation system for the Shanoo platform. It serves as the source of truth for architectural decisions, API contracts, data flows, and implementation responsibilities. No interpretation needed—follow steps exactly as specified.

**Core Principle**: Generate versioned PDF shipping labels atomically with distributed concurrency safety. Fail the entire request if any step fails (no partial success). Labels are immutable once created; regeneration is explicit and bounded.

---

## API Contract

### Endpoint: `POST /shipments/:shipmentId/generate-labels`

**Request**
```json
{
  "regenerate": false,  // optional, forces regeneration if true
  "package_indices": [] // optional, specific packages only (empty = all)
}
```

**Success Response (200)**
```json
{
  "success": true,
  "data": {
    "shipment_id": "shipment:abc123",
    "labels_generated": 3,
    "version": 1,
    "labels": [
      {
        "shipment_package_id": "pkg:123",
        "package_tracking_id": "SH-2026-001",
        "package_index": 1,
        "version": 1,
        "label_url": "https://storage/shipment-abc123-pkg-001-v1.pdf",
        "generated_at": "2026-04-21T10:30:00Z"
      }
    ]
  }
}
```

**Error Response (400/409/500)**
```json
{
  "success": false,
  "message_key": "SHIPMENT_LABEL_GENERATION_FAILED",
  "message": "Label generation failed: {specific reason}",
  "error_code": "LABEL_LOCK_TIMEOUT | PARTIAL_STATE_ERROR | FONT_LOAD_ERROR | STORAGE_ERROR"
}
```

---

## Core Concepts

### State Machine: Label Existence Per Package

For each package in a shipment, exactly one of these states is true:

| State | Definition | Action on Request |
|-------|-----------|------------------|
| **None** | No label exists (shipment_labels.count = 0) | Always proceed with generation |
| **Full** | Latest is_active=true and matches current shipment data | Return existing if regenerate=false; error if regenerate=true + no lock acquired |
| **Partial** | Multiple versions exist but none is_active=true, or exist but shipment data changed | Error with PARTIAL_STATE_ERROR unless regenerate=true + lock acquired |

### Distributed Lock

**Purpose**: Guarantee only one generation attempt proceeds at a time per shipment. Prevents race conditions and ensures version sequencing is safe.

**Implementation**:
- Collection: `shipment_label_locks`
- TTL Index: 30 seconds (auto-expire if process crashes)
- Acquire: `db.shipment_label_locks.insertOne({ shipment_id, account_id, locked_at })`
- Release: `db.shipment_label_locks.deleteOne({ shipment_id, account_id })` (always, even on error)
- Timeout: 5 seconds max wait; throw LABEL_LOCK_TIMEOUT if not acquired

### Versioning: Atomic Allocation

**Rule**: Version is allocated INSIDE the lock section, atomically with DB write.

**Process**:
1. Acquire lock
2. Query max existing version for shipment
3. Assign new_version = max + 1
4. Insert shipment_labels with version=new_version + unique constraint (shipment_id, shipment_package_id, version)
5. Release lock
6. Return version in response

**Why atomic inside lock**: Prevents version collision if two processes race after lock release.

### Idempotency

**Definition**: Calling the endpoint twice with identical shipment data must return the same label URL and version.

**Implementation**:
- If Full state + regenerate=false: return existing.
- If Full state + regenerate=true: acquire lock → delete old is_active → generate new version.
- If None/Partial + lock fails: return error (not idempotent; caller must retry).
- Idempotent only on success path (Full + regenerate=false).

---

## Generation Flow (Step-by-Step)

### Phase 1: Validation & Lock Acquisition

**Step 1.1: Authorize**
- Apply middleware: auth → requireOperatorAdmin → validateRequest
- Verify user account has operator or admin role
- Extract account_id from request context

**Step 1.2: Fetch Shipment**
- Query shipments collection by shipmentId + account_id
- If not found: return 404 with SHIPMENT_NOT_FOUND
- Verify shipment status is not "cancelled"
- Cache shipment data (needed later for mapping)

**Step 1.3: Fetch All Packages**
- Query shipment_packages filtered by shipment_id
- Order by package_index ascending
- If none exist: return 400 with NO_PACKAGES_FOR_SHIPMENT
- If package_indices in request: filter to those indices only (else all)

**Step 1.4: Validate Existing State**
- For each package, query shipment_labels (shipment_id, shipment_package_id)
- Count versions; determine state (None/Full/Partial)
- If any package is Partial AND regenerate=false: return 409 with PARTIAL_STATE_ERROR
- If all packages are Full AND regenerate=false: **SKIP to Phase 5 (return existing)**

**Step 1.5: Acquire Distributed Lock**
- Call `shipment_label_locks.insertOne({ shipment_id: shipmentId, account_id, locked_at: now })`
- If insert fails (duplicate key): exponential backoff, max 5 tries over 5 seconds
- If timeout: return 500 with LABEL_LOCK_TIMEOUT

### Phase 2: Data Preparation

**Step 2.1: Map Shipment Data → Label Template Context**
- For each package, extract: package_tracking_id, package_index, sender/recipient, from/to cities, delivery_type, COD amount, etc.
- Query destinations collection for destination name (from dest_id)
- Query locations collection for from_location name (from from_location_id)
- Query account_coverage for verification (can_deliver_to city)
- Build context object:
  ```javascript
  {
    shipment_id,
    package_tracking_id,
    package_index,
    from_location: "Karachi Main",
    to_destination: "Islamabad Central",
    recipient_name,
    recipient_phone,
    cod_amount,
    generation_timestamp: "2026-04-21 10:30:00"
  }
  ```

**Step 2.2: Generate Barcode SVG**
- Input: package_tracking_id (e.g., "SH-2026-001")
- Algorithm: CODE128 barcode (use library: `jsbarcode` or equivalent)
- Output: SVG as inline string
- No external API calls; all barcode generation is local
- SVG embedded directly in HTML template

### Phase 3: HTML & PDF Generation

**Step 3.1: Render HTML for Each Package**
- For each package with its context from Step 2.1:
- Render shipment-label-template.html with context (injected variables: tracking_id, recipient, barcode_svg, etc.)
- Remove any unrendered placeholders or data attributes
- Output: clean HTML string per package
- Store in memory (array of HTML strings, indexed by package_index)

**Step 3.2: Render PDF Using Puppeteer (Sequential)**
- **CRITICAL**: Process packages sequentially, not in parallel (concurrency limit = 1 for now)
- For each HTML string:
  - `const browser = await puppeteer.launch({ headless: true })`
  - `const page = await browser.newPage()`
  - `await page.setContent(html, { waitUntil: 'networkidle2' })`
  - **FONT STABILITY REQUIREMENT**: `await page.evaluateHandle('document.fonts.ready')` (blocks until all fonts loaded)
  - `const pdf = await page.pdf({ format: 'A6' /* 100mm x 150mm */, printBackground: true })`
  - `await browser.close()`
  - Output: Buffer with PDF bytes
  - Store in memory array (indexed by package_index)

**Step 3.3: Allocate Versions (Inside Lock)**
- Query max existing version for each package (shipment_id, shipment_package_id)
- For each: new_version = max + 1 (or 1 if max is null)
- Store version array (indexed by package_index)

### Phase 4: Storage & Metadata Persistence

**Step 4.1: Upload PDFs to Storage**
- For each PDF buffer:
  - Storage key pattern: `shipments/{account_id}/{shipment_id}/{package_tracking_id}-v{version}.pdf`
  - Call storage adapter: `adapter.uploadPDF(buffer, key)`
  - Get back: storage_url (e.g., S3 URL or local file path)
  - Store URL in memory array (indexed by package_index)

**Step 4.2: Insert Label Metadata**
- For each package:
  ```javascript
  db.shipment_labels.insertOne({
    shipment_id,
    account_id,
    shipment_package_id,
    package_tracking_id,
    version: allocated_version,
    is_active: true,
    storage_key,
    label_url: storage_url,
    generated_at: now,
    created_at: now
  })
  ```
- Use unique compound index: `{ shipment_id, shipment_package_id, version }`
- If insert fails (duplicate): this indicates race condition despite lock; return 500 with LOCK_RACE_DETECTED

**Step 4.3: Deactivate Previous Versions (Optional)**
- If regenerate=true:
  - Query all other versions for this (shipment_id, shipment_package_id)
  - Update all to is_active: false
  - This is best-effort; if fails, log but don't block response

### Phase 5: Cleanup & Response

**Step 5.1: Release Lock**
- `db.shipment_label_locks.deleteOne({ shipment_id, account_id })`
- **ALWAYS** release, even if prior steps failed (finally block in code)

**Step 5.2: Handle Errors (Best-Effort Cleanup)**
- If any step 1-4 fails:
  - Attempt to delete uploaded PDF file from storage (best-effort, log failures)
  - Attempt to delete unwanted label metadata (best-effort, log failures)
  - Cleanup failures do NOT throw secondary errors
  - Release lock (step 5.1 always runs)
  - Return error response with primary error_code (not cleanup error)

**Step 5.3: Build Response**
- Collect all label URLs and versions generated in this request
- Include shipment_id, labels_generated count, version
- Return 200 with data structure shown in API Contract section

---

## Data Structures

### shipment_labels Collection Schema

```javascript
{
  _id: ObjectId,
  shipment_id: String,           // foreign key: shipments._id
  account_id: String,            // account context (for query efficiency)
  shipment_package_id: String,   // foreign key: shipment_packages._id
  package_tracking_id: String,   // denormalized for readability
  package_index: Number,         // 1-based index within shipment
  version: Number,               // atomic, allocated inside lock
  is_active: Boolean,            // true = current; false = historical
  storage_key: String,           // path in storage backend
  label_url: String,             // accessible URL (S3, local file path, etc)
  generated_at: Date,            // when PDF was created
  created_at: Date,              // when record inserted
  updated_at: Date               // when is_active toggled
}
```

**Indexes**:
- `{ shipment_id, account_id }` (find all labels for shipment, typically used with account_id)
- `{ shipment_id, shipment_package_id }` (find all versions of one package)
- `{ shipment_id, shipment_package_id, version }` unique (enforce uniqueness)
- `{ is_active, created_at }` (historical queries: find active labels sorted by date)

### shipment_label_locks Collection Schema

```javascript
{
  _id: ObjectId,
  shipment_id: String,           // what is being locked
  account_id: String,            // which account owns it
  locked_at: Date                // TTL index expires at locked_at + 30s
}
```

**Indexes**:
- `{ shipment_id, account_id }` unique (only one lock per shipment+account)
- `{ locked_at }` with TTL=30 (auto-delete after 30 seconds)

---

## Template & Rendering Responsibility

### Template Ownership

**File**: `src/modules/shipment_labels/templates/shipment-label.html`
- 100mm × 150mm dimensions (pixel-perfect from Figma design)
- Placeholder variables: `{{package_tracking_id}}`, `{{recipient_name}}`, `{{recipient_phone}}`, `{{barcode_svg}}`, `{{from_location}}`, `{{to_destination}}`, `{{delivery_type}}`, `{{cod_amount}}`, `{{generation_timestamp}}`
- CSS embedded in `<style>` tag or linked from `shipment-label.css`
- Print-safe styling (no screen media, all sizing in mm/pt)
- No external resources (all fonts bundled; see below)

### Font Loading

**Requirements**:
- All fonts must be bundled locally (e.g., in `src/modules/shipment_labels/assets/fonts/`)
- Fonts declared via `@font-face` in CSS, using file:// or base64 data URIs
- Puppeteer must call `await page.evaluateHandle('document.fonts.ready')` to block until fonts loaded
- **DO NOT** assume fonts are pre-installed on system; inject via CSS

### Rendering Architecture (Responsibility Split)

| Component | File | Responsibility |
|-----------|------|-----------------|
| **Mapper** | `src/modules/shipment_labels/label/data/labelTemplateData.js` | Extract shipment/package data → template context object. No HTML/PDF. Pure data mapping. |
| **HTML Builder** | `src/modules/shipment_labels/label/builders/buildShipmentLabelHtml.js` | Replace placeholders in template HTML with context data. Return HTML string. No Puppeteer. |
| **PDF Renderer** | `src/modules/shipment_labels/label/renderers/renderShipmentLabel.js` | Launch Puppeteer, render HTML → PDF buffer. Await fonts.ready. Return PDF Buffer. Handle browser lifecycle. |
| **Storage Adapter** | `src/modules/shipment_labels/label/storage/storageAdapter.js` | Abstract interface: uploadPDF(buffer, key) → URL. Implementations: local filesystem, S3. No other logic. |
| **Barcode Helper** | `src/modules/shipment_labels/label/helpers/barcodeHelper.js` | Generate CODE128 barcode SVG from tracking_id string. Return SVG inline string. |

### Barcode Generation

**Algorithm**: CODE128 (standard format for logistics)
**Input**: package_tracking_id (e.g., "SH-2026-001")
**Output**: SVG string, embedded inline in template
**Library**: jsbarcode or equivalent (npm package)
**Constraints**:
- No external API calls (all local)
- SVG output only (PDF-compatible), not PNG/image
- Quiet zone (margin) included in SVG

---

## Message Keys & Error Handling

### New Message Keys (Add to messageKeys.js)

```javascript
SHIPMENT_NOT_FOUND: 'Shipment not found',
NO_PACKAGES_FOR_SHIPMENT: 'Shipment has no packages; cannot generate labels',
PARTIAL_STATE_ERROR: 'Shipment has labels in incomplete state; use regenerate=true or contact support',
LABEL_LOCK_TIMEOUT: 'Label generation in progress. Please try again in a few seconds',
LABEL_GENERATION_FAILED: 'Failed to generate label(s)',
FONT_LOAD_ERROR: 'Label template fonts failed to load',
STORAGE_ERROR: 'Failed to store generated label',
LOCK_RACE_DETECTED: 'Concurrent generation detected despite lock; please retry',
SHIPMENT_LABEL_GENERATION_FAILED: 'Shipment label generation failed'
```

### Error Response Pattern

All errors follow the existing message_key pattern:
```json
{
  "success": false,
  "message_key": "SPECIFIC_ERROR_CODE",
  "message": "Readable fallback message with context",
  "error_details": {} // optional debugging info (removed in production)
}
```

---

## Builder Execution Checklist

Follow exactly in order. Items marked *(can parallel)* can be done simultaneously with other *(can parallel)* items.

- [ ] **1. Create Route & Validation**
  - Add `POST /shipments/:shipmentId/generate-labels` to shipments.routes.js
  - Create validation in shipments.validation.js (optional regenerate, package_indices)
  - Wire validation middleware into route

- [ ] **2. Create Model & Repository: Label Metadata**
  - File: `src/modules/shipment_labels/shipment_labels.model.js` (Mongoose schema + model export)
  - File: `src/modules/shipment_labels/shipment_labels.repository.js` (CRUD: create, findByShipmentAndPackage, updateIsActive)
  - Include all indexes (compound unique, TTL not needed in repo layer)

- [ ] **3. Create Model & Repository: Distributed Lock** *(can parallel with #2)*
  - File: `src/modules/shipment_labels/shipment_label_locks.model.js` (Mongoose schema + model export)
  - File: `src/modules/shipment_labels/shipment_label_locks.repository.js` (acquireLock, releaseLock, cleanup)
  - Include TTL index definition

- [ ] **4. Create Storage Adapter** *(can parallel with #2, #3)*
  - File: `src/modules/shipment_labels/label/storage/storageAdapter.js`
  - Export: `uploadPDF(buffer, key) → Promise<url>`
  - Implementations: LocalStorage (write to `data/labels/`), S3Adapter (use AWS SDK)
  - Determine adapter via env var (LABEL_STORAGE=local or s3)

- [ ] **5. Create Barcode Helper** *(can parallel with #2, #3, #4)*
  - File: `src/modules/shipment_labels/label/helpers/barcodeHelper.js`
  - Export: `generateBarcodesvg(trackingId: String) → String` (SVG markup)
  - Use jsbarcode library (or ean128)

- [ ] **6. Create Data Mapper** *(can parallel with #2, #3, #4, #5)*
  - File: `src/modules/shipment_labels/label/data/labelTemplateData.js`
  - Export: `buildLabelTemplateContext(shipment, shipmentPackage, destinations, locations, …) → Object`
  - Input: fetched docs from DB
  - Output: context object ready for template rendering
  - No HTML/PDF generation here

- [ ] **7. Create HTML Builder** *(can parallel with #2, #3, #4, #5, #6)*
  - File: `src/modules/shipment_labels/label/builders/buildShipmentLabelHtml.js`
  - Export: `buildShipmentLabelHtml(context: Object, barcodeSvg: String) → String` (HTML markup)
  - Input: context from mapper, barcode SVG
  - Output: filled HTML string, all placeholders replaced

- [ ] **8. Create PDF Renderer** *(can parallel with #2, #3, #4, #5, #6, #7)*
  - File: `src/modules/shipment_labels/label/renderers/renderShipmentLabel.js`
  - Export: `renderShipmentLabelToPdf(html: String) → Promise<Buffer>`
  - Implementation: Puppeteer headless browser
  - **CRITICAL**: `await page.evaluateHandle('document.fonts.ready')` before PDF
  - Handle browser lifecycle (launch/close)

- [ ] **9. Create Label Service**
  - File: `src/modules/shipment_labels/shipment_labels.service.js`
  - Exports:
    - `createLabelsForShipment(shipmentId, accountId, regenerate?, packageIndices?) → Promise<{ shipmentId, labelsGenerated, version, labels[] }>`
    - `getShipmentLabels(shipmentId, accountId) → Promise<labels[]>`
  - Orchestrates: lock acquisition, validation, data mapping, rendering, storage, cleanup
  - Follows the Generation Flow (Step-by-Step) section exactly

- [ ] **10. Create Controller Handler**
  - File: modify `src/modules/shipments/shipments.controller.js`
  - Add handler: `generateLabelsHandler(req, res)` 
  - Call service, catch errors, return response per API Contract
  - Attach to route (done in step 1)

- [ ] **11. Update Shipments Service** *(depends on #9)*
  - File: `src/modules/shipments/shipments.service.js`
  - Add method: `validateShipmentCanGenerateLabels(shipmentId, accountId)` (fetch shipment, check status)
  - Called by label generation service

- [ ] **12. Add Message Keys** *(can parallel with other steps)*
  - File: `src/config/messageKeys.js`
  - Add: all keys from "Message Keys & Error Handling" section
  - File: `src/utils/responseMessages.js`
  - Ensure `mapReadableMessage(key)` returns correct fallback text

- [ ] **13. Add Middleware Bindings** *(can parallel with other steps)*
  - File: `src/modules/shipments/shipments.routes.js`
  - Route: `POST /shipments/:shipmentId/generate-labels`
  - Middleware chain: `auth → requireOperatorAdmin → validateRequest → generateLabelsHandler`

- [ ] **14. Test Phase: Locking Behavior**
  - Unit test: lock acquisition/release
  - Unit test: duplicate key on concurrent inserts
  - Integration test: parallel HTTP calls block correctly

- [ ] **15. Test Phase: Idempotency**
  - Generate labels once (Full state)
  - Call again with regenerate=false → expect same URL/version
  - Call with regenerate=true → expect new version, old marked inactive

- [ ] **16. Test Phase: Error Handling**
  - Partial state error (manual DB setup with version 1 inactive)
  - Font load error (mock Puppeteer fonts.ready to reject)
  - Storage error (mock adapter.uploadPDF to throw)
  - Verify: error response structure, cleanup attempted, lock released

- [ ] **17. Manual E2E Test**
  - Create shipment via POST /shipments
  - Call POST /shipments/:id/generate-labels
  - Verify: PDF generated, stored, metadata in DB, correct response
  - Download PDF: verify content (tracking ID, recipient, barcode visible)
  - Access via URL: verify delivery (S3 or local file serve)

---

## Non-Goals & Out of Scope

- **Partial label regeneration per package** (not supported in v1; regenerate flag applies to all or none)
- **Parallel PDF rendering** (sequential v1; optimize after profiling)
- **Email/SMS delivery of labels** (separate feature; not included)
- **Print job queue** (labels returned as URLs; user presses print)
- **Barcode scanning validation** (generation only; no scanner integration)
- **Pagination of label list** (shipments typically < 20 packages; full returned)
- **Label archival/purge policy** (keep all versions indefinitely v1)
- **Third-party label APIs** (Shippo, Easypost, etc.; local generation only)

---

## Testing Scenarios

| Scenario | Setup | Expected Behavior | Acceptance Criteria |
|----------|-------|-------------------|-------------------|
| **Happy path** | Valid shipment, no prior labels | Generate 1 PDF per package, store, return URLs | Response includes label_url, version=1, is_active=true |
| **Idempotent** | Full state + regenerate=false | Return existing label URLs | Same URL, same version, status=200 |
| **Regenerate** | Full state + regenerate=true | Generate new versions, old marked inactive | New version, old is_active toggled to false |
| **Partial error** | Manual: v1 with is_active=false (no v2) | Reject unless regenerate=true | Error: PARTIAL_STATE_ERROR, status 409 |
| **Lock timeout** | Simulate concurrent requests (2x) | First acquires, second waits, either succeeds or times out | Only one proceeds; other gets LABEL_LOCK_TIMEOUT |
| **Font load failure** | Mock page.fonts.ready to reject | Cleanup attempted, error returned | Error: FONT_LOAD_ERROR, PDF not stored, lock released |
| **Storage failure** | Mock adapter.uploadPDF to throw | Cleanup attempted, error returned | Error: STORAGE_ERROR, DB record not inserted, lock released |
| **Shipment not found** | Invalid shipmentId | Error immediately | Error: SHIPMENT_NOT_FOUND, status 404 |
| **No packages** | Shipment with 0 packages | Error before rendering | Error: NO_PACKAGES_FOR_SHIPMENT, status 400 |
| **Specific packages** | request.package_indices=[1,3] | Generate only for indices 1 and 3 | Response includes only 2 labels, labels_generated=2 |

---

## Performance Notes

- **Sequential PDF rendering** (v1 constraint): ~500ms per label (wait for font, run Puppeteer). 10 packages ≈ 5 seconds. Acceptable for initial release.
- **Caching**: No client-side caching; labels versioned by {shipment_id, package_id, version}.
- **Storage**: Local filesystem suitable for dev; S3 required for production (durability).
- **Database**: Label metadata queries use compound indexes; no table scans.
- **Lock contention**: Rare; typical shipment takes minutes to fill and pay, low concurrent rate.

---

## Deployment Checklist

- [ ] Environment variables configured: `LABEL_STORAGE=s3 or local`, `AWS_REGION` (if S3), `STORAGE_PATH` (if local)
- [ ] All fonts bundled and CSS `@font-face` paths correct
- [ ] MongoDB indexes created: compound unique, TTL
- [ ] Puppeteer dependencies installed: `npm install puppeteer`
- [ ] Storage backend accessible: S3 bucket or local directory writable
- [ ] Error logging configured: all error_code values logged to monitoring
- [ ] Load testing: verify lock timeout doesn't exceed 5 seconds under 100 concurrent requests
- [ ] Smoke test: generate label for real shipment, verify PDF valid and URL accessible

---

## Related Architecture Documents

- Shipment Requirements
- Shipment Backend Plan
- Locations Cleanup Plan
- Portal Testing Areas

---

**Document Version**: 1.0  
**Last Updated**: 2026-04-21  
**Status**: Builder-Ready (Ready for implementation)  
**Builder**: [Developer Name to be filled in]
