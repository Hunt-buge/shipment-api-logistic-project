const { body, param, query } = require('express-validator');
const { messageKeys } = require('../../config/messageKeys');
const { normalizePhoneNumber, isValidPhoneNumber } = require('../../utils/phone');
const {
    SHIPMENT_STATUSES,
    HOLDER_TYPES,
} = require('./shipment_lifecycle.constants');

// Projection vocabulary (current_status, current_holder_type) is shared with
// the model. Lifecycle action endpoints (and their payload vocabulary —
// confirmation_method, override_reason, to_holder_type, proof_ref) were
// removed in v3 Phase 1; v3 event commands will introduce their own payload
// validators in a later phase.
const DELIVERY_TYPES = ['pickup_location', 'to_address'];
const HANDOVER_METHODS = ['request_pickup', 'drop_off'];
const FULFILLMENT_TYPES = ['network', 'private'];
const ASSIGNMENT_TYPES = ['pickup', 'linehaul', 'delivery', 'return'];

const FORBIDDEN_CREATE_FIELDS = ['current_status', 'current_holder', 'active_assignment', 'status_reason_code', 'last_transfer_at', 'tracking_id', 'created_at', 'updated_at', 'created_by'];
const LEGACY_CREATE_FIELDS = ['logistics_account_id', 'branch_location_id', 'status'];
const ASSIGNMENT_FIELDS = ['driver_user_id', 'assignment_type'];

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

    body('sender').isObject().withMessage('validation.sender_required'),
    body('sender.name').trim().notEmpty().withMessage('validation.sender_name_required'),
    body('sender.phone')
        .trim()
        .notEmpty()
        .withMessage('validation.sender_phone_required')
        .bail()
        .customSanitizer((value) => normalizeAndValidatePhone(value) || value)
        .custom((value) => Boolean(normalizeAndValidatePhone(value)))
        .withMessage(messageKeys.validation.phoneNumberInvalid),
    body('sender.account_id').optional().isMongoId().withMessage(messageKeys.validation.accountIdInvalid),
    body('sender.location_id').optional().isMongoId().withMessage(messageKeys.validation.locationIdInvalid),

    body('recipient').isObject().withMessage('validation.recipient_required'),
    body('recipient.name').trim().notEmpty().withMessage('validation.recipient_name_required'),
    body('recipient.phone')
        .trim()
        .notEmpty()
        .withMessage('validation.recipient_phone_required')
        .bail()
        .customSanitizer((value) => normalizeAndValidatePhone(value) || value)
        .custom((value) => Boolean(normalizeAndValidatePhone(value)))
        .withMessage(messageKeys.validation.phoneNumberInvalid),

    body('sender_contact_id')
        .optional({ nullable: true })
        .isMongoId()
        .withMessage(messageKeys.validation.shipmentSenderContactIdInvalid),
    body('recipient_contact_id')
        .optional({ nullable: true })
        .isMongoId()
        .withMessage(messageKeys.validation.shipmentRecipientContactIdInvalid),
    body('sender_external_id')
        .optional({ nullable: true })
        .isString()
        .withMessage(messageKeys.validation.shipmentSenderExternalIdInvalid)
        .bail()
        .trim()
        .notEmpty()
        .withMessage(messageKeys.validation.shipmentSenderExternalIdInvalid),
    body('recipient_external_id')
        .optional({ nullable: true })
        .isString()
        .withMessage(messageKeys.validation.shipmentRecipientExternalIdInvalid)
        .bail()
        .trim()
        .notEmpty()
        .withMessage(messageKeys.validation.shipmentRecipientExternalIdInvalid),

    body('from_city_id').isMongoId().withMessage('validation.from_city_id_invalid'),
    body('to_city_id').isMongoId().withMessage('validation.to_city_id_invalid'),

    body('delivery_type').isIn(DELIVERY_TYPES).withMessage('validation.delivery_type_invalid'),
    body('handover_method').isIn(HANDOVER_METHODS).withMessage(messageKeys.validation.shipmentHandoverMethodInvalid),
    body('fulfillment_type').optional().isIn(FULFILLMENT_TYPES).withMessage(messageKeys.validation.shipmentFulfillmentTypeInvalid),
    body('owner_account_id').optional().isMongoId().withMessage(messageKeys.validation.accountIdInvalid),
    body('fulfillment_account_id')
        .if((value, { req }) => !(
            req.account?.account_type === 'customer'
            && req.body?.fulfillment_type === 'network'
            && req.body?.handover_method === 'request_pickup'
        ))
        .optional()
        .isMongoId()
        .withMessage(messageKeys.validation.accountIdInvalid),
    body('fulfillment_account_id')
        .if(body('fulfillment_type').equals('private'))
        .not()
        .exists()
        .withMessage(messageKeys.validation.shipmentCustomerFulfillmentAccountNotAllowed),
    body('operator_account_id').optional().isMongoId().withMessage(messageKeys.validation.accountIdInvalid),

    body('pickup_location_id')
        .if(body('delivery_type').equals('pickup_location'))
        .notEmpty()
        .withMessage(messageKeys.validation.shipmentPickupLocationRequired)
        .bail()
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
    query('fulfillment_account_id').optional().isMongoId().withMessage(messageKeys.validation.accountIdInvalid),
    query('current_status').optional().isIn(SHIPMENT_STATUSES).withMessage(messageKeys.validation.shipmentCurrentStatusInvalid),
    query('tracking_id').optional().matches(/^\d{12}$/).withMessage('validation.shipment_tracking_id_invalid'),
    query('fulfillment_type').optional().isIn(FULFILLMENT_TYPES).withMessage(messageKeys.validation.shipmentFulfillmentTypeInvalid),
    query('owner_account_id').optional().isMongoId().withMessage(messageKeys.validation.accountIdInvalid),
    query('operator_account_id').optional().isMongoId().withMessage(messageKeys.validation.accountIdInvalid),
    query('current_holder_type').optional().isIn(HOLDER_TYPES).withMessage(messageKeys.validation.shipmentCurrentHolderInvalid),
    query('current_holder_account_id').optional().isMongoId().withMessage(messageKeys.validation.accountIdInvalid),
    query('current_holder_location_id').optional().isMongoId().withMessage(messageKeys.validation.locationIdInvalid),
    query('current_holder_user_id').optional().isMongoId().withMessage(messageKeys.validation.accountIdInvalid),
    query('from_city_id').optional().isMongoId().withMessage('validation.from_city_id_invalid'),
    query('to_city_id').optional().isMongoId().withMessage('validation.to_city_id_invalid'),
    query('has_active_assignment').optional().isBoolean().withMessage('validation.has_active_assignment_invalid'),
    query('status_reason_code').optional().isString().withMessage('validation.status_reason_code_invalid'),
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

// Lifecycle action endpoint validators (pickup-from-sender, receive-at-location,
// handover-to-account, dispatch-to-driver, deliver-to-recipient) are removed in
// v3 Phase 1. They are replaced by v3 event-command validators in a later
// phase. Their payload vocabulary (confirmation_method, override_reason,
// to_holder_type) is intentionally not exported here.

module.exports = {
    createShipmentValidation,
    getShipmentByIdValidation,
    getShipmentByTrackingValidation,
    assignShipmentValidation,
    listShipmentsValidation,
    generateLabelsValidation,
    unassignShipmentValidation,
};
