const { body, param, query } = require('express-validator');
const { messageKeys } = require('../../config/messageKeys');
const { normalizePhoneNumber, isValidPhoneNumber } = require('../../utils/phone');

const SHIPMENT_STATUSES = ['created', 'picked_up', 'in_transit', 'delivered', 'failed'];
const DELIVERY_TYPES = ['branch_pickup', 'to_address'];
const HANDOVER_METHODS = ['dropoff', 'collection'];

const FORBIDDEN_CREATE_FIELDS = ['status', 'tracking_id', 'created_at', 'updated_at', 'created_by'];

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

        if (forbidden.length > 0) {
            throw new Error('validation.shipment_forbidden_field');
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

    body('from_city_id').optional().isMongoId().withMessage('validation.from_city_id_invalid'),
    body('to_city_id').isMongoId().withMessage('validation.to_city_id_invalid'),

    body('delivery_type').isIn(DELIVERY_TYPES).withMessage('validation.delivery_type_invalid'),
    body('handover_method').isIn(HANDOVER_METHODS).withMessage('validation.handover_method_invalid'),

    body('branch_location_id')
        .if(body('delivery_type').equals('branch_pickup'))
        .notEmpty()
        .withMessage('validation.branch_location_id_required')
        .bail()
        .isMongoId()
        .withMessage(messageKeys.validation.locationIdInvalid),

    body('address')
        .if(body('delivery_type').equals('to_address'))
        .trim()
        .notEmpty()
        .withMessage('validation.address_required_for_delivery'),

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

    body('logistics_account_id').optional().isMongoId().withMessage(messageKeys.validation.accountIdInvalid),

    body('unit_price').optional().isFloat({ min: 0 }).withMessage('validation.unit_price_invalid'),
    body('total_amount').optional().isFloat({ min: 0 }).withMessage('validation.total_amount_invalid'),
    body('reference_number').optional().isString(),
    body('area').optional().isString(),
];

const getShipmentByIdValidation = [
    param('id').isMongoId().withMessage('validation.shipment_id_invalid'),
];

const getShipmentByTrackingValidation = [
    param('tracking_id').matches(/^\d{12}$/).withMessage('validation.shipment_tracking_id_invalid'),
];

const listShipmentsValidation = [
    query('logistics_account_id').optional().isMongoId().withMessage(messageKeys.validation.accountIdInvalid),
    query('status').optional().isIn(SHIPMENT_STATUSES).withMessage('validation.shipment_status_invalid'),
    query('tracking_id').optional().matches(/^\d{12}$/).withMessage('validation.shipment_tracking_id_invalid'),
    query('from_city_id').optional().isMongoId().withMessage('validation.from_city_id_invalid'),
    query('to_city_id').optional().isMongoId().withMessage('validation.to_city_id_invalid'),
    query('limit').optional().isInt({ min: 1, max: 100 }).withMessage('validation.limit_invalid'),
    query('page').optional().isInt({ min: 1 }).withMessage('validation.page_invalid'),
];

const generateLabelsValidation = [
    param('id').isMongoId().withMessage('validation.shipment_id_invalid'),
    body('regenerate').optional().isBoolean().withMessage('validation.regenerate_invalid'),
    // Accepted for explicit v1 rejection in controller/service; partial generation is not supported.
    body('package_indices').optional(),
];

module.exports = {
    createShipmentValidation,
    getShipmentByIdValidation,
    getShipmentByTrackingValidation,
    listShipmentsValidation,
    generateLabelsValidation,
};
