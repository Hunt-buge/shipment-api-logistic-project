const express = require('express');
const shipmentsController = require('./shipments.controller');
const authMiddleware = require('../../middleware/auth.middleware');
const requireAccountContext = require('../../middleware/requireAccountContext');
const requireAccountRoles = require('../../middleware/requireAccountRoles');
const requireAccountTypes = require('../../middleware/requireAccountTypes');
const requireCapability = require('../../middleware/requireCapability');
const validateRequest = require('../../middleware/validateRequest');
const {
  createShipmentValidation,
  getShipmentByIdValidation,
  getShipmentByTrackingValidation,
  assignShipmentValidation,
  listShipmentsValidation,
  getCustomerWorkspaceValidation,
  generateLabelsValidation,
  unassignShipmentValidation,
  pickupActionValidation,
  accountCustodyActionValidation,
  dispatchToDriverActionValidation,
  takeCustodyActionValidation,
  originLastMileHandoffActionValidation,
  startDeliveryRunActionValidation,
  transferToLocationActionValidation,
  recordShipmentEventValidation,
} = require('./shipments.validation');

const router = express.Router();

/**
 * @swagger
 * /shipments:
 *   post:
 *     summary: Create shipment and package labels
 *     tags: [Shipments]
 *     security:
 *       - bearerAuth: []
 *     responses:
 *       201:
 *         description: Shipment created
 */
router.post(
  '/',
  authMiddleware,
  requireAccountContext,
  requireAccountRoles(['admin', 'operations']),
  createShipmentValidation,
  validateRequest,
  shipmentsController.createShipment,
);

router.post(
  '/:id/generate-labels',
  authMiddleware,
  requireAccountContext,
  requireAccountRoles(['admin', 'operations']),
  generateLabelsValidation,
  validateRequest,
  shipmentsController.generateLabels,
);

router.post(
  '/:id/assignments',
  authMiddleware,
  requireAccountContext,
  requireAccountRoles(['admin', 'operations']),
  assignShipmentValidation,
  validateRequest,
  shipmentsController.assignShipment,
);

router.delete(
  '/:id/assignments/current',
  authMiddleware,
  requireAccountContext,
  requireAccountRoles(['admin', 'operations']),
  unassignShipmentValidation,
  validateRequest,
  shipmentsController.unassignShipment,
);

// Lifecycle action endpoints (POST /:id/pickup-from-sender,
// /:id/receive-at-location, /:id/handover-to-account,
// /:id/dispatch-to-driver, /:id/deliver-to-recipient) were removed in v3
// Phase 1. Client-facing movement flows now use /:id/actions/* endpoints;
// /:id/events is retained as an operator-admin event recording surface.

/**
 * @swagger
 * /shipments/{id}/events:
 *   post:
 *     summary: V3 Phase 2A — operator-admin record one shipment event
 *     description: |
 *       Appends exactly one row to `shipment_events` for the target shipment.
 *       Phase 2A only accepts the four happy-path event types (`picked_up`,
 *       `transferred`, `out_for_delivery`, `delivered`) and the two
 *       non-resolution confirmation states (`reported`, `confirmed`).
 *       This endpoint is an operator-admin event recording surface, not the
 *       client-facing shipment movement model. Portal/mobile movement flows
 *       must use `/shipments/{id}/actions/*` endpoints, which enforce
 *       action-specific current-control / expected-receiver / driver-actor
 *       predicates before delegating to event recording.
 *
 *       The active account must be an `operator` account and the active
 *       membership role must be `admin`. The service still validates shipment
 *       standing before appending the event.
 *     tags: [Shipments]
 *     security:
 *       - bearerAuth: []
 *     responses:
 *       201:
 *         description: Event recorded
 *       400:
 *         description: Invalid event command payload
 *       403:
 *         description: Active account lacks standing on this shipment
 *       404:
 *         description: Shipment not found
 *       409:
 *         description: Sequence allocation conflict could not be resolved
 */
router.post(
  '/:id/events',
  authMiddleware,
  requireAccountContext,
  requireAccountTypes(['operator']),
  requireAccountRoles(['admin']),
  recordShipmentEventValidation,
  validateRequest,
  shipmentsController.recordShipmentEvent,
);

/**
 * @swagger
 * /shipments/{id}/actions/pickup:
 *   post:
 *     summary: Phase 1 — record/confirm pickup as the shipment's `next_action`
 *     description: |
 *       Single shipment-action submit endpoint backing the portal Detail
 *       page's `next_action`. Eligibility, controlling-account resolution,
 *       driver validation, and event payload construction live in the
 *       service. The endpoint delegates to the existing v3 event-recording
 *       path, so backend confirmation derivation (reported vs confirmed)
 *       remains the single source of truth.
 *     tags: [Shipments]
 *     security:
 *       - bearerAuth: []
 */
router.post(
  '/:id/actions/pickup',
  authMiddleware,
  requireAccountContext,
  requireAccountRoles(['admin', 'operations', 'driver']),
  pickupActionValidation,
  validateRequest,
  shipmentsController.performPickupAction,
);

/**
 * @swagger
 * /shipments/{id}/actions/transfer-to-account:
 *   post:
 *     summary: Account custody V1 — current controlling account hands off to the next route_chain hop
 *     description: |
 *       Server derives the receiver from `route_chain` (first pending non-
 *       cancelled hop). Empty body required; clients cannot smuggle a
 *       `to_account_id`. Records a `transferred` event and advances
 *       `route_chain.hops` (receiver pending → active, prior active →
 *       completed). Confirmation derives `reported`.
 *     tags: [Shipments]
 *     security:
 *       - bearerAuth: []
 */
router.post(
  '/:id/actions/transfer-to-account',
  authMiddleware,
  requireAccountContext,
  // Scan / Track Action Parity Slice 6B — driver outbound account
  // handoff is now allowed alongside admin/operations. The service
  // layer (`performTransferToAccountAction`) still enforces
  // current-holder + active-driver-role for the driver branch.
  requireAccountRoles(['admin', 'operations', 'driver']),
  accountCustodyActionValidation,
  validateRequest,
  shipmentsController.performTransferToAccountAction,
);

/**
 * @swagger
 * /shipments/{id}/actions/receive-from-account:
 *   post:
 *     summary: Account custody V1 — expected receiving account confirms incoming transfer
 *     description: |
 *       Records a `transferred` event whose `to_holder` is the active
 *       account. Confirmation derives `confirmed` (active actor matches
 *       receiving account). Stamps `received_at` on the matching
 *       `route_chain` hop. Empty body required.
 *     tags: [Shipments]
 *     security:
 *       - bearerAuth: []
 */
router.post(
  '/:id/actions/receive-from-account',
  authMiddleware,
  requireAccountContext,
  requireAccountRoles(['admin', 'operations']),
  accountCustodyActionValidation,
  validateRequest,
  shipmentsController.performReceiveFromAccountAction,
);

/**
 * @swagger
 * /shipments/{id}/actions/report-delivered:
 *   post:
 *     summary: V1 — prior accepted custodian escape hatch OR regular partner outcome report
 *     description: |
 *       Two structurally disjoint branches share this endpoint, the same
 *       `report_delivered` next_action key, and the same not-eligible
 *       error key:
 *
 *       Path A — V1 account-route escape hatch. For a prior accepted
 *       custodian (origin or any non-cancelled route_chain hop with
 *       received_at) when a downstream receiver never confirms a
 *       reported transfer. The active account is NOT the current
 *       controller; the route is exhausted (no pending downstream hop).
 *       Records a `delivered` event whose confirmation_state derives
 *       `'reported'`. Projection sets `current_status` to `'delivered'`.
 *       Does NOT mutate `route_chain`, does NOT stamp `received_at`, and
 *       does NOT clear receiver workflow — the route_chain hop preserves
 *       the unresolved-receipt state for the receiver, whose
 *       `receive_from_account` action remains eligible after a
 *       successful report_delivered.
 *
 *       Path B — typed partner-hop outcome report. For an off-platform
 *       partner shipment after `transfer_to_partner` has handed physical
 *       custody to the partner (`current_holder.holder_type === 'partner'`
 *       and the matching typed `partner` route hop is active). The
 *       current Shanoo controlling account reports the off-platform
 *       partner outcome (delivered to recipient, or collected at the
 *       partner's collection_location). Eligible only when: status is
 *       `in_transit`, the active account is the current controlling
 *       account, and the current holder's `partner_id` matches an
 *       `active` partner hop on `route_chain.hops[]`. Records a
 *       `delivered` event with `from_holder = { holder_type: 'partner',
 *       partner_id }`. Does NOT mutate `route_chain` and does NOT move
 *       `current_account_id`. The action label (`Report Delivered` for
 *       to_address, `Report Collected` for collection_location) is purely
 *       a per-label override — the recorded event_type stays `delivered`.
 *
 *       Empty body required for both branches; clients cannot supply
 *       any field. Admin/operations only — driver report flow is deferred.
 *     tags: [Shipments]
 *     security:
 *       - bearerAuth: []
 */
router.post(
  '/:id/actions/report-delivered',
  authMiddleware,
  requireAccountContext,
  requireAccountRoles(['admin', 'operations']),
  accountCustodyActionValidation,
  validateRequest,
  shipmentsController.performReportDeliveredAction,
);

/**
 * @swagger
 * /shipments/{id}/actions/report-handover:
 *   post:
 *     summary: Account custody V1 — prior accepted custodian reports a handover past a stuck receiver (multi-hop escape hatch)
 *     description: |
 *       For a prior accepted custodian (origin or any non-cancelled
 *       route_chain hop with received_at) when a downstream receiver
 *       never confirms a reported transfer AND a pending downstream hop
 *       still exists. Records a `transferred` event whose
 *       confirmation_state derives `'reported'`, with `to_holder` set to
 *       the next pending hop's account. Projection moves
 *       `current_account_id` to that next hop. Atomically advances
 *       `route_chain`: the active-unresolved hop transitions to
 *       `completed` (received_at intentionally remains null — audit
 *       evidence the account never accepted custody) and the next
 *       pending hop transitions to `active`. Status remains
 *       `in_transit`. Empty body required.
 *     tags: [Shipments]
 *     security:
 *       - bearerAuth: []
 */
router.post(
  '/:id/actions/report-handover',
  authMiddleware,
  requireAccountContext,
  requireAccountRoles(['admin', 'operations']),
  accountCustodyActionValidation,
  validateRequest,
  shipmentsController.performReportHandoverAction,
);

/**
 * @swagger
 * /shipments/{id}/actions/transfer-to-partner:
 *   post:
 *     summary: Off-platform partner handoff — current controller hands off to the next typed partner hop
 *     description: |
 *       For shipments whose route_chain's next pending hop is a typed
 *       `partner` hop, once the shipment is in transit and the
 *       current_holder is a driver. Records a `transferred` event with
 *       `to_holder = { holder_type: 'partner', partner_id }` where
 *       `partner_id` is derived server-side from the typed partner
 *       hop. Advances the route_chain (pending partner hop → active;
 *       active sender hop → completed) inside the same transaction as
 *       the event/projection write. Does NOT move `current_account_id`
 *       (partner holders never carry account authority —
 *       applyAccountResponsibility is a no-op for the partner
 *       to_holder). Status stays `in_transit`. Empty body required.
 *       Admin/operations may submit; the current driver may also
 *       submit when `current_holder.user_id === req.user.user_id`.
 *     tags: [Shipments]
 *     security:
 *       - bearerAuth: []
 */
router.post(
  '/:id/actions/transfer-to-partner',
  authMiddleware,
  requireAccountContext,
  requireAccountRoles(['admin', 'operations', 'driver']),
  accountCustodyActionValidation,
  validateRequest,
  shipmentsController.performTransferToPartnerAction,
);

/**
 * @swagger
 * /shipments/{id}/actions/dispatch-to-driver:
 *   post:
 *     summary: Custody handoff — admin/operations dispatch a driver, or a driver picks up custody for themselves
 *     description: |
 *       Records a `transferred` event whose `to_holder` is the
 *       dispatched driver. Status stays `in_transit` and
 *       `current_holder` becomes the driver.
 *
 *       Two branches share this endpoint:
 *
 *       - **Admin/operations** supply `driver_user_id` (must be an
 *         active driver in the controlling account) and require
 *         accepted custody: if the controlling account has an active
 *         route_chain hop, that hop's `received_at` MUST be set. The
 *         portal renders this branch as `Dispatch to Driver`.
 *       - **Driver** picks up custody for themselves with an empty
 *         body, or with `driver_user_id` equal to the authenticated
 *         user (any other id is rejected). Drivers do NOT depend on
 *         admin/operations confirming receipt first — the driver's
 *         active driver role on the controlling account is the
 *         authority (no-reliance rule). Detail views render this
 *         branch with a pickup label derived from shipment plan
 *         fields: `Pick Up For Delivery` for `delivery_type:
 *         'to_address'` shipments without a `collection_location_id`,
 *         otherwise `Pick Up For Dropoff`.
 *
 *       Re-dispatch is rejected when the shipment is already held by a
 *       driver — driver-to-driver custody movement is not within this
 *       action's scope.
 *
 *       Does NOT mutate `route_chain`. Does NOT move
 *       `current_account_id` (driver to_holder is non-account, so
 *       projection's applyAccountResponsibility is a no-op).
 *     tags: [Shipments]
 *     security:
 *       - bearerAuth: []
 */
router.post(
  '/:id/actions/dispatch-to-driver',
  authMiddleware,
  requireAccountContext,
  requireAccountRoles(['admin', 'operations', 'driver']),
  dispatchToDriverActionValidation,
  validateRequest,
  shipmentsController.performDispatchToDriverAction,
);

/**
 * @swagger
 * /shipments/{id}/actions/take-custody:
 *   post:
 *     summary: Scanner-only same-account driver-to-driver custody substitution
 *     description: |
 *       Records a `transferred` event whose `from_holder` is the
 *       previous driver custodian and `to_holder` is the
 *       authenticated driver. Status is preserved by
 *       `applyTransferred` (`in_transit` stays `in_transit`;
 *       `out_for_delivery` stays `out_for_delivery` via
 *       `PRESERVE_ON_TRANSFERRED`); only `current_holder` advances.
 *
 *       Driver-only. Body MUST be empty.
 *
 *       Eligibility:
 *       - `current_status` is `in_transit` or `out_for_delivery`;
 *       - `current_holder.holder_type === 'driver'`;
 *       - `current_holder.user_id !== authenticated user`;
 *       - active account === `shipment.current_account_id`;
 *       - authenticated actor has an active driver role on the
 *         controlling account.
 *
 *       Does NOT mutate `route_chain`. Does NOT change
 *       `current_account_id` (driver to_holder is non-account, so
 *       projection's `applyAccountResponsibility` is a no-op). Does
 *       NOT execute the post-custody follow-up action; the scanner
 *       rescans to resolve the next step.
 *
 *       Active-run rule: take_custody does NOT require an active
 *       delivery run. After custody substitution, Confirm Delivery
 *       still requires the new holder to have an active, non-expired
 *       delivery run.
 *
 *       This action surfaces only via the scanner-result endpoint
 *       (mobile preflight). It is intentionally NOT exposed as a
 *       broad portal/detail `next_action`.
 *     tags: [Shipments]
 *     security:
 *       - bearerAuth: []
 *     requestBody:
 *       required: false
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             additionalProperties: false
 *             example: {}
 */
router.post(
  '/:id/actions/take-custody',
  authMiddleware,
  requireAccountContext,
  requireAccountRoles(['driver']),
  takeCustodyActionValidation,
  validateRequest,
  shipmentsController.performTakeCustodyAction,
);

/**
 * @swagger
 * /shipments/{id}/actions/origin-last-mile-handoff:
 *   post:
 *     summary: Slice 5 — origin-account driver reclaims final-mile custody from a non-origin current controller
 *     description: |
 *       Records a `transferred` event whose `from_holder` is the
 *       previous custodian (account / location / partner / driver)
 *       and `to_holder` is the authenticated origin driver. Status
 *       is preserved (`in_transit` → `in_transit`,
 *       `out_for_delivery` → `out_for_delivery`).
 *
 *       Driver-only. Body MUST be empty.
 *
 *       Eligibility:
 *       - `delivery_type === 'to_address'`;
 *       - `current_status` is `in_transit` or `out_for_delivery`;
 *       - active account context === `shipment.origin_account_id`;
 *       - authenticated actor has an active driver role on
 *         `shipment.origin_account_id`;
 *       - `current_account_id` !== `origin_account_id` (cross-account
 *         reclaim only — same-account driver-to-driver belongs to
 *         `take_custody`);
 *       - current holder is NOT the same authenticated origin driver
 *         (no-op guard);
 *       - no pending downstream account hop;
 *       - the previous controller's hop, if active, has
 *         `received_at` set (the audit-approved safe v1 reclaim
 *         shape — cancel-with-reason / supersede / revoke-standing
 *         are deferred).
 *
 *       Effects:
 *       - `current_account_id` snaps back to `origin_account_id`
 *         atomically with the event append (via the service's
 *         `afterProjectionWrite` hook);
 *       - if the previous controller has an `active+received_at`
 *         hop, that hop is `completed` (`received_at` preserved for
 *         audit). All other route_chain hops are untouched.
 *
 *       This action surfaces only via the scanner-result endpoint
 *       (mobile preflight). It is intentionally NOT exposed as a
 *       broad portal/detail `next_action`.
 *     tags: [Shipments]
 *     security:
 *       - bearerAuth: []
 *     requestBody:
 *       required: false
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             additionalProperties: false
 *             example: {}
 */
router.post(
  '/:id/actions/origin-last-mile-handoff',
  authMiddleware,
  requireAccountContext,
  requireAccountRoles(['driver']),
  originLastMileHandoffActionValidation,
  validateRequest,
  shipmentsController.performOriginLastMileHandoffAction,
);

/**
 * @swagger
 * /shipments/actions/start-delivery-run:
 *   post:
 *     summary: Slice 2 — driver starts a delivery run and fans out out_for_delivery to held shipments
 *     description: |
 *       Route-level driver action. Creates (or reuses) the active
 *       delivery run for the (active account, authenticated driver)
 *       pair, then records an `out_for_delivery` event for every
 *       eligible held shipment.
 *
 *       This endpoint has NO shipment id — the run scopes to the
 *       authenticated driver and the active account. Scanning a single
 *       shipment must NOT start a run.
 *
 *       Driver-only. Body MUST be empty.
 *
 *       Eligibility for a held shipment to move to `out_for_delivery`:
 *       - `current_status === 'in_transit'`;
 *       - `current_holder.holder_type === 'driver'`;
 *       - `current_holder.user_id === authenticated user`;
 *       - `current_account_id === active account`;
 *       - `delivery_type === 'to_address'`;
 *       - no pending downstream account hop;
 *       - no partner-handoff shape;
 *       - no planned location-dropoff (`collection_location_id` unset);
 *       - not in collection-location collection state.
 *
 *       Ineligible held shipments are returned in the `results` array
 *       with `status: 'skipped'` and a typed `reason`. One skipped
 *       shipment does NOT prevent the run from starting or other
 *       eligible shipments from advancing.
 *
 *       This action does NOT mutate `route_chain`, does NOT close /
 *       cancel / supersede route hops, and does NOT add a new event
 *       type. The recorded event is the existing `out_for_delivery`.
 *
 *       Confirm Delivery now requires an active, non-expired run for
 *       the same (account, driver) pair — see
 *       `POST /shipments/{id}/actions/confirm-delivery`.
 *     tags: [Shipments]
 *     security:
 *       - bearerAuth: []
 *     requestBody:
 *       required: false
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             additionalProperties: false
 *             example: {}
 */
router.post(
  '/actions/start-delivery-run',
  authMiddleware,
  requireAccountContext,
  requireAccountRoles(['driver']),
  startDeliveryRunActionValidation,
  validateRequest,
  shipmentsController.performStartDeliveryRunAction,
);

/**
 * @swagger
 * /shipments/{id}/actions/transfer-to-location:
 *   post:
 *     summary: Own-location custody action — execute the shipment's predetermined location transfer
 *     description: |
 *       Records a `transferred` event whose `to_holder` is
 *       `{ holder_type: 'location', location_id }`. The receiving
 *       location is **derived server-side** from
 *       `shipment.collection_location_id` — clients never select a
 *       location at action time. Changing the planned location is a
 *       separate reroute / edit-location workflow.
 *
 *       Request body MUST be empty (`{}`). Any field
 *       (`location_id`, `from_location_id`, `account_id`,
 *       `driver_user_id`, `notes`, `proof_url`, etc.) is rejected
 *       with `validation.shipment_action_field_not_allowed`.
 *
 *       Eligibility:
 *       - Shipment exists and active account has standing.
 *       - Active account === current_account_id.
 *       - `current_status === 'in_transit'`.
 *       - Shipment carries a predetermined `collection_location_id`
 *         (shipments without one are NOT eligible — the action
 *         requires a planned target).
 *       - `current_holder.holder_type` is NOT already `'location'`
 *         (post-transfer repeat-loop guard).
 *       - `current_holder.holder_type` is NOT `'partner'`
 *         (post-partner-handoff is out of network).
 *       - No pending downstream account hop (account handoff would win).
 *       - Regular partner handoff (`transfer_to_partner`) is NOT eligible.
 *       - The derived location exists, is active, and belongs to the
 *         active account (server-resolved via locationsRepository —
 *         no client-supplied account ownership is trusted).
 *
 *       Authority:
 *       - Admin / operations / driver — body must be empty.
 *       - Driver must be the current holder
 *         (`shipment.current_holder.user_id === req.user.user_id`)
 *         AND have an active driver role on the controlling account.
 *
 *       Confirmation rule (action-local — global `/events` derivation
 *       unchanged):
 *       - Driver actor → reported.
 *       - Admin/ops with `activeMembership.default_location_id ===
 *         <derived collection_location_id>` → confirmed.
 *       - Admin/ops with no/different default location → reported.
 *
 *       Projection rules:
 *       - For `delivery_type === 'collection_location'` shipments where
 *         the to_holder location matches the predetermined
 *         `collection_location_id`, projection moves `current_status` to
 *         `'ready_for_collection'` so admin/ops surface
 *         `confirm_collection` next.
 *       - `current_holder` is set to
 *         `{ holder_type: 'location', location_id: <derived> }`.
 *       - `current_account_id` is NOT moved (location holder is
 *         non-account).
 *       - `route_chain` is NOT touched.
 *
 *       This is a normal in-network action; it is NOT an alias /
 *       wrapper / reuse of `report_delivered` / `report_handover` /
 *       `transfer_to_account` / `transfer_to_partner` /
 *       `dispatch_to_driver` / `confirm_delivery` /
 *       `confirm_collection`, and the operator-only
 *       `POST /shipments/{id}/events` route is NOT widened.
 *     tags: [Shipments]
 *     security:
 *       - bearerAuth: []
 *     requestBody:
 *       required: false
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             additionalProperties: false
 *             example: {}
 */
router.post(
  '/:id/actions/transfer-to-location',
  authMiddleware,
  requireAccountContext,
  requireAccountRoles(['admin', 'operations', 'driver']),
  transferToLocationActionValidation,
  validateRequest,
  shipmentsController.performTransferToLocationAction,
);

/**
 * @swagger
 * /shipments/{id}/actions/confirm-delivery:
 *   post:
 *     summary: Slice 1 own-network terminal action — current controller closes its own to-address shipment from out_for_delivery → delivered
 *     description: |
 *       Records a `delivered` event whose `to_holder` is `{ holder_type:
 *       'recipient' }`. Confirmation derivation produces `'reported'`
 *       (Phase 2A delivered rule — recipient has no auth/proof in the
 *       current model). Projection still advances to
 *       `current_status='delivered'` and `current_holder=recipient`.
 *
 *       Eligibility:
 *       - Shipment exists and active account has standing.
 *       - Active account === current_account_id.
 *       - `current_status === 'out_for_delivery'`.
 *       - `delivery_type === 'to_address'`.
 *
 *       Authority:
 *       - Admin / operations: empty body.
 *       - Driver: empty body AND driver must be the current holder
 *         (`shipment.current_holder.user_id === req.user.user_id`). A
 *         driver who is not the current holder cannot close someone
 *         else's delivery.
 *
 *       Strict non-mutation rules:
 *       - `route_chain` is NOT touched.
 *       - `current_account_id` is NOT moved (recipient holder is
 *         non-account).
 *
 *       This is a normal in-network action; it is NOT an alias / wrapper /
 *       reuse of `report_delivered` / `report_handover`, and the
 *       operator-only `POST /shipments/{id}/events` route is NOT widened.
 *     tags: [Shipments]
 *     security:
 *       - bearerAuth: []
 */
router.post(
  '/:id/actions/confirm-delivery',
  authMiddleware,
  requireAccountContext,
  requireAccountRoles(['admin', 'operations', 'driver']),
  accountCustodyActionValidation,
  validateRequest,
  shipmentsController.performConfirmDeliveryAction,
);

/**
 * @swagger
 * /shipments/{id}/actions/confirm-collection:
 *   post:
 *     summary: Own-network terminal action — current controller closes its own collection-location shipment from ready_for_collection → delivered
 *     description: |
 *       Records a `delivered` event whose `to_holder` is `{ holder_type:
 *       'recipient' }`. Confirmation derivation produces `'reported'`
 *       (Phase 2A delivered rule — recipient has no auth/proof in the
 *       current model). Projection still advances to
 *       `current_status='delivered'` and `current_holder=recipient`.
 *
 *       Eligibility:
 *       - Shipment exists and active account has standing.
 *       - Active account === current_account_id.
 *       - `current_status === 'ready_for_collection'`.
 *       - `delivery_type === 'collection_location'`.
 *       - No pending downstream account hop.
 *
 *       Authority:
 *       - Admin / operations only. Drivers cannot perform
 *         confirm_collection in this slice — driver collection
 *         confirmation is deferred. The route gate enforces this; the
 *         orchestrator re-checks for defense in depth.
 *
 *       Defense-in-depth location ownership:
 *       - When `collection_location_id` is set, the location must belong to
 *         the active account and be active.
 *       - When `current_holder` is a location holder, the holder
 *         location must also belong to the active account.
 *       - The body is empty for both admin and operations actors;
 *         clients cannot supply a location id.
 *
 *       Strict non-mutation rules:
 *       - `route_chain` is NOT touched.
 *       - `current_account_id` is NOT moved (recipient holder is
 *         non-account).
 *
 *       This is a normal in-network action; it is NOT an alias / wrapper /
 *       reuse of `report_delivered` / `report_handover` / `confirm_delivery`,
 *       and the operator-only `POST /shipments/{id}/events` route is NOT
 *       widened.
 *     tags: [Shipments]
 *     security:
 *       - bearerAuth: []
 */
router.post(
  '/:id/actions/confirm-collection',
  authMiddleware,
  requireAccountContext,
  requireAccountRoles(['admin', 'operations']),
  accountCustodyActionValidation,
  validateRequest,
  shipmentsController.performConfirmCollectionAction,
);

/**
 * @swagger
 * /shipments/by-tracking/{tracking_id}/scanner-result:
 *   get:
 *     summary: Scanner-result envelope for a tracking ID
 *     description: Returns either an action envelope (when the active account can perform a custody action on the shipment) or a shipment_view envelope (read-only Shipment View). Account-scoped. Requires authenticated user with active account context whose role is admin, operations, or driver.
 *     tags: [Shipments]
 *     security:
 *       - bearerAuth: []
 */
router.get(
  '/by-tracking/:tracking_id/scanner-result',
  authMiddleware,
  requireAccountContext,
  requireAccountRoles(['admin', 'operations', 'driver']),
  getShipmentByTrackingValidation,
  validateRequest,
  shipmentsController.getShipmentScannerResultByTrackingId,
);

/**
 * @swagger
 * /shipments/by-tracking/{tracking_id}:
 *   get:
 *     summary: Get shipment by tracking ID (read-only Shipment View)
 *     description: Account-scoped read of the Shipment View for a tracking id. Requires authenticated user with active account context whose role is admin, operations, or driver. Visibility is enforced post-load against owner / fulfillment / operator / current_holder account ids.
 *     tags: [Shipments]
 *     security:
 *       - bearerAuth: []
 */
router.get(
  '/by-tracking/:tracking_id',
  authMiddleware,
  requireAccountContext,
  requireAccountRoles(['admin', 'operations', 'driver']),
  getShipmentByTrackingValidation,
  validateRequest,
  shipmentsController.getShipmentByTrackingId,
);

/**
 * @swagger
 * /shipments/{id}/view:
 *   get:
 *     summary: Account-scoped read-only Shipment Detail view (portal product page)
 *     description: |
 *       Account-standing-scoped detail envelope. Allowed roles match the
 *       sibling /by-tracking/:tracking_id endpoint (admin / operations /
 *       driver) so an eligible driver can see the detail page that backs
 *       their `Confirm Pickup` next_action. The strict-standing check
 *       inside the controller (origin / current / non-cancelled route-chain hop) is the
 *       data gate — without standing, every caller including drivers
 *       receives a 404 with no detail payload. current_holder.account_id
 *       is intentionally NOT a visibility source, and the
 *       network+request_pickup broad-read exception used by the public
 *       tracking endpoint does NOT apply here. The list endpoint keeps
 *       its `shipments.view` capability gate so drivers cannot enumerate
 *       shipments.
 *     tags: [Shipments]
 *     security:
 *       - bearerAuth: []
 */
router.get(
  '/:id/view',
  authMiddleware,
  requireAccountContext,
  requireAccountRoles(['admin', 'operations', 'driver']),
  getShipmentByIdValidation,
  validateRequest,
  shipmentsController.getShipmentDetailView,
);

/**
 * @swagger
 * /shipments/driver-workspace:
 *   get:
 *     summary: Driver workspace read model
 *     description: |
 *       Backend-owned mobile Track screen read model. Returns the active
 *       delivery_run state plus the authenticated driver's currently held
 *       shipments, pre-bucketed into `in_custody` (no active run) and
 *       `on_route` (active run). Read-only — never lazy-ends an expired
 *       run, never records events, never mutates route_chain. Driver role
 *       only; admin / operations are 403. Custody scope is the active
 *       account on req.account — multi-account drivers do not see
 *       cross-account shipments in a single request. Must be registered
 *       before `/:id` so the literal path is not captured as an id.
 *     tags: [Shipments]
 *     security:
 *       - bearerAuth: []
 */
router.get(
  '/driver-workspace',
  authMiddleware,
  requireAccountContext,
  requireAccountRoles(['driver']),
  shipmentsController.getDriverWorkspace,
);

/**
 * @swagger
 * /shipments/workspace/logistics:
 *   get:
 *     summary: Logistics workspace read model
 *     description: |
 *       Backend-owned, read-only derived view for a logistics account's
 *       operational shipments. Returns a stable bucket/count envelope
 *       (`incoming`, `at_facility`, `on_route`, `last_mile`,
 *       `completed`). Visibility is the same standing boundary as the
 *       shipments list: origin account, current controlling account, or
 *       a non-cancelled account route_chain hop —
 *       `current_holder.account_id` alone is not standing. Client input
 *       cannot widen account scope. Logistics accounts only; admin /
 *       operations role with the `shipments.view` capability; drivers,
 *       customer accounts, and operator accounts are 403. Must be
 *       registered before `/:id` so the literal path is not captured as
 *       an id.
 *     tags: [Shipments]
 *     security:
 *       - bearerAuth: []
 */
router.get(
  '/workspace/logistics',
  authMiddleware,
  requireAccountContext,
  requireAccountTypes(['logistics']),
  requireCapability('shipments.view'),
  requireAccountRoles(['admin', 'operations']),
  shipmentsController.getLogisticsWorkspace,
);

/**
 * @swagger
 * /shipments/workspace/customer:
 *   get:
 *     summary: Customer workspace read model
 *     description: |
 *       Backend-owned, read-only derived view for a customer account's
 *       shipments. Returns the four stage buckets (`awaiting_pickup`,
 *       `in_transit`, `out_for_delivery`, `delivered`) as faceted counts,
 *       a paginated active-bucket page of rows, mode (`all`/`private`/
 *       `network`) filtering, and search (`q`) over tracking, recipient
 *       name/company, and reference number. Visibility is the same
 *       standing boundary as the shipments list; client input cannot
 *       widen account scope. Customer accounts only; admin / operations
 *       role with the `shipments.view` capability; drivers, logistics,
 *       and operator accounts are 403. Must be registered before `/:id`
 *       so the literal path is not captured as an id.
 *     tags: [Shipments]
 *     security:
 *       - bearerAuth: []
 */
router.get(
  '/workspace/customer',
  authMiddleware,
  requireAccountContext,
  requireAccountTypes(['customer']),
  requireCapability('shipments.view'),
  requireAccountRoles(['admin', 'operations']),
  getCustomerWorkspaceValidation,
  validateRequest,
  shipmentsController.getCustomerWorkspace,
);

/**
 * @swagger
 * /shipments/{id}:
 *   get:
 *     summary: Get shipment by internal ID with packages
 *     tags: [Shipments]
 *     security:
 *       - bearerAuth: []
 */
router.get(
  '/:id',
  authMiddleware,
  require('../../middleware/requireOperatorAdmin'),
  getShipmentByIdValidation,
  validateRequest,
  shipmentsController.getShipmentById,
);

/**
 * @swagger
 * /shipments:
 *   get:
 *     summary: List shipments (summary view)
 *     tags: [Shipments]
 *     security:
 *       - bearerAuth: []
 */
router.get(
  '/',
  authMiddleware,
  requireAccountContext,
  requireCapability('shipments.view'),
  listShipmentsValidation,
  validateRequest,
  shipmentsController.listShipments,
);

module.exports = router;
