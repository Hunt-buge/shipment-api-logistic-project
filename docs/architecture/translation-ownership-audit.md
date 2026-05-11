# Translation Ownership Audit

## Status

- **Type:** read-only architecture audit + one doc artifact.
  No backend, portal, or mobile source files were modified.
- **Active contract:** [`implementation-laws.md`](implementation-laws.md).
  This file remains evidence and archaeology; use `implementation-laws.md` for
  prompt-time rules and day-to-day implementation decisions.
- **Scope:** every surface that emits human-facing text across
  `shanoo-api`, `shanoo-portal`, and `shanoo-mobile` —
  `next_action` descriptors, scanner descriptors, status / holder /
  timeline labels, error envelopes, driver workspace tasks, shipping
  label PDFs, and i18n catalogues on each client.
- **Locales in scope:** English (`en`) and Arabic (`ar`).
- **Authoritative inputs (read in order):**
  1. [`shipment-lifecycle-architecture.md`](shipment-lifecycle-architecture.md)
     — single canonical source of truth for shipment lifecycle and
     action-surface architecture, including the corrected
     `dispatch_to_driver` semantics, `start_delivery_run`,
     `take_over_delivery`, `origin_last_mile_handoff`,
     `report_delivered` Path C, the delivery-run subsystem, and the
     scanner / detail descriptor `enabled` / `disabled_reason`
     fields. The Delivery Run lifecycle correction plan and slice
     docs originally cited here are archived as historical evidence
     under
     [`../archived/shipment-lifecycle/delivery-run-lifecycle-correction-plan.md`](../archived/shipment-lifecycle/delivery-run-lifecycle-correction-plan.md)
     and
     [`../archived/shipment-lifecycle/delivery-run-lifecycle-correction-slices.md`](../archived/shipment-lifecycle/delivery-run-lifecycle-correction-slices.md);
     they are no longer active source-of-truth inputs.
  2. Live code in all three repos. Code is treated as the source of
     truth wherever it disagrees with the docs.
- **Method:** map current state, define candidate ownership models
  with exact contract shapes, score each model against weighted
  dimensions using evidence from the codebase, derive the
  recommendation from the matrix, then propose a phased migration.

Every major claim is anchored to a file. Items that could not be
verified from code or tests are tagged **unverified**.

This audit does not pre-commit to a winner. § 4 enumerates three
candidate models neutrally; § 5 builds the matrix; § 6 explains why
the matrix points where it does. The reader is expected to be able
to disagree with a weight or a score and re-run the conclusion.

## 1. Executive Summary

The audit examined every place a string crosses the wire or is
synthesized in a client, then evaluated three accepted ownership
models against eight Shanoo-specific dimensions. The result:

- **Recommended model: Model C — backend-localized DisplayValue
  contract.** For every enum-bound concept, the backend emits
  `{ key, label }` where `label` is already localized
  server-side; the client renders `label` verbatim and may use
  `key` only for branching, icon selection, or analytics. For free-
  form responses, the backend emits both `message_key` and `message`.
  Frontends own UI scaffolding only — strings the backend has no
  semantic concept for.
- **Why C wins (one line):** the backend already runs the
  localization plumbing, the same backend already renders the
  shipment label PDF, and three frontends (portal + mobile + future
  consumers) cannot be kept in sync at lower cost than a single
  server-side dictionary.
- **Why not Model A** (server emits a bare localized string):
  loses the machine `key` clients need for icons, analytics, and
  test fixtures. Already incompatible with the lifecycle architecture
  doc, which pins `key` exposure for thin-renderer logic.
- **Why not Model B** (server emits machine keys only; clients own
  all i18n): would leave the regulated PDF artifact stranded
  server-side under its own dictionary, force three client
  catalogues to track the lifecycle vocabulary, and make every
  backend rename a coordinated three-repo PR.
- **What this means in practice for the current codebase:** Shanoo
  is already implementing Model C *partially* — the detail-view
  surface conforms; the list endpoint, action labels, scanner
  labels, and driver workspace labels do not. The migration plan
  is therefore additive ("complete the contract") rather than
  rebuilding ("replace the contract").

The five highest-impact drifts uncovered while mapping current state:

1. **Detail vs list shape mismatch.** Detail emits
   `current_status: { key, label }`; list and driver-workspace emit
   bare enum strings. This is the structural cause of D2/D3.
2. **Same status, two display strings (English).** Backend EN
   `'Ready for Collection'` vs portal EN `'Ready for Pickup'` for
   `ready_for_pickup`; portal EN `'Ready for Pickup'` for `created`
   (also wrong).
3. **Same status, four mismatched Arabic phrasings** between backend
   `ar` and portal `ar.json`.
4. **Backend action / scanner / workspace labels are English
   literals**, never routed through `mapReadableMessage`. Mobile
   renders them verbatim, so Arabic users see English buttons and
   English `disabled_reason` sentences.
5. **Mobile resolver mangles backend keys** (`snakeToCamelCase`
   transform). Backend validation errors silently degrade to
   `t('error.generic')` on mobile.

The migration is staged so nothing breaks at any step. Phase 0 is
docs + tests. Phase 1 lands list-shape parity and migrates literals
onto `mapReadableMessage`. Phase 2 normalizes the mobile dialect and
prunes duplicate frontend keys. Phase 3 closes nav/form scaffolding
gaps and decides PDF locale policy. Phase 4 installs CI guards.

## 2. Current-State Inventory

This section is the evidence base. Findings here are facts. The
recommendation in § 6 is derived from these facts, not asserted
upfront.

### 2.1 Backend translation surfaces

The backend has a single localization helper:
`mapReadableMessage(messageKey, locale)` in
[`shanoo-api/src/utils/responseMessages.js`](../../src/utils/responseMessages.js).
Locale is resolved per-request from the `Accept-Language` header by
`resolveLocale(req)`
([`shanoo-api/src/utils/locale.js`](../../src/utils/locale.js)).
Supported locales are `en` and `ar`. The English dictionary is the
`englishMessages` object inside `responseMessages.js`; the Arabic
dictionary is the `arabicMessages` object at the top of the same
file. The canonical key list lives in
[`shanoo-api/src/config/messageKeys.shared.json`](../../src/config/messageKeys.shared.json).

Backend output classifies into three buckets:

| Bucket | Surface | Localization path | Anchor |
|---|---|---|---|
| Localized server-side | `current_status.label` (detail) | `formatShipmentStatus → mapReadableMessage(messageKeys.shipmentView.status*, locale)` | `shipments.controller.js: formatShipmentStatus`, `responseMessages.js:333-342` |
| Localized server-side | `current_holder.type.label` (detail) | `formatHolderTypeDisplayValue → mapReadableMessage(messageKeys.shipmentView.holder*, locale)` | `shipments.controller.js: formatHolderTypeDisplayValue` |
| Localized server-side | Timeline `label` | `buildShipmentTimeline → mapReadableMessage(messageKeys.shipmentView.timeline*, locale)` | `shipments.controller.js: buildShipmentTimeline` |
| Localized server-side | `handover_method.label` | `formatHandoverMethod → mapReadableMessage(messageKeys.shipmentView.handoverMethod*, locale)` | `shipments.controller.js: formatHandoverMethod` |
| Localized server-side | `delivery_type.label` | same pattern; `shipment.delivery_type.to_address` / `pickup_location` keys | `shipments.controller.js`; `responseMessages.js:354-355` |
| Localized server-side | Validation envelopes | `validateRequest → mapReadableMessage(err.msg, locale)` | `src/middleware/validateRequest.js` |
| Localized server-side | Success envelopes | controllers compose `{ message_key, message: mapReadableMessage(...) }` | every controller; e.g. `shipments.controller.js:listShipments` line 1248 |
| **Hard-coded English** | `next_action.label` per action key | literal string in `resolveShipmentNextAction` and per-action resolvers | `shipments.service.js:2675, 2696, 2798, 2999, 3008, 3022, 3070, 3121, 3164, 3183, 3310, 3417, 3442, 3485, 3505, 3556` |
| **Hard-coded English** | `next_action.requires[*].label` (driver-select) | literal `'Picked up by'`, `'Dispatch to'` | `shipments.service.js:2682, 3317` |
| **Hard-coded English** | Scanner descriptor `action.label` | literal in `resolveScannerPickupAction` etc. | `shipments.service.js:2370, 2407, 2445, 4453, 4663` |
| **Hard-coded English** | Driver workspace `task.label` | literal `'Deliver'`, `'Drop Off'` | `shipments.service.js:5147, 5155, 5168, 5177, 5184` |
| **Hard-coded English** | Driver workspace `task.disabled_reason` | three literal sentences | `shipments.service.js:5149, 5170, 5179` |
| **Hard-coded Arabic** | Shipment label PDF chrome | inline in HTML template | `src/modules/shipments/label/templates/shipment-label.html:65, 71, 96, 170, 179, 212` |
| **Hard-coded Arabic** | Shipment label PDF method/handover labels | string map in template-data builder | `src/modules/shipments/label/helpers/labelTemplateData.js:25-32, 124` |
| Pass-through | Customer / sender / recipient `name`, `phone`, `company`, `address`, `display_name` | DB values surfaced unchanged | `shipments.controller.js: formatCurrentHolder` |
| Pass-through | City names (`from_city_name`, `to_city_name`) | DB values; backend picks `name_ar` vs `name` per locale | `shipments.controller.js: buildBaseShipmentView` |
| Pass-through | Partner / account / location names | DB values | various `_ref` builders |

### 2.2 Inventory of hard-coded `label:` literals

Anchors inside
[`shanoo-api/src/modules/shipments/shipments.service.js`](../../src/modules/shipments/shipments.service.js).
All literal English; no `mapReadableMessage` lookup.

| Resolver | Action key | Literal `label` | Line hint |
|---|---|---|---|
| `resolveScannerPickupAction` | scanner `pickup` | `'Confirm Pickup'` | 2370 |
| `resolveScannerConfirmDeliveryAction` | scanner `confirm_delivery` | `'Confirm Delivery'` | 2407 |
| `resolveScannerTransferToLocationAction` | scanner `transfer_to_location` | `'Drop at Location'` | 2445 |
| `resolveScannerTakeOverDeliveryAction` | scanner `take_over_delivery` | `'Take Over Delivery'` | 4453 |
| `resolveScannerOriginLastMileHandoffAction` | scanner `origin_last_mile_handoff` | `'Accept Last-Mile Handoff'` | 4663 |
| `resolvePickupNextAction` (admin) | `pickup` | `'Record Pickup'`; field `'Picked up by'` | 2675, 2682 |
| `resolvePickupNextAction` (driver) | `pickup` | `'Confirm Pickup'` | 2696 |
| `resolveReceiveFromAccountNextAction` | `receive_from_account` | `'Confirm Receipt'` | 2798 |
| `resolveReportDeliveredNextAction` (Path A) | `report_delivered` | `'Report Delivered'` | 2999 |
| `resolveReportDeliveredNextAction` (Path B `to_address`) | `report_delivered` | `'Report Delivered'` | 3022 |
| `resolveReportDeliveredNextAction` (Path B `pickup_location`) | `report_delivered` | `'Report Collected'` | 3008 |
| `resolveReportHandoverNextAction` | `report_handover` | `'Report Handover'` | 3070, 3121, 3164 |
| `resolveTransferToPartnerNextAction` (driver) | `transfer_to_partner` | `'Confirm Handover'` | 3183 |
| `resolveDispatchToDriverNextAction` (admin) | `dispatch_to_driver` | `'Dispatch to Driver'`; field `'Dispatch to'` | 3310, 3317 |
| `resolveDispatchToDriverNextAction` (driver) | `dispatch_to_driver` | dynamic via `resolveDriverPickupLabel` (`'Pick Up For Delivery'` / `'Pick Up For Dropoff'`; legacy `'Start Delivery'` removal **unverified**) | 3331 |
| `resolveTransferToLocationNextAction` (admin) | `transfer_to_location` | `'Transfer to Location'` | 3417 |
| `resolveTransferToLocationNextAction` (driver) | `transfer_to_location` | `'Drop at Location'` | 3442 |
| `resolveConfirmDeliveryNextAction` | `confirm_delivery` | `'Confirm Delivery'` | 3485, 3505 |
| `resolveConfirmCollectionNextAction` | `confirm_collection` | `'Confirm Collection'` | 3556 |

### 2.3 Backend status / holder / timeline localization

[`shanoo-api/src/modules/shipments/shipments.controller.js`](../../src/modules/shipments/shipments.controller.js)

```text
SHIPMENT_STATUS_KEYS         — line ~659
HOLDER_TYPE_KEYS              — line ~689
HANDOVER_METHOD_KEYS          — line ~709 (line **unverified**)
formatShipmentStatus          — uses mapReadableMessage(entry.messageKey, locale)
formatHolderTypeDisplayValue  — same
formatHandoverMethod          — same
buildShipmentTimeline         — same; emits { key, label, status, timestamp? }
buildBaseShipmentView         — composes the detail-view payload
```

Backend English status text
([`responseMessages.js:333-342`](../../src/utils/responseMessages.js)):

```text
shipment.status.created            'Shipment Created'
shipment.status.awaiting_pickup    'Awaiting Pickup'
shipment.status.ready_for_pickup   'Ready for Collection'
shipment.status.in_transit         'In Transit'
shipment.status.out_for_delivery   'Out for Delivery'
shipment.status.delivery_failed    'Delivery Failed'
shipment.status.delivered          'Delivered'
shipment.status.returning          'Returning'
shipment.status.returned           'Returned'
shipment.status.cancelled          'Cancelled'
```

Backend Arabic status text
([`responseMessages.js:15-25`](../../src/utils/responseMessages.js)):

```text
shipment.status.created            'تم إنشاء الشحنة'
shipment.status.awaiting_pickup    'بانتظار الاستلام'
shipment.status.ready_for_pickup   'جاهز للاستلام'
shipment.status.in_transit         'قيد النقل'
shipment.status.out_for_delivery   'في طريقه للتسليم'
shipment.status.delivery_failed    'فشل التسليم'
shipment.status.delivered          'تم التسليم'
shipment.status.returning          'قيد الإرجاع'
shipment.status.returned           'تم الإرجاع'
shipment.status.cancelled          'ملغاة'
```

### 2.4 Detail vs list response shape mismatch

```text
GET /shipments/:id/view  (detail)
  current_status: { key: 'shipment.status.in_transit', label: 'In Transit' }
  current_holder: { ..., type: { key, label }, display_name: '<dynamic>' }
  timeline: [ { key, label, status, timestamp? } ]   ← labels localized

GET /shipments  (list)
  current_status: 'in_transit'                       ← bare enum string
  current_holder: { ..., display_name }              ← no type DisplayValue

GET driver workspace
  current_status: 'in_transit'                       ← bare enum string
```

Anchors:
- Detail builder
  [`shipments.controller.js: buildBaseShipmentView`](../../src/modules/shipments/shipments.controller.js)
  ~line 887.
- List mapper inside
  [`shipments.controller.js: listShipments`](../../src/modules/shipments/shipments.controller.js)
  ~line 1244 (`current_status: shipment.current_status || null`).
- Mobile workspace types declare `current_status: string`
  ([`shanoo-mobile/src/features/shipments/workspace/lib/driverWorkspace.types.ts:42`](../../../shanoo-mobile/src/features/shipments/workspace/lib/driverWorkspace.types.ts)).

### 2.5 Portal i18n surface

Library: `next-intl`. Locales `['en', 'ar']`, default `en`
([`shanoo-portal/src/i18n/routing.ts`](../../../shanoo-portal/src/i18n/routing.ts)).
Loader at
[`shanoo-portal/src/i18n/request.ts`](../../../shanoo-portal/src/i18n/request.ts).
Catalogues:
[`shanoo-portal/src/messages/en.json`](../../../shanoo-portal/src/messages/en.json),
[`shanoo-portal/src/messages/ar.json`](../../../shanoo-portal/src/messages/ar.json)
(296 lines each).

Top-level namespaces:

| Namespace | Source character |
|---|---|
| `validation`, `auth`, `account_context`, `account` | mirror of backend `message_key` (snake_case verbatim) |
| `accounts_ui`, `partners_ui`, `shipments_ui`, `contacts_ui` | portal-only UI scaffolding |
| `shipments_detail` | mostly UI scaffolding + dead action labels (`action_record_pickup`, `action_confirm_pickup`) |
| `success` | mirror of backend `success.*` keys |
| `shipment` | local mirror of backend `shipment.delivery_type.*` (unused by current components) |
| `unknown` | generic fallback |

Backend message resolver:
[`shanoo-portal/src/lib/i18n/resolver.ts`](../../../shanoo-portal/src/lib/i18n/resolver.ts)
(`useApiMessageResolver`, `resolveApiMessage`):

```text
1. if message_key is present:
     try t(message_key); return when found
2. else return message  (raw English from backend)
3. else return message_key  (literal key)
4. else return t('unknown')
```

How the portal renders backend strings:

| Surface | Source | Anchor |
|---|---|---|
| Action card button | `nextAction.label` verbatim with fallback to `t('shipments_detail.action_submit')` | `ShipmentDetailView.tsx:725, 769, 868` |
| No-action note | `t('shipments_detail.action_no_action')` | `ShipmentDetailView.tsx:703` |
| Driver-select trigger | `nextAction.label` verbatim | `ShipmentDetailView.tsx:767-769` |
| Driver-select chrome | portal-only keys (`action_driver_*`, etc.) | `ShipmentDetailView.tsx:782-820` |
| Status badge (detail) | `data.current_status.label` verbatim | `ShipmentDetailView.tsx:346-350` |
| Status badge (list) | `t('shipments_ui.status.${row.current_status}')` | `ShipmentsListView.tsx:515-517` |
| Timeline step text | `step.label` verbatim | `ShipmentDetailView.tsx:521-549` |
| Timeline state badge | `t('shipments_detail.timeline_state_${step.status}')` | same |
| Holder display name | `ctx.current_holder.display_name` verbatim, fallback `t('shipments_detail.holder_unknown')` | `ShipmentDetailView.tsx:383-389` |
| Holder type label | `ctx.current_holder.type.label` verbatim | `ShipmentDetailView.tsx:391-394` |
| Sidebar nav | English literals (`Customers`, `Logistics Partners`, …); only `Shipments` uses i18n | `PortalSidebar.tsx:177, 182-233` |
| Create-shipment dialog | English literals `'Deliver to Address'`, `'Recipient Pickup'` | `CreateShipmentDialog.tsx:1000, 1115` |
| Shipment label PDF | downloads backend-generated PDF | `shipment-label-print.ts:10-115` |

### 2.6 Mobile i18n surface

Library: custom resolver over plain TypeScript dictionaries plus
`expo-localization` for device detection. Files:

```text
shanoo-mobile/src/lib/i18n/I18nProvider.tsx
shanoo-mobile/src/lib/i18n/messageResolver.ts
shanoo-mobile/src/i18n/en.ts
shanoo-mobile/src/i18n/ar.ts
shanoo-mobile/src/i18n/index.ts
```

[`I18nProvider.tsx`](../../../shanoo-mobile/src/lib/i18n/I18nProvider.tsx)
detects device locale (Arabic-prefix → `ar`, else `en`), persists to
AsyncStorage, and triggers `I18nManager.forceRTL` +
`Updates.reloadAsync` on locale switch. Lookup is `readDictionaryValue`
over a dot path; missing keys return the key itself.

[`messageResolver.ts`](../../../shanoo-mobile/src/lib/i18n/messageResolver.ts)
(`getApiErrorMessage`):

```text
backendKey = error?.response?.data?.message_key
[namespace, ...parts] = backendKey.split('.')
camelKey = snakeToCamelCase(parts.join('.'))    // !! transforms the key
i18nKey = `${namespace}.${camelKey}`
resolved = t(i18nKey)
if (resolved === i18nKey) return t('error.generic')
```

Mobile renderings:

| Surface | Source | Anchor |
|---|---|---|
| Scanner confirm screen header / button | `action.label` verbatim | `ScannerActionConfirmScreen.tsx:121, 157` |
| Scanner unsupported screen | mobile keys `scanner.action.unsupported*` | `ScannerScreen.tsx:331-354` |
| Scanner submit body | `{}` for every supported key except `'shipment.pickup_from_sender'` (legacy) | `ScannerActionConfirmScreen.tsx:37-55` |
| Workspace card task label | `task.label` verbatim | `WorkspaceShipmentCard.tsx:32, 95` |
| Workspace customer / city / drop-off | `display.*.label` verbatim with `t('track.missing*')` fallback | `WorkspaceShipmentCard.tsx:32-42` |
| Shipment view `current_status` | `current_status.label` verbatim via `getCurrentStatusForDisplay` | `shipmentView.format.ts:158-163` |
| Shipment view timeline | `item.label` verbatim | `ShipmentViewTimeline.tsx:49` |
| Login / OTP / Account / Tabs | mobile-only keys (`auth.*`, `account.*`, `tabs.*`, `common.*`) | `shanoo-mobile/src/i18n/en.ts` |
| Form validation | mobile keys `validation.phone_number_required` etc. (snake_case) | `shanoo-mobile/src/i18n/en.ts:15-32` |

`ScannerAction.key` is typed as plain `string`
([`scannerResult.types.ts`](../../../shanoo-mobile/src/features/scanner/lib/scannerResult.types.ts));
the parser enforces an exact-key allowlist on the action object
itself (`ALLOWED_SCANNER_ACTION_KEYS = ['endpoint', 'key', 'label',
'method', 'screen']`). Mobile branches on `action.key` only inside
`buildActionPayload` to produce a non-empty body for the legacy
`'shipment.pickup_from_sender'` action.

### 2.7 Generated artifacts (shipping label PDF)

[`shanoo-api/src/modules/shipments/label/templates/shipment-label.html`](../../src/modules/shipments/label/templates/shipment-label.html)
— hard-coded Arabic chrome:

```text
65   <span class="person-role-label">المستلم</span>             (Recipient)
71   <span class="address-label-text">العنوان</span>            (Address)
96   <span class="person-role-label">المرسل</span>              (Sender)
170  <span class="info-label">عدد الطرود</span>                  (Number of Packages)
179  <span class="info-label">الدفع عند الاستلام</span>          (COD)
212  <span class="slogan-text">شحن آمن ... وصول سريع</span>    (Slogan)
```

[`shanoo-api/src/modules/shipments/label/helpers/labelTemplateData.js`](../../src/modules/shipments/label/helpers/labelTemplateData.js):

```text
~25-32 const handoverMethodMap = {
           request_pickup: 'طلب مندوب',
           drop_off: 'إيداع في الفرع',
       };
~124   method_text: shipment.delivery_type === 'pickup_location'
                     ? 'استلام بالفرع' : 'توصيل';
~135   process.env.SHIPMENT_LABEL_FOOTER_TEXT
        || 'Ship safely, delivered quickly';
```

The template ignores `Accept-Language`. The recipient locale is not
threaded into the rendering path. The portal print helper
([`shanoo-portal/src/features/shipments/lib/shipment-label-print.ts`](../../../shanoo-portal/src/features/shipments/lib/shipment-label-print.ts))
calls `POST /shipments/:id/generate-labels` and prints the returned
PDF; it does **not** render label content client-side.

### 2.8 Drift findings (severity-ranked)

Severity:
- **High** — observable user-visible inconsistency, or breaks the
  bilingual contract the rest of the system promises.
- **Medium** — internal inconsistency or latent risk, not currently
  visible to a user.
- **Low** — cosmetic / dead code / structural duplication.

| ID | Severity | Title | Backend evidence | Frontend evidence | Effect |
|---|---|---|---|---|---|
| D1 | High | List vs detail emit different shapes for `current_status` | `shipments.controller.js:1253` (bare string) vs `:561, 890` (DisplayValue) | portal `ShipmentsListView.tsx:515-517` translates locally; `ShipmentDetailView.tsx:346-350` passes through | Same enum value renders through two different paths |
| D2 | High | Same status, two display strings (English) | `responseMessages.js:335` `'Ready for Collection'` | `shanoo-portal/src/messages/en.json:147` `'Ready for Pickup'`; `:145` `'Ready for Pickup'` for `created` (wrong) | List shows "Ready for Pickup", detail shows "Ready for Collection"; portal says "Ready for Pickup" for `created` |
| D3 | High | Arabic status text drifts between backend and portal | `responseMessages.js:15-25` | `shanoo-portal/src/messages/ar.json:144-153` | `ملغاة` vs `ملغية`, `فشل التسليم` vs `تعذر التسليم`, `في طريقه للتسليم` vs `في طريق التسليم` |
| D4 | High | Backend action labels are English literals | `shipments.service.js:2675-3556` (16 literals) | rendered verbatim by portal `ShipmentDetailView.tsx:725, 769, 868` and mobile `ScannerActionConfirmScreen.tsx:121, 157` | Arabic users see English action buttons |
| D5 | High | Driver workspace `task.label` and `disabled_reason` are English-only | `shipments.service.js:5147-5189` | rendered by mobile `WorkspaceShipmentCard.tsx:32, 95` | Arabic drivers see English workspace text |
| D6 | Medium | Mobile resolver mangles backend keys | n/a | `shanoo-mobile/src/lib/i18n/messageResolver.ts` (`snakeToCamelCase`) | Backend validation errors degrade to `t('error.generic')` |
| D7 | Medium | Driver-select field labels (`requires[*].label`) are English literals | `shipments.service.js:2682, 3317` | not currently rendered as text by portal (latent risk) | Latent contract drift if a future caller renders it |
| D8 | Medium | Shipping label PDF is locale-blind | `shipment-label.html`, `labelTemplateData.js` | n/a (backend-rendered) | Arabic-only label regardless of recipient or operator locale |
| D9 | Medium | Portal sidebar / Create dialog have English literals outside i18n | n/a | `PortalSidebar.tsx:177, 182-233`; `CreateShipmentDialog.tsx:1000, 1115` | Arabic users see partial English UI |
| D10 | Low | Stale dead i18n keys in portal | n/a | `shanoo-portal/src/messages/en.json:195-196` | Dead translations, asserted-not-rendered by tests |
| D11 | Low | Backend success envelopes correctly keyed but rarely surfaced | controllers compose `{ message_key, message }` | clients seldom render success copy | Informational; not a drift |

## 3. Industry Patterns and Accepted Practices

The literature and reference architectures fall into three families.
This is the brief; named systems are illustrative anchors, not claims
about Shanoo.

### 3.1 Pattern P1 — Server-rendered text

The server renders human-facing text and the client treats it as
opaque. Implementations:

- Stripe Dashboard (older endpoints) returns `description` /
  `failure_message` already localized and renders verbatim.
- AWS Console returns localized `Message` fields; the console
  renders verbatim.
- Many regulated-domain systems (logistics labels, banking
  notifications) keep the text server-side because the artifact
  itself ships with regulatory or contractual text.

Pros: single dictionary; renders identically across all clients;
rendered content matches generated artifacts (PDFs, emails) by
construction.

Cons: client cannot override copy or do client-side pluralization
without round-tripping; the client does not know the machine value
unless the server also exposes it; client tests must mock localized
text.

### 3.2 Pattern P2 — Server keys, client text

The server emits stable machine keys; the client owns translation.
Implementations:

- Most modern SPAs (Linear, Notion, web Slack) use this for app
  shell and core domain text.
- Shopify Admin and GitHub use it for nav, error copy, and most
  interactive surfaces.
- Common stack: `next-intl`, `react-i18next`, `formatjs`. Strong
  pluralization, dates, RTL.

Pros: best translation tooling (ICU MessageFormat, gender-aware
plurals, locale-aware dates). Client controls cadence — copy
changes ship without API changes.

Cons: every client owns its own catalogue. Multi-frontend systems
require a coordinated catalogue convention. Generated artifacts
that live server-side must maintain a parallel dictionary or be
re-architected to receive client-rendered HTML/PDF (impractical
for offline drivers, batch printing, etc.).

### 3.3 Pattern P3 — DisplayValue contract (server emits both)

The server emits `{ key, label }` for every enum-bound concept.
`key` is canonical and locale-invariant; `label` is already
localized. Implementations:

- Atlassian REST APIs use `{ id, name }` (effectively the same
  contract) for issue type, priority, status.
- ServiceNow APIs emit `value` + `display_value` for every
  reference field.
- Salesforce REST surfaces `picklistValue` plus `label`.
- Internal microservices at large logistics companies (AWS
  Logistics, FedEx) — **unverified** but widely cited in API
  guideline talks.

Pros: clients can branch on the stable `key` (icons, conditional
UI, analytics), render the localized `label`, and never re-derive
text. Server remains the single source of truth for label content.
Generated artifacts share the dictionary.

Cons: payload is slightly larger. The contract is more verbose to
state in docs. Two fields are easier to misuse than one.

### 3.4 Anti-patterns observed in the wild

These are explicitly *not* candidate models. Each one is something
practitioners have publicly regretted; the audit names them so the
reader can identify them in current Shanoo behavior.

- **Mixed shape per endpoint.** Detail returns `{key,label}`, list
  returns a bare string for the same field. Forces the client into
  two parallel translators.
- **Two dictionaries for the same enum.** Server has one Arabic
  string, client has another for the same `ready_for_pickup`. The
  inevitable drift is what Shanoo is currently experiencing.
- **Backend localization for some labels but not others.** Status
  goes through `mapReadableMessage` while `next_action.label` does
  not. Reviewers cannot tell at a glance which rule applies.
- **Client-side key transformation** (`snakeToCamelCase`,
  prefix stripping). Each transformation is an opportunity for
  silent miss.

## 4. Candidate Models

This section defines three models neutrally. Each model gets a
contract shape, an inventory of which Shanoo surfaces would change,
and a pros/cons summary. The matrix in § 5 scores them.

### 4.1 Model A — Bare-label backend ownership

The server emits a single localized string for every user-facing
field. The client renders it verbatim. The client never sees the
machine `key`.

```jsonc
// detail / list endpoints
{
  "current_status": "In Transit",
  "current_holder": { "type": "Driver", "display_name": "Faris" },
  "timeline": [{ "label": "Picked up / received", "status": "completed" }],
  "next_action": { "label": "Confirm Pickup",
                   "endpoint": "/shipments/.../actions/pickup",
                   "method": "POST", "requires": [] }
}
```

Properties:

- The label is the only thing on the wire. No `key`.
- For analytics or icons, the client must use a separate stable
  field (`status_code`, `holder_kind`) or stop providing them.
- For PDF labels, server reuses the same dictionary.

Implications for Shanoo:

- **Surface changes:** detail-view DisplayValue objects collapse to
  strings. Mobile workspace types lose `current_status: string`
  vs `DisplayValue` distinction (becomes string everywhere).
  Scanner descriptors keep their current shape.
- **Architecture conflict:** the lifecycle architecture doc pins
  `key` exposure for the thin-renderer rule (the portal compile-
  time `NextActionKey` union; mobile `action.key === '…'`
  branching). Model A would require either retaining a parallel
  `*_key` field for those branches or moving the branching to a
  side channel. Neither is free.

Pros:

- Smallest wire payload.
- Single dictionary.
- Trivial to audit ("any label not from `mapReadableMessage` is a
  bug").

Cons:

- Conflicts with current architecture's documented use of `key`
  for branching.
- Loses idempotent client identifiers — analytics events, test
  fixtures, screenshot diffs all become locale-sensitive.
- Cannot be migrated to without breaking the existing detail-view
  contract clients are already pinned to.

### 4.2 Model B — Keys-only contract; client owns translation

The server emits stable machine keys; the client owns every
translation. The backend's `mapReadableMessage` is removed (or
reduced to an internal logging helper); `responseMessages.js` text
moves into the client catalogues.

```jsonc
// detail / list endpoints
{
  "current_status": "in_transit",
  "current_holder": { "type": "driver", "display_name": "Faris" },
  "timeline": [{ "key": "picked_up_or_received", "status": "completed" }],
  "next_action": { "key": "pickup",
                   "endpoint": "/shipments/.../actions/pickup",
                   "method": "POST", "requires": [
                     { "key": "driver_user_id", "type": "driver_select",
                       "required": true }
                   ] },
  "message_key": "success.shipment_pickup_recorded"
}
```

Properties:

- The wire never carries human text for enum-bound concepts.
- Each client (portal, mobile, future surfaces) maintains a full
  dictionary covering the lifecycle vocabulary.
- Errors carry only `message_key`.

Implications for Shanoo:

- **Surface changes:** detail view loses `label` from
  `current_status`, `current_holder.type`, timeline items.
  `next_action.label` and scanner `action.label` go away. Driver
  workspace `task.label` and `disabled_reason` go away
  (`disabled_reason_key` would replace it). All clients gain
  obligations for the lifecycle dictionary.
- **PDF impact:** the shipment label PDF is generated server-side
  and must therefore keep its own dictionary. This dictionary is
  separate from any client-side catalogue. The client catalogues
  are not used by the PDF; PDF text and client text drift unless
  a shared source generates both, which crosses the language
  boundary.
- **Backend localization plumbing:** `mapReadableMessage` is
  retained for the PDF and for the few server-rendered items
  (e.g., system-generated emails — **unverified** that any exist),
  but is unused by the API surface.

Pros:

- Best translation tooling on the client (ICU MessageFormat,
  plurals, dates).
- Server contract becomes purely structural — fewer text changes
  in API PRs.
- Cleanest separation of concerns when there is exactly one
  client surface.

Cons:

- Three frontends now own the lifecycle vocabulary. A backend rename
  (e.g., `report_handover` → `acknowledge_handover`) is a
  three-repo coordinated PR.
- The PDF dictionary becomes a fourth source of truth.
- The resolver dialect drift on mobile (D6) becomes structural,
  not a bug.
- Existing detail view's `{ key, label }` contract must be
  unwound; it is part of a pinned architecture doc and is
  consumed by the portal action card "thin renderer" rule.

### 4.3 Model C — DisplayValue contract; backend localizes labels and exposes keys

The server emits `{ key, label }` for every enum-bound concept.
`label` is already localized via `mapReadableMessage`. The client
renders `label` verbatim and may use `key` only for branching,
icons, analytics, and tests. Free-form responses carry both
`message_key` and `message`.

```jsonc
// detail / list endpoints
{
  "current_status": { "key": "in_transit", "label": "In Transit" },
  "current_holder": {
    "type": { "key": "driver", "label": "Driver" },
    "display_name": "Faris"
  },
  "timeline": [
    { "key": "picked_up_or_received",
      "label": "Picked up / received",
      "status": "completed" }
  ],
  "next_action": {
    "key": "pickup",
    "label": "Confirm Pickup",
    "endpoint": "/shipments/.../actions/pickup",
    "method": "POST",
    "requires": [
      { "key": "driver_user_id", "type": "driver_select",
        "label": "Picked up by", "required": true }
    ]
  },
  "message_key": "success.shipment_pickup_recorded",
  "message": "Pickup recorded"
}
```

Properties:

- Server is the single source of truth for label content.
- Client retains `key` for stable branching and analytics.
- Frontend i18n catalogues exist only for UI scaffolding the
  backend has no concept for (nav, filters, pagination, "no
  results", "loading", "unknown", language switcher).
- The PDF artifact uses the same backend dictionary as the API.

Implications for Shanoo:

- **Surface changes:** list endpoint upgrades to emit DisplayValue
  for `current_status` (matches detail). `next_action.label`,
  scanner descriptor `label`, driver workspace `task.label` /
  `disabled_reason`, and `requires[*].label` all run through
  `mapReadableMessage`. Mobile workspace types upgrade to
  `current_status: DisplayValue`.
- **Frontend catalogue impact:** portal removes
  `shipments_ui.status.*` and the dead `action_record_pickup` /
  `action_confirm_pickup` keys. Mobile removes the
  `snakeToCamelCase` shim and mirrors backend keys verbatim.
  Both clients keep their UI scaffolding namespaces.
- **PDF impact:** the template is backend-rendered using the
  same `responseMessages.js` dictionary. Multi-locale variants
  become a per-locale data structure rather than a parallel
  template.

Pros:

- Aligns with what the lifecycle architecture already pins for
  detail view, scanner, and shipment view.
- Single dictionary serves API + PDF + emails.
- Client retains `key` for non-text uses.
- Migration is mostly additive ("emit DisplayValue everywhere
  the server already chose to emit a label") rather than a
  contract rewrite.
- A backend rename is a one-repo PR; clients keep working as long
  as `key` semantics are preserved.

Cons:

- Slightly larger payload than Model B (two fields per enum).
- Less rich client-side pluralization than Model B (Shanoo's
  product copy doesn't currently exercise that — **unverified** by
  product team).
- The contract is more verbose to document; reviewers must enforce
  "if it has a `key`, it must have a localized `label`".

### 4.4 Why no Model D

Two variants were considered and discarded:

- **D-i: Bilingual envelope** (server emits `{ label_en, label_ar }`
  and the client picks). Doubles payload size, exposes two
  languages to every consumer regardless of need, and makes adding
  a third locale a breaking change. Rejected.
- **D-ii: Per-account stored locale** (server stores user locale
  separately from `Accept-Language`). Could augment any of A/B/C
  but is a separate concern. Out of scope for this audit; flagged
  in § 10 for future consideration.

## 5. Weighted Decision Matrix

### 5.1 Dimensions and weights

The eight dimensions the audit was instructed to evaluate, with
weights summing to 100. Weight rationale is grounded in the
inventory in § 2:

| # | Dimension | Weight | Rationale anchored to current state |
|---|---|---:|---|
| 1 | Cross-surface consistency (API / portal / mobile) | 20 | Three surfaces today; D1–D5 are all consistency drifts. Highest weight. |
| 2 | Suitability for generated artifacts (PDF labels) | 15 | The PDF label is server-rendered and is a regulated artifact (§ 2.7). The chosen model must not strand it. |
| 3 | Operational ownership clarity (who changes copy, where) | 15 | The audit's whole purpose. Without clarity, drift returns. |
| 4 | Contract stability and backward-compatibility risk | 10 | Live product; any model that requires breaking the existing detail view costs a migration. |
| 5 | Localization quality and translation workflow complexity | 10 | Bilingual Arabic-primary market; product copy currently does not use plurals/gender (verified by inspection of catalogues). |
| 6 | Runtime reliability and fallback behavior | 10 | Both clients already have fallbacks; this is a mature axis. |
| 7 | Testability and CI enforceability | 10 | Lint and snapshot rules need to be enforceable; cross-repo i18n drift is hard to catch. |
| 8 | Developer velocity and maintainability | 10 | Small backend team; copy changes happen often. |

### 5.2 Scoring rubric

Each dimension scored 1–5 per model. 5 = best fit for Shanoo
constraints, 1 = worst. Scores are paired with one-line evidence
from the inventory.

| Dim | Model A score | A rationale | Model B score | B rationale | Model C score | C rationale |
|---|---:|---|---:|---|---:|---|
| 1. Consistency | 4 | One source of truth, but loses `key` so clients reinvent stable identifiers ad-hoc. | 2 | Three frontends own three catalogues. D1–D3 type drifts become structural, not bugs. | 5 | Single localizer + stable `key` for branch/analytics. Eliminates list/detail shape mismatch (D1) and dual-translation drift (D2/D3). |
| 2. PDF | 5 | PDF and API share the same dictionary. | 2 | PDF is server-rendered with its own dictionary; clients can't cover it. Splits ownership. | 5 | PDF and API share the same dictionary; clients use the same `label` they render. |
| 3. Ownership clarity | 5 | "All copy lives in `responseMessages.js`." Easy to teach. | 3 | "Frontends own UI text" sounds clean but the lifecycle vocabulary is a domain concept; ownership splits awkwardly across 3 repos. | 5 | "Backend owns lifecycle vocabulary; frontend owns UI scaffolding." Verbatim renders are easy to audit. |
| 4. Contract stability | 3 | Detail view's pinned `{ key, label }` contract loses `key`; portal/mobile types break. Architecture doc must be rewritten. | 2 | Detail view loses `label`; many tests and components must change. Largest blast radius. | 4 | Mostly additive: list endpoint upgrades; new fields go through existing `mapReadableMessage`. Detail contract preserved. |
| 5. Localization quality | 3 | Server-side dictionary; harder to do plurals/gender than `next-intl` / `i18next`. Acceptable today (no plurals in copy). | 5 | Best client tooling. Outsized benefit if Shanoo needed advanced ICU features. | 4 | Server-side dictionary same as A; clients still benefit from `next-intl`/`expo` formatters for dates/numbers. |
| 6. Runtime reliability | 4 | If server returns no label, client renders empty. Mitigations possible (default text in catalogue). | 4 | Client-cached translations; offline-friendly. Missing key falls back to client default. | 4 | Same as A for label content; same as B for non-localized fallbacks. |
| 7. Testability / CI | 5 | One lint rule (`no string in label position outside the dictionary`). Snapshot tests cover all surfaces. | 2 | Three catalogues to keep in sync; cross-repo drift detection requires custom tooling. Mobile dialect drift (D6) recurs whenever the resolver shim is re-introduced. | 5 | One backend lint rule, plus a contract test that DisplayValue is consistent across endpoints. Snapshot tests are stable on `key`. |
| 8. Developer velocity | 4 | Backend dev edits one file per copy change. | 3 | Frontend dev edits each catalogue (×3). Copy change becomes a multi-PR coordination. | 4 | Same as A; clients keep moving on UI scaffolding without backend gate. |

### 5.3 Weighted totals

```
Model A: 20*4 + 15*5 + 15*5 + 10*3 + 10*3 + 10*4 + 10*5 + 10*4
       = 80 + 75 + 75 + 30 + 30 + 40 + 50 + 40
       = 420

Model B: 20*2 + 15*2 + 15*3 + 10*2 + 10*5 + 10*4 + 10*2 + 10*3
       = 40 + 30 + 45 + 20 + 50 + 40 + 20 + 30
       = 275

Model C: 20*5 + 15*5 + 15*5 + 10*4 + 10*4 + 10*4 + 10*5 + 10*4
       = 100 + 75 + 75 + 40 + 40 + 40 + 50 + 40
       = 460
```

### 5.4 Sensitivity check

A reviewer who weights **Localization quality** highest would shift
score order. Re-running with weights `[15, 10, 10, 10, 25, 10, 10,
10]` (consistency dropped to 15, localization raised to 25):

```
A: 60 + 50 + 50 + 30 + 75 + 40 + 50 + 40 = 395
B: 30 + 20 + 30 + 20 + 125 + 40 + 20 + 30 = 315
C: 75 + 50 + 50 + 40 + 100 + 40 + 50 + 40 = 445
```

Model C still wins. Model B is the closest competitor when ICU-rich
localization matters; Shanoo's catalogues today contain no plurals
or gendered text (verified by inspecting `en.ts` and
`responseMessages.js`), so the dimension's marginal weight is hard
to justify above 10.

A reviewer who weights **Contract stability** above all
(weights `[10, 10, 10, 30, 10, 10, 10, 10]`) — i.e., a "minimize
PR cost" stance — shifts:

```
A: 40 + 50 + 50 + 90 + 30 + 40 + 50 + 40 = 390
B: 20 + 20 + 30 + 60 + 50 + 40 + 20 + 30 = 270
C: 50 + 50 + 50 + 120 + 40 + 40 + 50 + 40 = 440
```

Model C still wins because it is the only model that requires no
break of the detail-view contract.

The matrix is robust under the sensitivity checks the audit ran.

## 6. Recommendation

**Adopt Model C — the DisplayValue contract — across every Shanoo
surface that emits an enum-bound concept. Reduce frontend i18n
catalogues to UI scaffolding only.**

This recommendation is the output of § 5, not an input. The
recommendation is consistent with the documented thin-renderer rule
in
[`shipment-lifecycle-architecture.md`](shipment-lifecycle-architecture.md)
and the existing detail-view contract; it does not require a
re-architecture, only the completion of the contract on the
remaining surfaces (list, scanner, action labels, workspace).

The recommendation rests on three Shanoo-specific facts that the
matrix scoring made decisive:

1. The shipment label PDF is server-rendered and regulated. Any
   model that splits the dictionary between server (PDF) and
   client (UI) creates a permanent drift surface (§ 2.7,
   anti-pattern in § 3.4).
2. There are three client surfaces today, with a fourth implied
   (manifest / future operator tools). Three catalogues drift
   under entropy; one server dictionary does not (§ 2.5–2.6 vs
   § 2.1).
3. The lifecycle architecture has already pinned the contract for
   detail view, scanner, and shipment view. Model C is the
   completion of that contract. Models A and B require unwinding
   it (§ 4.1 and § 4.2 implications).

The recommendation does not assert "best practice." It asserts
"best fit for Shanoo's constraints today" and is qualified by:

- If product introduces ICU-rich pluralization or runtime client-
  side copy experiments, re-evaluate. Model B becomes more
  attractive in that future.
- If a third or fourth locale is added, re-evaluate. Both models
  C and B handle additive locales, but the dictionary pattern
  changes (server: data; client: code).
- If the shipping label PDF is replaced by a client-rendered
  alternative or moved out of `shanoo-api`, the PDF dimension
  weight collapses and Model B's gap closes.

## 7. Normative Contract Rules

These rules are derived from § 6. They are written so a reviewer
can apply them to a PR without reading the rest of the audit.

### 7.1 Backend rules

Do:

- **Use `mapReadableMessage(messageKey, locale)` for every user-
  facing string the backend emits.** Locale comes from
  `resolveLocale(req)`. Anchor: § 2.1 inventory.
- **Emit lifecycle enum values as `{ key, label }` DisplayValue
  objects.** `key` is canonical and locale-invariant; `label` is
  localized server-side. Anchor: existing `formatShipmentStatus`,
  `formatHolderTypeDisplayValue`, `formatHandoverMethod`.
- **Use the same DisplayValue shape from list, detail, workspace,
  and scanner endpoints.** Fixes D1.
- **Localize action descriptor `label` and `requires[*].label`.**
  Define keys under `messageKeys.shipmentAction.*` and
  `messageKeys.shipmentField.*`. Fixes D4 and D7.
- **Localize scanner descriptor `label` via the same path.** Fixes
  D4 for scanner.
- **Localize driver workspace `task.label` and `task.disabled_reason`.**
  Define `messageKeys.driverWorkspace.*`. Fixes D5.
- **Always include `message_key` on every response, including
  success.** Already true; preserve it.
- **For dynamic record names, pass through unchanged.** No
  translation. Anchor: existing `display_name` pass-through.
- **For city names, pick `name_ar` vs `name` server-side from
  `req.locale` and emit a single field.** Already in place;
  preserve it.

Don't:

- **Don't emit raw enum strings on user-facing fields.** Every
  enum-bound user-facing field must be a DisplayValue. Anchor:
  D1.
- **Don't hard-code English strings in `label:` keys inside
  shipment service / controller files.** Anchor: D4, D5.
- **Don't add a new client-facing field without a `messageKey`
  plan.** Reviewers must reject PRs that introduce literal text on
  the wire.
- **Don't ship `name_ar` and `name` together on the wire.** Pick
  server-side.

### 7.2 Portal rules

Do:

- **Render `nextAction.label`, `current_status.label`, timeline
  `label`, `current_holder.display_name`, `current_holder.type.label`
  verbatim.** Anchor: thin renderer rule in
  `shipment-lifecycle-architecture.md`.
- **Use `useApiMessageResolver` for every error surface.** Fall
  back order: `t(message_key)` → backend `message` → key literal →
  `t('unknown')`.
- **Keep `shipments_detail` namespace strictly to UI scaffolding.**
  Generic `action_submit`, `action_submitting`, `action_error`,
  `action_no_action` and picker chrome (`action_driver_*`,
  `action_location_*`) are correct.

Don't:

- **Don't translate any backend-keyed concept locally.** Specifically,
  do not maintain a `shipments_ui.status.*` namespace once the list
  endpoint emits DisplayValue. Fixes D2, D3.
- **Don't introduce hard-coded English in components.** Anchor:
  D9.
- **Don't infer eligibility, action key handling, or status text
  from enum values.** Backend supplies a `label`; render it.

### 7.3 Mobile rules

Do:

- **Render `action.label`, `current_status.label`, timeline `label`,
  `task.label`, `task.disabled_reason`, `display.*.label`
  verbatim.**
- **Look up backend `message_key` against an exact-match catalogue
  — no key-shape transformation.** The catalogue must use snake_case
  identical to the backend. Fixes D6.
- **Use `getApiErrorMessage` only as a fallback wrapper around
  `t(backendKey)`.** When `t(key) !== key`, return it; else fall
  back to `t('error.generic')`.

Don't:

- **Don't apply `snakeToCamelCase` to backend keys.** Fixes D6.
- **Don't maintain a parallel mobile-side status / holder /
  timeline enum.** The DisplayValue contract is sufficient.
- **Don't ship mobile-only validation strings under
  `validation.<snake_case>` keys.** Either rename the mobile-only
  keys out of `validation.*` or move them under `form.validation.*`
  to free `validation.*` for backend keys.

### 7.4 PDF / generated-artifact rules

Do:

- **Render every literal string from a localized data structure.**
  The HTML template must consume a `localized` object built by the
  data layer; the data layer fills it from `mapReadableMessage`.
- **Choose label locale based on an explicit policy** (current
  recommended default: shipment recipient locale or operator
  locale; final policy is in § 10 Open Decisions).

Don't:

- **Don't put localized literals inside the HTML template.** Anchor:
  D8.
- **Don't ignore `Accept-Language` in label generation.** Anchor:
  D8.

## 8. Migration Plan

The plan is staged so each phase is independently shippable and
none breaks an existing client. Compatibility notes are explicit at
each step.

### Phase 0 — Audit and tests (this commit)

Goal: lock the contract before normalizing it.

Concrete moves:

1. **Land this audit doc.** Done.
2. **Add a contract test** that the list endpoint emits
   `current_status` as a DisplayValue. Expected to fail until
   Phase 1; fail-state is the diagnostic.
3. **Add a unit test** that `resolveShipmentNextAction` returns an
   action whose `label` is non-English when `Accept-Language: ar`.
   Expected to fail until Phase 1.
4. **Add a docs reference** in `shipment-lifecycle-architecture.md`
   pointing readers to this audit's § 7 contract rules. Performed
   in Slice 8 of the lifecycle plan, not in Phase 0 of this
   migration; this audit's § 7 stands until then.

Compatibility: no production behavior changes. Existing tests
continue to pass.

### Phase 1 — High-value consistency fixes

Goal: stop user-visible drift. Backend changes are additive on
the wire (existing fields preserved, new fields added; clients
upgraded in same PR or a follow-up).

Concrete moves:

1. **Normalize list endpoint shape.** In
   [`shipments.controller.js: listShipments`](../../src/modules/shipments/shipments.controller.js)
   ~line 1244, replace
   `current_status: shipment.current_status || null` with
   `current_status: formatShipmentStatus(shipment.current_status, locale)`.
   Mirror the change in driver-workspace endpoints that emit
   `current_status: string`.
   - **Compatibility:** the field changes from `string` to
     `{ key, label }`. The portal list view currently reads it as
     a string; ship the portal change in the same PR. Mobile
     workspace types must update to `DisplayValue` in the same PR.
2. **Update portal list view** to read `row.current_status?.label`
   ([`ShipmentsListView.tsx:515`](../../../shanoo-portal/src/features/shipments/components/ShipmentsListView.tsx)).
3. **Update mobile workspace types** to `current_status: DisplayValue`
   ([`driverWorkspace.types.ts:42`](../../../shanoo-mobile/src/features/shipments/workspace/lib/driverWorkspace.types.ts))
   and update call sites.
4. **Migrate action descriptor labels.** Add
   `messageKeys.shipmentAction.*` keys and English/Arabic
   translations covering every literal in § 2.2. In each resolver
   in `shipments.service.js`, replace `label: 'Record Pickup'`
   etc. with
   `label: mapReadableMessage(messageKeys.shipmentAction.recordPickup, locale)`.
   Pass `locale` (already on `req` via the controller) into the
   resolver call sites that don't have it.
   - **Compatibility:** the field's content changes when
     `Accept-Language: ar` is sent. Portals/mobile already render
     it verbatim; no client change required. EN-only consumers
     are unaffected.
5. **Migrate scanner descriptor labels** the same way.
6. **Migrate driver workspace `task.label` and `task.disabled_reason`**
   the same way; add `messageKeys.driverWorkspace.*` keys.
7. **Migrate `requires[*].label`** the same way.
8. **Remove dead portal i18n entries** `action_record_pickup`,
   `action_confirm_pickup` from
   [`shanoo-portal/src/messages/{en,ar}.json:195-196`](../../../shanoo-portal/src/messages/en.json).
9. **Fix the portal `status.created` translation** — between Phase
   1 step 1 and the portal upgrade in step 2, the namespace is in
   active use; correct
   [`shanoo-portal/src/messages/en.json:145`](../../../shanoo-portal/src/messages/en.json)
   from `'Ready for Pickup'` to `'Created'` (or
   `'Shipment Created'`). After step 2 ships, the namespace can
   be deleted.

Compatibility note: Phase 1 is staged so each step is reversible
in isolation. The list-endpoint change (step 1) and the portal/
mobile updates (steps 2–3) are a single coordinated PR; the action-
label migrations (steps 4–7) are independent of any client and can
ship one resolver at a time.

### Phase 2 — Contract normalization

Goal: collapse the mobile dialect drift; document and enforce
shape boundaries.

Concrete moves:

1. **Remove `snakeToCamelCase`** in
   [`shanoo-mobile/src/lib/i18n/messageResolver.ts`](../../../shanoo-mobile/src/lib/i18n/messageResolver.ts).
   Lookup becomes literal `t(message_key)`.
2. **Mirror backend snake_case keys** in
   `shanoo-mobile/src/i18n/{en,ar}.ts`:
   - rename `auth.invalidOtpCode` → `auth.invalid_otp_code` etc.;
   - add the relevant `validation.shipment_*_not_eligible` keys
     to match the backend dictionary so backend validation errors
     surface in the user's locale;
   - move mobile-only form validation keys out of `validation.*`
     into `form.validation.*` to avoid namespace collision.
3. **Re-run mobile tests.** Expect a wave of camelCase-key test
   failures and a parallel set of "previously degraded to generic
   error" tests now resolving correctly.
4. **Document the contract** in
   `shipment-lifecycle-architecture.md` once Phases 1 + 2 land,
   replacing the "label is hard-coded English" note with the
   `mapReadableMessage` rule.
5. **Add CI / lint guards.** See § 9.

Compatibility: mobile-only refactor; no API changes.

### Phase 3 — Cleanup, deprecation, edge cases

Goal: close the long tail.

Concrete moves:

1. **Move portal sidebar nav literals** into
   `shanoo-portal/src/messages/{en,ar}.json` under a `nav.*`
   namespace; replace literals at
   [`PortalSidebar.tsx:177, 182-233`](../../../shanoo-portal/src/components/portal/PortalSidebar.tsx).
2. **Move `CreateShipmentDialog` delivery-type literals** into
   `shipment.delivery_type.*` (already in the catalogue); replace
   `'Recipient Pickup'` / `'Deliver to Address'` at
   [`CreateShipmentDialog.tsx:1000, 1115`](../../../shanoo-portal/src/features/shipments/components/CreateShipmentDialog.tsx).
3. **Decide PDF label locale policy** (§ 10 Open Decision 6).
   Default recommendation: pull literals out of the HTML template
   into `responseMessages.js → shipment.label.*`; thread
   `req.locale` (or, if added, `recipient_locale`) into the label
   data builder. Multi-locale templates become a data change, not
   a template fork.
4. **Audit other DisplayValue usages** introduced for
   capability / routing data; verify none drifted during Phases
   1–2.

Compatibility: each step is independent.

### Phase 4 — Prevent re-drift

Goal: lock the policy in.

See § 9 for the test/CI guardrails.

## 9. Test / CI Guardrails

These are the rules that should be added to keep the system from
re-drifting after Phases 0–3 land.

### 9.1 Tests required

| Property | Anchor (test file path or new test name) |
|---|---|
| List endpoint emits `current_status: { key, label }` and label is `mapReadableMessage(...)` | `shanoo-api/tests/shipments.list.endpoint-spec.test.js` (extend) |
| Detail endpoint emits the same shape and an Arabic label when `Accept-Language: ar` | `shanoo-api/tests/shipments.detail-view.endpoint-spec.test.js` (extend) |
| Driver workspace endpoint emits the same shape (post-Phase-1) | `shanoo-api/tests/shipments.driver-workspace.test.js` (existence **unverified**) |
| `resolveShipmentNextAction` localizes every emitted `label` (matrix test by locale × action key) | new: `shanoo-api/tests/shipments.next-action.locale.test.js` |
| `resolveScannerAction` localizes every emitted `label` (matrix test by locale × scanner key) | new: `shanoo-api/tests/shipments.scanner-result.locale.test.js` |
| `buildWorkspaceTaskDescriptor` localizes `task.label` and `task.disabled_reason` | new: `shanoo-api/tests/shipments.driver-workspace.locale.test.js` |
| Portal list view renders `row.current_status?.label`, not `t('shipments_ui.status.*')` | extend `ShipmentsListView.test.tsx` |
| Portal action card renders `nextAction.label` verbatim and never branches on `nextAction.key` | already pinned by `ShipmentDetailView.test.tsx`; reaffirm |
| Mobile resolver returns the localized backend message for a snake_case key, no transform | new: `shanoo-mobile/src/lib/i18n/messageResolver.test.ts` |
| Mobile workspace renders `task.disabled_reason` text in the locale of the active session | extend `WorkspaceShipmentCard.test.tsx` |

### 9.2 Lint rules

- **Backend:** an ESLint rule (custom or `no-restricted-syntax`)
  that fails on
  `Literal:matches("[A-Z][a-z]+ ")` inside `label:` keys in
  `shanoo-api/src/modules/shipments/shipments.service.js`. Same
  guard against `disabled_reason: '<sentence>'`. Same against
  `\bcurrent_status: shipment\.current_status\b` outside the
  `formatShipmentStatus` function.
- **Backend:** a custom rule that any object literal containing
  both a `key` field of type `string` and a non-`mapReadableMessage`
  value in a `label` field is an error. (This is the structural
  enforcement of the DisplayValue contract.)
- **Portal:** a rule that `t('shipments_ui.status.*')` is removed
  after Phase 1 step 2 ships. Until then, it's an allowed
  call site; afterwards, it's an error.
- **Mobile:** a test asserting `messageResolver.ts` does not
  contain `snakeToCamelCase` (regression guard).

### 9.3 Snapshot / contract tests

- Snapshot the backend's response for `GET /shipments/:id/view`
  and `GET /shipments` against `Accept-Language: en` and
  `Accept-Language: ar`. Diff on PR. Any drift in label content
  is a reviewer decision.
- Snapshot the rendering of the portal list and detail views for
  every status. Diff on PR. Any drift in displayed text is a
  reviewer decision.

### 9.4 Review checklist (PR template)

- [ ] Does this change introduce a new user-facing string on the
  wire? If yes, is it routed through `mapReadableMessage`?
- [ ] Does this change emit an enum-bound field? If yes, is it
  emitted as `{ key, label }`?
- [ ] Does this change introduce a frontend i18n key for a concept
  the backend already names? If yes, justify in the PR body.
- [ ] Does this change touch `messageKeys.shared.json`,
  `responseMessages.js`, or any client-side `messages/*.json` /
  `i18n/*.ts`? If yes, is the change paired with a contract
  test?

## 10. Open Decisions

These items the audit could not resolve from code/docs and require
a product or owner decision before Phase 1 begins. They are listed
in priority order.

1. **Action label wording in Arabic.** The backend EN labels exist
   today (e.g., `'Record Pickup'`, `'Dispatch to Driver'`,
   `'Drop at Location'`). Their Arabic equivalents must be
   supplied by product. The audit recommends starting from the
   existing portal `ar.json` translations as a draft.
2. **Status phrasing reconciliation.**
   - `out_for_delivery` Arabic: backend `في طريقه للتسليم` vs
     portal `في طريق التسليم` — pick one.
   - `delivery_failed` Arabic: backend `فشل التسليم` vs portal
     `تعذر التسليم` — pick one.
   - `cancelled` Arabic: backend `ملغاة` vs portal `ملغية` — pick
     one (likely the diacritic-correct backend version).
3. **Driver workspace `disabled_reason` Arabic copy** for the
   three sentences in D5.
4. **Mobile validation namespace renaming.** Whether to rename
   mobile-only form validation keys to `form.validation.*` or to
   pre-mirror the backend's full validation dictionary in the
   mobile catalogue. The audit prefers the rename to remove
   namespace ambiguity for human reviewers.
5. **Per-account / per-user locale.** None today (verified by
   absence on `accounts` schema; **unverified** on `users`).
   Should the system thread a stored locale alongside
   `Accept-Language`? Out of scope for this audit; flagged for
   future consideration.
6. **PDF label locale policy.** Three viable options:
   - **Option 6a (recommended):** keep Arabic-primary chrome,
     pull literals out of the HTML template into the dictionary,
     thread `req.locale` (or `recipient_locale`, **unverified**
     to exist) into the data builder. Multi-locale variants are
     a data change.
   - **Option 6b:** ship per-recipient locale variants with
     parallel templates (one Arabic, one English). Higher upfront
     cost, but simpler theming.
   - **Option 6c:** keep the status quo (Arabic-only,
     locale-blind). Document it as intentional in
     `shipment-lifecycle-architecture.md → Generated Artifacts`.
   The audit's matrix recommends 6a; final call belongs to ops /
   product.
7. **Re-evaluation triggers.** The recommendation in § 6 is
   conditional on three current facts (PDF generation lives
   server-side; three frontends; product copy has no plurals).
   Define the trigger conditions under which the recommendation
   is revisited (e.g., "if a fourth client surface appears or the
   PDF moves out of `shanoo-api`").

## 11. Appendix

### 11.1 Evidence commands

Backend:

```text
rg -n "label:\s*'" src/modules/shipments | head -120
rg -n "message_key" src | head -80
rg -n "next_action" src | head -50
rg -n "Ready for" src | head -20
rg -n "i18n|locale|translat" src | head -40
grep -n "shipment.status\." src/utils/responseMessages.js | head -20
grep -n "current_status" src/modules/shipments/shipments.controller.js | head -20
sed -n '5140,5200p' src/modules/shipments/shipments.service.js
```

Portal:

```text
rg -n "useTranslations|next-intl|getTranslations" src | head -30
rg -n "nextAction.label|nextAction.key" src | head -20
rg -n "message_key" src | head -30
rg -n "Ready for Collection|ready_for_pickup" src | head -20
rg -n "shipments_detail\." src/messages | head -40
rg -n "current_status" src/features/shipments | head -30
ls src/messages
sed -n '143,165p' src/messages/{en,ar}.json
```

Mobile:

```text
rg -n "useTranslation|i18next|expo-localization" src/lib/i18n src/i18n | head -40
rg -n "action.label|action\.key" src/features/scanner | head -20
rg -n "scanner.action\." src | head -20
rg -n "current_status" src/features | head -30
rg -n "snakeToCamel|getApiErrorMessage" src/lib | head -20
rg -n "task.label|disabled_reason" src/features/shipments/workspace | head -15
head -50 src/i18n/en.ts
sed -n '1,60p' src/lib/i18n/messageResolver.ts
```

### 11.2 Anchor list (one place per finding)

Backend:

```text
shanoo-api/src/utils/locale.js                                 — locale resolver
shanoo-api/src/utils/responseMessages.js                        — en+ar dictionaries
shanoo-api/src/config/messageKeys.shared.json                   — key catalog
shanoo-api/src/middleware/validateRequest.js                    — error envelope
shanoo-api/src/modules/shipments/shipments.controller.js
   ~659    SHIPMENT_STATUS_KEYS
   ~689    HOLDER_TYPE_KEYS
   ~709    HANDOVER_METHOD_KEYS  (line **unverified**)
    560    detail-view current_status assignment
    890    buildBaseShipmentView
   1244    list-endpoint current_status pass-through (D1)
   1253    list-endpoint shipment row mapping
shanoo-api/src/modules/shipments/shipments.service.js
   2370,2407,2445,4453,4663   scanner descriptor labels (D4)
   2675,2682,2696             pickup labels + 'Picked up by' (D4, D7)
   2798                       'Confirm Receipt'
   2999,3008,3022             report_delivered labels (incl. Path B label-by-delivery_type)
   3070,3121,3164             report_handover labels
   3183                       'Confirm Handover' (driver transfer_to_partner)
   3310,3317,3331             dispatch_to_driver labels + 'Dispatch to' + driver dynamic label
   3417,3442                  transfer_to_location labels (admin/driver)
   3485,3505,3556             confirm_delivery / confirm_collection labels
   5147-5189                  buildWorkspaceTaskDescriptor (D5)
shanoo-api/src/modules/shipments/label/templates/shipment-label.html      — D8
shanoo-api/src/modules/shipments/label/helpers/labelTemplateData.js       — D8
```

Portal:

```text
shanoo-portal/src/i18n/routing.ts                                  — locales config
shanoo-portal/src/i18n/request.ts                                  — message loader
shanoo-portal/src/lib/i18n/resolver.ts                             — useApiMessageResolver
shanoo-portal/src/messages/en.json                                 — en catalogue
shanoo-portal/src/messages/ar.json                                 — ar catalogue
   145    status.created (D2)
   147    status.ready_for_pickup (D2)
shanoo-portal/src/features/shipments/components/ShipmentDetailView.tsx
    346-350   current_status.label render (verbatim)
    521-549   timeline render
    383-394   holder render
    703       action_no_action
    725       no-input branch button label
    767-769   driver-select trigger label
    782-820   driver picker chrome
    868       inner Confirm button label
shanoo-portal/src/features/shipments/components/ShipmentsListView.tsx
    68-71     pickCityLabel (locale-aware city pick)
    515-517   t('shipments_ui.status.${row.current_status}')   (D1, D2)
shanoo-portal/src/features/shipments/components/CreateShipmentDialog.tsx
    1000      'Recipient Pickup' literal (D9)
    1115      'Deliver to Address' literal (D9)
shanoo-portal/src/components/portal/PortalSidebar.tsx
    177       'System Users' / 'Users' literal
    182-233   nav literals (D9)
shanoo-portal/src/features/shipments/lib/shipment-label-print.ts
    10-115    PDF print helper (no client-side label rendering)
shanoo-portal/src/features/shipments/components/ShipmentDetailView.test.tsx
    510, 1163  asserts dead i18n keys are not rendered (D10)
```

Mobile:

```text
shanoo-mobile/src/lib/i18n/I18nProvider.tsx                       — provider, locale detect
shanoo-mobile/src/lib/i18n/messageResolver.ts                     — getApiErrorMessage (D6)
shanoo-mobile/src/i18n/en.ts, src/i18n/ar.ts                      — catalogues
   15-32     validation.* (snake_case, mobile-only — D6 namespace clash)
   54-58     auth.invalidOtpCode et al (camelCase to match resolver — D6)
shanoo-mobile/src/features/scanner/lib/scannerResult.types.ts
              ScannerAction.key: string; ALLOWED_SCANNER_ACTION_KEYS allowlist
shanoo-mobile/src/features/scanner/lib/confirmScannerAction.api.ts
              forwards method/endpoint verbatim, body = {}
shanoo-mobile/src/features/scanner/screens/ScannerScreen.tsx
    310       title={action.label} (verbatim)
    331-354   unsupported screen render
shanoo-mobile/src/features/scanner/components/ScannerActionConfirmScreen.tsx
    37-55     buildActionPayload (only branch on action.key)
    121, 157  action.label rendered verbatim (D4 consumer)
shanoo-mobile/src/features/shipments/workspace/lib/driverWorkspace.types.ts
    42        current_status: string  (D1)
    7         disabled_reason: string | null (D5)
shanoo-mobile/src/features/shipments/workspace/components/WorkspaceShipmentCard.tsx
    32, 95    task.label rendered verbatim (D5 consumer)
shanoo-mobile/src/features/shipments/view/lib/shipmentView.types.ts
    80        current_status: DisplayValue
shanoo-mobile/src/features/shipments/view/lib/shipmentView.format.ts
    158-163   getCurrentStatusForDisplay → label verbatim
shanoo-mobile/src/features/shipments/view/components/ShipmentViewTimeline.tsx
    49        item.label rendered verbatim
```

### 11.3 Glossary

- **DisplayValue** — `{ key: string, label: string }`. Internal
  canonical name (`shipmentView.types.ts:DisplayValue`) for an
  enum-bound field whose label is already localized server-side.
- **`message_key` / `message`** — top-level fields on every API
  response. `message_key` is locale-invariant; `message` is the
  same key already localized.
- **Thin renderer** — frontend rule: render the backend's text;
  do not translate or invent text for backend-keyed concepts.
- **Hard-coded label** — a literal string that ends up on a wire
  payload without going through `mapReadableMessage`.
- **`mapReadableMessage(messageKey, locale)`** — backend
  localization helper in `responseMessages.js`.

### 11.4 Out-of-scope items

- Full audit of partner / contact / account / user CRUD endpoints
  for `message_key` consistency (assumed correct based on the
  representative samples in `messageKeys.shared.json`).
- Audit of `tests/` for English-pinned assertions that will break
  when Phase 1 lands. These will surface as failures during the
  migration; this audit does not enumerate them.
- Pricing / COD / quantity formatting (numeric data; recommendation
  is to keep formatting client-side per the existing
  `shanoo-mobile/src/lib/formatters/*` and portal `formatters/`
  helpers).
- Customer-account lifecycle (excluded by
  `shipment-lifecycle-architecture.md → Reserved / Deferred`).
