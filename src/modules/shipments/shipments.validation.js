const { body, param, query } = require('express-validator');
const { messageKeys } = require('../../config/messageKeys');
const { normalizePhoneNumber, isValidPhoneNumber } = require('../../utils/phone');
const {
    SHIPMENT_STATUSES,
    HOLDER_TYPES,
    SHIPMENT_ROUTE_CHAIN_HOP_STATUSES,
    SHIPMENT_ROUTE_CHAIN_MAX_HOPS,
} = require('./shipment_lifecycle.constants');

// Hex-id shape check used by route_chain hop validation. Mirrors
// express-validator's isMongoId() rule without re-parsing through ObjectId.
const MONGO_ID_RE = /^[a-fA-F0-9]{24}$/;
function isMongoIdString(value) {
    return typeof value === 'string' && MONGO_ID_RE.test(value);
}

const ROUTE_CHAIN_HOP_FIELDS = new Set(['index', 'account_id', 'status']);
const ROUTE_CHAIN_FIELDS = new Set(['hops']);

// Projection vocabulary (current_status, current_holder_type) is shared with
// the model. Lifecycle action endpoints (and their payload vocabulary —
// confirmation_method, override_reason, to_holder_type, proof_ref) were
// removed in v3 Phase 1; v3 event commands will introduce their own payload
// validators in a later phase.
const DELIVERY_TYPES = ['pickup_location', 'to_address'];
const HANDOVER_METHODS = ['request_pickup', 'drop_off'];
const FULFILLMENT_TYPES = ['network', 'private'];
const ASSIGNMENT_TYPES = ['pickup', 'linehaul', 'delivery', 'return'];

// Forbidden top-level create fields. Includes server-managed projection
// fields and retired account/routing fields. Real account-backed routing
// goes through `route_chain`; local/off-platform routing goes through
// top-level `partner_id`. `planned_account_id` is the retired routing field
// and is forbidden — clients must not send it.
// Top-level `sender_contact_id` / `recipient_contact_id` are also forbidden —
// contact_id now lives nested under sender/recipient.
const FORBIDDEN_CREATE_FIELDS = [
    'current_status',
    'current_holder',
    'active_assignment',
    'status_reason_code',
    'last_event_at',
    'last_transfer_at',
    'tracking_id',
    'created_at',
    'updated_at',
    'created_by',
    'owner_account_id',
    'operator_account_id',
    'fulfillment_account_id',
    'planned_account_id',
    'sender_contact_id',
    'recipient_contact_id',
];
const LEGACY_CREATE_FIELDS = ['logistics_account_id', 'branch_location_id', 'status'];
const ASSIGNMENT_FIELDS = ['driver_user_id', 'assignment_type'];

// Sender/recipient person snapshots may carry only these fields. Operational
// references (account_id, location_id, partner_id) and any branch / role
// fields are rejected — sender/recipient are PEOPLE, not accounts/locations.
const PERSON_SNAPSHOT_FIELDS = new Set([
    'name',
    'phone',
    'contact_id',
    'company_name',
    'external_id',
]);

function normalizeAndValidatePhone(value) {
    const normalized = normalizePhoneNumber(value);
    return normalized && isValidPhoneNumber(normalized) ? normalized : null;
}

const createShipmentValidation = [
    body().custom((value) => {
        if (!value || typeof value !== 'object' || Array.isArray(value)) {
            throw new Error('validation.shipment_payload_invalid');
        }

        const forbidden = FORBIDDEN_CREATE_FIELDS.filter((field) => Object.prototype.hasOwnProperty.call(value, field));
        const legacy = LEGACY_CREATE_FIELDS.filter((field) => Object.prototype.hasOwnProperty.call(value, field));

        if (forbidden.length > 0) {
            throw new Error('validation.shipment_forbidden_field');
        }

        if (legacy.length > 0) {
            throw new Error(messageKeys.validation.shipmentLegacyLifecycleUnsupported);
        }

        return true;
    }),

    // Slice 2 of the customer-create plan: sender is account-type-aware.
    //   * non-customer (logistics, operator) → required, with the existing
    //     name/phone subfield validation. Mirrors pre-Slice 2 behavior.
    //   * customer → forbidden. The backend derives sender from the active
    //     account origin location (see resolveCustomerOriginLocationContext);
    //     a portal-supplied sender would otherwise be spoofable. The forbid
    //     check fires below in the unconditional sender custom validator so
    //     the rejection is surfaced even when the parent isObject() chain
    //     is gated off.
    body('sender')
        .if((value, { req }) => String(req.account?.account_type || '') !== 'customer')
        .isObject().withMessage('validation.sender_required'),
    body('sender').custom((value, { req }) => {
        const isCustomer = String(req.account?.account_type || '') === 'customer';
        if (isCustomer) {
            // Slice 2 review fix (P2): reject ANY presence of `sender` on
            // a customer request — including `sender: null`. The backend
            // derives sender from the active account origin location;
            // "key absent" is the only acceptable shape. Distinguishing
            // "absent" from "present-with-null" requires checking the raw
            // request body since express-validator's `value` collapses
            // both to `undefined` for the custom validator.
            if (Object.prototype.hasOwnProperty.call(req.body || {}, 'sender')) {
                throw new Error(messageKeys.validation.shipmentSenderForbiddenForAccountOrigin);
            }
            return true;
        }
        if (!value || typeof value !== 'object') return true;
        const extras = Object.keys(value).filter((key) => !PERSON_SNAPSHOT_FIELDS.has(key));
        if (extras.length > 0) {
            throw new Error(messageKeys.validation.shipmentSenderForbiddenField);
        }
        return true;
    }),
    body('sender.name')
        .if((value, { req }) => String(req.account?.account_type || '') !== 'customer')
        .trim().notEmpty().withMessage('validation.sender_name_required'),
    body('sender.phone')
        .if((value, { req }) => String(req.account?.account_type || '') !== 'customer')
        .trim()
        .notEmpty()
        .withMessage('validation.sender_phone_required')
        .bail()
        .customSanitizer((value) => normalizeAndValidatePhone(value) || value)
        .custom((value) => Boolean(normalizeAndValidatePhone(value)))
        .withMessage(messageKeys.validation.phoneNumberInvalid),
    body('sender.contact_id')
        .optional({ nullable: true })
        .isMongoId()
        .withMessage(messageKeys.validation.shipmentSenderContactIdInvalid),
    body('sender.company_name').optional({ nullable: true }).isString().trim(),
    body('sender.external_id')
        .optional({ nullable: true })
        .isString()
        .withMessage(messageKeys.validation.shipmentSenderExternalIdInvalid)
        .bail()
        .trim()
        .notEmpty()
        .withMessage(messageKeys.validation.shipmentSenderExternalIdInvalid),

    body('recipient').isObject().withMessage('validation.recipient_required'),
    body('recipient').custom((value) => {
        if (!value || typeof value !== 'object') return true;
        const extras = Object.keys(value).filter((key) => !PERSON_SNAPSHOT_FIELDS.has(key));
        if (extras.length > 0) {
            throw new Error(messageKeys.validation.shipmentRecipientForbiddenField);
        }
        return true;
    }),
    body('recipient.name').trim().notEmpty().withMessage('validation.recipient_name_required'),
    body('recipient.phone')
        .trim()
        .notEmpty()
        .withMessage('validation.recipient_phone_required')
        .bail()
        .customSanitizer((value) => normalizeAndValidatePhone(value) || value)
        .custom((value) => Boolean(normalizeAndValidatePhone(value)))
        .withMessage(messageKeys.validation.phoneNumberInvalid),
    body('recipient.contact_id')
        .optional({ nullable: true })
        .isMongoId()
        .withMessage(messageKeys.validation.shipmentRecipientContactIdInvalid),
    body('recipient.company_name').optional({ nullable: true }).isString().trim(),
    body('recipient.external_id')
        .optional({ nullable: true })
        .isString()
        .withMessage(messageKeys.validation.shipmentRecipientExternalIdInvalid)
        .bail()
        .trim()
        .notEmpty()
        .withMessage(messageKeys.validation.shipmentRecipientExternalIdInvalid),

    // `from_city_id` is optional at the validator boundary so the
    // service can derive it from the active member's default location.
    // When the client supplies it, it must still be a valid MongoId —
    // empty string is rejected (no `checkFalsy`), matching the same
    // shape rule used for `default_location_id` on member create/edit.
    body('from_city_id')
        .optional({ nullable: true })
        .isMongoId()
        .withMessage('validation.from_city_id_invalid'),
    body('to_city_id').isMongoId().withMessage('validation.to_city_id_invalid'),

    // delivery_type is required for ALL shipments (customer + logistics).
    // Explicit existence check first so a missing value surfaces as
    // delivery_type_invalid before the enum check runs.
    body('delivery_type')
        .exists({ values: 'falsy' }).withMessage('validation.delivery_type_invalid')
        .bail()
        .isIn(DELIVERY_TYPES).withMessage('validation.delivery_type_invalid'),
    // handover_method is customer-facing intake behavior for customer
    // network handoff only. Private-fleet customer shipments do not hand
    // the parcel to another carrier, and logistics-created shipments must
    // not be forced to send a fake `request_pickup` / `drop_off`; the
    // service layer normalizes non-applicable values to null.
    body('handover_method')
        .if((value, { req }) => (
            String(req.account?.account_type || '') === 'customer'
            && String(req.body?.fulfillment_type || '') !== 'private'
        ))
        .exists({ values: 'falsy' }).withMessage(messageKeys.validation.shipmentHandoverMethodInvalid)
        .bail()
        .isIn(HANDOVER_METHODS).withMessage(messageKeys.validation.shipmentHandoverMethodInvalid),
    body('fulfillment_type').optional().isIn(FULFILLMENT_TYPES).withMessage(messageKeys.validation.shipmentFulfillmentTypeInvalid),
    // V3 account responsibility fields. The service constrains
    // origin_account_id to the active account context (e.g. logistics admin
    // payloads pass their own account id; customer flows derive it from
    // auth context). current_account_id may appear in payload where the
    // active account context permits.
    body('origin_account_id').optional().isMongoId().withMessage(messageKeys.validation.accountIdInvalid),
    body('current_account_id').optional().isMongoId().withMessage(messageKeys.validation.accountIdInvalid),

    // route_chain: bounded ordered chain of real Shanoo logistics accounts
    // participating in account-backed routing. Optional at create time;
    // when provided, must be a well-formed object with a hops array bounded
    // by SHIPMENT_ROUTE_CHAIN_MAX_HOPS. v1 rule: hop.index === array
    // position (ordered + contiguous from 0). At most one active hop.
    body('route_chain')
        .optional({ nullable: true })
        .custom((value) => {
            if (value === null) return true;
            if (typeof value !== 'object' || Array.isArray(value)) {
                throw new Error(messageKeys.validation.shipmentRouteChainInvalid);
            }
            const extras = Object.keys(value).filter((key) => !ROUTE_CHAIN_FIELDS.has(key));
            if (extras.length > 0) {
                throw new Error(messageKeys.validation.shipmentRouteChainInvalid);
            }
            // When route_chain is supplied, hops must be present AND be an
            // array. {} / { hops: null } / { hops: <non-array> } are all
            // rejected — callers that don't want any hops must send either
            // route_chain: null or route_chain: { hops: [] }.
            const hops = value.hops;
            if (!Array.isArray(hops)) {
                throw new Error(messageKeys.validation.shipmentRouteChainInvalid);
            }
            if (hops.length > SHIPMENT_ROUTE_CHAIN_MAX_HOPS) {
                throw new Error(messageKeys.validation.shipmentRouteChainTooManyHops);
            }
            const seenIndexes = new Set();
            let activeCount = 0;
            for (let i = 0; i < hops.length; i += 1) {
                const hop = hops[i];
                if (!hop || typeof hop !== 'object' || Array.isArray(hop)) {
                    throw new Error(messageKeys.validation.shipmentRouteChainInvalid);
                }
                const hopExtras = Object.keys(hop).filter((key) => !ROUTE_CHAIN_HOP_FIELDS.has(key));
                if (hopExtras.length > 0) {
                    throw new Error(messageKeys.validation.shipmentRouteChainInvalid);
                }
                if (typeof hop.index !== 'number' || !Number.isInteger(hop.index) || hop.index < 0) {
                    throw new Error(messageKeys.validation.shipmentRouteChainHopIndexInvalid);
                }
                if (seenIndexes.has(hop.index)) {
                    throw new Error(messageKeys.validation.shipmentRouteChainHopIndexInvalid);
                }
                seenIndexes.add(hop.index);
                // v1 ordered + contiguous rule: hop.index must equal its
                // array position. Catches both out-of-order and gapped
                // indexes alongside the duplicate/non-negative-integer
                // checks above.
                if (hop.index !== i) {
                    throw new Error(messageKeys.validation.shipmentRouteChainHopIndexInvalid);
                }
                if (!isMongoIdString(hop.account_id)) {
                    throw new Error(messageKeys.validation.shipmentRouteChainHopAccountInvalid);
                }
                if (!SHIPMENT_ROUTE_CHAIN_HOP_STATUSES.includes(hop.status)) {
                    throw new Error(messageKeys.validation.shipmentRouteChainStatusInvalid);
                }
                if (hop.status === 'active') activeCount += 1;
                if (activeCount > 1) {
                    throw new Error(messageKeys.validation.shipmentRouteChainActiveSingletonViolation);
                }
            }
            return true;
        }),

    // partner_id: top-level local/off-platform partner reference. Grants
    // NO account standing or current-control. Optional. Service-layer
    // validates ownership and the linked-account/route_chain coexistence
    // semantics.
    body('partner_id')
        .optional({ nullable: true })
        .custom((value) => {
            if (value === null) return true;
            if (!isMongoIdString(value)) {
                throw new Error(messageKeys.validation.shipmentRoutingPartnerInvalid);
            }
            return true;
        }),

    // pickup_location_id is a concrete optional location/branch reference.
    // The route layer only checks shape — no longer required just because
    // delivery_type === 'pickup_location'. Real-account location rules
    // (zero/one/multiple locations in destination city) live in the
    // service layer. Local/off-platform partner pickup is allowed with
    // pickup_location_id = null.
    body('pickup_location_id')
        .optional({ nullable: true })
        .isMongoId()
        .withMessage(messageKeys.validation.locationIdInvalid),

    body('area')
        .if(body('delivery_type').equals('to_address'))
        .trim()
        .notEmpty()
        .withMessage('validation.area_required_for_delivery'),

    body('address').optional().isString(),

    body('package_type_id').isMongoId().withMessage(messageKeys.validation.packageTypeIdInvalid),
    body('package_count').isInt({ min: 1 }).withMessage('validation.package_count_invalid'),

    body('is_cod').isBoolean().withMessage('validation.is_cod_invalid'),
    body('cod_amount').custom((value, { req }) => {
        const isCod = req.body.is_cod;

        if (isCod === true) {
            return Number(value) > 0;
        }

        if (isCod === false) {
            return value === undefined || value === null || Number(value) === 0;
        }

        return true;
    }).withMessage(messageKeys.validation.shipmentCodAmountInvalid),

    body('unit_price').optional().isFloat({ min: 0 }).withMessage('validation.unit_price_invalid'),
    body('total_amount').optional().isFloat({ min: 0 }).withMessage('validation.total_amount_invalid'),
    body('reference_number').optional().isString(),
];

const getShipmentByIdValidation = [
    param('id').isMongoId().withMessage('validation.shipment_id_invalid'),
];

const getShipmentByTrackingValidation = [
    param('tracking_id').matches(/^\d{12}$/).withMessage('validation.shipment_tracking_id_invalid'),
];

const assignShipmentValidation = [
    param('id').isMongoId().withMessage('validation.shipment_id_invalid'),
    body().custom((value) => {
        if (!value || typeof value !== 'object' || Array.isArray(value)) {
            throw new Error(messageKeys.validation.shipmentAssignmentPayloadInvalid);
        }

        const extraFields = Object.keys(value).filter((field) => !ASSIGNMENT_FIELDS.includes(field));

        if (extraFields.length > 0) {
            throw new Error(messageKeys.validation.shipmentAssignmentFieldNotAllowed);
        }

        return true;
    }),
    body('driver_user_id')
        .notEmpty()
        .withMessage(messageKeys.validation.shipmentAssignmentDriverUserIdRequired)
        .bail()
        .isMongoId()
        .withMessage(messageKeys.validation.shipmentAssignmentDriverUserIdInvalid),
    body('assignment_type')
        .notEmpty()
        .withMessage(messageKeys.validation.shipmentAssignmentTypeRequired)
        .bail()
        .isIn(ASSIGNMENT_TYPES)
        .withMessage(messageKeys.validation.shipmentAssignmentTypeInvalid),
];

const listShipmentsValidation = [
    // Accepts a single status or a comma-separated list of statuses (e.g.
    // `created,awaiting_pickup`). Comma form is used by the portal lifecycle
    // tabs that bucket multiple backend statuses under one product label.
    query('current_status')
        .optional()
        .isString()
        .custom((value) => {
            const parts = String(value).split(',').map((entry) => entry.trim()).filter(Boolean);
            if (parts.length === 0) {
                return false;
            }
            return parts.every((entry) => SHIPMENT_STATUSES.includes(entry));
        })
        .withMessage(messageKeys.validation.shipmentCurrentStatusInvalid),
    query('tracking_id').optional().matches(/^\d{12}$/).withMessage('validation.shipment_tracking_id_invalid'),
    query('fulfillment_type').optional().isIn(FULFILLMENT_TYPES).withMessage(messageKeys.validation.shipmentFulfillmentTypeInvalid),
    query('origin_account_id').optional().isMongoId().withMessage(messageKeys.validation.accountIdInvalid),
    query('current_account_id').optional().isMongoId().withMessage(messageKeys.validation.accountIdInvalid),
    query('current_holder_type').optional().isIn(HOLDER_TYPES).withMessage(messageKeys.validation.shipmentCurrentHolderInvalid),
    query('current_holder_account_id').optional().isMongoId().withMessage(messageKeys.validation.accountIdInvalid),
    query('current_holder_location_id').optional().isMongoId().withMessage(messageKeys.validation.locationIdInvalid),
    query('current_holder_user_id').optional().isMongoId().withMessage(messageKeys.validation.accountIdInvalid),
    query('from_city_id').optional().isMongoId().withMessage('validation.from_city_id_invalid'),
    query('to_city_id').optional().isMongoId().withMessage('validation.to_city_id_invalid'),
    query('has_active_assignment').optional().isBoolean().withMessage('validation.has_active_assignment_invalid'),
    query('status_reason_code').optional().isString().withMessage('validation.status_reason_code_invalid'),
    // Single combined search input. Backed by an OR over tracking_id,
    // sender.name, recipient.name, sender.phone and recipient.phone.
    query('q').optional().isString().isLength({ max: 100 }).withMessage('validation.search_query_invalid'),
    query('limit').optional().isInt({ min: 1, max: 100 }).withMessage('validation.limit_invalid'),
    query('page').optional().isInt({ min: 1 }).withMessage('validation.page_invalid'),
];

const generateLabelsValidation = [
    param('id').isMongoId().withMessage('validation.shipment_id_invalid'),
    body('regenerate').optional().isBoolean().withMessage('validation.regenerate_invalid'),
    // Accepted for explicit v1 rejection in controller/service; partial generation is not supported.
    body('package_indices').optional(),
];

const unassignShipmentValidation = [
    param('id').isMongoId().withMessage('validation.shipment_id_invalid'),
];

// POST /shipments/:id/actions/pickup. driver_user_id is optional at the
// shape level (drivers omit it, admin/operations supply it). The role-aware
// "required for admin/operations" check lives in the service so the same
// rule covers internal callers/tests; here we just validate the shape.
const pickupActionValidation = [
    param('id').isMongoId().withMessage('validation.shipment_id_invalid'),
    body('driver_user_id').optional().isMongoId().withMessage('validation.shipment_assignment_driver_invalid'),
];

// V1 account-custody actions. The receiver account is derived server-side
// from route_chain; clients cannot supply ANY body field. The empty-body
// rule lives here so a hostile body is rejected at the wire layer.
const accountCustodyActionValidation = [
    param('id').isMongoId().withMessage('validation.shipment_id_invalid'),
    body().custom((value) => {
        if (value === undefined || value === null) return true;
        if (typeof value !== 'object' || Array.isArray(value)) {
            throw new Error(messageKeys.validation.shipmentActionPayloadInvalid);
        }
        if (Object.keys(value).length > 0) {
            throw new Error(messageKeys.validation.shipmentActionFieldNotAllowed);
        }
        return true;
    }),
];

// POST /shipments/:id/actions/dispatch-to-driver. driver_user_id is
// optional at the shape level (drivers omit it; admin/operations supply
// it). Mirrors the pickup validator: the role-aware "required for
// admin/operations" / "must equal authenticated user for drivers"
// checks live in the service so internal callers/tests are covered too.
const dispatchToDriverActionValidation = [
    param('id').isMongoId().withMessage('validation.shipment_id_invalid'),
    body('driver_user_id').optional().isMongoId().withMessage(messageKeys.validation.shipmentDispatchDriverInvalid),
];

// POST /shipments/:id/actions/origin-last-mile-handoff. Slice 5 of
// the Delivery Run lifecycle correction. Driver-only action — body
// must be empty (the actor is always the authenticated origin
// driver; the previous holder is read from `shipment.current_holder`
// at submit time; the account snap is derived server-side from
// `shipment.origin_account_id`).
const originLastMileHandoffActionValidation = [
    param('id').isMongoId().withMessage('validation.shipment_id_invalid'),
    body().custom((value) => {
        if (value === undefined || value === null) return true;
        if (typeof value !== 'object' || Array.isArray(value)) {
            throw new Error(messageKeys.validation.shipmentActionPayloadInvalid);
        }
        if (Object.keys(value).length > 0) {
            throw new Error(messageKeys.validation.shipmentActionFieldNotAllowed);
        }
        return true;
    }),
];

// POST /shipments/:id/actions/take-over-delivery. Slice 4 of the
// Delivery Run lifecycle correction. Driver-only action — body must
// be empty (the actor is always the authenticated driver; the
// previous holder is read from `shipment.current_holder` at submit
// time).
const takeOverDeliveryActionValidation = [
    param('id').isMongoId().withMessage('validation.shipment_id_invalid'),
    body().custom((value) => {
        if (value === undefined || value === null) return true;
        if (typeof value !== 'object' || Array.isArray(value)) {
            throw new Error(messageKeys.validation.shipmentActionPayloadInvalid);
        }
        if (Object.keys(value).length > 0) {
            throw new Error(messageKeys.validation.shipmentActionFieldNotAllowed);
        }
        return true;
    }),
];

// POST /shipments/actions/start-delivery-run. Slice 2 of the Delivery
// Run lifecycle correction. Route-level driver action — there is no
// shipment id at the URL because the run scopes to (active account,
// authenticated driver). The body must be empty; the action takes no
// per-shipment selection (the backend lists eligible held shipments
// itself and skips ineligible ones with typed reasons).
const startDeliveryRunActionValidation = [
    body().custom((value) => {
        if (value === undefined || value === null) return true;
        if (typeof value !== 'object' || Array.isArray(value)) {
            throw new Error(messageKeys.validation.shipmentActionPayloadInvalid);
        }
        if (Object.keys(value).length > 0) {
            throw new Error(messageKeys.validation.shipmentActionFieldNotAllowed);
        }
        return true;
    }),
];

// POST /shipments/:id/actions/transfer-to-location. The action executes
// the shipment's predetermined location transfer; the receiving location
// is derived server-side (see `performTransferToLocationAction`). The
// body must be empty — clients cannot pick a location at action time.
// Reroute / edit-location is a separate workflow.
const transferToLocationActionValidation = [
    param('id').isMongoId().withMessage('validation.shipment_id_invalid'),
    body().custom((value) => {
        if (value === undefined || value === null) return true;
        if (typeof value !== 'object' || Array.isArray(value)) {
            throw new Error(messageKeys.validation.shipmentActionPayloadInvalid);
        }
        if (Object.keys(value).length > 0) {
            throw new Error(messageKeys.validation.shipmentActionFieldNotAllowed);
        }
        return true;
    }),
];

// ------------------------------------------------------------------
// V3 Phase 2A — POST /shipments/:id/events validation
// ------------------------------------------------------------------
//
// Phase 2A intentionally accepts a strict subset of the canonical v3
// vocabulary: only the four happy-path event types and only the two
// confirmation states that can enter operational truth. `corrects_event_id`
// must be absent or null (correction commands are deferred). Every other
// field on the body is rejected — Phase 2A is a thin command boundary, not
// a generic event recorder.

const PHASE_2A_EVENT_TYPES = Object.freeze([
    'picked_up',
    'transferred',
    'out_for_delivery',
    'delivered',
]);

const PHASE_2A_CONFIRMATION_STATES = Object.freeze([
    'reported',
    'confirmed',
]);

const SHIPMENT_EVENT_COMMAND_FIELDS = new Set([
    'event_type',
    'confirmation_state',
    'from_holder',
    'to_holder',
    'corrects_event_id',
]);

const HOLDER_SNAPSHOT_FIELDS = new Set([
    'holder_type',
    'account_id',
    'location_id',
    'partner_id',
    'contact_id',
    'user_id',
    'acquired_at',
]);

// V3 Phase 2A1 trust boundary: per-holder-type allowed reference id fields.
// Each holder type carries exactly the references it needs and nothing
// more. Cross-refs (e.g. account_id on a location holder) are rejected so
// a client cannot smuggle confirmation_state proof through fabricated
// holder ids — confirmation derivation in the service resolves location
// ownership server-side and never trusts client-supplied account_id on
// non-account holders.
//
//   account   → account_id  (+ optional contact_id)
//   driver    → user_id     (+ optional contact_id)
//   location  → location_id (+ optional contact_id)
//   partner   → partner_id  (+ optional contact_id)
//   sender    → contact_id only
//   recipient → contact_id only
const ALLOWED_HOLDER_REF_FIELDS_BY_TYPE = {
    account:   new Set(['account_id', 'contact_id']),
    driver:    new Set(['user_id', 'contact_id']),
    location:  new Set(['location_id', 'contact_id']),
    partner:   new Set(['partner_id', 'contact_id']),
    sender:    new Set(['contact_id']),
    recipient: new Set(['contact_id']),
};

const HOLDER_REF_FIELDS = new Set([
    'account_id',
    'location_id',
    'partner_id',
    'user_id',
    'contact_id',
]);

function validateHolderShape(holder, label) {
    if (!holder || typeof holder !== 'object' || Array.isArray(holder)) {
        throw new Error(`validation.shipment_event_${label}_required`);
    }

    const extras = Object.keys(holder).filter((key) => !HOLDER_SNAPSHOT_FIELDS.has(key));
    if (extras.length > 0) {
        throw new Error(`validation.shipment_event_${label}_unknown_field`);
    }

    const holder_type = holder.holder_type;
    if (typeof holder_type !== 'string' || !HOLDER_TYPES.includes(holder_type)) {
        throw new Error(`validation.shipment_event_${label}_holder_type_invalid`);
    }

    if (holder_type === 'account' && !holder.account_id) {
        throw new Error(`validation.shipment_event_${label}_account_id_required`);
    }
    if (holder_type === 'driver' && !holder.user_id) {
        throw new Error(`validation.shipment_event_${label}_user_id_required`);
    }
    if (holder_type === 'location' && !holder.location_id) {
        throw new Error(`validation.shipment_event_${label}_location_id_required`);
    }
    if (holder_type === 'partner' && !holder.partner_id) {
        throw new Error(`validation.shipment_event_${label}_partner_id_required`);
    }

    // Reject cross-refs. For sender/recipient this preserves the existing
    // "person holders never carry account_id/location_id/partner_id" rule
    // with a more specific error key; for account/driver/location/partner
    // it shuts the Phase 2A1 client-trust hole on
    // location/partner holders carrying account_id (used to be tolerated).
    const allowedRefs = ALLOWED_HOLDER_REF_FIELDS_BY_TYPE[holder_type];
    for (const refField of HOLDER_REF_FIELDS) {
        if (allowedRefs.has(refField)) continue;
        if (holder[refField] == null) continue;

        if (holder_type === 'sender' || holder_type === 'recipient') {
            throw new Error(`validation.shipment_event_${label}_person_holder_authority_forbidden`);
        }
        throw new Error(`validation.shipment_event_${label}_holder_ref_not_allowed`);
    }

    return true;
}

const recordShipmentEventValidation = [
    param('id').isMongoId().withMessage('validation.shipment_id_invalid'),

    body().custom((value) => {
        if (!value || typeof value !== 'object' || Array.isArray(value)) {
            throw new Error('validation.shipment_event_payload_invalid');
        }

        const extras = Object.keys(value).filter((field) => !SHIPMENT_EVENT_COMMAND_FIELDS.has(field));
        if (extras.length > 0) {
            throw new Error('validation.shipment_event_field_not_allowed');
        }

        return true;
    }),

    body('event_type')
        .exists({ checkNull: true }).withMessage('validation.shipment_event_event_type_required')
        .bail()
        .isIn(PHASE_2A_EVENT_TYPES).withMessage('validation.shipment_event_event_type_invalid'),

    // V3 Phase 2A1: client-supplied `confirmation_state` is ADVISORY only.
    // The backend always derives the final recorded value (see
    // `deriveConfirmationState` in shipments.service.js). Phase 2A1 still
    // rejects deferred / unsupported values when present so a client cannot
    // smuggle `rejected` / `corrected` / `disputed` past the wire layer.
    // Missing / null is allowed; the service will derive the value.
    body('confirmation_state')
        .optional({ nullable: true })
        .isIn(PHASE_2A_CONFIRMATION_STATES).withMessage('validation.shipment_event_confirmation_state_invalid'),

    // corrects_event_id must be absent or null in Phase 2A — correction
    // commands are deferred. A non-null value is a hard reject.
    body('corrects_event_id').custom((value) => {
        if (value === undefined || value === null) {
            return true;
        }
        throw new Error('validation.shipment_event_corrects_event_id_forbidden');
    }),

    body('from_holder').custom((value) => validateHolderShape(value, 'from_holder')),
    body('to_holder').custom((value) => validateHolderShape(value, 'to_holder')),
];

module.exports = {
    createShipmentValidation,
    getShipmentByIdValidation,
    getShipmentByTrackingValidation,
    assignShipmentValidation,
    listShipmentsValidation,
    generateLabelsValidation,
    unassignShipmentValidation,
    pickupActionValidation,
    accountCustodyActionValidation,
    dispatchToDriverActionValidation,
    takeOverDeliveryActionValidation,
    originLastMileHandoffActionValidation,
    startDeliveryRunActionValidation,
    transferToLocationActionValidation,
    recordShipmentEventValidation,
    // exported for tests / service-side defensive validation
    PHASE_2A_EVENT_TYPES,
    PHASE_2A_CONFIRMATION_STATES,
    validateHolderShape,
};
